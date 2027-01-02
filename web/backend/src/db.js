// Database layer — Postgres via the `pg` driver.
//
// This used to run on node:sqlite for zero external dependencies. That
// was fine for a demo but doesn't hold up at "hundreds of resellers":
// SQLite is single-writer, and every router check-in, session update,
// and delivery-log write is a write. Postgres is the one real npm
// dependency this backend now has — everything else is still Node
// built-ins.
//
// Route files were written against a synchronous better-sqlite3-style
// API: db.prepare(sql).get(...)/.all(...)/.run(...). Rather than
// rewrite every query in every route file, this module keeps that same
// shape but makes each method async (so every call site just gains an
// `await`) and transparently translates SQLite's `?` placeholders to
// Postgres's `$1, $2, ...`.

import pg from "pg";
// BIGINT (all our ms timestamps, byte counters, COUNT(*)) arrives as text by
// default, which made `new Date(row.x)` show "Invalid Date" in the UI. Every
// value we store fits safely in a JS number.
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
import { randomUUID, randomBytes } from "node:crypto";
import { hashPassword } from "./auth.js";

const { Pool } = pg;

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set. Example: postgres://SAFELINKS:SAFELINKS@localhost:5432/SAFELINKS");
  process.exit(1);
}

// Hosted databases (Supabase, Neon, ...) need an encrypted connection:
// set DATABASE_SSL=require. Their certificates aren't in Node's default
// list, so the certificate chain isn't checked; the link is still encrypted.
const sslWanted = /^(1|true|require|no-verify)$/i.test(process.env.DATABASE_SSL || "");
const dbUrl = sslWanted ? DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "") : DATABASE_URL;
export const pool = new Pool({
  connectionString: dbUrl,
  ssl: sslWanted ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.DATABASE_POOL_MAX) || 10,
  connectionTimeoutMillis: 15000,
  keepAlive: true,
});
pool.on("error", (err) => console.error("Database connection error:", err.message));

function toPgSql(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function normalizeParams(params) {
  // Optional-field routes often do db.prepare(`... COALESCE(?, col) ...`)
  // and pass `body.someField` straight through, which is `undefined`
  // when the client omits that field. Both node:sqlite and node-postgres
  // reject `undefined` as a bind value — but `null` is exactly the right
  // meaning here (COALESCE treats it as "no override"), so normalize at
  // the one choke point instead of remembering to do it at every call site.
  return params.map((p) => (p === undefined ? null : p));
}

// The database can be far from the web server (each trip ~100-300 ms), and
// platform settings, plans and plan prices are read on almost every page
// but change rarely. Reads that touch only those tables are remembered for
// 20 s; any write to them clears the memory at once.
const CONFIG_TABLES = new Set(["integration_settings", "platform_plans", "plan_prices"]);
const CONFIG_TTL_MS = 20000;
const configCache = new Map();
function configOnlyRead(sql) {
  if (!/^\s*SELECT\b/i.test(sql)) return false;
  const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_]*)/gi)].map((m) => m[1].toLowerCase());
  return tables.length > 0 && tables.every((t) => CONFIG_TABLES.has(t));
}
const touchesConfig = (sql) => /\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM|ALTER\s+TABLE|TRUNCATE)\s+(?:integration_settings|platform_plans|plan_prices)\b/i.test(sql);
export function clearConfigCache() { configCache.clear(); }

async function query(pgSql, params, cacheable) {
  if (cacheable) {
    const key = pgSql + "\u0000" + JSON.stringify(params);
    const hit = configCache.get(key);
    if (hit && hit.until > Date.now()) return structuredClone(hit.rows);
    const res = await pool.query(pgSql, params);
    configCache.set(key, { until: Date.now() + CONFIG_TTL_MS, rows: res.rows });
    return structuredClone(res.rows);
  }
  if (touchesConfig(pgSql)) configCache.clear();
  const res = await pool.query(pgSql, params);
  if (touchesConfig(pgSql)) configCache.clear();
  return res;
}

export const db = {
  prepare(sql) {
    const pgSql = toPgSql(sql);
    const cacheable = configOnlyRead(sql);
    return {
      async get(...params) {
        const rows = cacheable ? await query(pgSql, normalizeParams(params), true) : (await query(pgSql, normalizeParams(params))).rows;
        return rows[0];
      },
      async all(...params) {
        return cacheable ? await query(pgSql, normalizeParams(params), true) : (await query(pgSql, normalizeParams(params))).rows;
      },
      async run(...params) {
        const res = await query(pgSql, normalizeParams(params));
        return { changes: res.rowCount };
      },
    };
  },
  async exec(sql) {
    await query(sql, []);
  },
};

/** Runs fn(q) inside one database transaction; q(sql, ...params) uses "?"
 *  like db.prepare. Rolls everything back if fn throws. */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const q = async (sql, ...params) => (await client.query(toPgSql(sql), normalizeParams(params)));
    const out = await fn(q);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const id = (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
const genCode = (len = 8) => {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(len)).map((b) => chars[b % chars.length]).join("");
};

// A router misses its 30s check-in window this many ms before we treat
// it as offline (matches the spec: "alert if last check-in > 90 seconds").
export const ROUTER_OFFLINE_THRESHOLD_MS = 90 * 1000;

export { id, genCode };

export async function migrate() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS platform_plans (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL,
      max_clients INTEGER, max_devices_per_client INTEGER, description TEXT
    );

    CREATE TABLE IF NOT EXISTS super_admins (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      bank_name TEXT, bank_account_name TEXT, bank_account_number TEXT, ussd_code TEXT,
      created_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integration_settings (
      id TEXT PRIMARY KEY DEFAULT 'singleton',
      contact_email TEXT, contact_whatsapp TEXT,
      platform_currency TEXT NOT NULL DEFAULT 'USD', dashboard_language TEXT NOT NULL DEFAULT 'en',
      updated_at BIGINT
    );

    CREATE TABLE IF NOT EXISTS resellers (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      company_name TEXT NOT NULL, license_key TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', subscription_plan TEXT NOT NULL,
      subscription_expiry BIGINT NOT NULL,
      ssid TEXT, portal_title TEXT, color TEXT,
      currency TEXT NOT NULL DEFAULT 'USD', language TEXT NOT NULL DEFAULT 'en', dashboard_language TEXT NOT NULL DEFAULT 'en',
      bank_name TEXT, bank_account_name TEXT, bank_account_number TEXT, ussd_code TEXT,
      contact_email TEXT, contact_whatsapp TEXT,
      -- Set to the subscription_expiry value the expiry sweep already
      -- raised a notification for, so it fires once per expiry rather
      -- than once per sweep tick — see jobs.js.
      notified_expiry BIGINT,
      -- Account recovery via secret question, set at signup and required
      -- (not optional) — see routes/auth.js. security_answer_hash uses
      -- the same scrypt hashing as password_hash, over a normalized
      -- (trimmed + lowercased) answer so casing/whitespace don't cause
      -- false rejections.
      security_question TEXT, security_answer_hash TEXT,
      -- Referral program. referral_code is generated once at signup
      -- (see routes/auth.js) and is this reseller's own shareable code;
      -- referred_by is who THEY signed up under, if anyone — set once,
      -- at signup, never changed after.
      referral_code TEXT UNIQUE, referred_by TEXT,
      created_at BIGINT NOT NULL,
      FOREIGN KEY (subscription_plan) REFERENCES platform_plans(id),
      FOREIGN KEY (referred_by) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_resellers_status ON resellers(status);

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, name TEXT NOT NULL,
      duration TEXT NOT NULL, price REAL NOT NULL, device_limit INTEGER NOT NULL,
      bandwidth INTEGER NOT NULL, priority TEXT NOT NULL DEFAULT 'medium',
      popular INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_plans_reseller ON plans(reseller_id);

    CREATE TABLE IF NOT EXISTS vouchers (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL, name TEXT, email TEXT, phone TEXT, business TEXT,
      plan_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id),
      FOREIGN KEY (plan_id) REFERENCES plans(id)
    );
    CREATE INDEX IF NOT EXISTS idx_vouchers_reseller_status ON vouchers(reseller_id, status);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, voucher_id TEXT NOT NULL, device_label TEXT,
      mac TEXT, ip TEXT, bandwidth_mbps INTEGER, connected_at BIGINT NOT NULL,
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_voucher ON sessions(voucher_id);

    CREATE TABLE IF NOT EXISTS radcheck (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      attribute TEXT NOT NULL,
      op TEXT NOT NULL DEFAULT ':=',
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_radcheck_username ON radcheck(username);
    CREATE TABLE IF NOT EXISTS radreply (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      attribute TEXT NOT NULL,
      op TEXT NOT NULL DEFAULT ':=',
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_radreply_username ON radreply(username);
    CREATE TABLE IF NOT EXISTS nas (
      id SERIAL PRIMARY KEY,
      nasname TEXT NOT NULL,
      shortname TEXT,
      type TEXT DEFAULT 'other',
      ports INTEGER,
      secret TEXT NOT NULL,
      description TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_nas_nasname ON nas(nasname);
    CREATE TABLE IF NOT EXISTS radacct (
      radacctid BIGSERIAL PRIMARY KEY,
      acctsessionid TEXT NOT NULL,
      acctuniqueid TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL,
      nasipaddress TEXT NOT NULL,
      acctstarttime TIMESTAMPTZ,
      acctstoptime TIMESTAMPTZ,
      acctsessiontime BIGINT,
      acctinputoctets BIGINT,
      acctoutputoctets BIGINT,
      calledstationid TEXT,
      callingstationid TEXT,
      acctterminatecause TEXT,
      framedipaddress TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_radacct_username ON radacct(username);
    CREATE INDEX IF NOT EXISTS idx_radacct_start ON radacct(acctstarttime);
    CREATE TABLE IF NOT EXISTS routers (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, router_id TEXT UNIQUE NOT NULL,
      api_key_hash TEXT NOT NULL,
      model TEXT, firmware TEXT, last_check_in BIGINT, status TEXT NOT NULL DEFAULT 'offline',
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_routers_reseller ON routers(reseller_id);
    CREATE INDEX IF NOT EXISTS idx_routers_last_check_in ON routers(last_check_in);

    -- Codevertex-style plaintext api_key column — see routes/agent.js
    -- register + report. Comparing plaintext on both sides avoids any
    -- algorithm mismatch (previous code hashed with bcrypt, compared
    -- with sha256, always failed).
    ALTER TABLE routers ADD COLUMN IF NOT EXISTS api_key TEXT;

    -- License tier system — Super Admin sells plans to Resellers with
    -- feature flags + metered limits, not just client/device caps.
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS description TEXT;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS max_devices INTEGER DEFAULT 5;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS max_clients INTEGER DEFAULT 100;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS max_routers INTEGER DEFAULT 1;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS max_vouchers INTEGER DEFAULT 200;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS bandwidth_cap_mbps INTEGER DEFAULT 50;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS features JSONB DEFAULT '{}'::jsonb;
    -- Super Admin edits max_devices; the router setup reads
    -- max_devices_per_client. Keep them the same.
    UPDATE platform_plans SET max_devices_per_client = max_devices WHERE max_devices IS NOT NULL AND max_devices_per_client IS DISTINCT FROM max_devices;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS billing_type TEXT DEFAULT 'fixed';
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS subaccount_pct REAL;
    -- On a plan that offers both ways to pay, which one the reseller picked.
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS billing_choice TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS service_paused_at BIGINT;
    -- Flat fee paid each time a reseller generates a batch of vouchers.
    CREATE TABLE IF NOT EXISTS voucher_gen_fees (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, reference TEXT UNIQUE NOT NULL,
      amount REAL NOT NULL, plan_id TEXT NOT NULL, count INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created_at BIGINT NOT NULL, paid_at BIGINT, used_at BIGINT
    );
    ALTER TABLE voucher_gen_fees ADD COLUMN IF NOT EXISTS voucher_ids TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS printed_held_at BIGINT;
    ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS sale_price REAL;
    ALTER TABLE routers ADD COLUMN IF NOT EXISTS admin_pass TEXT;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS min_fee_voucher REAL DEFAULT 2;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS min_fee_day REAL DEFAULT 5;
    ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS fee_pct REAL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS platform_fees (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, source TEXT NOT NULL, ref TEXT,
      sale_amount REAL NOT NULL, fee_pct REAL NOT NULL, fee_amount REAL NOT NULL, currency TEXT DEFAULT 'NGN',
      status TEXT NOT NULL, created_at BIGINT NOT NULL, paid_at BIGINT, payment_request_id TEXT
    );
    CREATE INDEX IF NOT EXISTS platform_fees_reseller ON platform_fees (reseller_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS platform_fees_ref ON platform_fees (reseller_id, source, ref);
    -- End-user plan duration — allow hours/minutes, not just days.
    ALTER TABLE plans ADD COLUMN IF NOT EXISTS duration_unit TEXT DEFAULT 'day';
    ALTER TABLE plans ADD COLUMN IF NOT EXISTS duration_value INTEGER;

    -- Persistent device records for reseller client management.
    -- active_sessions is transient (per heartbeat); this table stores the
    -- user-facing label + priority + voucher binding across reconnects.
    CREATE TABLE IF NOT EXISTS client_devices (
      id TEXT PRIMARY KEY,
      reseller_id TEXT NOT NULL,
      mac TEXT NOT NULL,
      label TEXT,
      device_type TEXT DEFAULT 'unknown',
      priority TEXT DEFAULT 'medium',
      bandwidth_mbps INTEGER,
      voucher_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      added_at BIGINT NOT NULL,
      last_seen BIGINT
    );
    CREATE INDEX IF NOT EXISTS idx_client_devices_reseller ON client_devices(reseller_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_client_devices_mac ON client_devices(reseller_id, mac);

    -- Captive portal branding — logo, favicon, welcome, contact links.
    -- logo_url / favicon_url store data URLs (base64) directly; no file
    -- storage needed. Fallback to the emoji icon when empty.
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS logo_url TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS favicon_url TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS welcome_message TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS support_phone TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS terms_url TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS privacy_url TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS background_image_url TEXT;

    CREATE TABLE IF NOT EXISTS router_commands (
      id TEXT PRIMARY KEY, router_id TEXT NOT NULL, type TEXT NOT NULL,
      payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      created_at BIGINT NOT NULL, executed_at BIGINT,
      FOREIGN KEY (router_id) REFERENCES routers(router_id)
    );
    CREATE INDEX IF NOT EXISTS idx_router_commands_router_status ON router_commands(router_id, status);

    CREATE TABLE IF NOT EXISTS delivery_logs (
      id TEXT PRIMARY KEY, voucher_id TEXT NOT NULL, channel TEXT NOT NULL,
      status TEXT NOT NULL, time BIGINT NOT NULL,
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id)
    );

    CREATE TABLE IF NOT EXISTS installations (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, router_id TEXT,
      ip TEXT, location TEXT, status TEXT NOT NULL DEFAULT 'pending', time BIGINT NOT NULL,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, type TEXT, title TEXT NOT NULL,
      message TEXT, time BIGINT NOT NULL, read INTEGER NOT NULL DEFAULT 0,
      action_tab TEXT, ref_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_scope ON notifications(scope);

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, user_type TEXT NOT NULL, user_id TEXT NOT NULL,
      amount REAL NOT NULL, method TEXT, status TEXT NOT NULL DEFAULT 'completed',
      time BIGINT NOT NULL, note TEXT
    );

    CREATE TABLE IF NOT EXISTS pending_activations (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, name TEXT, email TEXT, phone TEXT,
      business TEXT, plan_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT NOT NULL,
      reference TEXT, status TEXT NOT NULL DEFAULT 'pending', time BIGINT NOT NULL,
      decided_at BIGINT,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_pending_activations_reseller_status ON pending_activations(reseller_id, status);

    CREATE TABLE IF NOT EXISTS license_payment_requests (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, plan_id TEXT NOT NULL,
      amount REAL NOT NULL, method TEXT NOT NULL, reference TEXT,
      status TEXT NOT NULL DEFAULT 'pending', time BIGINT NOT NULL, decided_at BIGINT,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id),
      FOREIGN KEY (plan_id) REFERENCES platform_plans(id)
    );
    ALTER TABLE license_payment_requests ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'license';

    -- Short-lived pairing codes for the self-registering router agent
    -- (see router-scripts/). A reseller generates one from the
    -- installer wizard; whoever's standing at the router types it in
    -- once. The router then registers itself by calling
    -- POST /api/agent/register with the code — no human types in the
    -- router's model/firmware/IP by hand, and no credentials are typed
    -- into the router beyond this one short code.
    CREATE TABLE IF NOT EXISTS pairing_codes (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, code TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', router_id TEXT,
      expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL, used_at BIGINT,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_pairing_codes_reseller ON pairing_codes(reseller_id);

    -- Account recovery. token_hash follows the same pattern as
    -- password_hash/api_key_hash: the raw token is emailed once (see
    -- src/email.js) and never stored — only its hash, so a database
    -- leak alone can't be used to reset anyone's password.
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, token_hash TEXT NOT NULL,
      expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL, used_at BIGINT,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_password_reset_reseller ON password_reset_tokens(reseller_id);

    -- Rate limiting for public, unauthenticated endpoints (login,
    -- signup, password-reset-request, router/agent check-in and
    -- registration). One row per (bucket, key) — e.g. key =
    -- "login:203.0.113.7" — with a fixed window that resets itself the
    -- next time it's touched after expiring. See src/rateLimit.js; the
    -- upsert there is a single atomic statement so this is correct even
    -- across multiple backend instances sharing this Postgres, with no
    -- extra locking needed.
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY, window_start BIGINT NOT NULL, count INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, subject TEXT, message TEXT,
      status TEXT NOT NULL DEFAULT 'open', reply TEXT, time BIGINT NOT NULL, replied_at BIGINT,
      source TEXT NOT NULL DEFAULT 'reseller', customer_name TEXT, customer_email TEXT, customer_phone TEXT,
      FOREIGN KEY (reseller_id) REFERENCES resellers(id)
    );

    -- A ticket's "message" column is just its opening message. Everything
    -- after that — from either side — lives here instead, and sending
    -- one of these never changes the ticket's status. Status changes
    -- ONLY via the dedicated .../status endpoints, so replying can never
    -- silently close a conversation (that was the bug: reply and resolve
    -- used to be the same action).
    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, sender TEXT NOT NULL, message TEXT NOT NULL, time BIGINT NOT NULL,
      FOREIGN KEY (ticket_id) REFERENCES support_tickets(id)
    );
    CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id);

    -- Marketer/reseller referral program. A reseller invites someone
    -- (by email/phone — a prospective marketer or reseller) from their
    -- Referrals tab; that creates a row here with status='invited'.
    -- If/when that person signs up using the referrer's referral_code
    -- (see routes/auth.js signup), this same row (matched by email) or
    -- a fresh one gets status='signed_up', referred_reseller_id set,
    -- and converted_at stamped. Nothing here pays out automatically —
    -- same manual-by-design pattern as every other payment in this
    -- system: Super Admin reviews signed-up referrals and marks the
    -- bonus paid by hand once they've actually sent it (see
    -- routes/superAdmin.js PUT /api/admin/referrals/:id/mark-paid),
    -- which is the only thing that moves a row to 'bonus_paid'.
    CREATE TABLE IF NOT EXISTS referrals (
      id TEXT PRIMARY KEY, referrer_reseller_id TEXT NOT NULL,
      name TEXT, email TEXT, phone TEXT,
      status TEXT NOT NULL DEFAULT 'invited', -- invited | signed_up | bonus_paid
      bonus_amount REAL NOT NULL,
      referred_reseller_id TEXT,
      created_at BIGINT NOT NULL, converted_at BIGINT, paid_at BIGINT,
      FOREIGN KEY (referrer_reseller_id) REFERENCES resellers(id),
      FOREIGN KEY (referred_reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_reseller_id, status);

    -- Offline/manual activation. Super Admin generates a batch of
    -- random keys up front (meant to be handed out outside this
    -- system entirely — printed, emailed one at a time, read over the
    -- phone, whatever channel fits a non-internet-facing deployment)
    -- and a reseller redeems one themselves from their License tab for
    -- INSTANT activation — no waiting on Super Admin to confirm a
    -- transfer, because Super Admin already vetted the payment before
    -- generating the key in the first place. This is a second,
    -- independent path onto an active license alongside the existing
    -- bank-transfer-then-confirm flow in license_payment_requests —
    -- neither replaces the other; a deployment can use one, the other,
    -- or both.
    CREATE TABLE IF NOT EXISTS product_keys (
      id TEXT PRIMARY KEY, key_code TEXT UNIQUE NOT NULL,
      plan_id TEXT NOT NULL, duration_days INTEGER NOT NULL DEFAULT 30,
      batch_label TEXT,
      status TEXT NOT NULL DEFAULT 'unused', -- unused | used | revoked
      used_by_reseller_id TEXT, used_at BIGINT,
      created_at BIGINT NOT NULL,
      FOREIGN KEY (plan_id) REFERENCES platform_plans(id),
      FOREIGN KEY (used_by_reseller_id) REFERENCES resellers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_product_keys_status ON product_keys(status, batch_label);
  `);

  // Run separately from the batch above: a defensive add for databases
  // migrated before this column existed (a no-op on a fresh install,
  // where the CREATE TABLE already included it). Isolated in its own
  // exec() call so it can never cascade into the rest of the schema
  // failing to apply.
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS notified_expiry BIGINT;`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS dashboard_language TEXT NOT NULL DEFAULT 'en';`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS security_question TEXT;`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS security_answer_hash TEXT;`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE;`);
  await db.exec(`ALTER TABLE resellers ADD COLUMN IF NOT EXISTS referred_by TEXT;`);
  await db.exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'reseller';`);
  await db.exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS customer_name TEXT;`);
  await db.exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS customer_email TEXT;`);
  await db.exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS customer_phone TEXT;`);
  await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS action_tab TEXT;`);
  await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS ref_id TEXT;`);
  await db.exec(`ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS platform_currency TEXT NOT NULL DEFAULT 'USD';`);
  await db.exec(`ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS dashboard_language TEXT NOT NULL DEFAULT 'en';`);
  // Flat bonus (in the platform currency) paid to a reseller when
  // someone they referred signs up — see the "referrals" table above.
  // Applies to new invites going forward; an invite's own bonus_amount
  // is snapshotted at invite time, so changing this doesn't retroactively
  // alter bonuses already promised.
  await db.exec(`ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS referral_bonus_amount REAL NOT NULL DEFAULT 10;`);
  // Optional uploaded receipt image/PDF attached alongside the existing
  // text `reference` field — see src/uploads.js. Nullable: the text
  // reference alone remains a valid way to submit a payment, this just
  // adds real proof-of-payment when the payer has a photo of it.
  await db.exec(`ALTER TABLE pending_activations ADD COLUMN IF NOT EXISTS receipt_url TEXT;`);
  await db.exec(`ALTER TABLE license_payment_requests ADD COLUMN IF NOT EXISTS receipt_url TEXT;`);
  // Attachments on support tickets/messages — a photo, PDF, or voice
  // note (see src/uploads.js) attached to the opening message or any
  // reply, on either side of the conversation (reseller<->Super Admin
  // or reseller<->customer). Nullable — every existing text-only flow
  // keeps working unchanged.
  await db.exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS attachment_url TEXT;`);
  await db.exec(`ALTER TABLE support_messages ADD COLUMN IF NOT EXISTS attachment_url TEXT;`);
  // Reseller identity checks: a verified WhatsApp number and email, each
  // usable by one account only (stops opening a new account to dodge fees).
  await db.exec(`
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN DEFAULT FALSE;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS verified_phone TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_resellers_verified_phone ON resellers(verified_phone) WHERE verified_phone IS NOT NULL;
    CREATE TABLE IF NOT EXISTS verify_codes (
      id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL,
      code_hash TEXT NOT NULL, attempts INTEGER DEFAULT 0, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_verify_codes_reseller ON verify_codes(reseller_id, channel);
  `);
  // Supabase publishes tables over its own web API: keep every table behind
  // row-level security (the app's own connection owns the tables and is not
  // affected), including tables added by future updates.
  await db.exec(`DO $$ DECLARE t record; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    END LOOP; END $$;`);
}

// What every installation needs, demo data or not: the license plans
// resellers buy, and the platform settings row. Idempotent.
export async function ensureEssentials() {
  const plans = await db.prepare("SELECT COUNT(*) AS n FROM platform_plans").get();
  if (Number(plans.n) === 0) {
    const ins = db.prepare("INSERT INTO platform_plans (id,name,price,max_clients,max_devices_per_client,description) VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING");
    await ins.run("basic", "Basic", 15, 20, 3, "Starter tier for a single-site deployment.");
    await ins.run("professional", "Professional", 35, 100, 6, "For growing reseller operations with multiple locations.");
    await ins.run("enterprise", "Enterprise", 79, 500, 10, "Full-scale, multi-site deployments with priority support.");
  }
  await db.prepare(`INSERT INTO integration_settings (id, platform_currency, dashboard_language, updated_at)
    VALUES ('singleton', 'USD', 'en', ?) ON CONFLICT (id) DO NOTHING`).run(Date.now());
}

export async function seed() {
  await ensureEssentials();
  const existing = await db.prepare("SELECT COUNT(*) AS n FROM resellers").get();
  if (Number(existing.n) > 0) return { seeded: false };
  // Never put demo accounts with published passwords into a live database.
  if (process.env.NODE_ENV === "production" && process.env.SEED_DEMO !== "true") return { seeded: false, skipped: "production" };

  const now = Date.now();
  const day = 86400000;

  const insertSuperAdmin = db.prepare(
    "INSERT INTO super_admins (id,email,password_hash,bank_name,bank_account_name,bank_account_number,ussd_code,created_at) VALUES (?,?,?,?,?,?,?,?)"
  );
  await insertSuperAdmin.run(id("sa"), "admin@safelinks.io", hashPassword("admin123"), "Chase Bank", "A I Brains Ventures", "0099 8811 220", "*911*1*0000#", now);

  await db.prepare(`UPDATE integration_settings SET contact_email = 'support@example.com', contact_whatsapp = '+2348000000000', updated_at = ? WHERE id = 'singleton'`).run(now);

  const insertReseller = db.prepare(`INSERT INTO resellers
    (id,email,password_hash,company_name,license_key,status,subscription_plan,subscription_expiry,ssid,portal_title,color,currency,language,dashboard_language,bank_name,bank_account_name,bank_account_number,ussd_code,contact_email,contact_whatsapp,security_question,security_answer_hash,referral_code,referred_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const r1 = "r1", r2 = "r2", r3 = "r3";
  // Demo accounts get a real secret question/answer too, so the
  // forgot-password flow is fully exercisable against seed data —
  // answer is normalized (trim + lowercase) the same way login-time
  // verification normalizes it, see routes/auth.js. r2 is seeded as
  // having signed up under r1's referral code, so the Referrals tab
  // has a real converted example to look at out of the box.
  await insertReseller.run(r1, "admin@nairobitech.io", hashPassword("reseller123"), "Nairobi Tech Solutions", "ISP-2026-8841", "active", "professional", now + 42 * day, "TechSolutions-WiFi-5G", "Welcome to TechSolutions WiFi", "#667eea", "KES", "sw", "sw", "Equity Bank", "Nairobi Tech Solutions Ltd", "0210 4487 221", "*247*1*8841#", "admin@nairobitech.io", "+254 700 111 000", "What city were you born in?", hashPassword("nairobi"), "NAIROBI1", null, now);
  await insertReseller.run(r2, "ops@lagosconnect.ng", hashPassword("reseller123"), "Lagos Connect Hub", "ISP-2026-3327", "active", "enterprise", now + 210 * day, "LagosConnect-Free", "You're online with Lagos Connect", "#764ba2", "NGN", "yo", "en", "GTBank", "Lagos Connect Hub", "0044 5521 903", "*737*1*3327#", "ops@lagosconnect.ng", "+234 803 000 111", "What was your first pet's name?", hashPassword("chichi"), "LAGOS327", r1, now);
  await insertReseller.run(r3, "hello@kampalanet.ug", hashPassword("reseller123"), "Kampala Office Net", "ISP-2026-1190", "pending", "basic", now - 3 * day, "KampalaNet-Guest", "Kampala Office Net", "#48bb78", "UGX", "en", "en", "Stanbic Bank", "Kampala Office Net", "9900 2211 034", "*165*1*1190#", "hello@kampalanet.ug", "+256 700 000 111", "What is your mother's maiden name?", hashPassword("okello"), "KAMPALA9", null, now);

  // Seed referrals: one already converted (r2, above), one still just
  // an invite awaiting a signup, so the Referrals tab has both states
  // to show on a fresh install.
  await db.prepare(`INSERT INTO referrals (id,referrer_reseller_id,name,email,phone,status,bonus_amount,referred_reseller_id,created_at,converted_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id("ref"), r1, "Lagos Connect Hub", "ops@lagosconnect.ng", "+234 803 000 111", "signed_up", 10, r2, now - 5 * day, now - 4 * day);
  await db.prepare(`INSERT INTO referrals (id,referrer_reseller_id,name,email,phone,status,bonus_amount,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id("ref"), r1, "Amina Yusuf", "amina.yusuf@example.com", "+254 700 222 333", "invited", 10, now - 1 * day);

  const insertPlan = db.prepare("INSERT INTO plans (id,reseller_id,name,duration,price,device_limit,bandwidth,priority,popular,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
  const p1 = "p1", p2 = "p2", p3 = "p3", p4 = "p4", p5 = "p5";
  await insertPlan.run(p1, r1, "Daily Pass", "daily", 1.5, 2, 10, "low", 0, now);
  await insertPlan.run(p2, r1, "Weekly Standard", "weekly", 6, 4, 25, "medium", 1, now);
  await insertPlan.run(p3, r1, "Monthly Pro", "monthly", 18, 8, 50, "high", 0, now);
  await insertPlan.run(p4, r2, "Weekly Basic", "weekly", 5, 3, 15, "medium", 1, now);
  await insertPlan.run(p5, r2, "Quarterly Business", "3months", 60, 10, 100, "high", 0, now);

  const insertVoucher = db.prepare("INSERT INTO vouchers (id,reseller_id,username,password,name,email,phone,business,plan_id,status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  const v1 = "v1", v4 = "v4";
  await insertVoucher.run(v1, r1, "amara-2841", "Kx7mQ2pL", "Amara Okafor", "amara@greenoffice.co", "+254 700 111 222", "Green Office Co.", p2, "active", now - 5 * day, now + 2 * day);
  await insertVoucher.run("v2", r1, "david-1102", "Zt9wRb4N", "David Mwangi", "david@cafeblue.co", "+254 700 333 444", "Cafe Blue", p1, "expired", now - 6 * day, now - 5 * day);
  await insertVoucher.run("v3", r1, "grace-7734", "Hj3nVq8T", "Grace Wanjiru", "grace@sunriseshop.co", "+254 700 555 666", "Sunrise Retail Shop", p3, "paused", now - 12 * day, now + 18 * day);
  await insertVoucher.run(v4, r2, "tunde-5590", "Pw2cXm6K", "Tunde Bello", "tunde@bellologistics.ng", "+234 803 111 222", "Bello Logistics", p5, "active", now - 12 * day, now + 78 * day);
  await insertVoucher.run("v5", r2, "ifeoma-3321", "Ln8gYd1Z", "Ifeoma Nwosu", "ifeoma@nwosuconsult.ng", "+234 803 333 444", "Nwosu Consulting", p4, "active", now - 2 * day, now + 5 * day);

  const insertSession = db.prepare("INSERT INTO sessions (id,voucher_id,device_label,mac,ip,bandwidth_mbps,connected_at) VALUES (?,?,?,?,?,?,?)");
  await insertSession.run("s1", v1, "Front Desk iMac", "3C:22:FB:11:AA:01", "10.0.0.12", 12, now - 3 * 3600000);
  await insertSession.run("s2", v1, "Amara's iPhone", "3C:22:FB:11:AA:02", "10.0.0.13", 6, now - 1 * 3600000);
  await insertSession.run("s3", v4, "Warehouse Laptop", "F0:18:98:AA:CC:01", "10.0.1.11", 20, now - 5 * 3600000);
  await insertSession.run("s4", v4, "Dispatch Tablet", "F0:18:98:AA:CC:02", "10.0.1.12", 8, now - 40 * 60000);

  const insertRouter = db.prepare("INSERT INTO routers (id,reseller_id,router_id,api_key_hash,model,firmware,last_check_in,status) VALUES (?,?,?,?,?,?,?,?)");
  await insertRouter.run("rt1", r1, "RTR-8841-Q3F", hashPassword("sk_demo_r1_router1"), "MikroTik hAP ac3", "RouterOS 7.15", now - 22000, "online");
  await insertRouter.run("rt2", r2, "RTR-3327-M1D", hashPassword("sk_demo_r2_router1"), "Ubiquiti EdgeRouter X", "EdgeOS 2.0.9", now - 210000, "offline");

  const insertDelivery = db.prepare("INSERT INTO delivery_logs (id,voucher_id,channel,status,time) VALUES (?,?,?,?,?)");
  await insertDelivery.run(id("dl"), v1, "email", "delivered", now - 5 * day);
  await insertDelivery.run(id("dl"), v1, "whatsapp", "delivered", now - 5 * day);
  await insertDelivery.run(id("dl"), v4, "email", "delivered", now - 12 * day);
  await insertDelivery.run(id("dl"), v4, "whatsapp", "failed", now - 12 * day);

  const insertInstall = db.prepare("INSERT INTO installations (id,reseller_id,router_id,ip,location,status,time) VALUES (?,?,?,?,?,?,?)");
  await insertInstall.run(id("i"), r1, "RTR-8841-Q3F", "197.232.14.5", "Nairobi, KE", "completed", now - 2 * day);
  await insertInstall.run(id("i"), r2, "RTR-3327-M1D", "105.112.8.90", "Lagos, NG", "completed", now - 8 * day);
  await insertInstall.run(id("i"), r3, null, "41.210.3.44", "Kampala, UG", "pending", now - 4 * 3600000);

  const insertNotif = db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab,ref_id) VALUES (?,?,?,?,?,?,?,?,?)");
  await insertNotif.run(id("n"), "super_admin", "install", "New reseller installation", "Kampala Office Net completed installer setup, awaiting payment.", now - 4 * 3600000, 0, "installs", null);
  await insertNotif.run(id("n"), "super_admin", "alert", "License expiring", "Kampala Office Net's license expired 3 days ago.", now - 3 * day, 0, "resellers", r3);
  await insertNotif.run(id("n"), `reseller:${r1}`, "payment_confirmation", "Payment confirmation needed", "A bank transfer for a new voucher is awaiting your confirmation.", now - 6 * 3600000, 0, "pending", null);

  const insertPayment = db.prepare("INSERT INTO payments (id,user_type,user_id,amount,method,status,time,note) VALUES (?,?,?,?,?,?,?,?)");
  await insertPayment.run(id("pay"), "reseller", r2, 79, "Bank Transfer", "completed", now - 8 * day, "License renewal — Enterprise");
  await insertPayment.run(id("pay"), "voucher", v1, 6, "Bank Transfer", "completed", now - 5 * day, "Weekly Standard voucher");

  const insertPending = db.prepare("INSERT INTO pending_activations (id,reseller_id,name,email,phone,business,plan_id,amount,method,reference,status,time) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  await insertPending.run(id("pa"), r1, "Michael Otieno", "michael@otienotrading.co", "+254 700 888 999", "Otieno Trading", p3, 18, "Bank Transfer", "Receipt_TXN88213.jpg", "pending", now - 6 * 3600000);

  const ticketId = id("t");
  const insertTicket = db.prepare("INSERT INTO support_tickets (id,reseller_id,subject,message,status,reply,time,replied_at) VALUES (?,?,?,?,?,?,?,?)");
  await insertTicket.run(ticketId, r1, "Payout schedule question", "When does the platform remit end-user transfer payments confirmed on our side?", "resolved", "Transfers go straight to your own bank account — only your platform license fee is paid to us.", now - 12 * day, now - 11 * day);
  const insertMessage = db.prepare("INSERT INTO support_messages (id,ticket_id,sender,message,time) VALUES (?,?,?,?,?)");
  await insertMessage.run(id("m"), ticketId, "admin", "Transfers go straight to your own bank account — only your platform license fee is paid to us.", now - 11 * day);
  await insertMessage.run(id("m"), ticketId, "reseller", "Got it, thanks for the quick answer!", now - 11 * day + 3600000);

  return { seeded: true };
}


// ============================================================
// Standalone migration: SafeLinks auth upgrade
// (phone, email verification, Google OAuth)
// Called from server.js AFTER migrate() finishes.
// ============================================================
export async function runAuthUpgradeMigration() {
  await db.exec(`
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS phone TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS google_id TEXT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE INDEX IF NOT EXISTS idx_resellers_google_id ON resellers(google_id);

    CREATE TABLE IF NOT EXISTS email_verifications (
      id TEXT PRIMARY KEY,
      user_type TEXT NOT NULL DEFAULT 'reseller',
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      used_at BIGINT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_verif_token ON email_verifications(token_hash);
    CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verifications(user_type, user_id);

    ALTER TABLE payments ADD COLUMN IF NOT EXISTS reseller_id TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS reference TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'NGN';
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS paid_at BIGINT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_name TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_email TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_phone TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS plan_id TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS router_id TEXT;
CREATE TABLE IF NOT EXISTS router_sessions (
  id TEXT PRIMARY KEY, router_id TEXT NOT NULL, mac_address TEXT NOT NULL,
  ip_address TEXT, username TEXT, uptime TEXT, bytes_in BIGINT, bytes_out BIGINT, updated_at BIGINT
);

ALTER TABLE pending_activations ADD COLUMN IF NOT EXISTS client_mac TEXT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS client_mac TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voucher_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS client_mac TEXT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS paystack_subaccount TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS hw_id TEXT;
ALTER TABLE pairing_codes ADD COLUMN IF NOT EXISTS config TEXT;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS data_mb INTEGER DEFAULT 0;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS bytes_used BIGINT DEFAULT 0;
-- Growth: customers, wallet, promos, agents, messaging
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, phone TEXT NOT NULL, name TEXT, email TEXT,
  wallet_balance REAL NOT NULL DEFAULT 0, auto_renew INTEGER NOT NULL DEFAULT 0, auto_renew_plan_id TEXT,
  referral_code TEXT, referred_by TEXT, paid_count INTEGER NOT NULL DEFAULT 0, total_spent REAL NOT NULL DEFAULT 0,
  opted_out INTEGER NOT NULL DEFAULT 0, trial_used_at BIGINT, created_at BIGINT, last_purchase_at BIGINT,
  UNIQUE (reseller_id, phone)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_ref ON customers(reseller_id, referral_code);
CREATE TABLE IF NOT EXISTS wallet_tx (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, amount REAL NOT NULL, kind TEXT, ref TEXT, created_at BIGINT);
CREATE TABLE IF NOT EXISTS promo_codes (
  id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, code TEXT NOT NULL, percent_off REAL NOT NULL DEFAULT 0,
  amount_off REAL NOT NULL DEFAULT 0, max_uses INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT, active INTEGER NOT NULL DEFAULT 1, created_at BIGINT, UNIQUE (reseller_id, code)
);
CREATE TABLE IF NOT EXISTS sales_agents (
  id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT,
  commission_pct REAL NOT NULL DEFAULT 10, active INTEGER NOT NULL DEFAULT 1, created_at BIGINT
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, reseller_id TEXT, to_phone TEXT, channel TEXT, kind TEXT, body TEXT,
  status TEXT, error TEXT, created_at BIGINT
);
CREATE TABLE IF NOT EXISTS otp_codes (id TEXT PRIMARY KEY, reseller_id TEXT, phone TEXT, code_hash TEXT, expires_at BIGINT, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS renew_links (token TEXT PRIMARY KEY, reseller_id TEXT, customer_id TEXT, voucher_id TEXT, plan_id TEXT, created_at BIGINT, expires_at BIGINT);
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS customer_id TEXT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS agent_id TEXT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS reminded_at BIGINT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS redeemed_at BIGINT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS router_id TEXT;
-- Printed / bulk vouchers: the plan's clock starts at first login, not when printed.
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS starts_on_use INTEGER DEFAULT 0;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS first_used_at BIGINT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS discount REAL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS purpose_kind TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS extend_voucher_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS referral_code TEXT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS notify_phone TEXT;
ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS reseller_trial_days INTEGER DEFAULT 7;
ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS totp_enabled INTEGER DEFAULT 0;
ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS totp_recovery TEXT;
ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS payout_bank_code TEXT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS payout_account_number TEXT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS payout_account_name TEXT;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS trial_enabled INTEGER DEFAULT 1;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS trial_minutes INTEGER DEFAULT 5;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS loyalty_every INTEGER DEFAULT 10;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS referral_reward_minutes INTEGER DEFAULT 60;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS happy_hour_start INTEGER;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS happy_hour_end INTEGER;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS happy_hour_pct REAL DEFAULT 0;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS daily_summary INTEGER DEFAULT 1;
ALTER TABLE resellers ADD COLUMN IF NOT EXISTS last_summary_day TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS alerted_offline_at BIGINT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS platform TEXT DEFAULT 'mikrotik';
CREATE TABLE IF NOT EXISTS controllers (
  id TEXT PRIMARY KEY, reseller_id TEXT NOT NULL, router_id TEXT NOT NULL, brand TEXT NOT NULL,
  base_url TEXT NOT NULL, site TEXT, username TEXT, secret TEXT, omadac_id TEXT,
  time_unit TEXT DEFAULT 'us', aps TEXT DEFAULT '', last_error TEXT, last_ping_at BIGINT, created_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_controllers_reseller ON controllers(reseller_id);
CREATE TABLE IF NOT EXISTS controller_sessions (
  id TEXT PRIMARY KEY, controller_id TEXT NOT NULL, reseller_id TEXT NOT NULL, username TEXT NOT NULL,
  mac TEXT NOT NULL, ctx TEXT, expires_at BIGINT, created_at BIGINT, UNIQUE (controller_id, username, mac)
);
CREATE INDEX IF NOT EXISTS idx_ctl_sessions_user ON controller_sessions(reseller_id, username);
ALTER TABLE pending_activations ADD COLUMN IF NOT EXISTS client_ip TEXT;

CREATE TABLE IF NOT EXISTS router_metrics (
  router_id TEXT PRIMARY KEY,
  reseller_id TEXT NOT NULL,
  cpu_load INTEGER,
  ram_used BIGINT,
  ram_total BIGINT,
  uptime_seconds BIGINT,
  active_user_count INTEGER DEFAULT 0,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS active_sessions (
  id TEXT PRIMARY KEY,
  router_id TEXT NOT NULL,
  reseller_id TEXT NOT NULL,
  mac TEXT NOT NULL,
  ip TEXT,
  username TEXT,
  bytes_in BIGINT DEFAULT 0,
  bytes_out BIGINT DEFAULT 0,
  started_at BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS idx_active_sessions_router ON active_sessions(router_id, last_seen);
CREATE INDEX IF NOT EXISTS idx_active_sessions_reseller ON active_sessions(reseller_id, last_seen);

CREATE TABLE IF NOT EXISTS geo_cache (
  ip TEXT PRIMARY KEY,
  country TEXT,
  region TEXT,
  city TEXT,
  isp TEXT,
  ok BOOLEAN DEFAULT TRUE,
  cached_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_geo_cache_time ON geo_cache(cached_at);

CREATE TABLE IF NOT EXISTS api_stats (
  id TEXT PRIMARY KEY,
  window_start BIGINT NOT NULL,
  total_calls INTEGER DEFAULT 0,
  error_calls INTEGER DEFAULT 0,
  total_ms BIGINT DEFAULT 0,
  max_ms INTEGER DEFAULT 0
);
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS fulfillment_status TEXT DEFAULT 'pending';

    ALTER TABLE payments ALTER COLUMN user_id DROP NOT NULL;
  `);
  console.log("✔ Auth upgrade migration complete");
}

// ============================================================
// Standalone migration: installer session tracking columns.
// Extends the existing `installations` table so the native Tauri installer
// can record its own view of a router-provisioning session (parallel to
// the router's own self-registration via POST /api/agent/register). See
// src/routes/installer.js. Every ALTER uses IF NOT EXISTS so this is a
// no-op on databases that already have the columns — safe on every boot.
// ============================================================
export async function runInstallerMigration() {
  await db.exec(`
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS installer_id TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS agent_version TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS router_model TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS router_firmware TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS router_mac TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS ssid TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS pairing_code TEXT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS verify_ssid_broadcast BOOLEAN;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS verify_captive_redirect BOOLEAN;
    ALTER TABLE active_sessions ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'active';
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS verify_wan_internet BOOLEAN;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS completed_at BIGINT;
    ALTER TABLE installations ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'manual';
    CREATE INDEX IF NOT EXISTS idx_installations_installer_id ON installations(installer_id);
    CREATE INDEX IF NOT EXISTS idx_installations_pairing_code ON installations(pairing_code);
  `);
  console.log("Installer migration complete");
}

// ============================================================
// Standalone migration: installer plan-config columns.
// Adds pool_start, pool_end, bandwidth_mbps_per_user to
// platform_plans so each plan drives the DHCP pool range and
// per-user bandwidth cap in the installer's router config.
// Backfills the 3 known plans when their columns still hold
// the migration default, so a Super Admin edit is preserved.
// Runs AFTER seed() so freshly-seeded plans get backfilled.
// Safe to re-run on every boot (idempotent).
// ============================================================
export async function runInstallerPlanMigration() {
  await db.exec(
    "ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS pool_start TEXT DEFAULT '192.168.88.10'"
  );
  await db.exec(
    "ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS pool_end TEXT DEFAULT '192.168.88.254'"
  );
  await db.exec(
    "ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS bandwidth_mbps_per_user INTEGER DEFAULT 5"
  );
  // Backfill only if pool_end still equals the migration default.
  // If Super Admin has customized a plan, this WHERE does not match
  // and the row is left alone.
  await db.prepare(
    "UPDATE platform_plans SET pool_end = ?, bandwidth_mbps_per_user = ? WHERE id = ? AND pool_end = ?"
  ).run("192.168.88.30", 2, "basic", "192.168.88.254");
  await db.prepare(
    "UPDATE platform_plans SET pool_end = ?, bandwidth_mbps_per_user = ? WHERE id = ? AND pool_end = ?"
  ).run("192.168.88.110", 5, "professional", "192.168.88.254");
  await db.prepare(
    "UPDATE platform_plans SET bandwidth_mbps_per_user = ? WHERE id = ? AND bandwidth_mbps_per_user = ?"
  ).run(10, "enterprise", 5);
  await db.exec(
    "ALTER TABLE platform_plans ADD COLUMN IF NOT EXISTS bandwidth_percent INTEGER DEFAULT 5"
  );
  // Backfill the 3 known plans once, so percentages match the pre-existing
  // Mbps values on a platform-wide 100 Mbps uplink: 2% = 2 Mbps, 5% = 5 Mbps,
  // 10% = 10 Mbps. Fires only if column still holds the migration default (5).
  await db.prepare(
    "UPDATE platform_plans SET bandwidth_percent = ? WHERE id = ? AND bandwidth_percent = ?"
  ).run(2, "basic", 5);
  await db.prepare(
    "UPDATE platform_plans SET bandwidth_percent = ? WHERE id = ? AND bandwidth_percent = ?"
  ).run(10, "enterprise", 5);
  console.log("Installer plan-config migration complete");
}

// ============================================================
// Standalone migration: multi-currency plan prices.
// ============================================================
export async function runPlanPricesMigration() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS plan_prices (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      price REAL NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      gateway_support TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      UNIQUE (plan_id, currency),
      FOREIGN KEY (plan_id) REFERENCES platform_plans(id)
    );
    CREATE INDEX IF NOT EXISTS idx_plan_prices_plan ON plan_prices(plan_id);
    CREATE INDEX IF NOT EXISTS idx_plan_prices_lookup ON plan_prices(plan_id, currency, enabled);
  `);

  const settings = await db.prepare(
    "SELECT platform_currency FROM integration_settings WHERE id = 'singleton'"
  ).get();
  const defaultCurrency = settings?.platform_currency || "USD";

  const plans = await db.prepare("SELECT id, price FROM platform_plans").all();
  const now = Date.now();
  let inserted = 0;
  for (const plan of plans) {
    const existing = await db.prepare(
      "SELECT id FROM plan_prices WHERE plan_id = ? AND currency = ?"
    ).get(plan.id, defaultCurrency);
    if (existing) continue;
    await db.prepare(
      "INSERT INTO plan_prices (id, plan_id, currency, price, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(id("pp"), plan.id, defaultCurrency, Number(plan.price), 1, now, now);
    inserted++;
  }
  console.log(`Plan-prices migration complete (default ${defaultCurrency}, ${inserted} new rows)`);
}

// Super-admin login from the environment (never from code):
//   SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD
// Creates the account, or resets its password to match, on every start.
// Once a real super admin is configured, the demo one created by seed()
// (admin@safelinks.io / admin123) is removed so it can't be used to log in.
export async function ensureSuperAdmin() {
  const email = String(process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.SUPER_ADMIN_PASSWORD || "");
  if (!email || !password) return { configured: false };
  if (password.length < 10) {
    console.error("SUPER_ADMIN_PASSWORD must be at least 10 characters; super admin not changed.");
    return { configured: false };
  }
  const existing = await db.prepare("SELECT id FROM super_admins WHERE LOWER(email) = ?").get(email);
  if (existing) {
    await db.prepare("UPDATE super_admins SET email = ?, password_hash = ? WHERE id = ?").run(email, hashPassword(password), existing.id);
  } else {
    await db.prepare("INSERT INTO super_admins (id,email,password_hash,created_at) VALUES (?,?,?,?)")
      .run(id("sa"), email, hashPassword(password), Date.now());
  }
  if (email !== "admin@safelinks.io") {
    await db.prepare("DELETE FROM super_admins WHERE LOWER(email) = 'admin@safelinks.io'").run();
  }
  // Lost the phone with the authenticator app? Set ADMIN_2FA_RESET=true on the
  // server, restart, log in with the password, then remove the variable again.
  if (process.env.ADMIN_2FA_RESET === "true") {
    await db.prepare("UPDATE super_admins SET totp_enabled = 0, totp_secret = NULL, totp_recovery = NULL WHERE LOWER(email) = ?").run(email);
    console.warn("[auth] ADMIN_2FA_RESET=true: two-step login turned off for the super admin. Remove this variable now.");
  }
  return { configured: true, email };
}

// Demo accounts from seed() have passwords published in this repo. In
// production they are locked (random password, suspended) on every start, so
// a database that was once seeded can't be logged into with them.
export const DEMO_RESELLER_EMAILS = ["admin@nairobitech.io", "ops@lagosconnect.ng", "hello@kampalanet.ug"];
export async function lockDemoAccounts() {
  if (process.env.NODE_ENV !== "production" || process.env.SEED_DEMO === "true") return 0;
  let n = 0;
  for (const email of DEMO_RESELLER_EMAILS) {
    const r = await db.prepare("UPDATE resellers SET password_hash = ?, status = 'suspended' WHERE LOWER(email) = ? AND status <> 'suspended'")
      .run(hashPassword(randomBytes(24).toString("hex")), email);
    n += r.changes || 0;
  }
  if (process.env.SUPER_ADMIN_EMAIL) {
    await db.prepare("DELETE FROM super_admins WHERE LOWER(email) = 'admin@safelinks.io'").run();
  }
  return n;
}

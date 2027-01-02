// Super-admin marketing: tracking links (QR / WhatsApp / social), the public
// pitch page's visit + lead endpoints, device-level "same device or shared?"
// analytics, audience (location / device / language / source), funnel to
// signups and paying resellers, lead follow-up, ad-pixel settings.
//
// Device identity: the pitch page keeps a random ID in the visitor's browser
// (no personal data) and sends it on every open. Without it we fall back to
// a rough signature (phone model, screen, timezone, language), which cannot
// tell two identical phones apart. Private windows, cleared data or another
// browser (e.g. WhatsApp's in-app browser vs Chrome) appear as new devices,
// so "Shared" is a strong hint, not proof.
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { db, id } from "../db.js";
import { json } from "../http.js";
import { authenticate } from "../auth.js";
import { rateLimitByIp } from "../rateLimit.js";
import { sendMessage, normalizePhone, providerConfigured, whatsappMarketingConfigured, listWhatsAppTemplates, sendWhatsAppTemplate } from "../notify.js";
import { sendEmail, emailConfigured, contactEmail } from "../email.js";

const require = createRequire(import.meta.url);
let geoip = null;
function geo(ip) {
  try {
    if (!geoip) geoip = require("geoip-lite"); // ~140 MB, loaded on first visit only
    const g = ip ? geoip.lookup(ip) : null;
    return g ? { country: g.country || null, region: g.region || null, city: g.city || null, lat: g.ll?.[0] ?? null, lon: g.ll?.[1] ?? null } : {};
  } catch (_) { return {}; }
}

export async function migrateMarketing() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS mkt_links (
      id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, label TEXT, channel TEXT, campaign TEXT,
      created_at BIGINT, archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mkt_visits (
      id TEXT PRIMARY KEY, slug TEXT, device_key TEXT, device_no INTEGER, open_no INTEGER, new_device INTEGER,
      ip_prefix TEXT, country TEXT, region TEXT, city TEXT, lat REAL, lon REAL, timezone TEXT, lang TEXT,
      ua TEXT, os TEXT, browser TEXT, device_type TEXT, model TEXT, screen TEXT, referrer TEXT, in_app TEXT,
      utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, created_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS idx_mkt_visits_slug ON mkt_visits(slug, created_at);
    CREATE INDEX IF NOT EXISTS idx_mkt_visits_dev ON mkt_visits(slug, device_key);
    CREATE TABLE IF NOT EXISTS mkt_leads (
      id TEXT PRIMARY KEY, slug TEXT, device_key TEXT, name TEXT, email TEXT, phone TEXT, company TEXT,
      message TEXT, country TEXT, city TEXT, status TEXT NOT NULL DEFAULT 'new', created_at BIGINT
    );
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS mkt_slug TEXT;
    ALTER TABLE mkt_visits ADD COLUMN IF NOT EXISTS os_version TEXT;
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS source TEXT;
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS last_campaign TEXT;
    CREATE TABLE IF NOT EXISTS mkt_sends (lead_id TEXT NOT NULL, campaign TEXT NOT NULL, channel TEXT, created_at BIGINT, PRIMARY KEY (lead_id, campaign));
    ALTER TABLE mkt_sends ADD COLUMN IF NOT EXISTS ok INTEGER DEFAULT 1;
    ALTER TABLE mkt_sends ADD COLUMN IF NOT EXISTS error TEXT;
    ALTER TABLE mkt_sends ADD COLUMN IF NOT EXISTS wamid TEXT;
    CREATE INDEX IF NOT EXISTS idx_mkt_sends_wamid ON mkt_sends(wamid);
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS region TEXT;
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS kind TEXT;
    -- 'yes' (WhatsApp delivered / replied / marked), 'no' (Meta: not on WhatsApp / marked), NULL = not known yet
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS whatsapp TEXT;
    ALTER TABLE mkt_leads ADD COLUMN IF NOT EXISTS whatsapp_at BIGINT;
    ALTER TABLE resellers ADD COLUMN IF NOT EXISTS mkt_device_key TEXT;
    ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS meta_pixel_id TEXT;
    ALTER TABLE integration_settings ADD COLUMN IF NOT EXISTS ga_measurement_id TEXT;
  `);
  // One lead per phone number and per email (names may repeat).
  for (const sql of [
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_leads_phone ON mkt_leads(phone) WHERE phone IS NOT NULL AND phone <> ''",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_leads_email ON mkt_leads(LOWER(email)) WHERE email IS NOT NULL AND email <> ''",
  ]) { try { await db.exec(sql); } catch (e) { console.error("[marketing] duplicate leads exist, unique index skipped:", e.message); } }
  // Country from the phone's country code, for leads uploaded without one.
  for (const [code, cc] of PHONE_CC) await db.prepare("UPDATE mkt_leads SET country = ? WHERE (country IS NULL OR country = '') AND phone LIKE ?").run(cc, code + "%");
}

// Calling codes of the countries SafeLinks sells in -> ISO country code.
const PHONE_CC = [["234", "NG"], ["233", "GH"], ["254", "KE"], ["256", "UG"], ["255", "TZ"], ["250", "RW"], ["27", "ZA"], ["260", "ZM"], ["20", "EG"], ["212", "MA"], ["221", "SN"], ["225", "CI"], ["237", "CM"], ["229", "BJ"], ["228", "TG"], ["226", "BF"], ["223", "ML"], ["227", "NE"], ["44", "GB"], ["1", "US"]];
const COUNTRY_NAMES = { nigeria: "NG", ghana: "GH", kenya: "KE", uganda: "UG", tanzania: "TZ", rwanda: "RW", "south africa": "ZA", zambia: "ZM", egypt: "EG", morocco: "MA", senegal: "SN", "cote d'ivoire": "CI", "côte d'ivoire": "CI", "ivory coast": "CI", cameroon: "CM", benin: "BJ", togo: "TG", "united kingdom": "GB", uk: "GB", "united states": "US", usa: "US" };
function countryCode(v, phone) {
  const t = String(v || "").trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  if (COUNTRY_NAMES[t.toLowerCase()]) return COUNTRY_NAMES[t.toLowerCase()];
  const d = String(phone || "").replace(/\D/g, "");
  return (PHONE_CC.find(([c]) => d.startsWith(c)) || [])[1] || null;
}

// ---- helpers -----------------------------------------------------------
const clean = (v, n = 120) => (v == null ? null : String(v).replace(/[\x00-\x1f]/g, "").slice(0, n) || null);
const NO_LABEL = "(no label)";

function unsubToken(leadId) {
  return crypto.createHmac("sha256", String(process.env.JWT_SECRET || "safelinks-unsubscribe")).update("unsub:" + leadId).digest("hex").slice(0, 20);
}
function clientIp(req) {
  // Caddy (front) replaces any client-sent X-Forwarded-For, nginx appends;
  // so the left-most entry is the real visitor.
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || req.socket?.remoteAddress?.replace(/^::ffff:/, "") || "";
}
const ipPrefix = (ip) => (ip.includes(":") ? ip.split(":").slice(0, 3).join(":") + "::" : ip.split(".").slice(0, 3).join(".") + ".0");

export function parseUA(ua = "") {
  const u = String(ua);
  let os = "Other", model = null, type = "desktop", browser = "Other", inApp = null;
  if (/iPhone/.test(u)) { os = "iOS"; model = "iPhone"; type = "phone"; }
  else if (/iPad/.test(u)) { os = "iPadOS"; model = "iPad"; type = "tablet"; }
  else if (/Android/.test(u)) {
    os = "Android"; type = /Mobile/.test(u) ? "phone" : "tablet";
    const m = u.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i);
    model = m ? m[1].trim() : "Android";
  } else if (/Windows/.test(u)) os = "Windows";
  else if (/Mac OS X/.test(u)) os = "macOS";
  else if (/Linux/.test(u)) os = "Linux";
  if (/FBAN|FBAV|FB_IAB/.test(u)) inApp = "Facebook";
  else if (/Instagram/.test(u)) inApp = "Instagram";
  else if (/WhatsApp/i.test(u)) inApp = "WhatsApp";
  else if (/musical_ly|TikTok|BytedanceWebview/i.test(u)) inApp = "TikTok";
  else if (/Twitter/i.test(u)) inApp = "X";
  else if (/LinkedInApp/i.test(u)) inApp = "LinkedIn";
  else if (/Telegram/i.test(u)) inApp = "Telegram";
  if (/Edg\//.test(u)) browser = "Edge";
  else if (/OPR\/|Opera/.test(u)) browser = "Opera";
  else if (/SamsungBrowser/.test(u)) browser = "Samsung Internet";
  else if (/UCBrowser/.test(u)) browser = "UC Browser";
  else if (/Firefox|FxiOS/.test(u)) browser = "Firefox";
  else if (/CriOS|Chrome/.test(u)) browser = "Chrome";
  else if (/Safari/.test(u)) browser = "Safari";
  if (inApp) browser = `${inApp} in-app`;
  let osVersion = null, vm;
  if ((vm = u.match(/Android ([\d.]+)/))) osVersion = vm[1];
  else if ((vm = u.match(/OS (\d+)_(\d+)(?:_\d+)? like Mac OS X/))) osVersion = `${vm[1]}.${vm[2]}`;
  else if (/Windows NT 10/.test(u)) osVersion = "10/11";
  else if ((vm = u.match(/Windows NT ([\d.]+)/))) osVersion = { "6.3": "8.1", "6.2": "8", "6.1": "7" }[vm[1]] || vm[1];
  // Chrome on Android now hides the phone model ("K"): treat as unknown.
  if (model && /^(K|Android)$/.test(model)) model = null;
  return { os, osVersion, model, type, browser, inApp };
}

// Device key: the browser's random ID, or a hashed signature fallback.
function deviceKey(b, ua) {
  const idv = String(b?.deviceId || "").trim();
  if (/^[A-Za-z0-9_-]{12,64}$/.test(idv)) return "id:" + idv;
  const p = parseUA(ua);
  const sig = [p.model || p.os, b?.screen || "", b?.tz || "", b?.lang || ""].join("|");
  return "sig:" + crypto.createHash("sha256").update(sig).digest("hex").slice(0, 16);
}

function verdict(devices, opens) {
  if (!opens) return "No opens yet";
  if (devices <= 1) return `1 device, opened ${opens}×`;
  return `Shared · ${devices} devices`;
}

function superAdmin(req, res) {
  const a = authenticate(req, "super_admin");
  if (!a.ok) { json(res, a.status, { error: a.error }); return false; }
  return true;
}

// One open at a time per link, so two quick requests can't both claim
// "new device" or the same device number.
const locks = new Map();
async function withLock(k, fn) {
  const prev = locks.get(k) || Promise.resolve();
  let release; const mine = new Promise((r) => (release = r));
  const chain = prev.then(() => mine); locks.set(k, chain);
  await prev;
  try { return await fn(); } finally { release(); if (locks.get(k) === chain) locks.delete(k); }
}
const DEDUPE_MS = 5000; // a reload/double-fire within 5s is the same open

// ---- routes ------------------------------------------------------------
export function registerMarketingRoutes(router) {
  // Public: one open of the pitch page.
  router.post("/api/mkt/visit", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "mkt-visit", { max: 120, windowMs: 15 * 60000 })) return;
    const b = body || {};
    const slug = clean(b.slug, 64) || "";
    const ua = String(req.headers["user-agent"] || "");
    const key = deviceKey(b, ua);
    const out = await withLock(slug, async () => {
    const last = await db.prepare("SELECT device_no, open_no, new_device, country, city, created_at FROM mkt_visits WHERE slug = ? AND device_key = ? ORDER BY created_at DESC LIMIT 1").get(slug, key);
    if (last && Date.now() - Number(last.created_at) < DEDUPE_MS)
      return { deviceNo: last.device_no, openNo: last.open_no, newDevice: !!last.new_device, country: last.country, city: last.city };
    const prev = await db.prepare("SELECT MAX(device_no) AS dn, COUNT(*) AS n FROM mkt_visits WHERE slug = ? AND device_key = ?").get(slug, key);
    let deviceNo = prev?.dn, newDevice = 0;
    if (!deviceNo) {
      const mx = await db.prepare("SELECT COALESCE(MAX(device_no),0) AS m FROM mkt_visits WHERE slug = ?").get(slug);
      deviceNo = Number(mx.m) + 1; newDevice = 1;
    }
    const openNo = Number(prev?.n || 0) + 1;
    const ip = clientIp(req), g = geo(ip), p = parseUA(ua), u = b.utm || {};
    // Chrome sends the real model and OS version when asked (client hints).
    const h = b.hints || {};
    if (clean(h.model, 60)) p.model = clean(h.model, 60);
    if (clean(h.platformVersion, 20)) {
      const pv = clean(h.platformVersion, 20), major = Number(pv.split(".")[0]);
      if (p.os === "Windows") p.osVersion = major >= 13 ? "11" : "10";
      else if (p.os === "Android") p.osVersion = pv.replace(/(\.0)+$/, "");
      else if (p.os === "macOS") p.osVersion = pv.split(".").slice(0, 2).join(".");
    }
    await db.prepare(`INSERT INTO mkt_visits (id,slug,device_key,device_no,open_no,new_device,ip_prefix,country,region,city,lat,lon,timezone,lang,ua,os,browser,device_type,model,screen,referrer,in_app,utm_source,utm_medium,utm_campaign,created_at,os_version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id("mv"), slug, key, deviceNo, openNo, newDevice, ip ? ipPrefix(ip) : null, g.country || null, g.region || null, g.city || null,
      g.lat ?? null, g.lon ?? null, clean(b.tz, 64), clean(b.lang, 16), clean(ua, 400), p.os, p.browser, p.type, clean(p.model, 60),
      clean(b.screen, 20), clean(b.referrer, 300), p.inApp, clean(u.source, 60), clean(u.medium, 60), clean(u.campaign, 80), Date.now(), p.osVersion || null);
    return { deviceNo, openNo, newDevice: !!newDevice, country: g.country || null, city: g.city || null };
    });
    const s = await db.prepare("SELECT meta_pixel_id, ga_measurement_id, reseller_trial_days FROM integration_settings WHERE id = 'singleton'").get();
    const link = slug ? await db.prepare("SELECT label, channel FROM mkt_links WHERE slug = ?").get(slug) : null;
    json(res, 200, { ...out, deviceKey: key, trialDays: Number(s?.reseller_trial_days) || 0,
      metaPixelId: s?.meta_pixel_id || null, gaId: s?.ga_measurement_id || null, link });
  });

  // Public: demo request / interest form on the pitch page.
  router.post("/api/mkt/lead", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "mkt-lead", { max: 10, windowMs: 60 * 60000 })) return;
    const b = body || {};
    const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 30);
    if (!name || (!email && !phone)) return json(res, 400, { error: "Your name and a phone number or email, please" });
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return json(res, 400, { error: "That email doesn't look right" });
    const g = geo(clientIp(req));
    const nPhone = phone ? normalizePhone(phone) : null, nEmail = email ? email.toLowerCase() : null;
    // Same phone or email as an existing lead: update that lead, don't add a second one.
    const conds = [nPhone && "phone = ?", nEmail && "LOWER(email) = ?"].filter(Boolean);
    const prev = conds.length ? await db.prepare(`SELECT id FROM mkt_leads WHERE ${conds.join(" OR ")} LIMIT 1`).get(...[nPhone, nEmail].filter(Boolean)) : null;
    if (prev) {
      await db.prepare("UPDATE mkt_leads SET name = COALESCE(NULLIF(?, ''), name), company = COALESCE(NULLIF(?, ''), company), message = COALESCE(NULLIF(?, ''), message), email = COALESCE(email, ?::text), phone = COALESCE(phone, ?::text), status = CASE WHEN status IN ('lost','unsubscribed') THEN status ELSE 'new' END WHERE id = ?")
        .run(name, clean(b.company, 120) || "", clean(b.message, 1000) || "", nEmail, nPhone, prev.id);
    } else {
      await db.prepare("INSERT INTO mkt_leads (id,slug,device_key,name,email,phone,company,message,country,city,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id("ml"), clean(b.slug, 64) || "", deviceKey(b, req.headers["user-agent"]), name, nEmail, nPhone, clean(b.company, 120), clean(b.message, 1000), g.country || null, g.city || null, "new", Date.now());
    }
    await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
      .run(id("n"), "super_admin", "lead", "New marketing lead", `${name}${g.city ? " · " + g.city : ""}${g.country ? ", " + g.country : ""} wants a demo.`, Date.now(), 0, "marketing");
    json(res, 201, { ok: true });
    // A copy to the SafeLinks inbox (in the background; the notification above is the record).
    sendEmail({ to: contactEmail(), noFallback: true, subject: `New demo request: ${name}`,
      text: [`Name: ${name}`, email && `Email: ${email}`, phone && `Phone: ${phone}`, b.company && `Business: ${clean(b.company, 120)}`,
        (g.city || g.country) && `Location: ${[g.city, g.country].filter(Boolean).join(", ")}`, b.message && `\n${clean(b.message, 1000)}`,
        `\nSee all leads: Super Admin > Marketing > Leads`].filter(Boolean).join("\n") }).catch(() => {});
  });

  // ---- super admin -----------------------------------------------------
  router.get("/api/admin/marketing/links", async (req, res) => {
    if (!superAdmin(req, res)) return;
    json(res, 200, { links: await db.prepare("SELECT * FROM mkt_links WHERE archived = 0 ORDER BY created_at DESC").all() });
  });

  router.post("/api/admin/marketing/links", async (req, res, { body }) => {
    if (!superAdmin(req, res)) return;
    const label = clean(body?.label, 80);
    if (!label) return json(res, 400, { error: "Give the link a name, e.g. 'Lagos flyers' or 'WhatsApp status'" });
    const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "link";
    let slug = base === "home" ? "home-link" : base; // "home" is the homepage
    for (let i = 0; i < 5 && (await db.prepare("SELECT 1 FROM mkt_links WHERE slug = ?").get(slug)); i++) slug = `${base}-${crypto.randomBytes(2).toString("hex")}`;
    await db.prepare("INSERT INTO mkt_links (id,slug,label,channel,campaign,created_at) VALUES (?,?,?,?,?,?)")
      .run(id("mk"), slug, label, clean(body?.channel, 30) || "other", clean(body?.campaign, 80), Date.now());
    json(res, 201, { slug });
  });

  router.delete("/api/admin/marketing/links/:slug", async (req, res, { params }) => {
    if (!superAdmin(req, res)) return;
    await db.prepare("UPDATE mkt_links SET archived = 1 WHERE slug = ?").run(params.slug);
    json(res, 200, { ok: true });
  });

  // Everything the dashboard shows, for the last N days.
  router.get("/api/admin/marketing/overview", async (req, res, { query }) => {
    if (!superAdmin(req, res)) return;
    const days = Math.min(365, Math.max(1, Number(query.days || 30)));
    const since = Date.now() - days * 86400e3;
    const visits = await db.prepare("SELECT * FROM mkt_visits WHERE created_at >= ? ORDER BY created_at ASC").all(since);
    const leads = await db.prepare("SELECT slug, device_key FROM mkt_leads WHERE created_at >= ?").all(since);
    const signups = await db.prepare("SELECT mkt_slug, status FROM resellers WHERE mkt_slug IS NOT NULL AND created_at >= ?").all(since);
    const links = await db.prepare("SELECT * FROM mkt_links WHERE archived = 0").all();
    const labelOf = (slug) => links.find((l) => l.slug === slug)?.label || (slug === "home" ? "Homepage (safelinks.com.ng)" : slug ? slug : NO_LABEL);

    const per = {};
    const row = (slug) => (per[slug] ||= { slug, label: labelOf(slug), channel: links.find((l) => l.slug === slug)?.channel || null, opens: 0, devices: new Set(), leads: 0, signups: 0, paid: 0, deviceOpens: {} });
    for (const l of links) row(l.slug);
    const count = (arr, f) => { const m = {}; for (const x of arr) { const k = f(x) || "Unknown"; m[k] = (m[k] || 0) + 1; } return Object.entries(m).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n); };
    for (const v of visits) { const r = row(v.slug || ""); r.opens++; r.devices.add(v.device_key); r.deviceOpens[v.device_key] = (r.deviceOpens[v.device_key] || 0) + 1; }
    for (const l of leads) row(l.slug || "").leads++;
    for (const s of signups) { const r = row(s.mkt_slug || ""); r.signups++; if (s.status === "active") r.paid++; }
    const linksOut = Object.values(per).map((r) => {
      const devices = r.devices.size, repeat = r.opens - devices;
      return { slug: r.slug, label: r.label, channel: r.channel, opens: r.opens, devices, repeatOpens: repeat, verdict: verdict(devices, r.opens),
        leads: r.leads, signups: r.signups, paid: r.paid, conversion: devices ? Math.round((r.signups / devices) * 1000) / 10 : 0,
        topDeviceOpens: Math.max(0, ...Object.values(r.deviceOpens)) };
    }).sort((a, b) => b.opens - a.opens);

    const uniqDevices = new Set(visits.map((v) => v.slug + "|" + v.device_key)).size;
    const byHour = Array(24).fill(0);
    const off = Number(process.env.BUSINESS_TZ_OFFSET ?? 1);
    for (const v of visits) byHour[new Date(Number(v.created_at) + off * 3600e3).getUTCHours()]++;
    json(res, 200, {
      days,
      totals: { opens: visits.length, devices: uniqDevices, repeatOpens: visits.length - uniqDevices, leads: leads.length, signups: signups.length, paid: signups.filter((s) => s.status === "active").length },
      links: linksOut,
      countries: count(visits, (v) => v.country), cities: count(visits, (v) => (v.city ? `${v.city}, ${v.country}` : v.country)).slice(0, 15),
      devices: count(visits, (v) => v.model || v.os).slice(0, 15), os: count(visits, (v) => v.os), osVersions: count(visits, (v) => [v.os, v.os_version].filter(Boolean).join(" ")).slice(0, 15), browsers: count(visits, (v) => v.browser),
      deviceTypes: count(visits, (v) => v.device_type), languages: count(visits, (v) => (v.lang || "").split("-")[0]),
      sources: count(visits, (v) => v.in_app || v.utm_source || (v.referrer ? (() => { try { return new URL(v.referrer).hostname; } catch { return "link"; } })() : "Direct / QR")),
      byHour: byHour.map((n, hour) => ({ hour, n })),
      byDay: count(visits, (v) => new Date(Number(v.created_at)).toISOString().slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)),
      mapPoints: visits.filter((v) => v.lat != null).slice(-500).map((v) => ({ lat: v.lat, lon: v.lon, city: v.city, country: v.country })),
    });
  });

  router.get("/api/admin/marketing/opens", async (req, res, { query }) => {
    if (!superAdmin(req, res)) return;
    const rows = query.slug != null && query.slug !== ""
      ? await db.prepare("SELECT * FROM mkt_visits WHERE slug = ? ORDER BY created_at DESC LIMIT 300").all(query.slug === NO_LABEL ? "" : query.slug)
      : await db.prepare("SELECT * FROM mkt_visits ORDER BY created_at DESC LIMIT 300").all();
    const links = await db.prepare("SELECT slug, label FROM mkt_links").all();
    json(res, 200, { opens: rows.map((v) => ({
      at: Number(v.created_at), slug: v.slug, label: links.find((l) => l.slug === v.slug)?.label || (v.slug || NO_LABEL),
      deviceNo: v.device_no, openNo: v.open_no, newDevice: !!v.new_device,
      tag: v.new_device ? "New device" : `Same device · open #${v.open_no}`,
      country: v.country, city: v.city, region: v.region, timezone: v.timezone, lang: v.lang,
      device: v.model || v.os, model: v.model, os: v.os, osVersion: v.os_version, lat: v.lat, lon: v.lon, browser: v.browser, type: v.device_type, screen: v.screen, source: v.in_app || v.utm_source || null,
    })) });
  });

  router.get("/api/admin/marketing/leads", async (req, res) => {
    if (!superAdmin(req, res)) return;
    const leads = await db.prepare(`SELECT l.*, (SELECT COUNT(*) FROM mkt_visits v WHERE v.device_key = l.device_key AND v.slug = l.slug) AS device_opens,
        (SELECT label FROM mkt_links k WHERE k.slug = l.slug) AS label
      FROM mkt_leads l ORDER BY created_at DESC LIMIT 1000`).all();
    json(res, 200, { leads });
  });

  router.put("/api/admin/marketing/leads/:id", async (req, res, { params, body }) => {
    if (!superAdmin(req, res)) return;
    const st = ["new", "contacted", "replied", "demo booked", "converted", "lost", "unsubscribed"].includes(body?.status) ? body.status : null;
    if (!st) return json(res, 400, { error: "Unknown status" });
    await db.prepare("UPDATE mkt_leads SET status = ? WHERE id = ?").run(st, params.id);
    json(res, 200, { ok: true });
  });

  // Upload a list of contacts (from a CSV/Excel export or pasted text).
  // Duplicates of an existing lead (same email or phone) are skipped.
  router.post("/api/admin/marketing/leads/import", async (req, res, { body }) => {
    if (!superAdmin(req, res)) return;
    if (body?.consent !== true) return json(res, 400, { error: "Confirm these people agreed to hear from SafeLinks" });
    const source = clean(body?.source, 60) || "Uploaded list";
    const rows = Array.isArray(body?.rows) ? body.rows.slice(0, 20000) : [];
    if (!rows.length) return json(res, 400, { error: "No contacts found in the file" });
    const existing = await db.prepare("SELECT id, LOWER(email) AS e, phone FROM mkt_leads").all();
    const byE = new Map(existing.filter((r) => r.e).map((r) => [r.e, r.id]));
    const byP = new Map(existing.filter((r) => r.phone).map((r) => [normalizePhone(r.phone), r.id]));
    const seenE = new Set(byE.keys()), seenP = new Set(byP.keys());
    let duplicates = 0, invalid = 0;
    const now = Date.now(), fresh = [], fill = [];
    for (const r of rows) {
      const emailRaw = clean(r?.email, 120)?.toLowerCase() || null;
      const email = emailRaw && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(emailRaw) ? emailRaw : null;
      const phone = clean(r?.phone, 30) ? normalizePhone(r.phone) : null;
      if (!email && !phone) { invalid++; continue; }
      // Same phone or email = same lead, even under a different name.
      if ((email && seenE.has(email)) || (phone && seenP.has(phone))) {
        duplicates++;
        // Already a lead: fill in what it's missing (name, place, type), never add a copy.
        const lid = (phone && byP.get(phone)) || (email && byE.get(email));
        const freeEmail = email && !seenE.has(email) ? email : null; // an email another lead uses stays there
        if (freeEmail) seenE.add(freeEmail);
        if (lid) fill.push([lid, clean(r?.name, 80), clean(r?.company, 80), clean(r?.region, 60), clean(r?.city, 60), countryCode(r?.country, phone), clean(r?.kind, 60), freeEmail]);
        continue;
      }
      if (email) seenE.add(email); if (phone) seenP.add(phone);
      fresh.push([id("ml"), null, clean(r?.name, 80), email, phone, clean(r?.company, 80), source, "new", now,
        clean(r?.region, 60), clean(r?.city, 60), countryCode(r?.country, phone), clean(r?.kind, 60)]);
    }
    // Many rows per statement: one trip to the database per 200 leads.
    for (let i = 0; i < fresh.length; i += 200) {
      const chunk = fresh.slice(i, i + 200);
      await db.prepare(`INSERT INTO mkt_leads (id,slug,name,email,phone,company,source,status,created_at,region,city,country,kind) VALUES ${chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")} ON CONFLICT DO NOTHING`)
        .run(...chunk.flat());
    }
    // Several file rows for one lead (branches sharing a number): first non-empty value wins.
    const merged = new Map();
    for (const f of fill) { const m = merged.get(f[0]); merged.set(f[0], m ? m.map((v, i) => v || f[i] || null) : f); }
    const fills = [...merged.values()];
    let updated = 0;
    for (let i = 0; i < fills.length; i += 200) {
      const chunk = fills.slice(i, i + 200);
      const r = await db.prepare(`UPDATE mkt_leads l SET
          name = CASE WHEN COALESCE(l.name,'') = '' OR l.name ~ '^[^0-9]{0,25}:[\\s/+0-9]*$' THEN COALESCE(v.n, l.name) ELSE l.name END,
          company = COALESCE(NULLIF(l.company,''), v.co), region = COALESCE(NULLIF(l.region,''), v.r), city = COALESCE(NULLIF(l.city,''), v.ci),
          country = COALESCE(NULLIF(l.country,''), v.c), kind = COALESCE(NULLIF(l.kind,''), v.k), email = COALESCE(l.email, v.e)
        FROM (VALUES ${chunk.map(() => "(?,?::text,?::text,?::text,?::text,?::text,?::text,?::text)").join(",")}) AS v(id,n,co,r,ci,c,k,e)
        WHERE l.id = v.id AND (COALESCE(l.name,'') = '' OR l.name ~ '^[^0-9]{0,25}:[\\s/+0-9]*$' OR (COALESCE(l.region,'') = '' AND v.r IS NOT NULL)
          OR (COALESCE(l.country,'') = '' AND v.c IS NOT NULL) OR (COALESCE(l.kind,'') = '' AND v.k IS NOT NULL) OR (l.email IS NULL AND v.e IS NOT NULL))`).run(...chunk.flat());
      updated += Number(r?.changes ?? r?.rowCount ?? 0);
    }
    json(res, 200, { added: fresh.length, updated, duplicates, invalid });
  });

  // Totals: how many leads, how reachable, and where they are.
  router.get("/api/admin/marketing/leads/summary", async (req, res) => {
    if (!superAdmin(req, res)) return;
    const [t, byCountry, byRegion, bySource, byStatus] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE phone IS NOT NULL AND phone <> '') AS phones,
        COUNT(*) FILTER (WHERE email IS NOT NULL AND email <> '') AS emails,
        COUNT(*) FILTER (WHERE whatsapp = 'yes') AS wa_yes, COUNT(*) FILTER (WHERE whatsapp = 'no') AS wa_no,
        COUNT(*) FILTER (WHERE whatsapp IS NULL AND phone IS NOT NULL AND phone <> '') AS wa_unknown,
        COUNT(*) FILTER (WHERE COALESCE(region,'') <> '' OR COALESCE(city,'') <> '') AS located,
        COUNT(*) FILTER (WHERE status = 'unsubscribed') AS unsubscribed FROM mkt_leads`).get(),
      db.prepare("SELECT COALESCE(NULLIF(country,''),'none') AS k, COUNT(*) AS n FROM mkt_leads GROUP BY 1 ORDER BY 2 DESC").all(),
      db.prepare("SELECT COALESCE(NULLIF(region,''), NULLIF(city,''), 'Not known') AS k, COUNT(*) AS n FROM mkt_leads GROUP BY 1 ORDER BY 2 DESC LIMIT 60").all(),
      db.prepare("SELECT COALESCE(NULLIF(source,''), NULLIF(slug,''), 'Demo form') AS k, COUNT(*) AS n FROM mkt_leads GROUP BY 1 ORDER BY 2 DESC").all(),
      db.prepare("SELECT status AS k, COUNT(*) AS n FROM mkt_leads GROUP BY 1 ORDER BY 2 DESC").all(),
    ]);
    const num = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]));
    const rows = (a) => a.map((r) => ({ ...r, n: Number(r.n) }));
    json(res, 200, { totals: num(t), byCountry: rows(byCountry), byRegion: rows(byRegion), bySource: rows(bySource), byStatus: rows(byStatus) });
  });

  // Mark a lead as on / not on WhatsApp after checking by hand.
  router.put("/api/admin/marketing/leads/:id/whatsapp", async (req, res, { params, body }) => {
    if (!superAdmin(req, res)) return;
    const v = body?.whatsapp === "yes" ? "yes" : body?.whatsapp === "no" ? "no" : null;
    await db.prepare("UPDATE mkt_leads SET whatsapp = ?, whatsapp_at = ? WHERE id = ?").run(v, v ? Date.now() : null, params.id);
    json(res, 200, { ok: true });
  });

  // Which channels can reach leads right now, and what's missing.
  router.get("/api/admin/marketing/channels", async (req, res) => {
    if (!superAdmin(req, res)) return;
    const counts = await db.prepare(`SELECT COUNT(*) FILTER (WHERE email IS NOT NULL AND status <> 'unsubscribed') AS emails,
      COUNT(*) FILTER (WHERE phone IS NOT NULL AND status <> 'unsubscribed') AS phones FROM mkt_leads`).get();
    json(res, 200, {
      email: { ready: emailConfigured(), leads: Number(counts.emails) },
      sms: { ready: providerConfigured(), leads: Number(counts.phones), missing: providerConfigured() ? null : "TERMII_API_KEY" },
      whatsapp: { ready: whatsappMarketingConfigured(), leads: Number(counts.phones),
        missing: whatsappMarketingConfigured() ? null : ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_WABA_ID"].filter((k) => !process.env[k]).join(", ") },
    });
  });

  router.get("/api/admin/marketing/whatsapp-templates", async (req, res) => {
    if (!superAdmin(req, res)) return;
    if (!whatsappMarketingConfigured()) return json(res, 200, { templates: [] });
    try { json(res, 200, { templates: await listWhatsAppTemplates() }); }
    catch (e) { json(res, 502, { error: `Meta: ${e.message}` }); }
  });

  // Message leads by email, SMS or WhatsApp. Up to 200 per press (hosting
  // mail limits; Meta's daily limit for new accounts is 250 people), press
  // again to continue. A lead never gets the same message twice on the same
  // channel, and unsubscribed leads get nothing.
  router.post("/api/admin/marketing/leads/send", async (req, res, { body }) => {
    if (!superAdmin(req, res)) return;
    const channel = ["email", "sms", "whatsapp"].includes(body?.channel) ? body.channel : null;
    if (!channel) return json(res, 400, { error: "Choose email, SMS or WhatsApp" });
    const st = body?.status && body.status !== "all" ? body.status : null;
    const msg = String(body?.message || "").trim().slice(0, channel === "email" ? 4000 : 900);
    const subject = clean(body?.subject, 120);
    const template = clean(body?.template, 120), language = clean(body?.language, 12) || "en";
    const extra = Array.isArray(body?.params) ? body.params.map((x) => clean(x, 200) || "") : [];
    if (channel === "email" && (!subject || msg.length < 3)) return json(res, 400, { error: "Write a subject and a message" });
    if (channel === "sms" && msg.length < 3) return json(res, 400, { error: "Write a message" });
    if (channel === "whatsapp" && !template) return json(res, 400, { error: "Choose an approved WhatsApp template" });
    if (channel === "email" && !emailConfigured()) return json(res, 400, { error: "Email isn't set up on the hosting" });
    if (channel === "sms" && !providerConfigured()) return json(res, 400, { error: "SMS needs TERMII_API_KEY in the hosting settings" });
    if (channel === "whatsapp" && !whatsappMarketingConfigured()) return json(res, 400, { error: "WhatsApp needs WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_WABA_ID" });

    const campaign = channel + ":" + crypto.createHash("sha1").update([subject, msg, template, language, ...extra].join("\n")).digest("hex").slice(0, 16);
    const contact = channel === "email" ? "email" : "phone";
    const where = `l.${contact} IS NOT NULL AND l.status <> 'unsubscribed'${channel === "whatsapp" ? " AND COALESCE(l.whatsapp,'') <> 'no'" : ""} AND NOT EXISTS (SELECT 1 FROM mkt_sends x WHERE x.lead_id = l.id AND x.campaign = ?)${st ? " AND l.status = ?" : ""}`;
    const args = st ? [campaign, st] : [campaign];
    const rows = await db.prepare(`SELECT l.id, l.name, l.email, l.phone FROM mkt_leads l WHERE ${where} ORDER BY l.created_at LIMIT 200`).all(...args);
    const app = (process.env.APP_URL || "https://safelinks.com.ng").replace(/\/$/, "");
    const first = (n) => String(n || "").trim().split(/\s+/)[0] || "there";
    let sent = 0, failed = 0, lastError = null;
    for (const l of rows) {
      let ok = false, err = null, wamid = null;
      if (channel === "email") {
        const text = msg.replace(/\{name\}/g, first(l.name))
          + `\n\n--\nSafeLinks · ${app}\nDon't want these emails? Unsubscribe: ${app}/api/mkt/unsubscribe?l=${l.id}&t=${unsubToken(l.id)}`;
        ok = (await sendEmail({ to: l.email, subject, text, noFallback: true })).sent;
        if (!ok) err = "mail server refused";
      } else if (channel === "sms") {
        const o = await sendMessage({ to: l.phone, kind: "marketing", body: msg.replace(/\{name\}/g, first(l.name)) + " Reply STOP to opt out" });
        ok = o.status === "sent"; err = o.error;
      } else {
        const o = await sendWhatsAppTemplate({ to: l.phone, template, language, params: [first(l.name), ...extra] .slice(0, Math.max(0, Number(body?.vars) || 0)) });
        ok = o.sent; err = o.error; wamid = o.wamid || null;
      }
      // Failures are recorded too, so a bad number isn't retried on every press.
      await db.prepare("INSERT INTO mkt_sends (lead_id, campaign, channel, created_at, ok, error, wamid) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
        .run(l.id, campaign, channel, Date.now(), ok ? 1 : 0, ok ? null : String(err || "failed").slice(0, 200), wamid);
      if (ok) { sent++; await db.prepare("UPDATE mkt_leads SET status = 'contacted' WHERE id = ? AND status = 'new'").run(l.id); }
      else { failed++; lastError = err; }
      // A provider-wide problem (bad key, no template): stop instead of burning through the list.
      if (!ok && failed >= 5 && sent === 0) {
        await db.prepare("DELETE FROM mkt_sends WHERE campaign = ? AND ok = 0").run(campaign); // retry them once it's fixed
        break;
      }
    }
    const left = await db.prepare(`SELECT COUNT(*) AS n FROM mkt_leads l WHERE ${where}`).get(...args);
    json(res, 200, { sent, failed, remaining: Number(left.n), lastError });
  });

  // Meta WhatsApp webhook. In Meta: WhatsApp > Configuration > Webhook,
  // callback https://<site>/api/whatsapp/webhook, verify token = WHATSAPP_VERIFY_TOKEN,
  // subscribe to "messages". WHATSAPP_APP_SECRET (App settings > Basic) signs each call.
  router.get("/api/whatsapp/webhook", async (req, res, { query }) => {
    const want = process.env.WHATSAPP_VERIFY_TOKEN;
    if (want && query["hub.mode"] === "subscribe" && query["hub.verify_token"] === want) {
      res.writeHead(200, { "Content-Type": "text/plain" }); return res.end(String(query["hub.challenge"] || ""));
    }
    return json(res, 403, { error: "Verification failed" });
  });

  router.post("/api/whatsapp/webhook", async (req, res, { body, headers, rawBody }) => {
    const secret = process.env.WHATSAPP_APP_SECRET;
    const sig = String(headers["x-hub-signature-256"] || "");
    const good = secret && rawBody && sig.startsWith("sha256=") &&
      sig.length === 71 && crypto.timingSafeEqual(Buffer.from(sig.slice(7)), Buffer.from(crypto.createHmac("sha256", secret).update(rawBody).digest("hex")));
    if (!good) return json(res, 401, { error: "Bad signature" });
    json(res, 200, { ok: true }); // answer Meta at once; work below
    try {
      for (const entry of body?.entry || []) for (const ch of entry.changes || []) {
        const v = ch.value || {};
        for (const st of v.statuses || []) {
          const code = Number(st.errors?.[0]?.code) || 0;
          const verdict = ["delivered", "read"].includes(st.status) ? "yes" : (st.status === "failed" && code === 131026) ? "no" : null;
          if (!verdict) continue;
          const lead = (await db.prepare("SELECT lead_id FROM mkt_sends WHERE wamid = ?").get(st.id))?.lead_id;
          const phone = normalizePhone(st.recipient_id);
          await db.prepare(`UPDATE mkt_leads SET whatsapp = ?, whatsapp_at = ? WHERE ${lead ? "id = ?" : "phone = ?"}`).run(verdict, Date.now(), lead || phone);
        }
        for (const m of v.messages || []) {
          const phone = normalizePhone(m.from);
          const text = String(m.text?.body || m.button?.text || "").trim();
          const l = await db.prepare("SELECT id, name FROM mkt_leads WHERE phone = ?").get(phone);
          if (!l) continue;
          if (/^(stop|unsubscribe|cancel|end|quit)\b/i.test(text)) {
            await db.prepare("UPDATE mkt_leads SET status = 'unsubscribed', whatsapp = 'yes', whatsapp_at = ? WHERE id = ?").run(Date.now(), l.id);
            continue;
          }
          await db.prepare("UPDATE mkt_leads SET whatsapp = 'yes', whatsapp_at = ?, status = CASE WHEN status IN ('new','contacted') THEN 'replied' ELSE status END WHERE id = ?").run(Date.now(), l.id);
          await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
            .run(id("n"), "super_admin", "lead", "Lead replied on WhatsApp", `${l.name || phone}: ${text.slice(0, 140)}`, Date.now(), 0, "marketing");
        }
      }
    } catch (e) { console.error("[whatsapp webhook]", e.message); }
  });

  // Public: one-click unsubscribe from the link in marketing emails.
  router.get("/api/mkt/unsubscribe", async (req, res, { query }) => {
    const l = String(query.l || ""), ok = l && String(query.t || "") === unsubToken(l);
    if (ok) await db.prepare("UPDATE mkt_leads SET status = 'unsubscribed' WHERE id = ?").run(l);
    res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font-family:system-ui;padding:40px;text-align:center">${ok ? "You're unsubscribed. SafeLinks won't email you again." : "This unsubscribe link isn't valid."}</body>`);
  });

  router.get("/api/admin/marketing/export/:what", async (req, res, { params }) => {
    if (!superAdmin(req, res)) return;
    const rows = params.what === "leads"
      ? await db.prepare("SELECT created_at, name, phone, email, kind, company, region, city, country, whatsapp, status, source, slug, message FROM mkt_leads ORDER BY created_at DESC").all()
      : await db.prepare("SELECT created_at, slug, device_no, open_no, new_device, country, region, city, lat, lon, model, os, os_version, browser, device_type, lang, timezone, in_app, utm_source, utm_medium, utm_campaign FROM mkt_visits ORDER BY created_at DESC LIMIT 50000").all();
    const cols = rows[0] ? Object.keys(rows[0]) : ["empty"];
    const esc = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(c === "created_at" ? new Date(Number(r[c])).toISOString() : r[c])).join(","))].join("\n");
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="safelinks-${params.what === "leads" ? "leads" : "opens"}.csv"` });
    res.end(csv);
  });

  router.get("/api/admin/marketing/settings", async (req, res) => {
    if (!superAdmin(req, res)) return;
    const s = await db.prepare("SELECT meta_pixel_id, ga_measurement_id FROM integration_settings WHERE id = 'singleton'").get();
    json(res, 200, { metaPixelId: s?.meta_pixel_id || "", gaId: s?.ga_measurement_id || "" });
  });

  router.put("/api/admin/marketing/settings", async (req, res, { body }) => {
    if (!superAdmin(req, res)) return;
    const px = String(body?.metaPixelId || "").trim(), ga = String(body?.gaId || "").trim();
    if (px && !/^\d{6,20}$/.test(px)) return json(res, 400, { error: "Meta Pixel ID is a number, e.g. 123456789012345" });
    if (ga && !/^G-[A-Z0-9]{4,15}$/i.test(ga)) return json(res, 400, { error: "Google Analytics ID looks like G-XXXXXXX" });
    await db.prepare("UPDATE integration_settings SET meta_pixel_id = ?, ga_measurement_id = ? WHERE id = 'singleton'").run(px || null, ga ? ga.toUpperCase() : null);
    json(res, 200, { ok: true });
  });
}

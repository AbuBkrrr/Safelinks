import { db, id, genCode } from "../db.js";
import { text } from "../http.js";
import { hashPassword, verifyPassword } from "../auth.js";
import { rateLimitByIp } from "../rateLimit.js";
import { sweepVoucherExpiry } from "../jobs.js";
import { queueVoucherOnRouters, commandLine } from "../routerCommands.js";
import { recordFee } from "../fees.js";
import { planDurationMs } from "../planDuration.js";

/** First login on a printed voucher: its plan time starts now and, sold for
 *  cash, SafeLinks' share (pay-as-you-go) is owed. Returns true if it was new. */
export async function markFirstUse(resellerId, username, now) {
  const fresh = await db.prepare("SELECT p.*, v.id, v.sale_price FROM vouchers v JOIN plans p ON p.id = v.plan_id WHERE v.username = ? AND v.reseller_id = ? AND v.starts_on_use = 1 AND v.first_used_at IS NULL").get(username, resellerId);
  if (!fresh) return false;
  const c = await db.prepare("UPDATE vouchers SET first_used_at = ?, expires_at = ? WHERE username = ? AND reseller_id = ? AND first_used_at IS NULL")
    .run(now, now + planDurationMs(fresh), username, resellerId);
  if (c.changes !== 1) return false;
  await recordFee(resellerId, { source: "voucher", ref: fresh.id, saleAmount: fresh.sale_price ?? fresh.price, collected: false, durationMs: planDurationMs(fresh) });
  return true;
}

// ─── Numeric coercion for RouterOS values ──────────────────────
// RouterOS returns uptime as "1w2d3h4m5s" and cpu-load possibly as
// "5%" — both produce NaN when passed through Number(). Postgres BIGINT
// rejects NaN → 500. Coerce every incoming metric safely.
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function rosUptimeToSeconds(v) {
  if (v == null) return 0;
  const s = String(v).trim();
  if (!s) return 0;
  // Pure-number form (already seconds)
  const direct = Number(s);
  if (Number.isFinite(direct) && direct > 0) return direct;
  // RouterOS 7.x time-to-string returns "HH:MM:SS" (e.g. "00:44:24")
  const hms = s.match(/^([0-9]+):([0-9]+):([0-9]+)/);
  if (hms) {
    const h = Number(hms[1]) || 0;
    const m = Number(hms[2]) || 0;
    const sec = Number(hms[3]) || 0;
    return h * 3600 + m * 60 + sec;
  }
  // Fallback: word form "1w2d3h4m5s"
  let total = 0;
  const re = /([0-9]+)([wdhms])/g;
  let mm;
  while ((mm = re.exec(s)) !== null) {
    const n = Number(mm[1]);
    const unit = mm[2];
    const mult = unit === "w" ? 604800
               : unit === "d" ? 86400
               : unit === "h" ? 3600
               : unit === "m" ? 60
               : 1;
    total += n * mult;
  }
  return total;
}


// The zero-touch, self-registering router agent protocol. Everything
// here speaks plain `KEY value` lines, one per line — NOT JSON.
// RouterOS's scripting language has no JSON parser worth relying on,
// but splitting on "\n" and pulling out a value after the first space
// is three lines of RouterOS script. See router-scripts/safelinks-agent.rsc
// for the actual device-side script that talks to these endpoints.
//
// This is the flow that replaces a human typing the router's model,
// firmware, and IP into a web form: the reseller generates a
// short-lived pairing code (POST /api/reseller/pairing-codes), reads
// it out to whoever's at the router, and that one code is the only
// thing that gets typed in *anywhere* by hand. The router reports its
// own model/firmware and registers itself.

function ok(res, lines) {
  text(res, 200, `STATUS OK\n${lines.join("\n")}\n`);
}
function err(res, status, message) {
  text(res, status, `STATUS ERROR\nMESSAGE ${message}\n`);
}

export function registerAgentRoutes(router) {
  router.get("/api/agent/login.html", (req, res) => {
    const html = `<html><head><title>SAFE_Links</title><script>(function(){var m='$(mac)',i='$(ip)',o='$(link-orig)',u='$(username)',e='$(error)';if(!o||o.length<3)o='http://budgetpro.com.ng/';var rid='$(reseller_id)';
    if(e.length>0){ document.body.innerHTML='<h3>Login failed: '+e+'</h3>'; }
    else if(u.length>0){ document.body.innerHTML='<h3>Logging you in...</h3>'; }
    else { location.replace('https://safelinks.com.ng/portal/'+rid+'?mac='+encodeURIComponent(m)+'&ip='+encodeURIComponent(i)+'&dst='+encodeURIComponent(o)); }
    })();</script></head><body style='background:#0f172a;color:#e2e8f0;font-family:sans-serif;text-align:center;padding:40px'><p style='font-size:14px'>Redirecting...</p></body></html>`;
    text(res, 200, html.replace('$(reseller_id)', req.query.rid || 'unknown'));
  });

  // GET /api/agent/install/:code
  // Serves the agent RSC with the pairing code pre-injected. Router fetches
  // this over its own WAN via /tool fetch, then /import's it locally.
  // Avoids any large-file SSH transfer + escaping hazards.
  // Legacy path: serves the same canonical setup script as /api/setup/<code>.rsc.
  router.get("/api/agent/install/:code", async (req, res, { params }) => {
    const code = String(params.code || "").trim().toUpperCase();
    const pc = code ? await db.prepare("SELECT * FROM pairing_codes WHERE code = ?").get(code) : null;
    if (!pc || pc.status === "used" || Number(pc.expires_at) < Date.now()) {
      return text(res, 410, ':put "SAFE_Links: setup code invalid or expired"\n');
    }
    const { buildSetupScript } = await import("./setup.js");
    return text(res, 200, await buildSetupScript(req, pc));
  });


  // GET /api/agent/bootstrap.rsc?code=X
  // Serves the pairing bootstrap .rsc with the code substituted.
  // Legacy path: serves the same canonical setup script as /api/setup/<code>.rsc.
  router.get("/api/agent/bootstrap.rsc", async (req, res, {}) => {
    const code = String(new URL(req.url, "http://x").searchParams.get("code") || "").trim().toUpperCase();
    const pc = code ? await db.prepare("SELECT * FROM pairing_codes WHERE code = ?").get(code) : null;
    if (!pc || pc.status === "used" || Number(pc.expires_at) < Date.now()) {
      return text(res, 410, ':put "SAFE_Links: setup code invalid or expired"\n');
    }
    const { buildSetupScript } = await import("./setup.js");
    return text(res, 200, await buildSetupScript(req, pc));
  });

  // GET /api/agent/heartbeat.rsc?rid=X&key=Y
  // Returns a fresh short script: metrics POST + any queued commands.
  router.get("/api/agent/heartbeat.rsc", async (req, res) => {
  // Sweep expired vouchers on every heartbeat so 2-min vouchers actually expire.
  try { await sweepVoucherExpiry(); } catch (e) { console.warn('[sweep] voucher expiry failed', e.message); }
    try {
      const url = new URL(req.url || "/", "http://x");
      const rid = String(url.searchParams.get("rid") || "").trim();
      const key = String(url.searchParams.get("key") || "").trim();
      if (!rid || !key) return text(res, 400, "# STATUS ERROR\n# missing creds\n");
      const routerRow = await db.prepare("SELECT id, router_id, api_key_hash FROM routers WHERE router_id = ?").get(rid);
      if (!routerRow) return text(res, 404, "# STATUS ERROR\n# unknown router\n");
      if (!verifyPassword(key, routerRow.api_key_hash)) return text(res, 401, "# STATUS ERROR\n# invalid router key\n");
      // Commands are queued under the public router_id (RTR-…) everywhere
      // (payments, portal, reseller, register). Match that, plus the
      // internal id for any rows queued the old way.
      const cmds = await db.prepare(
        "SELECT id, type, payload FROM router_commands WHERE router_id IN (?, ?) AND status = 'pending' ORDER BY (CASE WHEN payload LIKE '%\"sync\":1%' THEN 1 ELSE 0 END), created_at ASC LIMIT 20"
      ).all(routerRow.router_id, routerRow.id);
      const base = process.env.APP_URL || "https://safelinks.com.ng";
      const lines = [];
      // Voucher expiry (mark + queue cut-off) lives in jobs.js sweepVoucherExpiry.

      lines.push("# safelinks-cmd.rsc — " + new Date().toISOString());
      lines.push("# " + cmds.length + " pending command(s)");
      lines.push("");
      lines.push(":local slCpu [/system resource get cpu-load]");
      lines.push(":local slRamF [/system resource get free-memory]");
      lines.push(":local slRamT [/system resource get total-memory]");
      lines.push(":local slUp [/system resource get uptime]");
      lines.push(":local slSessions \"\"");
      lines.push(":foreach h in=[/ip hotspot active find] do={ :local m [/ip hotspot active get $h mac-address]; :local ip [/ip hotspot active get $h address]; :local u [/ip hotspot active get $h user]; :local bi [/ip hotspot active get $h bytes-in]; :local bo [/ip hotspot active get $h bytes-out]; :set slSessions ($slSessions . $m . \",\" . $ip . \",\" . $u . \",\" . $bi . \",\" . $bo . \";\") }");
      lines.push(':do { /tool fetch url="' + base + '/api/agent/report" http-method=post http-data="rid=' + rid + '&key=' + key + '&cpu=$slCpu&ramUsed=$slRamF&ramTotal=$slRamT&uptime=$slUp&sessions=$slSessions" output=none } on-error={}');
      lines.push("");
      for (const c of cmds) {
        let p = {};
        try { p = JSON.parse(c.payload || "{}"); } catch (_) {}
        if (c.type === "bind_mac") {
          const mac = String(p.username || p.mac || "").toUpperCase();
          const exp = String(p.password || p.expiresAt || "");
          if (!mac) { await db.prepare("UPDATE router_commands SET status='dropped' WHERE id=?").run(c.id); continue; }
          const macHex = mac.replace(/[^A-Fa-f0-9]/g, "");
          lines.push("/ip hotspot active remove [find mac-address=" + mac + "]");
          lines.push("/ip hotspot ip-binding remove [find mac-address=" + mac + "]");
          if (exp.length >= 19) {
            const d = exp.slice(0, 10);
            const t = exp.slice(11, 19);
            lines.push("/ip hotspot ip-binding add mac-address=" + mac + " type=bypassed comment=\"SAFELinks exp:" + exp + "\"");
            lines.push("/system scheduler remove [find name=\"sl-exp-" + macHex + "\"]");
            lines.push("/system scheduler add name=\"sl-exp-" + macHex + "\" start-date=" + d + " start-time=" + t + " interval=0s on-event=\"/ip hotspot ip-binding remove [find mac-address=" + mac + "]\"");
          } else {
            lines.push("/ip hotspot ip-binding add mac-address=" + mac + " type=bypassed comment=\"SAFELinks\"");
          }
        } else if (c.type === "unbind_mac") {
          const mac = String(p.username || p.mac || "").toUpperCase();
          const macHex = mac.replace(/[^A-Fa-f0-9]/g, "");
          if (mac) {
            lines.push("/ip hotspot active remove [find mac-address=" + mac + "]");
            lines.push("/ip hotspot ip-binding remove [find mac-address=" + mac + "]");
            lines.push("/system scheduler remove [find name=\"sl-exp-" + macHex + "\"]");
          }
        } else if (c.type === "set_ssid") {
          const ssid = String(p.ssid || "");
          lines.push(':do { /interface wireless set [find] ssid="' + ssid + '" } on-error={}');
          lines.push(':do { /interface wifi set [find] ssid="' + ssid + '" } on-error={}');
        } else if (c.type === "create_user") {
          const u = String(p.username || "");
          const pw = String(p.password || "");
          lines.push('/ip hotspot user remove [find name="' + u + '"]');
          lines.push('/ip hotspot user add name="' + u + '" password="' + pw + '"');
        } else if (c.type === "enable_user") {
          lines.push('/ip hotspot user enable [find name="' + String(p.username || "") + '"]');
        } else if (c.type === "disable_user") {
          lines.push('/ip hotspot user disable [find name="' + String(p.username || "") + '"]');
        } else if (c.type === "delete_user") {
          lines.push('/ip hotspot user remove [find name="' + String(p.username || "") + '"]');
        } else {
          await db.prepare("UPDATE router_commands SET status='dropped' WHERE id=?").run(c.id);
          continue;
        }
        // Tell the router to acknowledge the command so it doesn't stay stuck
        lines.push(':do { /tool fetch url="' + base + '/api/agent/commands/' + c.id + '/ack" http-method=post http-data="status=completed" output=none } on-error={}');
        await db.prepare("UPDATE router_commands SET status='sent' WHERE id=?").run(c.id);
      }
      return text(res, 200, lines.join("\n") + "\n");
    } catch (e) {
      return text(res, 500, "# STATUS ERROR\n# " + (e.message || "heartbeat failed") + "\n");
    }
  });

  // POST /api/agent/register
  // body (form-encoded): code, model, firmware, identity
  // Called ONCE by the router itself, using the pairing code a human
  // typed in. Everything else — model, firmware, the router's own
  // /system identity name — comes from the device, not a person.
  router.post("/api/agent/register", async (req, res, { body }) => {
    // Pairing codes are 6 characters, human-typed by design — that's a
    // real keyspace against a patient attacker without a limit here.
    // 20 attempts / 15 min / IP (matching the code's own expiry window)
    // makes brute-forcing one within its lifetime infeasible from a
    // single source.
    if (await rateLimitByIp(req, res, "agent-register", { max: 20, windowMs: 15 * 60000, respond: "text" })) return;
    const code = (body.code || "").trim().toUpperCase();
    if (!code) return err(res, 400, "code is required");

    const pc = await db.prepare("SELECT * FROM pairing_codes WHERE code = ?").get(code);
    if (!pc) return err(res, 404, "unknown pairing code");
    if (pc.status === "used") return err(res, 409, "pairing code already used");
    if (pc.expires_at < Date.now()) return err(res, 410, "pairing code expired — generate a new one");

    const resellerId = pc.reseller_id;
    const now = Date.now();
    const apiKey = `sk_${genCode(24)}`;
    const hw = String(body.hw || "").trim().slice(0, 64);
    // Same physical router set up again (re-install, new reseller, reset):
    // reuse its record instead of leaving a dead "offline" duplicate.
    const existing = hw ? await db.prepare("SELECT router_id, reseller_id FROM routers WHERE hw_id = ? ORDER BY last_check_in DESC LIMIT 1").get(hw) : null;
    // A router can't be moved to another account to leave unpaid fees behind.
    if (existing && existing.reseller_id && existing.reseller_id !== resellerId) {
      const { feesDue } = await import("../fees.js");
      const prev = await db.prepare("SELECT service_paused_at FROM resellers WHERE id = ?").get(existing.reseller_id);
      if (prev?.service_paused_at || (await feesDue(existing.reseller_id)) > 0) {
        return err(res, 403, "this router belongs to an account with unpaid SafeLinks fees");
      }
    }
    const adminPass = /^[A-Za-z0-9]{12,64}$/.test(String(body.admin_pass || "")) ? String(body.admin_pass) : null;
    const routerId = existing ? existing.router_id : `RTR-${resellerId.slice(-4).toUpperCase()}-${genCode(3)}`;
    const platform = ["openwrt", "omada", "unifi", "ruijie"].includes(String(body.platform)) ? String(body.platform) : "mikrotik";
    if (existing) {
      await db.prepare("UPDATE routers SET reseller_id=?, api_key_hash=?, api_key=?, model=?, firmware=?, last_check_in=?, status='online' WHERE router_id=?")
        .run(resellerId, hashPassword(apiKey), apiKey, body.model || body.identity || "Unknown", body.firmware || "Unknown", now, routerId);
      await db.prepare("UPDATE router_commands SET status='dropped' WHERE router_id=? AND status='pending'").run(routerId);
      if (adminPass) await db.prepare("UPDATE routers SET admin_pass = ? WHERE router_id = ?").run(adminPass, routerId);
    } else {
      await db.prepare("INSERT INTO routers (id,reseller_id,router_id,api_key_hash,api_key,model,firmware,last_check_in,status,hw_id) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(id("rt"), resellerId, routerId, hashPassword(apiKey), apiKey, body.model || body.identity || "Unknown", body.firmware || "Unknown", now, "online", hw || null);
      if (adminPass) await db.prepare("UPDATE routers SET admin_pass = ? WHERE router_id = ?").run(adminPass, routerId);
    }
    await db.prepare("UPDATE routers SET platform = ? WHERE router_id = ?").run(platform, routerId);
    await db.prepare("INSERT INTO installations (id,reseller_id,router_id,ip,location,status,time) VALUES (?,?,?,?,?,?,?)")
      .run(id("i"), resellerId, routerId, body.ip || null, body.identity || null, "completed", now);
    await db.prepare("UPDATE pairing_codes SET status = 'used', router_id = ?, used_at = ? WHERE id = ?").run(routerId, now, pc.id);

    const reseller = await db.prepare("SELECT company_name FROM resellers WHERE id = ?").get(resellerId);
    await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
      .run(id("n"), "super_admin", "install", "New reseller installation",
        `${reseller.company_name} completed a zero-touch installation (${routerId}) — now online.`, now, 0, "installs");

    // ROUTER_ID and API_KEY are returned ONLY in this one response —
    // exactly like the manual path, the server never re-sends the
    // plaintext key again after this. Answer first: the router's fetch
    // gives up after a few seconds, and a reseller with hundreds of active
    // logins used to make this wait minutes, so the router never got its
    // key (paired here, unpaired on the router).
    ok(res, [`ROUTER_ID ${routerId}`, `API_KEY ${apiKey}`]);

    // Then put every currently-active voucher on the router, in bulk.
    syncActiveVouchers(resellerId, routerId).catch((e) => console.log("[agent/register] voucher sync failed:", e?.message));
  });

  // POST /api/agent/checkin — same semantics as /api/router/checkin,
  // just plain-text in and out instead of JSON, for the RouterOS agent.
  // body (form-encoded): router_id, api_key
  router.post("/api/agent/checkin", async (req, res, { body }) => {
    // A router checks in every 15s (60/15min). 600/15min/IP covers ten
    // routers sharing one NAT'd IP while still catching a flood.
    if (await rateLimitByIp(req, res, "agent-checkin", { max: 600, windowMs: 15 * 60000, respond: "text" })) return;
    const rt = await db.prepare("SELECT * FROM routers WHERE router_id = ?").get(body.router_id);
    if (!rt || !verifyPassword(body.api_key || "", rt.api_key_hash)) return err(res, 401, "invalid router credentials");

    await db.prepare("UPDATE routers SET last_check_in = ?, status = 'online' WHERE router_id = ?").run(Date.now(), rt.router_id);
    if (rt.alerted_offline_at) {
      await db.prepare("UPDATE routers SET alerted_offline_at = NULL WHERE router_id = ?").run(rt.router_id);
      const r = await db.prepare("SELECT company_name, notify_phone FROM resellers WHERE id = ?").get(rt.reseller_id);
      if (r?.notify_phone) {
        const { sendMessage } = await import("../notify.js");
        await sendMessage({ resellerId: rt.reseller_id, to: r.notify_phone, kind: "router-up", body: `SAFE_Links: router ${rt.router_id} (${r.company_name}) is back ONLINE.` });
      }
    }

    const commands = await db.prepare(
      "SELECT id, type, payload FROM router_commands WHERE router_id = ? AND status = 'pending' ORDER BY (CASE WHEN payload LIKE '%\"sync\":1%' THEN 1 ELSE 0 END), created_at ASC LIMIT 25"
    ).all(rt.router_id);

    // One line per command: CMD <id> <type> <username> <password> <deviceLimit> <bandwidthMbps>
    // Fixed field order, blank fields left empty — trivial to split on
    // spaces in RouterOS script, unlike parsing real JSON.
    const lines = [`NEXT_CHECKIN 30`, `COMMAND_COUNT ${commands.length}`];
    for (const c of commands) lines.push(commandLine(c));
    ok(res, lines);
  });

  // POST /api/agent/commands/:id/ack
  // body (form-encoded): router_id, api_key, status (executed|failed), detail?
  router.post("/api/agent/commands/:id/ack", async (req, res, { params, body }) => {
    // One ack per command: a freshly paired router confirms every active
    // login at once, so acks get their own, larger allowance.
    if (await rateLimitByIp(req, res, "agent-ack", { max: 3000, windowMs: 15 * 60000, respond: "text" })) return;
    const rt = await db.prepare("SELECT * FROM routers WHERE router_id = ?").get(body.router_id);
    if (!rt || !verifyPassword(body.api_key || "", rt.api_key_hash)) return err(res, 401, "invalid router credentials");
    if (!["executed", "failed"].includes(body.status)) return err(res, 400, "status must be executed or failed");

    const result = await db.prepare("UPDATE router_commands SET status = ?, executed_at = ? WHERE id = ? AND router_id = ?")
      .run(body.status, Date.now(), params.id, rt.router_id);
    if (result.changes === 0) return err(res, 404, "command not found for this router");

    if (body.status === "failed") {
      const cmd = await db.prepare("SELECT type FROM router_commands WHERE id = ?").get(params.id);
      await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
        .run(id("n"), `reseller:${rt.reseller_id}`, "alert", "Router command failed",
          `${rt.router_id} reported failure executing '${cmd?.type}'. ${body.detail || ""}`.trim(), Date.now(), 0, "routers");
    }
    ok(res, ["ACK OK"]);
  });
  // POST /api/agent/report
  // Router agent posts metrics + currently connected clients every 30s.
  // Body: { router_id, api_key, metrics: {cpu, ramUsed, ramTotal, uptime}, sessions: [{mac, ip, username, bytesIn, bytesOut, startedAt}] }
  // POST /api/agent/used — logins the router has seen used (uptime > 0),
  // sent every 10 minutes, so printed vouchers first used while the router
  // was out of contact are still counted.
  router.post("/api/agent/used", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "agent-used", { max: 60, windowMs: 15 * 60000, respond: "text" })) return;
    const rt = await db.prepare("SELECT * FROM routers WHERE router_id = ?").get(body.router_id);
    if (!rt || !verifyPassword(body.api_key || "", rt.api_key_hash)) return err(res, 401, "invalid router credentials");
    const names = String(body.users || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5000);
    const now = Date.now();
    let n = 0;
    for (const u of names) if (await markFirstUse(rt.reseller_id, u, now)) n++;
    ok(res, ["used accepted", "started=" + n]);
  });

  router.post("/api/agent/report", async (req, res, { body }) => {
    // FIX: accept flat form encoding — heartbeat.rsc sends rid/key/cpu/...
    // Form-encoded bodies arrive as { rid, key, cpu, ramUsed, ramTotal, uptime, sessions? }
    // JSON bodies arrive as { router_id, api_key, metrics: {...}, sessions: [...] }
    // Normalize both into the same shape the rest of this handler expects.
    const b = body || {};
    const router_id = b.router_id || b.rid;
    const api_key = b.api_key || b.key;
    if (!router_id || !api_key) return err(res, 400, "router_id/rid and api_key/key required");
    const rt = await db.prepare("SELECT router_id, reseller_id, api_key_hash FROM routers WHERE router_id = ?").get(router_id);
    if (!rt) return err(res, 404, "unknown router");
    // Codevertex-style: prefer plaintext comparison (register stores the
    // exact string now). Fall back to sha256 for old rows where only the
    // bcrypt hash exists — but note old bcrypt rows were never comparable
    // to sha256, so those routers must re-register once.
    const rtFull = await db.prepare("SELECT api_key, api_key_hash FROM routers WHERE router_id = ?").get(router_id);
    let authed = false;
    if (rtFull && rtFull.api_key && rtFull.api_key === api_key) authed = true;
    if (!authed) {
      const crypto = await import("node:crypto");
      const h = crypto.createHash("sha256").update(api_key).digest("hex");
      if (rtFull && h === rtFull.api_key_hash) authed = true;
    }
    if (!authed) return err(res, 401, "bad api key");

    const now = Date.now();
    console.log("[agent/report] rid=" + router_id + " keyLen=" + String(api_key).length + " hasMetrics=" + !!(b.metrics || b.cpu !== undefined || b.ramUsed !== undefined) + " hasSessions=" + (typeof b.sessions === "string" ? b.sessions.length + "chars" : Array.isArray(b.sessions) ? b.sessions.length + "items" : "no"));
    // Refresh online state — proves the router is polling even if metrics are wrong
    try {
      await db.prepare("UPDATE routers SET last_check_in = ?, status = 'online' WHERE router_id = ?").run(now, router_id);
    } catch (_) {}

    // Normalize metrics + sessions into the shape this handler expects
    const metricsFromFlat = {
      cpu: b.cpu,
      ramUsed: b.ramUsed,
      ramTotal: b.ramTotal,
      uptime: b.uptime,
    };
    const metrics = b.metrics || metricsFromFlat;
    let sessions = b.sessions;
    if (typeof sessions === "string" && sessions.length > 0) {
      sessions = sessions.split(";").filter(s => s.trim()).map(row => {
        const parts = row.split(",");
        return {
          mac: parts[0] || "",
          ip: parts[1] || null,
          username: parts[2] || null,
          bytesIn: Number(parts[3] || 0),
          bytesOut: Number(parts[4] || 0),
          userTotal: Number(parts[6] || 0),
        };
      });
    } else if (!Array.isArray(sessions)) {
      sessions = [];
    }
    // Upsert router metrics
    if (metrics && (metrics.cpu !== undefined || metrics.ramUsed !== undefined)) {
      console.log("[agent/report] uptime_raw=" + JSON.stringify(metrics.uptime) + " parsed=" + rosUptimeToSeconds(metrics.uptime));
      await db.prepare(`INSERT INTO router_metrics (router_id, reseller_id, cpu_load, ram_used, ram_total, uptime_seconds, active_user_count, updated_at)
        VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT (router_id) DO UPDATE SET cpu_load=EXCLUDED.cpu_load, ram_used=EXCLUDED.ram_used, ram_total=EXCLUDED.ram_total, uptime_seconds=EXCLUDED.uptime_seconds, active_user_count=EXCLUDED.active_user_count, updated_at=EXCLUDED.updated_at`)
        .run(router_id, rt.reseller_id, num(metrics.cpu), num(metrics.ramUsed), num(metrics.ramTotal), rosUptimeToSeconds(metrics.uptime), Array.isArray(sessions) ? sessions.length : 0, now);
    }

    // Refresh active sessions (delete then insert — simplest correct pattern)
    await db.prepare("DELETE FROM active_sessions WHERE router_id = ?").run(router_id);
    if (Array.isArray(sessions)) {
      for (const s of sessions) {
        if (!s.mac) continue;
        await db.prepare(`INSERT INTO active_sessions (id, router_id, reseller_id, mac, ip, username, bytes_in, bytes_out, started_at, last_seen)
          VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(id("as"), router_id, rt.reseller_id, String(s.mac), s.ip || null, s.username || null,
               num(s.bytesIn), num(s.bytesOut), num(s.startedAt) || now, now);
      }
    }

    // Data used per customer = router's stored counters + this live session.
    for (const s of Array.isArray(sessions) ? sessions : []) {
      if (!s.username) continue;
      const used = num(s.userTotal) + num(s.bytesIn) + num(s.bytesOut);
      await db.prepare("UPDATE vouchers SET bytes_used = GREATEST(COALESCE(bytes_used,0), ?), router_id = COALESCE(router_id, ?) WHERE username = ? AND reseller_id = ?")
        .run(used, router_id, s.username, rt.reseller_id);
      await markFirstUse(rt.reseller_id, s.username, now);
    }
    return ok(res, ["report accepted", "metrics=" + (metrics ? "yes" : "no"), "sessions=" + (Array.isArray(sessions) ? sessions.length : 0)]);
  });

}

/** Queues every active voucher of a reseller onto one router (after pairing).
 *  Marked sync:1 so they go after new purchases (see the command queries). */
export async function syncActiveVouchers(resellerId, routerId) {
  const now = Date.now();
  const r = await db.prepare("SELECT service_paused_at, printed_held_at FROM resellers WHERE id = ?").get(resellerId);
  if (!r || r.service_paused_at) return 0;
  const vouchers = (await db.prepare("SELECT * FROM vouchers WHERE reseller_id = ? AND status = 'active' AND expires_at > ?").all(resellerId, now))
    .filter((v) => !(r.printed_held_at && Number(v.starts_on_use) === 1 && !v.first_used_at));
  const plans = new Map((await db.prepare("SELECT * FROM plans WHERE reseller_id = ?").all(resellerId)).map((p) => [p.id, p]));
  const { userPayload } = await import("../routerCommands.js");
  for (let i = 0; i < vouchers.length; i += 100) {
    const chunk = vouchers.slice(i, i + 100);
    const args = [];
    for (const v of chunk) args.push(id("cmd"), routerId, "create_user", JSON.stringify({ ...userPayload(v, plans.get(v.plan_id) || null), sync: 1 }), "pending", now);
    await db.prepare(`INSERT INTO router_commands (id, router_id, type, payload, status, created_at) VALUES ${chunk.map(() => "(?,?,?,?,?,?)").join(",")}`).run(...args);
  }
  return vouchers.length;
}

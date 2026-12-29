// Omada / UniFi controllers: connect once from the dashboard, then the
// controller sends phones to the SafeLinks portal and SafeLinks lets paid
// phones online through the controller's API. See ../controllers.js.
import { db, id, genCode } from "../db.js";
import { json } from "../http.js";
import { authenticate, hashPassword, sealSecret } from "../auth.js";
import { rateLimitByIp } from "../rateLimit.js";
import { cleanBaseUrl, testController, authorizeClient, unauthorizeClient, pingController, loadController } from "../controllers.js";
import { portalBase } from "./setup.js";

const BRANDS = { omada: "TP-Link Omada", unifi: "Ubiquiti UniFi" };

// What phones must reach before paying: the controller's "pre-authentication
// access" / "allowed hosts" list.
const WALLED_GARDEN = [
  "safelinks.com.ng", "www.safelinks.com.ng",
  "checkout.paystack.com", "js.paystack.co", "api.paystack.co", "standard.paystack.co", "paystack.com",
];

function requireReseller(req, res) {
  const auth = authenticate(req, "reseller");
  if (!auth.ok) { json(res, auth.status, { error: auth.error }); return null; }
  return auth.user.resellerId;
}

function view(c, rt) {
  const portal = portalBase();
  return {
    id: c.id, brand: c.brand, brandName: BRANDS[c.brand], baseUrl: c.base_url, site: c.site, username: c.username,
    routerId: c.router_id, status: rt?.status || "offline", lastCheckIn: rt?.last_check_in || null,
    lastError: c.last_error || null, timeUnit: c.time_unit,
    // Omada: "External Portal Server" URL. UniFi: external portal server = the domain.
    portalUrl: `${portal}/hotspot/${c.id}`,
    portalHost: new URL(portal).host,
    walledGarden: WALLED_GARDEN,
  };
}

function readInput(b) {
  const brand = String(b.brand || "");
  if (!BRANDS[brand]) return { error: "Choose Omada or UniFi" };
  const baseUrl = cleanBaseUrl(b.baseUrl);
  if (!baseUrl) return { error: "Enter the controller's public web address, e.g. https://203.0.113.5:8043" };
  const username = String(b.username || "").trim().slice(0, 100);
  if (!username) return { error: "Enter the controller user name" };
  const site = String(b.site || (brand === "unifi" ? "default" : "")).trim().slice(0, 64);
  if (site && !/^[A-Za-z0-9_. -]+$/.test(site)) return { error: "Site name has characters SafeLinks can't use" };
  return { brand, baseUrl, username, site, password: String(b.password || ""), timeUnit: b.timeUnit === "ms" ? "ms" : "us" };
}

// Phone details the controller put on the portal link, as sent by the portal page.
function readCtx(b) {
  const s = (v, n = 64) => String(v ?? "").replace(/[^\w:.\- ]/g, "").slice(0, n);
  return {
    clientMac: s(b.clientMac, 32), apMac: s(b.apMac, 32), gatewayMac: s(b.gatewayMac, 32), vid: s(b.vid, 8),
    ssidName: s(b.ssidName), radioId: s(b.radioId, 4), site: s(b.site), clientIp: s(b.clientIp, 45),
  };
}

export function registerControllerRoutes(router) {
  router.get("/api/reseller/controllers", async (req, res) => {
    const resellerId = requireReseller(req, res); if (!resellerId) return;
    const rows = await db.prepare("SELECT * FROM controllers WHERE reseller_id = ? ORDER BY created_at DESC").all(resellerId);
    const out = [];
    for (const c of rows) out.push(view(c, await db.prepare("SELECT status, last_check_in FROM routers WHERE router_id = ?").get(c.router_id)));
    json(res, 200, { controllers: out });
  });

  router.post("/api/reseller/controllers/test", async (req, res, { body }) => {
    const resellerId = requireReseller(req, res); if (!resellerId) return;
    if (await rateLimitByIp(req, res, "controller-test", { max: 30, windowMs: 15 * 60000 })) return;
    const v = readInput(body || {});
    if (v.error) return json(res, 400, { error: v.error });
    const r = await testController({ brand: v.brand, base_url: v.baseUrl, username: v.username, secret: sealSecret(v.password), site: v.site });
    json(res, r.ok ? 200 : 400, r.ok ? { ok: true, version: r.version } : { error: r.error });
  });

  router.post("/api/reseller/controllers", async (req, res, { body }) => {
    const resellerId = requireReseller(req, res); if (!resellerId) return;
    if (await rateLimitByIp(req, res, "controller-test", { max: 30, windowMs: 15 * 60000 })) return;
    const v = readInput(body || {});
    if (v.error) return json(res, 400, { error: v.error });
    const secret = sealSecret(v.password);
    const t = await testController({ brand: v.brand, base_url: v.baseUrl, username: v.username, secret, site: v.site });
    if (!t.ok) return json(res, 400, { error: t.error });
    const now = Date.now();
    const cid = id("ctl");
    const routerId = `RTR-${resellerId.slice(-4).toUpperCase()}-${genCode(3)}`;
    // A "router" row so the controller shows in Routers, gets online/offline
    // alerts and receives the same commands (cut-offs) as real routers.
    await db.prepare("INSERT INTO routers (id,reseller_id,router_id,api_key_hash,model,firmware,last_check_in,status,platform) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id("rt"), resellerId, routerId, hashPassword(genCode(24)), `${BRANDS[v.brand]} controller`, t.version || "-", now, "online", v.brand);
    await db.prepare("INSERT INTO controllers (id,reseller_id,router_id,brand,base_url,site,username,secret,omadac_id,time_unit,created_at,last_ping_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(cid, resellerId, routerId, v.brand, v.baseUrl, v.site || null, v.username, secret, t.omadacId || null, v.timeUnit, now, now);
    await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
      .run(id("n"), `reseller:${resellerId}`, "install", "Controller connected", `${BRANDS[v.brand]} controller connected as ${routerId}. Finish the portal settings shown on the Routers page.`, now, 0, "routers");
    const c = await loadController(cid);
    json(res, 201, { controller: view(c, { status: "online", last_check_in: now }) });
  });

  router.delete("/api/reseller/controllers/:id", async (req, res, { params }) => {
    const resellerId = requireReseller(req, res); if (!resellerId) return;
    const c = await db.prepare("SELECT * FROM controllers WHERE id = ? AND reseller_id = ?").get(params.id, resellerId);
    if (!c) return json(res, 404, { error: "Controller not found" });
    // Commands reference the router row, so they go first.
    await db.prepare("DELETE FROM router_commands WHERE router_id = ?").run(c.router_id);
    await db.prepare("DELETE FROM routers WHERE router_id = ? AND reseller_id = ?").run(c.router_id, resellerId);
    await db.prepare("DELETE FROM controller_sessions WHERE controller_id = ?").run(c.id);
    await db.prepare("DELETE FROM controllers WHERE id = ?").run(c.id);
    json(res, 200, { ok: true });
  });

  // Controller → portal. Omada: External Portal URL is /hotspot/<id>.
  const toPortal = (res, c, search) => {
    const q = new URLSearchParams(search);
    q.set("c", c.id);
    res.writeHead(302, { Location: `/portal/${encodeURIComponent(c.reseller_id)}?${q.toString()}`, "Cache-Control": "no-store" });
    res.end();
  };
  router.get("/hotspot/:id", async (req, res, { params }) => {
    const c = await loadController(params.id);
    if (!c) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("This WiFi's SafeLinks link is not set up. Ask the owner to check the Routers page."); }
    toPortal(res, c, new URL(req.url, "http://x").search);
  });
  // UniFi sends phones to http(s)://<portal host>/guest/s/<site>/?id=<mac>&ap=...
  const unifiGuest = async (req, res, { params }) => {
    const u = new URL(req.url, "http://x");
    const ap = String(u.searchParams.get("ap") || "").toLowerCase();
    const list = await db.prepare("SELECT * FROM controllers WHERE brand = 'unifi' AND COALESCE(site,'default') = ? ORDER BY created_at DESC").all(params.site);
    const c = (ap && list.find((x) => (x.aps || "").includes(ap))) || (list.length === 1 ? list[0] : null)
      || (ap ? null : list[0]);
    if (!c) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("SafeLinks could not tell which business this WiFi belongs to. In UniFi, give the site a unique name and enter it in SafeLinks."); }
    const q = new URLSearchParams(u.search); q.set("site", params.site);
    toPortal(res, c, "?" + q.toString());
  };
  router.get("/guest/s/:site/", unifiGuest);
  router.get("/guest/s/:site", unifiGuest);

  // Portal page → let this phone online with its voucher.
  router.post("/api/portal/:resellerId/controller-login", async (req, res, { params, body }) => {
    if (await rateLimitByIp(req, res, "controller-login", { max: 40, windowMs: 15 * 60000 })) return;
    const b = body || {};
    const resellerId = params.resellerId;
    const c = await db.prepare("SELECT * FROM controllers WHERE id = ? AND reseller_id = ?").get(String(b.controllerId || ""), resellerId);
    if (!c) return json(res, 404, { error: "This WiFi is not connected to SafeLinks correctly. Ask the owner." });
    const ctx = readCtx(b);
    if (!ctx.clientMac) return json(res, 400, { error: "Could not identify this device. Reconnect to the WiFi and try again." });
    const username = String(b.username || "").trim();
    let v = await db.prepare("SELECT * FROM vouchers WHERE UPPER(username) = UPPER(?) AND reseller_id = ?").get(username, resellerId);
    if (!v || String(b.password || "") !== String(v.password || v.username)) return json(res, 401, { error: "Wrong login" });
    if (v.status !== "active") return json(res, 400, { error: `This plan is ${v.status}.` });
    const { allowedOnRouter } = await import("../fees.js");
    if (!(await allowedOnRouter(resellerId, v))) return json(res, 403, { error: "This WiFi is not taking new logins right now. Ask the owner." });
    const now = Date.now();
    // Printed voucher: its time starts at this first login.
    const { markFirstUse } = await import("./agent.js");
    if (await markFirstUse(resellerId, v.username, now)) v = await db.prepare("SELECT * FROM vouchers WHERE id = ?").get(v.id);
    if (Number(v.expires_at) <= now) return json(res, 400, { error: "This plan has ended." });
    const plan = v.plan_id ? await db.prepare("SELECT * FROM plans WHERE id = ?").get(v.plan_id) : null;
    // Device limit across all of this reseller's controllers.
    const mac = ctx.clientMac.toUpperCase();
    const devices = await db.prepare("SELECT DISTINCT mac FROM controller_sessions WHERE reseller_id = ? AND username = ? AND expires_at > ?").all(resellerId, v.username, now);
    const limit = Number(plan?.device_limit) > 0 ? Number(plan.device_limit) : 1;
    if (!devices.some((d) => d.mac === mac) && devices.length >= limit) return json(res, 403, { error: `This plan allows ${limit} device${limit > 1 ? "s" : ""} and ${limit > 1 ? "they are" : "it is"} in use.` });

    const r = await authorizeClient(c, ctx, (Number(v.expires_at) - now) / 60000, plan || {});
    if (!r.ok) {
      await db.prepare("UPDATE controllers SET last_error = ? WHERE id = ?").run(String(r.error).slice(0, 300), c.id);
      await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
        .run(id("n"), `reseller:${resellerId}`, "alert", "Controller refused a login", `${c.router_id}: ${r.error}`, now, 0, "routers");
      return json(res, 502, { error: "The WiFi controller did not accept the login. The owner has been told." });
    }
    await db.prepare(`INSERT INTO controller_sessions (id,controller_id,reseller_id,username,mac,ctx,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (controller_id, username, mac) DO UPDATE SET ctx = EXCLUDED.ctx, expires_at = EXCLUDED.expires_at`)
      .run(id("cs"), c.id, resellerId, v.username, mac, JSON.stringify(ctx), Number(v.expires_at), now);
    const ap = ctx.apMac.toLowerCase();
    await db.prepare("UPDATE controllers SET last_error = NULL, aps = CASE WHEN ?::text <> '' AND POSITION(?::text IN COALESCE(aps,'')) = 0 THEN RIGHT(COALESCE(aps,'') || ?::text || ',', 2000) ELSE aps END WHERE id = ?")
      .run(ap, ap, ap, c.id);
    if (!v.redeemed_at) await db.prepare("UPDATE vouchers SET redeemed_at = ? WHERE id = ?").run(now, v.id);
    if (!v.client_mac) await db.prepare("UPDATE vouchers SET client_mac = ? WHERE id = ?").run(mac, v.id);
    json(res, 200, { ok: true, expiresAt: Number(v.expires_at) });
  });
}

// ─── background: commands + online status ─────────────────────────
// Real routers fetch their commands; controllers can't, so SafeLinks
// applies them itself: cut-offs (disable/delete/expiry), extensions.
export async function sweepControllers() {
  const now = Date.now();
  const cmds = await db.prepare(`SELECT c.id, c.router_id, c.type, c.payload, k.id AS cid FROM router_commands c
    JOIN controllers k ON k.router_id = c.router_id WHERE c.status = 'pending' ORDER BY c.created_at LIMIT 200`).all();
  for (const cmd of cmds) {
    const ctl = await loadController(cmd.cid);
    let p = {}; try { p = JSON.parse(cmd.payload || "{}"); } catch (_) {}
    const u = String(p.username || "");
    const sess = u ? await db.prepare("SELECT * FROM controller_sessions WHERE controller_id = ? AND username = ?").all(ctl.id, u) : [];
    let ok = true;
    if (["disable_user", "delete_user"].includes(cmd.type)) {
      for (const s of sess) {
        const r = await unauthorizeClient(ctl, JSON.parse(s.ctx || "{}"));
        // Kept on pause so "resume" can let the same phones back on.
        if (r.ok) { if (cmd.type === "delete_user") await db.prepare("DELETE FROM controller_sessions WHERE id = ?").run(s.id); }
        else ok = false;
      }
    } else if (["extend_user", "enable_user"].includes(cmd.type)) {
      const v = await db.prepare("SELECT v.expires_at, p.bandwidth, p.data_mb FROM vouchers v LEFT JOIN plans p ON p.id = v.plan_id WHERE v.username = ? AND v.reseller_id = ?").get(u, ctl.reseller_id);
      if (v && Number(v.expires_at) > now) {
        for (const s of sess) {
          const r = await authorizeClient(ctl, JSON.parse(s.ctx || "{}"), (Number(v.expires_at) - now) / 60000, v);
          if (r.ok) await db.prepare("UPDATE controller_sessions SET expires_at = ? WHERE id = ?").run(Number(v.expires_at), s.id); else ok = false;
        }
      }
    }
    // create_user etc.: nothing to do, the portal logs the phone in itself.
    await db.prepare("UPDATE router_commands SET status = ?, executed_at = ? WHERE id = ?").run(ok ? "executed" : "failed", now, cmd.id);
  }
  // Online status: check each controller about once a minute.
  const due = await db.prepare("SELECT * FROM controllers WHERE COALESCE(last_ping_at, 0) < ?").all(now - 55_000);
  for (const ctl of due) {
    await db.prepare("UPDATE controllers SET last_ping_at = ? WHERE id = ?").run(now, ctl.id);
    if (await pingController(ctl)) {
      await db.prepare("UPDATE routers SET last_check_in = ?, status = 'online', alerted_offline_at = NULL WHERE router_id = ?").run(now, ctl.router_id);
    }
  }
  await db.prepare("DELETE FROM controller_sessions WHERE expires_at < ?").run(now - 86400e3);
  return cmds.length;
}

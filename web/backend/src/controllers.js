// Omada and UniFi: the WiFi is run by the brand's controller, not by a
// router SafeLinks can program. The controller sends phones to the SafeLinks
// portal ("external portal"); once a phone has paid, SafeLinks tells the
// controller to let that phone's MAC address online for the plan's time.
//
// The controller must be reachable from the internet (Omada cloud-based
// controller, or a controller/gateway with its port opened). Controllers
// almost always use self-signed certificates, so TLS is not verified for
// these calls (and only these). Resellers type the address in, so requests
// may never resolve to a private, loopback or link-local address.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import { db } from "./db.js";
import { openSecret } from "./auth.js";

// ─── network guard ────────────────────────────────────────────────
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
}
const allowPrivate = () => process.env.ALLOW_PRIVATE_CONTROLLERS === "1";

// Checked at connect time (not just once), so a DNS answer can't change
// between the check and the request.
function guardedLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const bad = addrs.find((a) => privateIp(a.address));
    if (bad && !allowPrivate()) return cb(new Error("That address is a private/local network address. Use the controller's public address."));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

export function cleanBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && privateIp(u.hostname.replace(/^\[|\]$/g, "")) && !allowPrivate()) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

function request(url, { method = "GET", headers = {}, body, timeoutMs = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const data = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = lib.request(u, {
      method, lookup: guardedLookup, rejectUnauthorized: false, timeout: timeoutMs,
      headers: { Accept: "application/json", ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}), ...headers },
    }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (c) => { size += c.length; if (size < 2e6) chunks.push(c); });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null; try { json = JSON.parse(text); } catch (_) {}
        const raw = res.headers["set-cookie"] || [];
        resolve({ status: res.statusCode, headers: res.headers, json, text, cookies: raw.map((c) => c.split(";")[0]) });
      });
    });
    req.on("timeout", () => req.destroy(new Error("The controller did not answer in time")));
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

// ─── sessions (kept in memory, renewed when refused) ──────────────
const sessions = new Map(); // controller id -> { ... }

const macColon = (m) => String(m || "").replace(/[^0-9a-f]/gi, "").toLowerCase().replace(/(..)(?!$)/g, "$1:");

// ─── Omada (hotspot operator API, controller v5+) ─────────────────
async function omadaInfo(c) {
  const r = await request(`${c.base_url}/api/info`);
  const id = r.json?.result?.omadacId;
  if (!id) throw new Error(`Not an Omada controller (no omadacId at ${c.base_url}/api/info)`);
  return { omadacId: id, version: r.json.result.controllerVer || "" };
}

async function omadaLogin(c) {
  const cid = c.omadac_id || (await omadaInfo(c)).omadacId;
  const r = await request(`${c.base_url}/${cid}/api/v2/hotspot/login`, {
    method: "POST", body: { name: c.username, password: openSecret(c.secret) || "" },
  });
  if (r.json?.errorCode !== 0 || !r.json?.result?.token) {
    throw new Error(`Omada refused the hotspot operator login (${r.json?.msg || r.status}). Use a Hotspot Manager operator account.`);
  }
  const s = { cid, token: r.json.result.token, cookie: r.cookies.join("; ") };
  sessions.set(c.id, s);
  return s;
}

async function omadaAuthorize(c, ctx, minutes) {
  const unit = c.time_unit === "ms" ? 1 : 1000; // v5 docs: microseconds
  const expiry = (Date.now() + minutes * 60000) * unit;
  const body = ctx.gatewayMac
    ? { clientMac: ctx.clientMac, gatewayMac: ctx.gatewayMac, vid: ctx.vid, site: ctx.site, time: expiry, authType: 4 }
    : { clientMac: ctx.clientMac, apMac: ctx.apMac, ssidName: ctx.ssidName, radioId: Number(ctx.radioId || 0), site: ctx.site, time: expiry, authType: 4 };
  if (ctx.clientIp) body.clientIp = ctx.clientIp;
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = (attempt === 0 && sessions.get(c.id)) || await omadaLogin(c);
    const r = await request(`${c.base_url}/${s.cid}/api/v2/hotspot/extPortal/auth`, {
      method: "POST", body, headers: { "Csrf-Token": s.token, Cookie: s.cookie },
    });
    if (r.json?.errorCode === 0) return { ok: true };
    if (attempt === 0 && (r.status === 401 || r.status === 403 || [-1, -1200, -1201, -1005].includes(r.json?.errorCode))) { sessions.delete(c.id); continue; }
    return { ok: false, error: `Omada: ${r.json?.msg || "authorization failed"} (${r.json?.errorCode ?? r.status})` };
  }
  return { ok: false, error: "Omada: authorization failed" };
}

// ─── UniFi (Network application, UniFi OS or classic controller) ──
async function unifiLogin(c) {
  const password = openSecret(c.secret) || "";
  // UniFi OS consoles (UDM, Cloud Gateway, Cloud Key Gen2+).
  let r = await request(`${c.base_url}/api/auth/login`, { method: "POST", body: { username: c.username, password, remember: true } });
  if (r.status === 200 && r.cookies.length) {
    const s = { prefix: "/proxy/network", cookie: r.cookies.join("; "), csrf: r.headers["x-csrf-token"] || r.headers["x-updated-csrf-token"] || "" };
    sessions.set(c.id, s); return s;
  }
  // Classic self-hosted controller (port 8443).
  r = await request(`${c.base_url}/api/login`, { method: "POST", body: { username: c.username, password } });
  if (r.status === 200 && r.json?.meta?.rc === "ok") {
    const csrf = (r.cookies.find((x) => x.startsWith("csrf_token=")) || "").split("=")[1] || "";
    const s = { prefix: "", cookie: r.cookies.join("; "), csrf };
    sessions.set(c.id, s); return s;
  }
  throw new Error(`UniFi refused the login (${r.json?.meta?.msg || r.status}). Use a local admin account (not a ui.com sign-in with 2FA).`);
}

async function unifiCmd(c, site, payload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = (attempt === 0 && sessions.get(c.id)) || await unifiLogin(c);
    const r = await request(`${c.base_url}${s.prefix}/api/s/${encodeURIComponent(site || c.site || "default")}/cmd/stamgr`, {
      method: "POST", body: payload, headers: { Cookie: s.cookie, ...(s.csrf ? { "X-CSRF-Token": s.csrf } : {}) },
    });
    if (r.json?.meta?.rc === "ok") return { ok: true };
    if (attempt === 0 && (r.status === 401 || r.status === 403)) { sessions.delete(c.id); continue; }
    return { ok: false, error: `UniFi: ${r.json?.meta?.msg || "command failed"} (${r.status})` };
  }
  return { ok: false, error: "UniFi: command failed" };
}

// ─── brand-neutral API ────────────────────────────────────────────
export async function loadController(id) {
  return db.prepare("SELECT * FROM controllers WHERE id = ?").get(id);
}

/** Checks address and credentials. Returns { ok, version?, omadacId?, error? }. */
export async function testController(c) {
  try {
    if (c.brand === "omada") {
      const info = await omadaInfo(c);
      await omadaLogin({ ...c, omadac_id: info.omadacId, id: c.id || "test" });
      if (!c.id) sessions.delete("test");
      return { ok: true, omadacId: info.omadacId, version: `Omada ${info.version}`.trim() };
    }
    if (c.brand === "unifi") {
      const s = await unifiLogin({ ...c, id: c.id || "test" });
      if (!c.id) sessions.delete("test");
      return { ok: true, version: s.prefix ? "UniFi OS" : "UniFi Network" };
    }
    return { ok: false, error: "Unknown brand" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Lets a phone online for `minutes`. plan: { bandwidth (Mbps), data_mb }. */
export async function authorizeClient(c, ctx, minutes, plan = {}) {
  minutes = Math.max(1, Math.ceil(minutes));
  try {
    if (c.brand === "omada") return await omadaAuthorize(c, ctx, minutes);
    if (c.brand === "unifi") {
      const p = { cmd: "authorize-guest", mac: macColon(ctx.clientMac), minutes };
      const kbps = Number(plan.bandwidth) > 0 ? Math.round(Number(plan.bandwidth) * 1000) : 0;
      if (kbps) { p.up = kbps; p.down = kbps; }
      if (Number(plan.data_mb) > 0) p.bytes = Number(plan.data_mb); // MB
      if (ctx.apMac) p.ap_mac = macColon(ctx.apMac);
      return await unifiCmd(c, ctx.site, p);
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: "Unknown brand" };
}

/** Cuts a phone off now. Omada's operator API has no call for this: the
 *  time given at login simply runs out, so { ok: true, deferred: true }. */
export async function unauthorizeClient(c, ctx) {
  try {
    if (c.brand === "unifi") return await unifiCmd(c, ctx.site, { cmd: "unauthorize-guest", mac: macColon(ctx.clientMac) });
    if (c.brand === "omada") return { ok: true, deferred: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: "Unknown brand" };
}

/** Cheap "is it there?" check for the online/offline status. */
export async function pingController(c) {
  try {
    if (c.brand === "omada") { await omadaInfo(c); return true; }
    const r = await request(`${c.base_url}/status`, { timeoutMs: 8000 });
    if (r.status < 500) return true;
    const r2 = await request(`${c.base_url}/`, { timeoutMs: 8000 });
    return r2.status < 500;
  } catch { return false; }
}

export const _test = { privateIp, cleanBaseUrl, macColon };

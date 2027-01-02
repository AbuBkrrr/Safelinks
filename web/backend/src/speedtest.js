// Speed test served by SafeLinks itself, for the homepage:
//   GET  /api/speedtest/ping       tiny reply, for latency
//   GET  /api/speedtest/download   ?bytes=N random bytes (max 25 MB)
//   POST /api/speedtest/upload     reads and discards the body (max 30 MB)
// Handled before the JSON router so data streams without being buffered.
// Each visitor (by IP) is limited to 1 GB per 10 minutes (about 4 tests; a test uses at most ~210 MB), so nobody can
// use it to burn the hosting's bandwidth.
import crypto from "node:crypto";

const CHUNK = crypto.randomBytes(1 << 20); // random, so nothing can compress it
const MAX_DOWN = 25 << 20, MAX_UP = 30 << 20, BUDGET = 1000 << 20, WINDOW = 10 * 60e3;
const usage = new Map();

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "?";
}
// The visitor's allowance; null once it's used up. Only bytes actually
// sent or received count, so a test stopped early costs only what it used.
function allowance(req) {
  const ip = clientIp(req), now = Date.now();
  let u = usage.get(ip);
  if (!u || now - u.start > WINDOW) { u = { start: now, used: 0 }; usage.set(ip, u); }
  if (usage.size > 5000) for (const [k, v] of usage) if (now - v.start > WINDOW) usage.delete(k);
  return u.used < BUDGET ? u : null;
}
const NOCACHE = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", "Access-Control-Allow-Origin": "*" };

export function handleSpeedtest(req, res, pathname) {
  if (!pathname.startsWith("/api/speedtest/")) return false;
  const what = pathname.slice("/api/speedtest/".length);
  if (what === "ping") {
    res.writeHead(200, { ...NOCACHE, "Content-Type": "application/json" });
    res.end(`{"t":${Date.now()}}`);
    return true;
  }
  if (what === "download" && (req.method === "GET" || req.method === "HEAD")) {
    const want = Math.min(MAX_DOWN, Math.max(1, Number(new URL(req.url, "http://x").searchParams.get("bytes")) || (8 << 20)));
    const u = allowance(req);
    if (!u) { res.writeHead(429, { ...NOCACHE, "Content-Type": "application/json" }); res.end('{"error":"Too many tests, try again in a few minutes"}'); return true; }
    res.writeHead(200, { ...NOCACHE, "Content-Type": "application/octet-stream", "Content-Length": want, "Content-Encoding": "identity" });
    if (req.method === "HEAD") { res.end(); return true; }
    let left = want;
    const pump = () => {
      while (left > 0) {
        const n = Math.min(left, CHUNK.length); left -= n; u.used += n;
        if (!res.write(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n))) return res.once("drain", pump);
      }
      res.end();
    };
    req.on("close", () => { left = 0; });
    pump();
    return true;
  }
  if (what === "upload" && req.method === "POST") {
    const u = allowance(req);
    if (!u) {
      res.writeHead(429, { ...NOCACHE, "Content-Type": "application/json" }); res.end('{"error":"Too many tests, try again in a few minutes"}');
      req.resume(); return true;
    }
    let got = 0;
    req.on("data", (c) => { got += c.length; u.used += c.length; if (got > MAX_UP) req.destroy(); });
    req.on("end", () => { res.writeHead(200, { ...NOCACHE, "Content-Type": "application/json" }); res.end(`{"bytes":${got}}`); });
    req.on("error", () => {});
    return true;
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...NOCACHE, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type" }); res.end(); return true;
  }
  res.writeHead(404, { "Content-Type": "application/json" }); res.end('{"error":"Not found"}');
  return true;
}

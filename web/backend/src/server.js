import http from "node:http";
import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import zlib from "node:zlib";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { migrate, seed, pool } from "./db.js";
import { handleSpeedtest } from "./speedtest.js";
import { startScheduler } from "./jobs.js";
import { createRouter, json } from "./http.js";
import { UPLOADS_DIR } from "./uploads.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerPortalRoutes } from "./routes/portal.js";
import { registerSuperAdminRoutes } from "./routes/superAdmin.js";
import { registerResellerRoutes } from "./routes/reseller.js";
import { registerRouterRoutes } from "./routes/router.js";
import { licenseMiddleware } from "./modules/license-manager.js";
import { accountGate } from "./accountGate.js";
import { registerAgentRoutes } from "./routes/agent.js";
import { registerSetupRoutes } from "./routes/setup.js";
import { registerControllerRoutes } from "./routes/controllers.js";
import { registerCustomerRoutes } from "./routes/customer.js";
import { registerGrowthRoutes } from "./routes/growth.js";
import { registerMarketingRoutes, migrateMarketing } from "./routes/marketing.js";
import { registerRadiusRoutes } from "./routes/radius.js";
import { registerInstallerRoutes } from "./routes/installer.js";
import { registerInstallerPlanConfigRoutes } from "./routes/installerPlanConfig.js";
import { registerVerifyRoutes } from "./routes/verify.js";
import { registerPlanPricesRoutes, registerPublicPlansRoutes, clearPublicPlansCache } from "./routes/planPrices.js";
import { registerPaymentRoutes } from ".\/routes\/payments.js";

const UPLOAD_CONTENT_TYPES = {
  ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".pdf": "application/pdf",
  ".webm": "audio/webm", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
};

// Paths that never require a license check.
// Rationale:
//   /health        → monitoring endpoints must always respond
//   /api/auth/*    → users must be able to log in before a licence is verified
//   /api/portal/*  → captive-portal signup must work for end-users
//   /uploads/*     → public static content for authenticated pages
const LICENSE_EXEMPT_PREFIXES = [
  "/health",
  "/api/auth/",
  "/api/portal/",
  "/api/mkt/",
  "/api/setup/",
  "/api/renew/",
  "/uploads/",
  "/downloads/",
];

function isLicenseExempt(pathname) {
  return LICENSE_EXEMPT_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(p)
  );
}

// Static file serving for uploaded receipts (see uploads.js). Handled
// directly here rather than through the JSON-only router above — this
// is the one place the backend streams a binary file back out. Guards
// against path traversal by resolving against UPLOADS_DIR and
// rejecting anything that escapes it (a filename like "../../etc/passwd"
// would resolve outside the directory and get rejected below).
// Optional: serve the built website from this same process (single-app
// hosting such as cPanel "Setup Node.js App"). On the VPS nginx does this
// instead. Set FRONTEND_DIR, or put the built site in <app>/public.
const FRONTEND_DIR = (() => {
  const d = process.env.FRONTEND_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
  return existsSync(path.join(d, "index.html")) ? path.resolve(d) : null;
})();
const FRONTEND_TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8", ".map": "application/json", ".wasm": "application/wasm", ".mp3": "audio/mpeg",
};
async function serveFrontend(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = "/"; }
  let file = path.join(FRONTEND_DIR, rel);
  if (file !== FRONTEND_DIR && !file.startsWith(FRONTEND_DIR + path.sep)) file = path.join(FRONTEND_DIR, "index.html");
  let info = await stat(file).catch(() => null);
  if (info && info.isDirectory()) { file = path.join(file, "index.html"); info = await stat(file).catch(() => null); }
  if (!info || !info.isFile()) {
    // A missing asset is a real 404; any other path is a page of the app.
    if (path.extname(rel) && rel !== "/") { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    file = path.join(FRONTEND_DIR, "index.html"); info = await stat(file);
  }
  const ext = path.extname(file).toLowerCase();
  const headers = {
    "Content-Type": FRONTEND_TYPES[ext] || "application/octet-stream",
    "Cache-Control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : ext === ".html" ? "no-cache" : "public, max-age=3600",
    Vary: "Accept-Encoding",
  };
  // Text files go out compressed (about a quarter of the size), which
  // matters most on mobile data. Compressed once, then kept in memory.
  const enc = COMPRESSIBLE.has(ext) && info.size > 1024 ? pickEncoding(req.headers["accept-encoding"]) : null;
  if (enc) {
    const body = await compressedFile(file, info, enc);
    res.writeHead(200, { ...headers, "Content-Encoding": enc, "Content-Length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  res.writeHead(200, { ...headers, "Content-Length": info.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".webmanifest", ".txt", ".map", ".xml"]);
function pickEncoding(accept = "") {
  if (/\bbr\b/.test(accept)) return "br";
  if (/\bgzip\b/.test(accept)) return "gzip";
  return null;
}
const compressedCache = new Map();
async function compressedFile(file, info, enc) {
  const key = `${enc}:${file}:${info.mtimeMs}:${info.size}`;
  let p = compressedCache.get(key);
  if (!p) {
    p = readFile(file).then((buf) => enc === "br"
      ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } })
      : zlib.gzipSync(buf, { level: 9 }));
    compressedCache.set(key, p);
    p.catch(() => compressedCache.delete(key));
  }
  return p;
}

async function serveUpload(req, res, pathname) {
  const requested = decodeURIComponent(pathname.replace(/^\/uploads\//, ""));
  const resolved = path.join(UPLOADS_DIR, requested);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    json(res, 400, { error: "Invalid path" });
    return;
  }
  try {
    const info = await stat(resolved);
    if (!info.isFile()) throw new Error("not a file");
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": UPLOAD_CONTENT_TYPES[ext] || "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "private, max-age=3600",
    });
    createReadStream(resolved).pipe(res);
  } catch {
    json(res, 404, { error: "File not found" });
  }
}

async function main() {
  // Fail fast and loudly if Postgres isn't reachable yet, instead of
  // starting the HTTP server and returning cryptic errors on the first
  // request. Useful in Docker Compose where the app container can start
  // slightly before Postgres finishes its own init.
  const MAX_ATTEMPTS = 15;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await pool.query("SELECT 1");
      break;
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) {
        console.error(`Could not connect to Postgres after ${MAX_ATTEMPTS} attempts:`, err.message);
        process.exit(1);
      }
      console.log(`Waiting for Postgres... (attempt ${attempt}/${MAX_ATTEMPTS})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  await migrate();
  const { runAuthUpgradeMigration, runInstallerMigration, runInstallerPlanMigration, runPlanPricesMigration } = await import("./db.js");
  await runAuthUpgradeMigration();
  await runInstallerMigration();
  await migrateMarketing();
  const seedResult = await seed();
  const { ensureSuperAdmin } = await import("./db.js");
  const sa = await ensureSuperAdmin();
  if (sa.configured) console.log(`Super admin: ${sa.email} (from SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD)`);
  const { lockDemoAccounts } = await import("./db.js");
  const locked = await lockDemoAccounts();
  if (locked) console.log(`Locked ${locked} demo reseller account(s) (production).`);
  await runInstallerPlanMigration();
  await runPlanPricesMigration();
  startScheduler();

  const router = createRouter();
  registerAuthRoutes(router);
  registerPortalRoutes(router);
  registerSuperAdminRoutes(router);
  registerResellerRoutes(router);
  registerRouterRoutes(router);
  registerAgentRoutes(router);
  registerSetupRoutes(router);
  registerControllerRoutes(router);
  registerCustomerRoutes(router);
  registerGrowthRoutes(router);
  registerMarketingRoutes(router);
registerRadiusRoutes(router);
  registerInstallerRoutes(router);
  registerInstallerPlanConfigRoutes(router);
  registerPlanPricesRoutes(router);
  registerPublicPlansRoutes(router);
  registerPaymentRoutes(router);
  registerVerifyRoutes(router);

  router.get("/health", async (req, res, { query }) => {
    if (query?.db !== "1") return json(res, 200, { ok: true, service: "safelinks-backend" });
    // Time to the database and back, from this server (3 tries).
    const times = [];
    for (let i = 0; i < 3; i++) { const t = Date.now(); await pool.query("SELECT 1"); times.push(Date.now() - t); }
    return json(res, 200, { ok: true, dbRoundTripMs: times });
  });

  const statsBuf = new Map();
  setInterval(() => {
    for (const [bucket, s] of statsBuf) {
      statsBuf.delete(bucket);
      pool.query(
        "INSERT INTO api_stats (id, window_start, total_calls, error_calls, total_ms, max_ms) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET total_calls = api_stats.total_calls + $3, error_calls = api_stats.error_calls + $4, total_ms = api_stats.total_ms + $5, max_ms = GREATEST(api_stats.max_ms, $6)",
        ["b" + bucket, bucket, s.calls, s.errors, s.ms, s.max]
      ).catch(() => {});
    }
  }, 30000).unref();

  // Shared hosting (Passenger) puts the app to sleep after a few quiet
  // minutes, and the next visitor waits ~10 s while it starts again. A
  // request to our own public address every 4 minutes keeps it awake.
  const selfUrl = (process.env.APP_URL || "").replace(/\/$/, "");
  if (/^https:\/\//.test(selfUrl) && !/localhost|127\.0\.0\.1/.test(selfUrl)) {
    setInterval(() => { fetch(selfUrl + "/health", { signal: AbortSignal.timeout(20000) }).catch(() => {}); }, 4 * 60000).unref();
  }

  const PORT = process.env.PORT || 4000;
  const server = http.createServer((req, res) => {
    /* __api_stats_injected */
    // Counted in memory and written once every 30 s (not one database write per request).
    const __t0 = Date.now();
    res.on("finish", () => {
      try {
        const bucket = Math.floor(Date.now() / 60000) * 60000;
        const s = statsBuf.get(bucket) || { calls: 0, errors: 0, ms: 0, max: 0 };
        const ms = Date.now() - __t0;
        s.calls++; if (res.statusCode >= 400) s.errors++; s.ms += ms; s.max = Math.max(s.max, ms);
        statsBuf.set(bucket, s);
      } catch (_) {}
    });
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/speedtest/") && handleSpeedtest(req, res, pathname)) return;
    // Any Super Admin change may touch plans, prices or the currency.
    if (req.method !== "GET" && pathname.startsWith("/api/admin/")) clearPublicPlansCache();

    // The website itself, when this process also hosts it (cPanel).
    if (FRONTEND_DIR && (req.method === "GET" || req.method === "HEAD") && !/^\/(api|uploads|downloads|health|hotspot|guest)(\/|$)/.test(pathname)) {
      return serveFrontend(req, res, pathname).catch(() => { if (!res.headersSent) json(res, 500, { error: "Internal server error" }); });
    }

    // Static uploads bypass both the JSON router and the licence check.
    if (req.method === "GET" && pathname.startsWith("/uploads/")) {
      return serveUpload(req, res, pathname);
    }

    // Static downloads (installer exe) bypass both the JSON router and the licence check.
    if (req.method === "GET" && pathname.startsWith("/downloads/")) {
      const requested = decodeURIComponent(pathname.replace(/^\/downloads\//, ""));
      const downloadsDir = path.join(process.cwd(), "downloads");
      const resolved = path.join(downloadsDir, requested);
      if (!resolved.startsWith(downloadsDir + path.sep)) {
        json(res, 400, { error: "Invalid path" });
        return;
      }
      (async () => {
        try {
          const info = await stat(resolved).catch(() => null);
          // Apps ship with the server. DOWNLOADS_BASE may point at a public
          // mirror; without one a missing file is a plain 404 (the GitHub
          // repo is private, so redirecting there only showed GitHub's 404).
          if (!info || !info.isFile()) {
            if (process.env.DOWNLOADS_BASE) {
              const base = process.env.DOWNLOADS_BASE.replace(/\/$/, "");
              res.writeHead(302, { Location: `${base}/${encodeURIComponent(path.basename(requested))}` });
              return res.end();
            }
            return json(res, 404, { error: "This download isn't available yet" });
          }
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": info.size,
            "Content-Disposition": `attachment; filename="${requested}"`,
            "Cache-Control": "public, max-age=86400",
          });
          createReadStream(resolved).pipe(res);
        } catch {
          json(res, 404, { error: "File not found" });
        }
      })();
      return;
    }

    // Suspended / expired resellers: read-only + renew, no new sales.
    accountGate(req, res, pathname).then((blocked) => {
      if (blocked) return;
      // Public / unauthenticated routes bypass the licence check entirely.
      if (isLicenseExempt(pathname)) {
        return router.handle(req, res);
      }
      // Everything else requires a valid licence (in enforce mode).
      // In soft mode (default), licenseMiddleware logs a warning and lets
      // the request through anyway — see modules/license-manager.js.
      licenseMiddleware(req, res, () => router.handle(req, res));
    }).catch((err) => {
      console.error("accountGate failed:", err.message);
      if (!res.headersSent) json(res, 500, { error: "Internal server error" });
    });
  });

  server.listen(PORT, () => {
    if (FRONTEND_DIR) console.log(`Serving the website from ${FRONTEND_DIR}`);
    const enforce =
      String(process.env.SAFELINKS_LICENSE_ENFORCE || "false").toLowerCase() === "true";
    console.log(`SAFE_Links backend listening on http://localhost:${PORT}`);
    console.log(
      seedResult.seeded
        ? "Database seeded with demo data."
        : seedResult.skipped === "production"
          ? "Production mode: no demo data (license plans and settings ensured)."
          : "Database already had data — skipped seeding."
    );
    if (seedResult.seeded) {
      console.log("Demo logins: admin@safelinks.io / admin123  (super admin)");
      console.log("             admin@nairobitech.io / reseller123  (reseller)");
    }
    console.log(`License enforcement: ${enforce ? "ON (hard mode)" : "OFF (soft mode — logs only)"}`);
  });
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});



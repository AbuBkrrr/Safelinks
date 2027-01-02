// Startup file for cPanel "Setup Node.js App" (Phusion Passenger loads a
// CommonJS file; the app itself is an ES module). Reads settings from
// .env next to this file, so you edit one file instead of typing each
// variable into cPanel. Variables set in cPanel's own screen win.
const fs = require("node:fs");
const path = require("node:path");

const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
process.env.NODE_ENV = process.env.NODE_ENV || "production";
process.chdir(__dirname); // downloads/ and uploads/ live next to this file

import("./src/server.js").catch((err) => {
  console.error("SAFE_Links failed to start:", err);
  process.exit(1);
});

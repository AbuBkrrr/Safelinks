// Auth utilities — no external deps.
// Password hashing: Node's built-in scrypt (a real, slow, salted KDF —
// not a toy). JWT: a minimal hand-rolled HS256 implementation, since
// jsonwebtoken isn't installable in this environment; the wire format
// (header.payload.signature, base64url, HMAC-SHA256) is identical to
// the real spec, so swapping in `jsonwebtoken` later is a drop-in.

import { scryptSync, randomBytes, timingSafeEqual, createHmac, createHash, createCipheriv, createDecipheriv } from "node:crypto";

const JWT_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
  ? process.env.JWT_SECRET
  : process.env.NODE_ENV === "production"
    ? (console.error("[auth] JWT_SECRET missing or short: using a random one (everyone must log in again after each restart)"), (await import("node:crypto")).randomBytes(48).toString("hex"))
    : "SAFELINKS-dev-secret-change-in-production";
const TOKEN_TTL_SECONDS = 12 * 60 * 60; // 12 hours

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

// Security-question answers use the same hashPassword/verifyPassword
// scrypt machinery as real passwords (a real, slow, salted KDF — not
// stored in the clear), but normalized first: trimmed and lowercased,
// so "Nairobi", "nairobi ", and "NAIROBI" all verify as the same
// answer. Passwords are NOT normalized this way (case matters there);
// this normalization is specific to recall-based secret answers, where
// forcing exact casing/whitespace just locks people out of their own
// account for no security benefit.
export function normalizeAnswer(answer) {
  return String(answer || "").trim().toLowerCase();
}
export function hashAnswer(answer) {
  return hashPassword(normalizeAnswer(answer));
}
export function verifyAnswer(answer, stored) {
  return verifyPassword(normalizeAnswer(answer), stored);
}

function b64url(input) {
  return Buffer.from(input).toString("base64url");
}
function b64urlJSON(obj) {
  return b64url(JSON.stringify(obj));
}

export function signToken(payload, ttlSeconds = TOKEN_TTL_SECONDS) {
  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + ttlSeconds };
  const headerPart = b64urlJSON(header);
  const payloadPart = b64urlJSON(body);
  const signature = createHmac("sha256", JWT_SECRET).update(`${headerPart}.${payloadPart}`).digest("base64url");
  return `${headerPart}.${payloadPart}.${signature}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signature] = parts;
  const expected = createHmac("sha256", JWT_SECRET).update(`${headerPart}.${payloadPart}`).digest("base64url");
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (payload.exp && Math.floor(Date.now() / 1000) > payload.exp) return null;
  // Single-purpose tokens (e.g. the 5-minute "password OK, now the 2FA code"
  // ticket) never work as a login session.
  if (payload.purpose) return null;
  return payload;
}

/** A short-lived token that is only valid for one purpose, e.g. "2fa". */
export function signPurposeToken(purpose, payload, ttlSeconds) {
  return signToken({ ...payload, purpose }, ttlSeconds);
}
export function verifyPurposeToken(token, purpose) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const expected = createHmac("sha256", JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest("base64url");
  const a = Buffer.from(parts[2]), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let p; try { p = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); } catch { return null; }
  if (!p || p.purpose !== purpose) return null;
  if (!p.exp || Math.floor(Date.now() / 1000) > p.exp) return null;
  return p;
}

// ---- Two-factor (TOTP, RFC 6238: Google Authenticator, Authy, Microsoft Authenticator) ----
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newTotpSecret() {
  const bytes = randomBytes(20); let bits = "", out = "";
  for (const x of bytes) bits += x.toString(2).padStart(8, "0");
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function b32decode(s) {
  let bits = "";
  for (const c of String(s).replace(/[\s=]/g, "").toUpperCase()) { const v = B32.indexOf(c); if (v < 0) return null; bits += v.toString(2).padStart(5, "0"); }
  const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function hotp(key, counter) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", key).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, "0");
}
/** Returns the matching 30-second time step (to block reuse), or null. Allows one step of clock drift. */
export function checkTotp(secret, code, now = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const key = b32decode(secret); if (!key) return null;
  const step = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) {
    const exp = Buffer.from(hotp(key, step + d)), got = Buffer.from(c);
    if (timingSafeEqual(exp, got)) return step + d;
  }
  return null;
}
export function totpCode(secret, now = Date.now()) { return hotp(b32decode(secret), Math.floor(now / 30000)); }

// The 2FA secret is stored encrypted (AES-256-GCM) so a copy of the database alone can't generate codes.
function boxKey() { return createHash("sha256").update(`totp:${process.env.TOTP_KEY || JWT_SECRET}`).digest(); }
export function sealSecret(plain) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", boxKey(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${enc.toString("base64")}`;
}
export function openSecret(sealed) {
  try {
    const [v, iv, tag, enc] = String(sealed || "").split(":"); if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", boxKey(), Buffer.from(iv, "base64")); d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
  } catch { return null; }
}

/** Express-less middleware: reads Authorization header, verifies, and
 *  optionally enforces a role. Returns the decoded payload or null —
 *  the caller (router) is responsible for responding 401/403. */
export function authenticate(req, requiredRole) {
  const header = req.headers["authorization"] || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return { ok: false, status: 401, error: "Missing or invalid token" };
  if (requiredRole && payload.role !== requiredRole) {
    return { ok: false, status: 403, error: `Requires role: ${requiredRole}` };
  }
  return { ok: true, user: payload };
}

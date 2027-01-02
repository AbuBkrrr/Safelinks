import * as paystack from "../payments/paystack.js";
// Reseller identity: a WhatsApp number and an email, each confirmed with a
// one-time code and each usable by ONE SafeLinks account. This makes opening
// a fresh account to walk away from unpaid pay-as-you-go fees much harder.
import crypto from "node:crypto";
import { db, id } from "../db.js";
import { json } from "../http.js";
import { authenticate } from "../auth.js";
import { normalizePhone, sendOtp, whatsappConfigured } from "../notify.js";
import { sendEmail, emailConfigured } from "../email.js";
import { rateLimitByKey } from "../rateLimit.js";

const TTL = 10 * 60000;
const hash = (rid, code) => crypto.createHash("sha256").update(`${rid}:${code}`).digest("hex");

/** What this reseller still has to verify (only checks we can deliver). */
export async function verificationState(resellerId) {
  const r = await db.prepare("SELECT email, email_verified, phone, phone_verified, verified_phone, paystack_subaccount, payout_account_name FROM resellers WHERE id = ?").get(resellerId);
  if (!r) return null;
  const phoneRequired = whatsappConfigured();
  const emailRequired = emailConfigured();
  const emailOk = !!r.email_verified;
  const phoneOk = !!r.phone_verified && !!r.verified_phone;
  // Every reseller's customer payments split through their own Paystack
  // subaccount, so a payout bank account is required once Paystack is on.
  const payoutRequired = paystack.isEnabled();
  const payoutOk = !!r.paystack_subaccount;
  return {
    email: r.email, phone: r.verified_phone || r.phone || "",
    emailVerified: emailOk, phoneVerified: phoneOk,
    emailRequired, phoneRequired,
    payoutRequired, payoutDone: payoutOk, payoutAccountName: r.payout_account_name || null,
    complete: (emailOk || !emailRequired) && (phoneOk || !phoneRequired) && (payoutOk || !payoutRequired),
  };
}

function reseller(req, res) {
  const a = authenticate(req, "reseller");
  if (!a.ok) { json(res, a.status, { error: a.error }); return null; }
  return a.user.resellerId || a.user.sub;
}

export function registerVerifyRoutes(router) {
  router.get("/api/reseller/verification", async (req, res) => {
    const rid = reseller(req, res); if (!rid) return;
    json(res, 200, await verificationState(rid));
  });

  router.post("/api/reseller/verify/send", async (req, res, { body }) => {
    const rid = reseller(req, res); if (!rid) return;
    const channel = body?.channel === "email" ? "email" : "phone";
    if (await rateLimitByKey(res, `verify-send:${rid}:${channel}`, { max: 5, windowMs: 60 * 60000 })) return;
    const r = await db.prepare("SELECT email, phone, company_name FROM resellers WHERE id = ?").get(rid);
    let target;
    if (channel === "phone") {
      target = normalizePhone(body?.phone || r.phone);
      if (!target) return json(res, 400, { error: "Enter a valid WhatsApp number, e.g. 08031234567" });
      const taken = await db.prepare("SELECT id FROM resellers WHERE verified_phone = ? AND id <> ?").get(target, rid);
      if (taken) return json(res, 409, { error: "This number is already used by another SafeLinks account. Each account needs its own number." });
      if (await rateLimitByKey(res, `verify-send-to:${target}`, { max: 5, windowMs: 60 * 60000 })) return;
    } else {
      target = String(r.email || "").toLowerCase();
      if (!target) return json(res, 400, { error: "No email on this account" });
    }
    const code = String(crypto.randomInt(100000, 1000000));
    const now = Date.now();
    await db.prepare("DELETE FROM verify_codes WHERE reseller_id = ? AND channel = ?").run(rid, channel);
    await db.prepare("INSERT INTO verify_codes (id,reseller_id,channel,target,code_hash,attempts,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(id("vc"), rid, channel, target, hash(rid, code), 0, now + TTL, now);
    if (channel === "phone") {
      const s = await sendOtp(target, code, rid);
      if (!s.sent) return json(res, 502, { error: "We couldn't send the WhatsApp message. Check the number and try again in a minute." });
      return json(res, 200, { ok: true, sentTo: target, via: s.via });
    }
    const m = await sendEmail({ to: target, subject: "Your SafeLinks verification code",
      text: `Hello ${r.company_name || ""},\n\nYour SafeLinks verification code is ${code}\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.\n\nSafeLinks` });
    if (!m.sent) return json(res, 502, { error: "We couldn't send the email. Try again in a minute." });
    if (process.env.NODE_ENV !== "production") console.log(`[verify] email code for ${target}: ${code}`);
    json(res, 200, { ok: true, sentTo: target });
  });

  router.post("/api/reseller/verify/confirm", async (req, res, { body }) => {
    const rid = reseller(req, res); if (!rid) return;
    const channel = body?.channel === "email" ? "email" : "phone";
    const code = String(body?.code || "").replace(/\D/g, "");
    const row = await db.prepare("SELECT * FROM verify_codes WHERE reseller_id = ? AND channel = ?").get(rid, channel);
    if (!row || Number(row.expires_at) < Date.now()) return json(res, 400, { error: "That code has expired. Send a new one." });
    if (Number(row.attempts) >= 5) return json(res, 429, { error: "Too many wrong codes. Send a new one." });
    const a = Buffer.from(hash(rid, code)), b = Buffer.from(row.code_hash);
    if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) {
      await db.prepare("UPDATE verify_codes SET attempts = attempts + 1 WHERE id = ?").run(row.id);
      return json(res, 400, { error: "Wrong code" });
    }
    await db.prepare("DELETE FROM verify_codes WHERE id = ?").run(row.id);
    if (channel === "email") {
      await db.prepare("UPDATE resellers SET email_verified = TRUE WHERE id = ?").run(rid);
    } else {
      try {
        await db.prepare("UPDATE resellers SET phone_verified = TRUE, verified_phone = ?, phone = ? WHERE id = ?").run(row.target, row.target, rid);
      } catch (e) {
        return json(res, 409, { error: "This number is already used by another SafeLinks account." });
      }
    }
    json(res, 200, { ok: true, ...(await verificationState(rid)) });
  });
}

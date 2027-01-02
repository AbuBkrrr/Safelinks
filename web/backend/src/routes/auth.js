import { randomBytes, createHash } from "node:crypto";
import https from "node:https";
import { db, id, genCode } from "../db.js";
import { hashPassword, verifyPassword, signToken, hashAnswer, verifyAnswer, authenticate, signPurposeToken, verifyPurposeToken, newTotpSecret, checkTotp, sealSecret, openSecret } from "../auth.js";
import { json } from "../http.js";
import { rateLimitByIp, rateLimitByKey } from "../rateLimit.js";
import { sendEmail } from "../email.js";

// Preset options shown in the Signup form's security-question dropdown
// (it also allows a custom question — see routes/auth.js signup
// handler, which accepts any non-empty string here). Exported so the
// frontend and backend can't drift out of sync on the canned list.
export const SECURITY_QUESTIONS = [
  "What city were you born in?",
  "What was your first pet's name?",
  "What is your mother's maiden name?",
  "What was the name of your first school?",
  "What is your favorite childhood nickname?",
];

const DEFAULT_COLORS = ["#667eea", "#764ba2", "#48bb78", "#f6ad55", "#4299e1"];

// Reset tokens need a deterministic lookup hash, not hashPassword's
// salted scrypt (that's the right choice for passwords/API keys, which
// are always verified against ONE known row — but a reset token has to
// be looked UP by its hash, and a fresh scryptSync call generates a new
// random salt every time, so hashing the same raw token twice never
// matches. SHA-256 is fine here specifically because the token itself
// is 256 bits of real randomness, not a low-entropy secret like a
// password — there's no rainbow-table risk to salt against.
const hashToken = (raw) => createHash("sha256").update(raw).digest("hex");

// Self-referral guard: catches the classic Gmail-style abuse where
// someone refers "someone else" who is actually themselves under a
// trick address — "jane.doe@gmail.com" referring "janedoe+bonus@gmail.com"
// — by stripping dots and any +tag from the local part before
// comparing.
function normalizeEmailForSelfReferralCheck(email) {
  const [local, domain] = String(email || "").trim().toLowerCase().split("@");
  if (!domain) return String(email || "").trim().toLowerCase();
  return `${local.split("+")[0].replace(/\./g, "")}@${domain}`;
}

// === CONFIG: Email verification + Google OAuth =============================
const APP_URL = process.env.APP_URL || "https://safelinks.com.ng";
const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

// === HELPERS: Email verification ===========================================
async function issueVerificationToken(resellerId, email) {
  const rawToken = randomBytes(32).toString("hex");
  const now = Date.now();
  // Invalidate any existing pending tokens for this user
  await db.prepare(
    "UPDATE email_verifications SET used_at = ? WHERE user_type = ? AND user_id = ? AND used_at IS NULL"
  ).run(now, "reseller", resellerId);
  await db.prepare(
    "INSERT INTO email_verifications (id,user_type,user_id,email,token_hash,expires_at,created_at) VALUES (?,?,?,?,?,?,?)"
  ).run(id("ev"), "reseller", resellerId, email, hashToken(rawToken), now + EMAIL_VERIFY_TTL_MS, now);
  return rawToken;
}

async function sendVerificationEmail(resellerId, email, companyName) {
  try {
    const rawToken = await issueVerificationToken(resellerId, email);
    const link = `${APP_URL}/verify-email?token=${rawToken}`;
    const text = [
      `Welcome to SafeLinks, ${companyName}!`,
      ``,
      `Please verify your email address by opening the link below:`,
      ``,
      link,
      ``,
      `This link expires in 24 hours. After verifying, you'll be able to log in to your full dashboard.`,
      ``,
      `If you didn't create this account, you can safely ignore this email.`,
    ].join("\n");
    await sendEmail({ to: email, subject: "Verify your SafeLinks account", text });
    return { sent: true };
  } catch (err) {
    console.error("sendVerificationEmail failed:", err.message);
    return { sent: false, error: err.message };
  }
}

// === HELPERS: Google OAuth (verify ID token from frontend) =================
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    https.get(
      { hostname: u.hostname, path: u.pathname + u.search, headers: { Accept: "application/json" } },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try { resolve(JSON.parse(raw)); } catch { resolve({ error: raw }); }
        });
      }
    ).on("error", reject);
  });
}

async function verifyGoogleIdToken(idToken) {
  // Google's tokeninfo endpoint validates signature, expiry, and audience
  // in a single GET. Sufficient for production use with the client ID check.
  const info = await httpsGet(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (info.error || !info.email) return null;
  // Ensure the token was minted for OUR client, not someone else's app.
  if (GOOGLE_CLIENT_ID && info.aud !== GOOGLE_CLIENT_ID) {
    console.error("Google token audience mismatch:", info.aud, "expected:", GOOGLE_CLIENT_ID);
    return null;
  }
  return {
    googleId: info.sub,
    email: String(info.email).toLowerCase(),
    emailVerified: info.email_verified === "true" || info.email_verified === true,
    name: info.name || null,
  };
}

// A new reseller is locked ("pending") until they pay for a license,
// redeem a product key or the super admin activates them, unless the
// super admin has switched on a free trial (Settings > free trial days).
async function startingStanding(now) {
  const s = await db.prepare("SELECT reseller_trial_days FROM integration_settings WHERE id = 'singleton'").get();
  const days = Math.max(0, Math.min(90, Number(s?.reseller_trial_days) || 0));
  return days > 0 ? { status: "trial", expiry: now + days * 86400000 } : { status: "pending", expiry: now };
}

const PHONE_CURRENCY = [["234", "NGN"], ["254", "KES"], ["233", "GHS"], ["256", "UGX"], ["255", "TZS"], ["250", "RWF"], ["260", "ZMW"],
  ["237", "XAF"], ["241", "XAF"], ["221", "XOF"], ["225", "XOF"], ["229", "XOF"], ["228", "XOF"], ["223", "XOF"], ["226", "XOF"], ["227", "XOF"],
  ["212", "MAD"], ["27", "ZAR"], ["20", "EGP"], ["44", "GBP"]];
function currencyForPhone(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (/^0[789]\d{9}$/.test(d)) return "NGN"; // local Nigerian format 080...
  const hit = PHONE_CURRENCY.find(([cc]) => d.startsWith(cc));
  return hit ? hit[1] : null;
}

function adminSession(admin) {
  return {
    token: signToken({ sub: admin.id, role: "super_admin" }), role: "super_admin",
    user: { id: admin.id, email: admin.email, emailVerified: true, twoFactor: !!admin.totp_enabled },
  };
}
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const b = randomBytes(8); let c = "";
    for (let i = 0; i < 8; i++) c += RECOVERY_ALPHABET[b[i] % RECOVERY_ALPHABET.length];
    return `${c.slice(0, 4)}-${c.slice(4)}`;
  });
}
const normRecovery = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// Checks a 6-digit app code (once per 30 s window, so a seen code can't be replayed)
// or a one-time recovery code. Returns true and records the use.
async function useSecondFactor(admin, code) {
  const secret = openSecret(admin.totp_secret);
  const step = secret ? checkTotp(secret, code) : null;
  if (step != null) {
    if (admin.totp_last_step != null && step <= Number(admin.totp_last_step)) return false;
    const r = await db.prepare("UPDATE super_admins SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)").run(step, admin.id, step);
    return (r.changes || 0) > 0;
  }
  const want = normRecovery(code);
  if (want.length !== 8) return false;
  let list = []; try { list = JSON.parse(admin.totp_recovery || "[]"); } catch {}
  const i = list.findIndex((h) => verifyPassword(want, h));
  if (i < 0) return false;
  list.splice(i, 1);
  await db.prepare("UPDATE super_admins SET totp_recovery = ? WHERE id = ?").run(JSON.stringify(list), admin.id);
  return true;
}

export function registerAuthRoutes(router) {
  // ---- Two-step login for the super admin --------------------------------
  // POST /api/auth/2fa  { ticket, code }  -> session (code = 6 digits from the app, or a recovery code)
  router.post("/api/auth/2fa", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "login-2fa", { max: 10, windowMs: 15 * 60000 })) return;
    const t = verifyPurposeToken(body?.ticket, "2fa");
    if (!t) return json(res, 401, { error: "That took too long. Please log in again." });
    if (await rateLimitByKey(res, `login-2fa:${t.sub}`, { max: 6, windowMs: 15 * 60000 })) return;
    const admin = await db.prepare("SELECT * FROM super_admins WHERE id = ?").get(t.sub);
    if (!admin || !admin.totp_enabled) return json(res, 401, { error: "Please log in again." });
    if (!(await useSecondFactor(admin, body?.code))) return json(res, 401, { error: "Wrong code. Check the time on your phone and try the newest code." });
    return json(res, 200, adminSession({ ...admin, totp_enabled: 1 }));
  });

  const adminOnly = async (req, res) => {
    const a = authenticate(req, "super_admin");
    if (!a.ok) { json(res, a.status, { error: a.error }); return null; }
    const admin = await db.prepare("SELECT * FROM super_admins WHERE id = ?").get(a.user.sub);
    if (!admin) { json(res, 401, { error: "Please log in again." }); return null; }
    return admin;
  };
  const recoveryLeft = (a) => { try { return JSON.parse(a.totp_recovery || "[]").length; } catch { return 0; } };

  router.get("/api/admin/2fa", async (req, res) => {
    const admin = await adminOnly(req, res); if (!admin) return;
    json(res, 200, { enabled: !!admin.totp_enabled, recoveryLeft: recoveryLeft(admin) });
  });

  // Step 1 of turning it on: a new secret for the authenticator app (not active until confirmed).
  router.post("/api/admin/2fa/setup", async (req, res) => {
    const admin = await adminOnly(req, res); if (!admin) return;
    if (admin.totp_enabled) return json(res, 400, { error: "Two-step login is already on." });
    const secret = newTotpSecret();
    await db.prepare("UPDATE super_admins SET totp_secret = ?, totp_last_step = NULL WHERE id = ?").run(sealSecret(secret), admin.id);
    const label = encodeURIComponent(`SafeLinks:${admin.email}`);
    json(res, 200, { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=SafeLinks&algorithm=SHA1&digits=6&period=30` });
  });

  // Step 2: the first code from the app proves it's set up; returns 10 one-time recovery codes (shown once).
  router.post("/api/admin/2fa/enable", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "2fa-enable", { max: 10, windowMs: 15 * 60000 })) return;
    const admin = await adminOnly(req, res); if (!admin) return;
    if (admin.totp_enabled) return json(res, 400, { error: "Two-step login is already on." });
    const secret = openSecret(admin.totp_secret);
    const step = secret ? checkTotp(secret, body?.code) : null;
    if (step == null) return json(res, 400, { error: "That code doesn't match. Type the 6 digits the app shows now." });
    const codes = newRecoveryCodes();
    await db.prepare("UPDATE super_admins SET totp_enabled = 1, totp_last_step = ?, totp_recovery = ? WHERE id = ?")
      .run(step, JSON.stringify(codes.map((c) => hashPassword(normRecovery(c)))), admin.id);
    json(res, 200, { enabled: true, recoveryCodes: codes });
  });

  // New recovery codes (the old ones stop working). Needs a current code.
  router.post("/api/admin/2fa/recovery", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "2fa-manage", { max: 10, windowMs: 15 * 60000 })) return;
    const admin = await adminOnly(req, res); if (!admin) return;
    if (!admin.totp_enabled) return json(res, 400, { error: "Two-step login is off." });
    if (!(await useSecondFactor(admin, body?.code))) return json(res, 400, { error: "Wrong code." });
    const codes = newRecoveryCodes();
    await db.prepare("UPDATE super_admins SET totp_recovery = ? WHERE id = ?").run(JSON.stringify(codes.map((c) => hashPassword(normRecovery(c)))), admin.id);
    json(res, 200, { recoveryCodes: codes });
  });

  // Turning it off needs both the password and a current code.
  router.post("/api/admin/2fa/disable", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "2fa-manage", { max: 10, windowMs: 15 * 60000 })) return;
    const admin = await adminOnly(req, res); if (!admin) return;
    if (!admin.totp_enabled) return json(res, 200, { enabled: false });
    if (!body?.password || !verifyPassword(String(body.password), admin.password_hash)) return json(res, 400, { error: "Wrong password." });
    if (!(await useSecondFactor(admin, body?.code))) return json(res, 400, { error: "Wrong code." });
    await db.prepare("UPDATE super_admins SET totp_enabled = 0, totp_secret = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = ?").run(admin.id);
    json(res, 200, { enabled: false });
  });

  // GET /api/auth/me — who this token belongs to (the router installer uses it to stay signed in).
  router.get("/api/auth/me", async (req, res) => {
    const a = authenticate(req);
    if (!a.ok) return json(res, a.status, { error: a.error });
    if (a.user.role === "reseller") {
      const r = await db.prepare("SELECT id, email, company_name, phone, status, email_verified FROM resellers WHERE id = ?").get(a.user.resellerId || a.user.sub);
      if (!r) return json(res, 401, { error: "Please log in again." });
      return json(res, 200, { role: "reseller", user: { id: r.id, email: r.email, companyName: r.company_name, phone: r.phone || null, status: r.status, emailVerified: !!r.email_verified } });
    }
    return json(res, 200, { role: a.user.role, user: { id: a.user.sub } });
  });

  // POST /api/auth/login — checks super_admins first, then resellers.
  router.post("/api/auth/login", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "login", { max: 10, windowMs: 15 * 60000 })) return;
    let { email, password } = body;
    if (email) email = email.trim().toLowerCase();
    if (!email || !password) return json(res, 400, { error: "email and password are required" });
    // Per-account limit too: guessing one password from many addresses.
    if (await rateLimitByKey(res, `login-acct:${email}`, { max: 8, windowMs: 15 * 60000 })) return;

    const admin = await db.prepare("SELECT * FROM super_admins WHERE email = ?").get(email);
    if (admin && verifyPassword(password, admin.password_hash)) {
      // Two-step login: the password alone only earns a 5-minute ticket for the code screen.
      if (admin.totp_enabled) {
        return json(res, 200, { twoFactorRequired: true, ticket: signPurposeToken("2fa", { sub: admin.id }, 300) });
      }
      return json(res, 200, adminSession(admin));
    }

    const reseller = await db.prepare("SELECT * FROM resellers WHERE email = ?").get(email);
    if (reseller && verifyPassword(password, reseller.password_hash)) {
      const token = signToken({ sub: reseller.id, role: "reseller", resellerId: reseller.id });
      return json(res, 200, {
        token, role: "reseller",
        user: {
          id: reseller.id,
          email: reseller.email,
          companyName: reseller.company_name,
          phone: reseller.phone || null,
          status: reseller.status,
          emailVerified: !!reseller.email_verified,
        },
      });
    }

    return json(res, 401, { error: "Invalid email or password" });
  });

  // POST /api/auth/signup — self-serve reseller onboarding.
  router.post("/api/auth/signup", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "signup", { max: 5, windowMs: 60 * 60000 })) return;
    let { email, password, companyName, phone, securityQuestion, securityAnswer } = body;
    if (email) email = email.trim().toLowerCase();
    if (phone) phone = String(phone).trim();

    if (!email || !password || !companyName) {
      return json(res, 400, { error: "WiFi business name, email and password are required" });
    }
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return json(res, 400, { error: "That doesn't look like a valid email address" });
    }
    if (password.length < 8) {
      return json(res, 400, { error: "Password must be at least 8 characters" });
    }

    // Phone is now REQUIRED — used for WhatsApp delivery + account recovery.
    // Accept Nigerian/global formats; strip spaces/dashes/brackets before checking.
    const phoneDigits = phone ? phone.replace(/[\s\-()]/g, "") : "";
    {
      const { normalizePhone } = await import("../notify.js");
      const np = normalizePhone(phoneDigits);
      if (np && await db.prepare("SELECT 1 FROM resellers WHERE verified_phone = ?").get(np)) {
        return json(res, 409, { error: "This phone number already belongs to a SafeLinks account. Log in to that account instead." });
      }
    }
    if (!phoneDigits || !/^\+?[1-9]\d{6,14}$/.test(phoneDigits)) {
      return json(res, 400, {
        error: "A valid phone number is required (e.g. +2348000000000)",
      });
    }

    if (!securityQuestion || !securityQuestion.trim()) {
      return json(res, 400, { error: "Choose or write a security question" });
    }
    if (!securityAnswer || !securityAnswer.trim()) {
      return json(res, 400, { error: "An answer to your security question is required" });
    }
    if (securityAnswer.trim().length < 2) {
      return json(res, 400, { error: "That answer is too short to be useful for recovery" });
    }

    const existing = await db.prepare("SELECT id FROM resellers WHERE email = ?").get(email);
    if (existing) return json(res, 409, { error: "An account with that email already exists" });

    const now = Date.now();
    const resellerId = id("r");

    let licenseKey;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `ISP-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
      if (!(await db.prepare("SELECT id FROM resellers WHERE license_key = ?").get(candidate))) {
        licenseKey = candidate;
        break;
      }
    }
    if (!licenseKey) return json(res, 500, { error: "Could not generate a unique license key — try again" });

    const ssidBase = companyName.replace(/[^a-zA-Z0-9]/g, "");
    const color = DEFAULT_COLORS[Math.floor(Math.random() * DEFAULT_COLORS.length)];

    let referralCode;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = genCode(8).toUpperCase();
      if (!(await db.prepare("SELECT id FROM resellers WHERE referral_code = ?").get(candidate))) {
        referralCode = candidate;
        break;
      }
    }
    if (!referralCode) return json(res, 500, { error: "Could not generate a unique referral code — try again" });

    let referrer = null;
    if (body.referralCode && body.referralCode.trim()) {
      referrer = await db.prepare(
        "SELECT id, company_name, email, contact_whatsapp FROM resellers WHERE referral_code = ?"
      ).get(body.referralCode.trim().toUpperCase());
    }

    const start = await startingStanding(now);
    await db.prepare(`INSERT INTO resellers
      (id,email,password_hash,company_name,phone,license_key,status,subscription_plan,subscription_expiry,ssid,portal_title,color,security_question,security_answer_hash,referral_code,referred_by,email_verified,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        resellerId, email, hashPassword(password), companyName, phoneDigits,
        licenseKey, start.status, "basic", start.expiry,
        `${ssidBase}-WiFi`, `Welcome to ${companyName}`, color,
        securityQuestion.trim(), hashAnswer(securityAnswer),
        referralCode, referrer?.id || null, false, now
      );
    // Price in the reseller's own money: a +234 number means naira, etc.
    const cur = currencyForPhone(phoneDigits);
    if (cur) await db.prepare("UPDATE resellers SET currency = ? WHERE id = ?").run(cur, resellerId);
    if (body.mkt && typeof body.mkt === "object") {
      const ms = String(body.mkt.slug || "").slice(0, 64), md = String(body.mkt.deviceKey || "").slice(0, 80);
      await db.prepare("UPDATE resellers SET mkt_slug = ?, mkt_device_key = ? WHERE id = ?").run(ms, md || null, resellerId);
    }

    if (referrer) {
      const bonusRow = await db.prepare(
        "SELECT referral_bonus_amount, platform_currency FROM integration_settings WHERE id = 'singleton'"
      ).get();
      const bonusAmount = Number(bonusRow?.referral_bonus_amount ?? 10);
      const bonusCurrency = bonusRow?.platform_currency || "USD";

      const invite = await db.prepare(
        "SELECT id, phone FROM referrals WHERE referrer_reseller_id = ? AND status = 'invited' AND lower(email) = lower(?) LIMIT 1"
      ).get(referrer.id, email);

      const looksLikeSelfReferral =
        (invite?.phone && referrer.contact_whatsapp &&
          invite.phone.replace(/\D/g, "") === referrer.contact_whatsapp.replace(/\D/g, "")) ||
        normalizeEmailForSelfReferralCheck(email) === normalizeEmailForSelfReferralCheck(referrer.email);

      const newStatus = looksLikeSelfReferral ? "flagged" : "signed_up";
      if (invite) {
        await db.prepare(
          "UPDATE referrals SET status = ?, referred_reseller_id = ?, converted_at = ? WHERE id = ?"
        ).run(newStatus, resellerId, now, invite.id);
      } else {
        await db.prepare(`INSERT INTO referrals
          (id,referrer_reseller_id,name,email,phone,status,bonus_amount,referred_reseller_id,created_at,converted_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(id("ref"), referrer.id, companyName, email, null, newStatus, bonusAmount, resellerId, now, now);
      }

      if (!looksLikeSelfReferral) {
        await db.prepare(
          "INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)"
        ).run(
          id("n"), `reseller:${referrer.id}`, "referral", "Your referral signed up!",
          `${companyName} just created an account using your referral code — a ${bonusAmount} ${bonusCurrency} bonus is now pending Super Admin approval.`,
          now, 0, "referrals"
        );
      }
    }

    await db.prepare(
      "INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)"
    ).run(
      id("n"), "super_admin", "install", "New reseller signed up",
      `${companyName} (${email}) created an account and is awaiting their first license payment.${referrer ? ` Referred by ${referrer.company_name}.` : ""}`,
      now, 0, "resellers"
    );

    // Fire-and-forget verification email. If SMTP isn't configured,
    // sendEmail logs a fallback; the account still works, just unverified.
    sendVerificationEmail(resellerId, email, companyName).catch((err) =>
      console.error("signup: verification email error:", err.message)
    );

    const token = signToken({ sub: resellerId, role: "reseller", resellerId });
    json(res, 201, {
      token, role: "reseller",
      user: {
        id: resellerId, email, companyName, phone: phoneDigits,
        status: start.status, referralCode, emailVerified: false,
      },
      emailVerificationSent: true,
    });
  });

  // POST /api/auth/verify-email/send — resend a verification email.
  // rate-limited per email address.
  router.post("/api/auth/verify-email/send", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "verify-email-ip", { max: 10, windowMs: 60 * 60000 })) return;
    let { email } = body;
    if (email) email = email.trim().toLowerCase();
    if (!email) return json(res, 400, { error: "email is required" });
    if (await rateLimitByKey(res, `verify-email:${email}`, { max: 3, windowMs: 60 * 60000 })) return;

    const reseller = await db.prepare(
      "SELECT id, email, company_name, email_verified FROM resellers WHERE email = ?"
    ).get(email);
    if (!reseller) {
      // Never reveal whether an email exists.
      return json(res, 200, { ok: true, message: "If that account exists, we've sent a new verification link." });
    }
    if (reseller.email_verified) {
      return json(res, 200, { ok: true, message: "This email is already verified." });
    }

    const result = await sendVerificationEmail(reseller.id, reseller.email, reseller.company_name);
    json(res, 200, {
      ok: true,
      message: result.sent ? "Verification email sent." : "Couldn't send email — try again shortly.",
      sent: result.sent,
    });
  });

  // GET /api/auth/verify-email/:token — user clicks the link in their email.
  // Marks the reseller verified and burns the token.
  router.get("/api/auth/verify-email/:token", async (req, res, { params }) => {
    const raw = String(params.token || "").trim();
    if (!raw) return json(res, 400, { error: "Missing token" });

    const now = Date.now();
    const row = await db.prepare(
      "SELECT * FROM email_verifications WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?"
    ).get(hashToken(raw), now);
    if (!row) {
      return json(res, 400, {
        error: "This verification link is invalid or has expired. Request a new one from the login page.",
      });
    }

    await db.prepare("UPDATE email_verifications SET used_at = ? WHERE id = ?").run(now, row.id);
    await db.prepare("UPDATE resellers SET email_verified = TRUE WHERE id = ?").run(row.user_id);

    json(res, 200, { ok: true, message: "Email verified. You can now access your full dashboard." });
  });

  // POST /api/auth/google — body { idToken }.
  // Frontend obtains the ID token via Google Sign-In (Google Identity Services).
  // We verify it with Google, then find-or-create a reseller and issue our JWT.
  // Which sign-in buttons apps should show. Google needs both the client ID
  // and secret on the server (the Setup app uses the code exchange).
  router.get("/api/auth/providers", async (req, res) => {
    json(res, 200, { google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) });
  });

  router.post("/api/auth/google", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "google-login", { max: 20, windowMs: 15 * 60000 })) return;
  // Installer OAuth code exchange — accepts { code, redirectUri } instead of { idToken }
  if (!body.idToken && body.code && body.redirectUri) {
    const cid = process.env.GOOGLE_CLIENT_ID || "";
    const csec = process.env.GOOGLE_CLIENT_SECRET || "";
    if (!cid || !csec) return json(res, 500, { error: "GOOGLE_CLIENT_SECRET not set on backend" });
    try {
      const params = new URLSearchParams({
        code: body.code,
        client_id: cid,
        client_secret: csec,
        redirect_uri: body.redirectUri,
        grant_type: "authorization_code",
      });
      const tr = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      const tj = await tr.json();
      if (!tr.ok || !tj.id_token) {
        console.error("google code exchange failed:", tj);
        return json(res, 401, { error: tj.error_description || "Google code exchange failed" });
      }
      body.idToken = tj.id_token;
    } catch (err) {
      console.error("google code fetch error:", err.message);
      return json(res, 502, { error: "Could not reach Google" });
    }
  }
    const { idToken } = body || {};
    if (!idToken) return json(res, 400, { error: "idToken is required" });

    const info = await verifyGoogleIdToken(idToken);
    if (!info) return json(res, 401, { error: "Google token verification failed" });

    // 1. Already linked by google_id?
    let reseller = await db.prepare("SELECT * FROM resellers WHERE google_id = ?").get(info.googleId);

    // 2. Same email exists (they signed up with password before)?
    if (!reseller) {
      reseller = await db.prepare("SELECT * FROM resellers WHERE email = ?").get(info.email);
      if (reseller) {
        // Link the Google account to the existing row.
        await db.prepare("UPDATE resellers SET google_id = ?, email_verified = TRUE WHERE id = ?")
          .run(info.googleId, reseller.id);
        reseller.google_id = info.googleId;
        reseller.email_verified = true;
      }
    }

    // 3. Brand new — create a reseller from the Google profile.
    if (!reseller) {
      const now = Date.now();
      const resellerId = id("r");
      const companyName = info.name || info.email.split("@")[0] || "New Reseller";

      let licenseKey;
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = `ISP-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
        if (!(await db.prepare("SELECT id FROM resellers WHERE license_key = ?").get(candidate))) {
          licenseKey = candidate;
          break;
        }
      }
      if (!licenseKey) return json(res, 500, { error: "Could not generate a license key" });

      let referralCode;
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = genCode(8).toUpperCase();
        if (!(await db.prepare("SELECT id FROM resellers WHERE referral_code = ?").get(candidate))) {
          referralCode = candidate;
          break;
        }
      }
      if (!referralCode) return json(res, 500, { error: "Could not generate a referral code" });

      const ssidBase = companyName.replace(/[^a-zA-Z0-9]/g, "");
      const color = DEFAULT_COLORS[Math.floor(Math.random() * DEFAULT_COLORS.length)];

      // Placeholder hash — this account cannot log in via password until
      // they set one through the password-reset flow.
      const placeholderHash = hashPassword(randomBytes(32).toString("hex"));

      const start = await startingStanding(now);
      await db.prepare(`INSERT INTO resellers
        (id,email,password_hash,company_name,license_key,status,subscription_plan,subscription_expiry,ssid,portal_title,color,security_question,security_answer_hash,referral_code,google_id,email_verified,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          resellerId, info.email, placeholderHash, companyName,
          licenseKey, start.status, "basic", start.expiry,
          `${ssidBase}-WiFi`, `Welcome to ${companyName}`, color,
          "What city were you born in?", hashAnswer(randomBytes(8).toString("hex")),
          referralCode, info.googleId, true, now
        );

      await db.prepare(
        "INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)"
      ).run(
        id("n"), "super_admin", "install", "New reseller (Google)",
        `${companyName} (${info.email}) signed up via Google and is awaiting their first license payment.`,
        now, 0, "resellers"
      );

      reseller = await db.prepare("SELECT * FROM resellers WHERE id = ?").get(resellerId);
    }

    const token = signToken({ sub: reseller.id, role: "reseller", resellerId: reseller.id });
    json(res, 200, {
      token, role: "reseller",
      user: {
        id: reseller.id,
        email: reseller.email,
        companyName: reseller.company_name,
        phone: reseller.phone || null,
        status: reseller.status,
        emailVerified: true, // Google guarantees this
        viaGoogle: true,
      },
    });
  });

  // POST /api/auth/password-reset/question — { email }.
  const FALLBACK_QUESTION = "What city were you born in?";
  router.post("/api/auth/password-reset/question", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "password-reset-ip", { max: 10, windowMs: 60 * 60000 })) return;
    let { email } = body;
    if (email) email = email.trim().toLowerCase();
    if (!email) return json(res, 400, { error: "email is required" });
    if (await rateLimitByKey(res, `password-reset-email:${email}`, { max: 5, windowMs: 60 * 60000 })) return;

    const reseller = await db.prepare("SELECT security_question FROM resellers WHERE email = ?").get(email);
    json(res, 200, { question: reseller?.security_question || FALLBACK_QUESTION });
  });

  // POST /api/auth/password-reset/verify-answer — { email, answer }.
  router.post("/api/auth/password-reset/verify-answer", async (req, res, { body }) => {
    if (await rateLimitByIp(req, res, "password-reset-answer-ip", { max: 10, windowMs: 60 * 60000 })) return;
    let { email, answer } = body;
    if (email) email = email.trim().toLowerCase();
    if (!email || !answer) return json(res, 400, { error: "email and answer are required" });
    if (await rateLimitByKey(res, `password-reset-answer:${email}`, { max: 5, windowMs: 60 * 60000 })) return;

    const reseller = await db.prepare(
      "SELECT id, security_answer_hash FROM resellers WHERE email = ?"
    ).get(email);
    if (!reseller || !reseller.security_answer_hash || !verifyAnswer(answer, reseller.security_answer_hash)) {
      return json(res, 401, { error: "That answer doesn't match our records" });
    }

    const rawToken = randomBytes(32).toString("hex");
    const now = Date.now();
    await db.prepare(
      "INSERT INTO password_reset_tokens (id,reseller_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)"
    ).run(id("prt"), reseller.id, hashToken(rawToken), now + 15 * 60000, now);

    json(res, 200, { resetToken: rawToken });
  });

  // POST /api/auth/password-reset/confirm — { token, newPassword }.
  router.post("/api/auth/password-reset/confirm", async (req, res, { body }) => {
    const { token, newPassword } = body;
    if (!token || !newPassword) return json(res, 400, { error: "token and newPassword are required" });
    if (newPassword.length < 8) return json(res, 400, { error: "Password must be at least 8 characters" });

    const now = Date.now();
    const row = await db.prepare(
      "SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?"
    ).get(hashToken(token), now);
    if (!row) return json(res, 400, { error: "That reset session has expired — start over" });

    await db.prepare("UPDATE resellers SET password_hash = ? WHERE id = ?")
      .run(hashPassword(newPassword), row.reseller_id);
    await db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE reseller_id = ? AND used_at IS NULL")
      .run(now, row.reseller_id);

    json(res, 200, { ok: true, message: "Password updated — you can log in with your new password now." });
  });
}

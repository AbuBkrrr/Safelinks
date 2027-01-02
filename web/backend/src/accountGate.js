// Account standing: a reseller who is suspended by the platform, or whose
// license / free trial has run out, can still log in, see everything, renew,
// redeem a product key and contact support, but cannot make changes or take
// NEW customer sales until they renew. Customers who already paid keep their
// time (their logins stay on the router).
import { db } from "./db.js";
import { verifyToken } from "./auth.js";
import { json } from "./http.js";
import { feesDue, resellerBilling } from "./fees.js";

export async function resellerStanding(resellerId) {
  const r = await db.prepare("SELECT status, subscription_expiry FROM resellers WHERE id = ?").get(resellerId);
  if (!r) return { ok: false, reason: "not_found" };
  if (r.status === "suspended") return { ok: false, reason: "suspended" };
  if (r.status === "pending") return { ok: false, reason: "pending" };
  if (r.subscription_expiry && Number(r.subscription_expiry) < Date.now() && (await resellerBilling(resellerId)) !== "percent") return { ok: false, reason: "expired" };
  return { ok: true };
}

// Reseller writes that stay allowed while blocked, so they can get back in.
const RESELLER_ALLOWED = [
  /^\/api\/reseller\/license/, /^\/api\/reseller\/product-key/, /^\/api\/reseller\/support/,
  /^\/api\/reseller\/notifications/, /^\/api\/reseller\/payout/, /^\/api\/payments\//,
  /^\/api\/reseller\/fees/, /^\/api\/reseller\/upload-receipt$/,
];
// Allowed before the WhatsApp number and email are verified.
const VERIFY_ALLOWED = [
  /^\/api\/reseller\/verify\//, /^\/api\/reseller\/notifications/, /^\/api\/reseller\/support/,
  /^\/api\/reseller\/fees/, /^\/api\/payments\//, /^\/api\/reseller\/upload-receipt$/,
  /^\/api\/reseller\/payout(\/banks)?$/,
];
// Portal actions that start a NEW sale.
const PORTAL_SALE = /^\/api\/portal\/([^/]+)\/(transfer-checkout|card-checkout|trial|redeem|signup|me\/buy)$/;

/** Returns true when it has already answered the request (blocked). */
export async function accountGate(req, res, pathname) {
  if (req.method === "GET" || req.method === "OPTIONS") return false;
  if (pathname.startsWith("/api/reseller/") && !VERIFY_ALLOWED.some((re) => re.test(pathname))) {
    const h = req.headers["authorization"] || "";
    const p = verifyToken(h.startsWith("Bearer ") ? h.slice(7) : null);
    if (p && p.role === "reseller") {
      const { verificationState } = await import("./routes/verify.js");
      const v = await verificationState(p.resellerId || p.sub);
      if (v && !v.complete) {
        json(res, 403, { error: "Finish verifying your account first (top of your dashboard): WhatsApp number, email and payout bank account.", code: "verify_required" });
        return true;
      }
    }
  }
  if (pathname.startsWith("/api/reseller/") && !RESELLER_ALLOWED.some((re) => re.test(pathname))) {
    const h = req.headers["authorization"] || "";
    const p = verifyToken(h.startsWith("Bearer ") ? h.slice(7) : null);
    if (!p || p.role !== "reseller") return false; // normal auth handles it
    const st = await resellerStanding(p.resellerId || p.sub);
    if (st.ok) {
      // Pay-as-you-go: yesterday's fees must be settled to use the dashboard today.
      const due = await feesDue(p.resellerId || p.sub);
      if (due > 0) {
        json(res, 403, { error: `Please pay your SafeLinks fees (${due}) from yesterday to continue using the dashboard.`, code: "fees_due", due });
        return true;
      }
    }
    if (!st.ok) {
      json(res, 403, {
        error: st.reason === "suspended"
          ? "Your account is suspended. Renew your license or contact support to continue."
          : st.reason === "pending"
            ? "Your account isn't active yet. Pay for a license in the License tab (or redeem a product key) to start, or wait for the platform to activate you."
            : "Your license has expired. Renew it in the License tab to continue.",
        code: "account_" + st.reason,
      });
      return true;
    }
  }
  const m = pathname.match(PORTAL_SALE);
  if (m) {
    const paused = await db.prepare("SELECT service_paused_at FROM resellers WHERE id = ?").get(decodeURIComponent(m[1]));
    if (paused?.service_paused_at) {
      json(res, 403, { error: "This WiFi service is temporarily unavailable. Please contact the owner.", code: "service_unavailable" });
      return true;
    }
    const st = await resellerStanding(decodeURIComponent(m[1]));
    if (!st.ok && st.reason !== "not_found") {
      json(res, 403, { error: "This WiFi service is temporarily unavailable. Please contact the owner.", code: "service_unavailable" });
      return true;
    }
  }
  return false;
}

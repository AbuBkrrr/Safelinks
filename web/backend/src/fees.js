// Pay-as-you-go platform plans: SafeLinks takes a percentage of each sale
// instead of a monthly fee.
//
// - Online sales (Paystack): the % is split off at payment time through the
//   reseller's Paystack subaccount, so it is "collected" immediately.
// - Cash sales (printed vouchers at first use, scratch cards when issued):
//   the % is "owed" and the reseller pays it from the dashboard. Fees left
//   unpaid too long suspend the account (see jobs.js sweepOwedFees).
import { db, id } from "./db.js";

export const OWED_WARN_DAYS = 7;
export const OWED_SUSPEND_DAYS = 14;
const DAY = 86400000;

/** The reseller's percentage if they are on an active pay-as-you-go plan, else 0. */
export async function resellerFeePct(resellerId) {
  const r = await db.prepare(
    `SELECT pp.billing_type, pp.fee_pct FROM resellers r JOIN platform_plans pp ON pp.id = r.subscription_plan
     WHERE r.id = ?`
  ).get(resellerId);
  if (!r || r.billing_type !== "percent") return 0;
  const pct = Number(r.fee_pct);
  return pct > 0 && pct < 100 ? pct : 0;
}

export const feeOf = (amount, pct) => Math.round(Number(amount) * pct) / 100;

/** Record SafeLinks' share of one sale. Idempotent per (reseller, source, ref). */
export async function recordFee(resellerId, { source, ref, saleAmount, currency = "NGN", collected }) {
  const pct = await resellerFeePct(resellerId);
  const amount = Number(saleAmount);
  if (!pct || !(amount > 0)) return null;
  const fee = feeOf(amount, pct);
  if (!(fee > 0)) return null;
  const now = Date.now();
  try {
    await db.prepare(
      `INSERT INTO platform_fees (id,reseller_id,source,ref,sale_amount,fee_pct,fee_amount,currency,status,created_at,paid_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`
    ).run(id("fee"), resellerId, source, ref || null, amount, pct, fee, currency, collected ? "collected" : "owed", now, collected ? now : null);
  } catch (e) {
    console.error("[fees] record failed:", e.message);
  }
  return fee;
}

export async function feeSummary(resellerId) {
  const since = new Date(); since.setDate(1); since.setHours(0, 0, 0, 0);
  const rows = await db.prepare(
    `SELECT status, COALESCE(SUM(fee_amount),0) AS fees, COALESCE(SUM(sale_amount),0) AS sales, MIN(created_at) AS oldest
     FROM platform_fees WHERE reseller_id = ? AND (status = 'owed' OR created_at >= ?) GROUP BY status`
  ).all(resellerId, since.getTime());
  const by = Object.fromEntries(rows.map((r) => [r.status, r]));
  const owed = Number(by.owed?.fees || 0);
  const oldest = by.owed?.oldest ? Number(by.owed.oldest) : null;
  return {
    feePct: await resellerFeePct(resellerId),
    owed: Math.round(owed * 100) / 100,
    owedSince: oldest,
    suspendAt: oldest ? oldest + OWED_SUSPEND_DAYS * DAY : null,
    monthCollected: Math.round(Number(by.collected?.fees || 0) * 100) / 100 + Math.round(Number(by.paid?.fees || 0) * 100) / 100,
    monthSales: Number((await db.prepare("SELECT COALESCE(SUM(sale_amount),0) AS t FROM platform_fees WHERE reseller_id = ? AND created_at >= ?").get(resellerId, since.getTime())).t),
  };
}

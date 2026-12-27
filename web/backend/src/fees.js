// Pay-as-you-go platform plans: SafeLinks takes a percentage of each sale
// instead of a monthly fee.
//
// - Online sales (Paystack): the % is split off at payment time through the
//   reseller's Paystack subaccount, so it is "collected" immediately.
// - Cash sales (printed vouchers at first use, scratch cards when redeemed):
//   the % is "owed". Fees are settled daily: from the next day, the
//   dashboard stays locked until yesterday's (and older) fees are paid.
//   Customers keep their internet and the portal keeps selling meanwhile.
import { db, id } from "./db.js";

const DAY = 86400000;
const TZ_OFFSET_H = Number(process.env.BUSINESS_TZ_OFFSET ?? 1); // Africa/Lagos

/** Start of the current business day (midnight local time), in ms. */
export function startOfToday(t = Date.now()) {
  const off = TZ_OFFSET_H * 3600e3;
  return Math.floor((t + off) / DAY) * DAY - off;
}

/** Fees from before today that are unpaid and not waiting for confirmation:
 *  while this is above zero the reseller's dashboard is locked. */
export async function feesDue(resellerId) {
  const r = await db.prepare(
    "SELECT COALESCE(SUM(fee_amount),0) AS t FROM platform_fees WHERE reseller_id = ? AND status = 'owed' AND payment_request_id IS NULL AND created_at < ?"
  ).get(resellerId, startOfToday());
  return Math.round(Number(r.t) * 100) / 100;
}

/** Mark owed fees paid (an online payment or a confirmed transfer). */
export async function settleFees(resellerId, { upTo = Date.now(), requestId = null } = {}) {
  const now = Date.now();
  if (requestId) {
    await db.prepare("UPDATE platform_fees SET status = 'paid', paid_at = ? WHERE payment_request_id = ? AND status = 'owed'").run(now, requestId);
  } else {
    await db.prepare("UPDATE platform_fees SET status = 'paid', paid_at = ? WHERE reseller_id = ? AND status = 'owed' AND created_at <= ?").run(now, resellerId, upTo);
  }
}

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
  const due = await feesDue(resellerId);
  return {
    feePct: await resellerFeePct(resellerId),
    owed: Math.round(owed * 100) / 100,
    owedSince: oldest,
    dueNow: due,
    locked: due > 0,
    monthCollected: Math.round(Number(by.collected?.fees || 0) * 100) / 100 + Math.round(Number(by.paid?.fees || 0) * 100) / 100,
    monthSales: Number((await db.prepare("SELECT COALESCE(SUM(sale_amount),0) AS t FROM platform_fees WHERE reseller_id = ? AND created_at >= ?").get(resellerId, since.getTime())).t),
  };
}

/** Fixed plans pay nothing per sale; pay-as-you-go plans pay their %.
 *  Keeps the Paystack subaccount's default split in step with the plan
 *  (pay-as-you-go payments also override it per payment). */
export async function syncSubaccountSplit(resellerId) {
  const r = await db.prepare("SELECT paystack_subaccount, subaccount_pct FROM resellers WHERE id = ?").get(resellerId);
  if (!r?.paystack_subaccount) return;
  const want = await resellerFeePct(resellerId);
  if (r.subaccount_pct != null && Number(r.subaccount_pct) === want) return;
  try {
    const paystack = await import("./payments/paystack.js");
    await paystack.setSubaccountPercent(r.paystack_subaccount, want);
    await db.prepare("UPDATE resellers SET subaccount_pct = ? WHERE id = ?").run(want, resellerId);
  } catch (e) {
    console.error("[fees] subaccount split update failed:", resellerId, e.message);
  }
}

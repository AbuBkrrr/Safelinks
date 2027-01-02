// Pay-as-you-go platform plans: SafeLinks takes a percentage of each sale
// instead of a monthly fee.
//
// - Online sales (Paystack): the % is split off at payment time through the
//   reseller's Paystack subaccount, so it is "collected" immediately.
// - Cash sales (printed vouchers at first use, scratch cards when redeemed):
//   the % is "owed". Fees are settled daily:
//     day 1  sales; fees owed
//     day 2  dashboard locked (License tab only); customers still online
//     day 3  still unpaid: every customer of that reseller is disconnected
//            and the portal stops selling, until the fees are paid. On
//            payment they are reconnected with the lost time added back.
import { db, id } from "./db.js";

const DAY = 86400000;

/** How a reseller pays, as SQL over `resellers r` joined to `platform_plans pp`.
 *  A plan that offers both uses the reseller's choice; until they choose,
 *  they are on pay as you go (if the plan has a %), otherwise fixed. */
export const BILLING_SQL =
  "(CASE WHEN pp.billing_type = 'both' AND COALESCE(pp.fee_pct,0) > 0 THEN COALESCE(r.billing_choice, 'percent')" +
  " WHEN pp.billing_type = 'both' THEN 'fixed' ELSE pp.billing_type END)";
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
  await resumeServiceIfClear(resellerId);
}

/** The reseller's percentage if they are on an active pay-as-you-go plan, else 0. */
export async function resellerFeePct(resellerId) {
  const r = await db.prepare(
    `SELECT ${BILLING_SQL} AS billing_type, pp.fee_pct FROM resellers r JOIN platform_plans pp ON pp.id = r.subscription_plan
     WHERE r.id = ?`
  ).get(resellerId);
  if (!r || r.billing_type !== "percent") return 0;
  const pct = Number(r.fee_pct);
  return pct > 0 && pct < 100 ? pct : 0;
}

export const feeOf = (amount, pct) => Math.round(Number(amount) * pct) / 100;

/** Record SafeLinks' share of one sale. Idempotent per (reseller, source, ref). */
/** Cash sales are declared by the reseller (plan price), so a minimum fee
 *  per voucher and per day of access stops "₦1 plan, ₦100 cash" tricks. */
async function cashFloor(resellerId, durationMs) {
  const p = await db.prepare(
    `SELECT pp.min_fee_voucher, pp.min_fee_day FROM resellers r JOIN platform_plans pp ON pp.id = r.subscription_plan WHERE r.id = ? AND ${BILLING_SQL} = 'percent'`
  ).get(resellerId);
  if (!p) return 0;
  const days = Math.max(0, Number(durationMs || 0)) / DAY;
  return Math.max(Number(p.min_fee_voucher || 0), Math.round(Number(p.min_fee_day || 0) * days * 100) / 100);
}

export async function recordFee(resellerId, { source, ref, saleAmount, currency = "NGN", collected, durationMs = null }) {
  const pct = await resellerFeePct(resellerId);
  const amount = Math.max(0, Number(saleAmount) || 0);
  if (!pct) return null;
  let fee = amount > 0 ? feeOf(amount, pct) : 0;
  if (!collected && durationMs != null) fee = Math.max(fee, await cashFloor(resellerId, durationMs));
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
  // Independent lookups: run them together (each is a trip to the database).
  const [due, feePct, paused, cut, month] = await Promise.all([
    feesDue(resellerId),
    resellerFeePct(resellerId),
    db.prepare("SELECT service_paused_at FROM resellers WHERE id = ?").get(resellerId),
    cutOffAt(resellerId),
    db.prepare("SELECT COALESCE(SUM(sale_amount),0) AS t FROM platform_fees WHERE reseller_id = ? AND created_at >= ?").get(resellerId, since.getTime()),
  ]);
  return {
    feePct,
    owed: Math.round(owed * 100) / 100,
    owedSince: oldest,
    dueNow: due,
    locked: due > 0,
    customersCut: !!paused?.service_paused_at,
    cutOffAt: cut,
    monthCollected: Math.round(Number(by.collected?.fees || 0) * 100) / 100 + Math.round(Number(by.paid?.fees || 0) * 100) / 100,
    monthSales: Number(month.t),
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

/** Fees unpaid since before yesterday: the reseller's customers are cut off. */
export async function feesOverdue(resellerId) {
  const r = await db.prepare(
    "SELECT COALESCE(SUM(fee_amount),0) AS t FROM platform_fees WHERE reseller_id = ? AND status = 'owed' AND payment_request_id IS NULL AND created_at < ?"
  ).get(resellerId, startOfToday() - DAY);
  return Math.round(Number(r.t) * 100) / 100;
}

/** When customers will be cut off if nothing is paid (null: nothing due). */
export async function cutOffAt(resellerId) {
  const r = await db.prepare(
    "SELECT MIN(created_at) AS t FROM platform_fees WHERE reseller_id = ? AND status = 'owed' AND payment_request_id IS NULL"
  ).get(resellerId);
  return r?.t ? startOfToday(Number(r.t)) + 2 * DAY : null;
}

async function liveVouchers(resellerId) {
  return db.prepare(
    "SELECT v.*, p.name AS plan_name FROM vouchers v LEFT JOIN plans p ON p.id = v.plan_id WHERE v.reseller_id = ? AND v.status = 'active'"
  ).all(resellerId);
}

/** Disconnect all of a reseller's customers (existing router commands, so
 *  routers set up before this change follow it too). */
export async function pauseService(resellerId, owed) {
  const now = Date.now();
  const claim = await db.prepare("UPDATE resellers SET service_paused_at = ? WHERE id = ? AND service_paused_at IS NULL").run(now, resellerId);
  if (claim.changes !== 1) return false;
  const { queueForReseller } = await import("./routerCommands.js");
  for (const v of await liveVouchers(resellerId)) {
    if (v.client_mac) await queueForReseller(resellerId, "unbind_mac", { username: v.client_mac });
    await queueForReseller(resellerId, "disable_user", { username: v.username });
  }
  const r = await db.prepare("SELECT company_name FROM resellers WHERE id = ?").get(resellerId);
  await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
    .run(id("n"), `reseller:${resellerId}`, "alert", "Your customers are disconnected",
      `SafeLinks fees of ${owed} are 2 days overdue, so your customers' internet is paused and the WiFi page has stopped selling. Pay now and they reconnect automatically, with their lost time added back.`, now, 0, "license");
  await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
    .run(id("n"), "super_admin", "alert", "Reseller's customers disconnected for unpaid fees", `${r?.company_name || resellerId} owes ${owed} in pay-as-you-go fees.`, now, 0, "resellers");
  return true;
}

/** Reconnect everyone once nothing is overdue; their paused time is given back. */
export async function resumeServiceIfClear(resellerId) {
  const r = await db.prepare("SELECT service_paused_at FROM resellers WHERE id = ?").get(resellerId);
  if (!r?.service_paused_at) return false;
  if ((await feesOverdue(resellerId)) > 0) return false;
  const claim = await db.prepare("UPDATE resellers SET service_paused_at = NULL WHERE id = ? AND service_paused_at = ?").run(resellerId, r.service_paused_at);
  if (claim.changes !== 1) return false;
  const lost = Date.now() - Number(r.service_paused_at);
  await db.prepare("UPDATE vouchers SET expires_at = expires_at + ? WHERE reseller_id = ? AND status = 'active' AND expires_at IS NOT NULL").run(lost, resellerId);
  const { queueForReseller, userPayload } = await import("./routerCommands.js");
  for (const v of await liveVouchers(resellerId)) {
    if (!(await allowedOnRouter(resellerId, v))) continue;
    const plan = v.plan_id ? await db.prepare("SELECT * FROM plans WHERE id = ?").get(v.plan_id) : null;
    await queueForReseller(resellerId, "create_user", userPayload(v, plan));
  }
  await db.prepare("INSERT INTO notifications (id,scope,type,title,message,time,read,action_tab) VALUES (?,?,?,?,?,?,?,?)")
    .run(id("n"), `reseller:${resellerId}`, "payment", "Customers reconnected", "Thank you. Your customers are back online and their paused time was added back.", Date.now(), 0, "license");
  return true;
}

/** Runs every few minutes: cut off resellers 2 days overdue, reconnect paid ones. */
export async function sweepServicePause() {
  const now = Date.now();
  const overdue = await db.prepare(`
    SELECT reseller_id, SUM(fee_amount) AS owed FROM platform_fees
    WHERE status = 'owed' AND payment_request_id IS NULL AND created_at < ?
    GROUP BY reseller_id`).all(startOfToday(now) - DAY);
  for (const o of overdue) await pauseService(o.reseller_id, Math.round(Number(o.owed) * 100) / 100);
  const paused = await db.prepare("SELECT id FROM resellers WHERE service_paused_at IS NOT NULL").all();
  for (const p of paused) await resumeServiceIfClear(p.id);
  return overdue.length;
}

/** May this voucher's login be live on the routers right now? Not while the
 *  reseller's service is paused for unpaid fees, and unsold printed vouchers
 *  not while the licence has lapsed. */
export async function allowedOnRouter(resellerId, voucher) {
  const r = await db.prepare("SELECT service_paused_at, printed_held_at FROM resellers WHERE id = ?").get(resellerId);
  if (!r) return false;
  if (r.service_paused_at) return false;
  const unstarted = voucher && Number(voucher.starts_on_use) === 1 && !voucher.first_used_at;
  if (r.printed_held_at && unstarted) return false;
  return true;
}

/** Fixed plans: when the licence lapses (or the account is suspended),
 *  printed vouchers nobody has used yet stop working on the routers, so
 *  vouchers printed before expiry can't be sold for months afterwards.
 *  They work again as soon as the licence is renewed. */
export async function sweepPrintedHold() {
  const { resellerStanding } = await import("./accountGate.js");
  const { queueForReseller, userPayload } = await import("./routerCommands.js");
  const rows = await db.prepare("SELECT id, printed_held_at FROM resellers").all();
  for (const r of rows) {
    const st = await resellerStanding(r.id);
    const unstarted = () => db.prepare(
      "SELECT * FROM vouchers WHERE reseller_id = ? AND status = 'active' AND starts_on_use = 1 AND first_used_at IS NULL"
    ).all(r.id);
    if (!st.ok && !r.printed_held_at) {
      const c = await db.prepare("UPDATE resellers SET printed_held_at = ? WHERE id = ? AND printed_held_at IS NULL").run(Date.now(), r.id);
      if (c.changes === 1) for (const v of await unstarted()) await queueForReseller(r.id, "disable_user", { username: v.username });
    } else if (st.ok && r.printed_held_at) {
      const c = await db.prepare("UPDATE resellers SET printed_held_at = NULL WHERE id = ? AND printed_held_at IS NOT NULL").run(r.id);
      if (c.changes === 1 && !(await db.prepare("SELECT service_paused_at FROM resellers WHERE id = ?").get(r.id))?.service_paused_at) {
        for (const v of await unstarted()) {
          const plan = v.plan_id ? await db.prepare("SELECT * FROM plans WHERE id = ?").get(v.plan_id) : null;
          await queueForReseller(r.id, "create_user", userPayload(v, plan));
        }
      }
    }
  }
}

/** How this reseller pays right now: "fixed" or "percent". A plan that
 *  offers both uses the reseller's own choice (pay as you go until they pick). */
export async function resellerBilling(resellerId) {
  const r = await db.prepare(
    `SELECT ${BILLING_SQL} AS billing FROM resellers r JOIN platform_plans pp ON pp.id = r.subscription_plan WHERE r.id = ?`
  ).get(resellerId);
  return r?.billing === "percent" ? "percent" : "fixed";
}

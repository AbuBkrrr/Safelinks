import React, { useState } from "react";
import { Ticket, Wifi, AlertCircle, DollarSign, ChevronRight } from "lucide-react";
import { T, Panel, StatCard, Badge, Btn, EmptyRow, Loading } from "./ui.jsx";
import { api } from "./api.js";
import { useResource } from "./hooks.js";

// Super Admin: how much each reseller's customers use, and what each
// reseller owes on pay-as-you-go. Money is in naira (what resellers sell in).
const naira = (n) => "₦" + Math.round(Number(n) || 0).toLocaleString();
const SOURCE = {
  online: "Online payment", discount: "Online (discount)", voucher: "Printed voucher used",
  card: "Scratch card redeemed", manual: "Cash payment approved",
};
const STATUS = { owed: ["Owed", T.warning], collected: ["Collected", T.success], paid: ["Paid", T.success] };

export default function UsageFeesTab() {
  const usage = useResource(() => api.admin.usage(), [], (r) => r.resellers);
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState("all");
  const rows = usage.data || [];
  const shown = rows.filter((r) =>
    filter === "payg" ? r.billing === "percent" :
    filter === "owing" ? r.fees.owed > 0 :
    filter === "unchosen" ? !r.billingChosen : true);
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  const unchosen = rows.filter((r) => !r.billingChosen).length;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <StatCard icon={Ticket} label="Vouchers used this month" value={sum((r) => r.vouchers.usedMonth).toLocaleString()} sub={`${sum((r) => r.vouchers.used).toLocaleString()} used in total`} />
        <StatCard icon={Wifi} label="Customers online now" value={sum((r) => r.vouchers.live).toLocaleString()} tone={T.success} />
        <StatCard icon={DollarSign} label="Fees collected this month" value={naira(sum((r) => r.fees.collectedMonth))} tone={T.success} sub="Pay-as-you-go share" />
        <StatCard icon={AlertCircle} label="Fees owed" value={naira(sum((r) => r.fees.owed))} tone={T.warning} sub={`${naira(sum((r) => r.fees.overdue))} overdue`} />
      </div>

      {unchosen > 0 && (
        <div style={{ background: "#fffbeb", border: `1px solid ${T.warning}55`, color: "#92400e", borderRadius: 10, padding: "10px 14px", fontSize: 13 }}>
          <b>{unchosen} reseller{unchosen > 1 ? "s have" : " has"} not chosen a billing type</b> (their plan offers fixed monthly or pay-as-you-go).
          Until they choose, they are on <b>pay as you go</b> (no expiry date; SafeLinks takes its % of each sale).
        </div>
      )}

      <Panel
        title="Usage & fees by reseller"
        action={
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {[["all", "All"], ["payg", "Pay as you go"], ["owing", "Owing"], ["unchosen", "Not chosen"]].map(([k, l]) => (
              <Btn key={k} size="sm" variant={filter === k ? "solid" : "outline"} onClick={() => setFilter(k)}>{l}</Btn>
            ))}
          </div>
        }
      >
        {usage.loading ? <Loading /> : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 860 }}>
              <thead>
                <tr style={{ textAlign: "left", color: T.sub, fontSize: 11.5, textTransform: "uppercase", letterSpacing: 0.4 }}>
                  <th style={{ padding: "6px 8px" }}>WiFi business</th>
                  <th>Billing</th>
                  <th title="Vouchers created / used by a customer">Vouchers made · used</th>
                  <th title="Used, time still running">Online now</th>
                  <th title="Printed, not used yet">Unused</th>
                  <th>Used this month</th>
                  <th>Online sales (month)</th>
                  <th>Fees collected (month)</th>
                  <th>Fees owed</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <React.Fragment key={r.id}>
                    <tr style={{ borderTop: `1px solid ${T.border}`, cursor: "pointer" }} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      <td style={{ padding: "10px 8px", fontWeight: 600, color: T.ink }}>
                        {r.companyName}
                        <div style={{ fontWeight: 400, color: T.sub, fontSize: 12 }}>{r.planName}{r.status !== "active" ? ` · ${r.status}` : ""}</div>
                      </td>
                      <td>
                        {r.billing === "percent"
                          ? <Badge tone={T.primary}>Pay as you go · {r.feePct}%</Badge>
                          : <Badge tone={T.sub}>Fixed monthly</Badge>}
                        {!r.billingChosen && <div style={{ fontSize: 11.5, color: T.warning, marginTop: 3 }}>Not chosen</div>}
                      </td>
                      <td>{r.vouchers.made.toLocaleString()} · <b>{r.vouchers.used.toLocaleString()}</b></td>
                      <td style={{ color: r.vouchers.live ? T.success : T.sub, fontWeight: r.vouchers.live ? 700 : 400 }}>{r.vouchers.live}</td>
                      <td>{r.vouchers.waiting.toLocaleString()}</td>
                      <td>{r.vouchers.usedMonth.toLocaleString()}</td>
                      <td>{naira(r.onlineSalesMonth)}<div style={{ fontSize: 11.5, color: T.sub }}>{r.onlinePaymentsMonth} payments</div></td>
                      <td>{naira(r.fees.collectedMonth)}</td>
                      <td>
                        <span style={{ fontWeight: 700, color: r.fees.owed > 0 ? T.danger : T.sub }}>{naira(r.fees.owed)}</span>
                        {r.fees.overdue > 0 && <div style={{ fontSize: 11.5, color: T.danger }}>{naira(r.fees.overdue)} overdue</div>}
                        {r.fees.awaiting > 0 && <div style={{ fontSize: 11.5, color: T.warning }}>{naira(r.fees.awaiting)} paid, to confirm</div>}
                        {r.customersCut ? <div><Badge tone={T.danger}>Customers cut off</Badge></div>
                          : r.locked ? <div><Badge tone={T.warning}>Dashboard locked</Badge></div> : null}
                      </td>
                      <td><ChevronRight size={16} color={T.sub} style={{ transform: open === r.id ? "rotate(90deg)" : "none" }} /></td>
                    </tr>
                    {open === r.id && <tr><td colSpan={10} style={{ background: T.bg, padding: 12 }}><FeeLines r={r} /></td></tr>}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!usage.loading && shown.length === 0 && <EmptyRow text="No resellers match." />}
      </Panel>

      <div style={{ color: T.sub, fontSize: 12.5, lineHeight: 1.6 }}>
        <b>How fees work:</b> on pay as you go, SafeLinks takes its % of every sale. Online payments (OPay, card, transfer) are split
        by Paystack at payment time, so they show as <b>collected</b>. Cash sales (printed vouchers when first used, scratch cards,
        cash payments the reseller approves) are <b>owed</b>, with the plan's minimum per voucher and per day. Fees from before today that are
        still unpaid are <b>overdue</b>: the reseller's dashboard locks, and after 2 more days their customers are cut off until they pay.
        Confirm fee payments in the License tab.
      </div>
    </div>
  );
}

function FeeLines({ r }) {
  const fees = useResource(() => api.admin.usageFees(r.id), [r.id], (x) => x.fees);
  const v = r.vouchers;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ fontSize: 12.5, color: T.sub }}>
        {r.email} · Vouchers: {v.made} made, {v.used} used, {v.live} online now, {v.waiting} printed and unused, {v.expired} finished.
        {" "}Fees all time: {naira(r.fees.collectedAll)} collected.
        {r.fees.owedSince ? ` Owing since ${new Date(r.fees.owedSince).toLocaleDateString()}.` : ""}
      </div>
      {fees.loading ? <Loading /> : (fees.data || []).length === 0 ? (
        <div style={{ fontSize: 13, color: T.sub }}>
          {r.billing === "percent" ? "No sales with a fee yet." : "No fees: this reseller is on fixed monthly billing."}
        </div>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, background: T.card, borderRadius: 8 }}>
          <thead>
            <tr style={{ textAlign: "left", color: T.sub, fontSize: 11, textTransform: "uppercase" }}>
              <th style={{ padding: "6px 8px" }}>When</th><th>Sale</th><th>Amount</th><th>Fee</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {fees.data.map((f, i) => {
              const [label, tone] = STATUS[f.status] || [f.status, T.sub];
              return (
                <tr key={i} style={{ borderTop: `1px solid ${T.border}` }}>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{new Date(Number(f.created_at)).toLocaleString()}</td>
                  <td>{SOURCE[f.source] || f.source}</td>
                  <td>{naira(f.sale_amount)}</td>
                  <td style={{ fontWeight: 600 }}>{naira(f.fee_amount)} <span style={{ color: T.sub, fontWeight: 400 }}>({Number(f.fee_pct)}%)</span></td>
                  <td><Badge tone={tone}>{label}</Badge></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

import { fileUrl } from "./ui.jsx";
import React, { useMemo, useState, useEffect } from "react";
import { Trash2, Shield, Building2, Users, DollarSign, Router, Bell, BarChart3, Package, Activity, Server, LifeBuoy, AlertCircle, MessageSquare, Mail, Gauge, Cpu, CreditCard, Settings as SettingsIcon, Save, CheckCircle2, ChevronRight, Gift, KeyRound, Download, Ban, Copy, Plus, Megaphone } from "lucide-react";
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import {
  T, Shell, Panel, StatCard, Badge, Btn, Field, inputStyle, EmptyRow, Loading,
  statusColor, timeAgo, formatMoney, CURRENCIES, AttachmentPicker,
} from "./ui.jsx";
import { api, fileToBase64, http } from "./api.js";
import TwoFactorPanel from "./TwoFactorPanel.jsx";
import MarketingTab from "./MarketingTab.jsx";
import UsageFeesTab from "./UsageFeesTab.jsx";
import { useResource, usePollingResource } from "./hooks.js";
import SpokenAlerts, { SoundToggle } from "./SpokenAlerts.jsx";
import { LANGUAGES } from "./i18n.js";
import { dt } from "./dashboardI18n.js";

function VerificationWarning() {
  const v = useResource(() => http.get("/api/admin/verification-status"), []);
  if (!v.data || (v.data.whatsapp && v.data.email)) return null;
  return (
    <div style={{ background: "#fff7ed", border: "1px solid #fdba74", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontSize: 13 }}>
      <b>Reseller verification is partly off.</b>{" "}
      {!v.data.whatsapp && <>WhatsApp codes need WhatsApp keys (WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID, or TERMII_API_KEY) in the hosting settings. </>}
      {!v.data.email && <>Email codes need email settings (SMTP_HOST...). </>}
      Until then resellers are not asked for that step.
    </div>
  );
}

// Only Super Admin can see a router's admin login or reset it remotely.
function RouterOwnerTools({ routerId, online }) {
  const [pass, setPass] = useState(null);
  const [msg, setMsg] = useState("");
  const btn = { fontSize: 11, padding: "3px 8px", borderRadius: 6, border: "1px solid " + T.border, background: "#fff", cursor: "pointer", marginRight: 4 };
  return (
    <span>
      {pass != null
        ? <code style={{ fontSize: 11 }}>admin / {pass || "(not reported yet)"}</code>
        : <button style={btn} onClick={async () => { try { const r = await http.get(`/api/admin/routers/${encodeURIComponent(routerId)}/admin-pass`); setPass(r.password || ""); } catch (e) { setMsg(e.message); } }}>Router password</button>}
      {online && <button style={btn} onClick={async () => {
        if (!window.confirm("Wipe this router and set it up again? Customers reconnect automatically after 2-3 minutes.")) return;
        try { await http.post(`/api/admin/routers/${encodeURIComponent(routerId)}/reconfigure`, {}); setMsg("Reset queued"); } catch (e) { setMsg(e.message); }
      }}>Reset & lock</button>}
      {msg && <span style={{ fontSize: 11, color: T.sub }}>{msg}</span>}
    </span>
  );
}

function LiveRouters({ url }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const token = (typeof localStorage !== "undefined" && localStorage.getItem("SAFELINKS_token")) || "";
        const resp = await fetch(url, { headers: token ? { Authorization: "Bearer " + token } : {} });
        if (!resp.ok) throw new Error("HTTP " + resp.status);
        const data = await resp.json();
        if (alive) { setRows(Array.isArray(data) ? data : []); setErr(null); }
      } catch (e) {
        if (alive) setErr(String((e && e.message) || e));
      }
    };
    load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [url]);
  const fmtUptime = (s) => {
    if (!s) return "-";
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return d + "d " + h + "h";
    if (h) return h + "h " + m + "m";
    return m + "m";
  };
  const fmtRam = (used, total) => {
    if (!total) return "-";
    const pct = Math.round((used / total) * 100);
    return pct + "% (" + Math.round(used / 1048576) + "/" + Math.round(total / 1048576) + " MB)";
  };
  return (
    <Panel title="Live routers" style={{ marginBottom: 14 }}>
      {err ? (
        <div style={{ color: "#c53030", fontSize: 12.5 }}>{err}</div>
      ) : !rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div style={{ color: T.sub, fontSize: 12.5 }}>No routers registered yet.</div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr style={{ textAlign: "left", color: T.sub, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4 }}>
                <th style={{ padding: "6px 8px" }}>Status</th>
                <th>Router</th>
                <th>Model</th>
                <th>Reseller</th>
                <th>CPU</th>
                <th>RAM</th>
                <th>Uptime</th>
                <th>Users</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.routerId} style={{ borderTop: "1px solid " + T.border }}>
                  <td style={{ padding: "8px" }}>
                    <span style={{
                      display: "inline-block", width: 8, height: 8, borderRadius: 50,
                      background: r.online ? "#38a169" : "#e53e3e",
                      marginRight: 6, verticalAlign: "middle",
                    }} />
                    {r.online ? "online" : "offline"}
                  </td>
                  <td style={{ fontFamily: "monospace" }}>{r.routerId}</td>
                  <td>{r.model || "-"}<div style={{ fontSize: 10.5, color: T.sub, marginTop: 2 }}>{r.firmware || ""}</div></td>
                  <td>{r.resellerName || r.resellerId || "-"}</td>
                  <td>{(r.cpuLoad || 0) + "%"}</td>
                  <td>{fmtRam(r.ramUsed, r.ramTotal)}</td>
                  <td>{fmtUptime(r.uptimeSeconds)}</td>
                  <td>{r.activeUsers || 0}</td>
                  <td style={{ whiteSpace: "nowrap" }}><RouterOwnerTools routerId={r.routerId} online={r.online} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export default function SuperAdminApp({ session, onExit, notify }) {
  const [tab, setTab] = useState("overview");

  const resellers = useResource(() => api.admin.resellers(), [], (r) => r.resellers);
  const [viewCurrency, setViewCurrency] = useState(null);
  const [planPriceRows, setPlanPriceRows] = useState({});  // { planId: [rows...] }
  const platformPlans = useResource(() => api.admin.platformPlans(), [], (r) => r.plans);
  const installations = usePollingResource(() => api.admin.installations(), [], (r) => r.installations, 10000);
  const sessions = usePollingResource(() => api.admin.activeSessions(), [], (r) => r.sessions, 10000);
  const monitoring = useResource(() => api.admin.monitoring(), []);
  const licensePayments = useResource(() => api.admin.licensePayments(), [], (r) => r.licensePayments);
  const support = useResource(() => api.admin.support(), [], (r) => r.tickets);
  const notifications = usePollingResource(() => api.admin.notifications(), [], (r) => r.notifications, 15000);
  const settingsRes = useResource(() => api.admin.settings(), []);
  const referrals = useResource(() => api.admin.referrals(), []);
  const keySummary = useResource(() => api.admin.productKeySummary(), [], (r) => r.batches);
  const platformCurrency = settingsRes.data?.platformCurrency ?? settingsRes.data?.platform_currency ?? "USD";
  const dashboardLang = settingsRes.data?.dashboardLanguage ?? settingsRes.data?.dashboard_language ?? "en";

  const openTickets = (support.data || []).filter((t) => t.status === "open").length;
  const unreadNotifs = (notifications.data || []).filter((n) => !n.read).length;
  const pendingLicensePayments = (licensePayments.data || []).filter((p) => p.status === "pending").length;
  const revenue = useResource(() => http.get("/api/admin/revenue"), [tab]);
  const pendingReferralBonuses = (referrals.data?.referrals || []).filter((r) => r.status === "signed_up").length;

  const tabs = [
    { key: "overview", label: dt(dashboardLang, "tabOverview"), icon: BarChart3 },
    { key: "resellers", label: dt(dashboardLang, "tabResellers"), icon: Building2 },
    { key: "usage", label: "Usage & fees", icon: DollarSign },
    { key: "plans", label: dt(dashboardLang, "tabPlans"), icon: Package },
    { key: "installs", label: dt(dashboardLang, "tabInstalls"), icon: Router },
    { key: "sessions", label: dt(dashboardLang, "tabSessions"), icon: Activity },
    { key: "monitoring", label: dt(dashboardLang, "tabMonitoring"), icon: Server },
    { key: "license", label: dt(dashboardLang, "tabLicense"), icon: CreditCard },
    { key: "referrals", label: dt(dashboardLang, "tabReferrals"), icon: Gift },
    { key: "productKeys", label: dt(dashboardLang, "tabProductKeys"), icon: KeyRound },
    { key: "support", label: dt(dashboardLang, "tabSupport"), icon: LifeBuoy },
    { key: "notifications", label: dt(dashboardLang, "tabNotifications"), icon: Bell },
    { key: "marketing", label: "Marketing", icon: Megaphone },
    { key: "settings", label: dt(dashboardLang, "tabSettings"), icon: SettingsIcon },
  ];

  const activeResellers = (resellers.data || []).filter((r) => r.status === "active").length;
  const totalVouchers = (resellers.data || []).reduce((s, r) => s + (r.voucherCount || 0), 0);
  const vouchersByReseller = (resellers.data || []).map((r) => ({ name: r.companyName.split(" ")[0], vouchers: r.voucherCount || 0 }));

  async function setResellerStatus(id, status) {
    let days;
    if (status === "active") {
      const ans = window.prompt("Activate for how many days? (free, without payment)", "30");
      if (ans === null) return;
      days = parseInt(ans, 10);
      if (!(days > 0)) { notify("Enter a number of days, e.g. 30"); return; }
    }
    try {
      await api.admin.setResellerStatus(id, status, days);
      notify(status === "active" ? `Reseller activated for ${days} days.` : "Reseller suspended.");
      resellers.refetch();
    } catch (err) { notify(err.message); }
  }

  async function resetResellerPassword(r) {
    if (!window.confirm(`Give ${r.companyName} a new temporary password?\n\nTheir current password stops working at once.`)) return;
    try {
      const x = await api.admin.resetResellerPassword(r.id);
      window.prompt(`New password for ${r.companyName} (${x.email}). Copy it and send it to them; it is shown only once. They can change it after logging in.`, x.password);
    } catch (err) { notify(err.message); }
  }
  async function deleteReseller(r) {
    const typed = window.prompt(`DELETE ${r.companyName}?\n\nThis permanently removes the account and everything in it: plans, ${r.voucherCount} vouchers, customers, routers, payments and messages. Their routers stop selling. This cannot be undone.\n\nType the WiFi business name to confirm:`);
    if (typed === null) return;
    if (typed.trim() !== String(r.companyName || "").trim()) { notify("The name didn't match. Nothing was deleted."); return; }
    try {
      await api.admin.deleteReseller(r.id, typed.trim());
      notify(`${r.companyName} deleted.`);
      resellers.refetch();
    } catch (err) { notify(err.message); }
  }

  async function markAllRead() {
    try {
      await api.admin.markNotificationsRead();
      notifications.refetch();
    } catch (err) { notify(err.message); }
  }

  async function onNotificationClick(n) {
    if (!n.read) {
      try { await api.admin.markNotificationRead(n.id); notifications.refetch(); } catch { /* non-fatal */ }
    }
    if (n.action_tab) setTab(n.action_tab);
  }

  const [planEdits, setPlanEdits] = useState(null);
  async function openPlanEditor(p) {
    setPlanEdits({
      id: p.id,
      name: p.name,
      price: p.price,
      pool_start: p.pool_start || "192.168.88.10",
      pool_end: p.pool_end || "192.168.88.254",
      bandwidth_percent: p.bandwidth_percent ?? 5,
      maxDevices: p.maxDevices ?? p.max_devices ?? 5,
      maxClients: p.maxClients ?? p.max_clients ?? 20,
      maxRouters: p.maxRouters ?? p.max_routers ?? 1,
      maxVouchers: p.maxVouchers ?? p.max_vouchers ?? 200,
      bandwidthCapMbps: p.bandwidthCapMbps ?? p.bandwidth_cap_mbps ?? 50,
      features: { ...(p.features || {}) },
      billingType: p.billing_type || "fixed",
      feePct: p.fee_pct ?? 5,
      minFeeVoucher: p.min_fee_voucher ?? 2,
      minFeeDay: p.min_fee_day ?? 5,
      description: p.description || "",
      prices: [],
      availableCurrencies: [],
      activeCurrency: null,
      pricesLoading: true,
      pricesError: null,
    });
    try {
      const res = await api.admin.planPrices(p.id);
      setPlanEdits((prev) => prev && prev.id === p.id ? {
        ...prev,
        prices: res.prices || [],
        availableCurrencies: res.supported_currencies || [],
        activeCurrency: res.platform_currency,
        pricesLoading: false,
      } : prev);
    } catch (err) {
      setPlanEdits((prev) => prev && prev.id === p.id ? {
        ...prev,
        pricesLoading: false,
        pricesError: err.message || "Failed to load prices",
      } : prev);
    }
  }

  // Fetch per-currency prices for every plan so the card list can render
  // whichever currency the Super Admin chooses to view.
  async function loadPlanPricesForList() {
    try {
      const plans = (platformPlans.data || []);
      const next = {};
      for (const p of plans) {
        const res = await api.admin.planPrices(p.id);
        next[p.id] = { prices: res.prices || [], currencies: res.supported_currencies || [], default: res.platform_currency };
      }
      setPlanPriceRows(next);
      if (!viewCurrency) {
        const anyPlan = Object.values(next)[0];
        setViewCurrency(anyPlan?.default || "NGN");
      }
    } catch (err) {
      console.warn("loadPlanPricesForList failed:", err.message);
    }
  }

  useEffect(() => {
    if (platformPlans.data && platformPlans.data.length) loadPlanPricesForList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platformPlans.data]);

  async function savePlatformPlan(p) {
    try {
    const tierFields = {
      name: p.name,
      description: p.description || "",
      pool_start: p.pool_start,
      pool_end: p.pool_end,
      bandwidth_percent: Number(p.bandwidth_percent),
      maxDevices: Number(p.maxDevices) || 5,
      maxClients: Number(p.maxClients) || 20,
      maxRouters: Number(p.maxRouters) || 1,
      maxVouchers: Number(p.maxVouchers) || 200,
      bandwidthCapMbps: Number(p.bandwidthCapMbps) || 50,
      features: p.features || {},
      billingType: p.billingType || "fixed",
      feePct: Number(p.feePct) || 0,
      minFeeVoucher: Math.max(0, Number(p.minFeeVoucher) || 0),
      minFeeDay: Math.max(0, Number(p.minFeeDay) || 0),
    };
    if (tierFields.billingType !== "fixed" && !(tierFields.feePct > 0 && tierFields.feePct <= 50)) {
      notify("Enter SafeLinks' share as a percentage between 0.5 and 50.");
      return;
    }
    if (p.isNew) {
      await api.admin.createPlatformPlan({ ...tierFields, id: p.id });
    } else if (api.admin.updatePlatformPlanById) {
      await api.admin.updatePlatformPlanById(p.id, tierFields);
    } else {
      await api.admin.updatePlatformPlan(p.id, tierFields);
    }

    // Save the active currency price (only if the user changed it)
    if (tierFields.billingType !== "percent" && p.activeCurrency && p.currencyPrice !== undefined && p.currencyPrice !== "") {
      const enabledVal = p.currencyEnabled !== undefined
        ? p.currencyEnabled
        : (p.prices?.find((x) => x.currency === p.activeCurrency)?.enabled ?? true);
      await api.admin.updatePlanPrice(p.id, p.activeCurrency, {
        price: Number(p.currencyPrice),
        enabled: enabledVal,
      });
    }
      notify(`${p.name} pricing updated.`);
      setPlanEdits(null);
      platformPlans.refetch();
    } catch (err) { notify(err.message); }
  }

  const [reply, setReply] = useState({});
  const [replyAttachment, setReplyAttachment] = useState({});
  async function uploadSupportAttachment(blob, mimeType, filename) {
    const dataBase64 = await fileToBase64(blob);
    return api.admin.uploadSupportAttachment({ filename, mimeType, dataBase64 });
  }
  async function sendReply(id) {
    const msg = reply[id];
    const attachment = replyAttachment[id];
    if (!msg && !attachment) return;
    try {
      await api.admin.sendSupportMessage(id, msg || "", attachment || null);
      setReply((r) => ({ ...r, [id]: "" }));
      setReplyAttachment((r) => ({ ...r, [id]: null }));
      support.refetch();
    } catch (err) { notify(err.message); }
  }
  async function setTicketStatus(id, status) {
    try {
      await api.admin.setSupportStatus(id, status);
      notify(status === "resolved" ? "Marked resolved." : "Reopened.");
      support.refetch();
    } catch (err) { notify(err.message); }
  }

  async function decideLicensePayment(id, decision) {
    try {
      await api.admin.decideLicensePayment(id, decision);
      notify(decision === "confirmed" ? "License payment confirmed — reseller's plan extended." : "Payment rejected.");
      licensePayments.refetch();
      resellers.refetch();
    } catch (err) { notify(err.message); }
  }

  async function markReferralPaid(id) {
    try {
      await api.admin.markReferralPaid(id);
      notify("Referral bonus marked as paid.");
      referrals.refetch();
    } catch (err) { notify(err.message); }
  }

  const [keyGenForm, setKeyGenForm] = useState({ count: 100, planId: "", durationDays: 30, batchLabel: "" });
  const [keyGenerating, setKeyGenerating] = useState(false);
  const [lastGeneratedBatch, setLastGeneratedBatch] = useState(null);

  async function generateKeys() {
    if (!keyGenForm.planId) return notify("Choose a plan first.");
    if (!keyGenForm.count || keyGenForm.count < 1 || keyGenForm.count > 5000) return notify("Count must be between 1 and 5000.");
    setKeyGenerating(true);
    try {
      const res = await api.admin.generateProductKeys({
        count: Number(keyGenForm.count),
        planId: keyGenForm.planId,
        durationDays: Number(keyGenForm.durationDays) || 30,
        batchLabel: keyGenForm.batchLabel || undefined,
      });
      setLastGeneratedBatch(res);
      notify(`Generated ${res.count} keys in batch "${res.batchLabel}".`);
      keySummary.refetch();
    } catch (err) { notify(err.message); }
    setKeyGenerating(false);
  }

  async function downloadKeys(batchLabel, status) {
    try {
      await api.admin.downloadProductKeys({ batchLabel, status });
    } catch (err) { notify(err.message); }
  }

  async function revokeBatch(batchLabel) {
    try {
      const res = await api.admin.revokeProductKeyBatch(batchLabel);
      notify(`Revoked ${res.revoked} unused key${res.revoked === 1 ? "" : "s"} in "${batchLabel}".`);
      keySummary.refetch();
    } catch (err) { notify(err.message); }
  }
  const [editingBonusId, setEditingBonusId] = useState(null);
  const [editingBonusValue, setEditingBonusValue] = useState("");
  async function saveReferralBonus(id) {
    const value = Number(editingBonusValue);
    if (!Number.isFinite(value) || value < 0) return notify("Enter a valid non-negative amount.");
    try {
      await api.admin.updateReferralBonus(id, value);
      setEditingBonusId(null);
      referrals.refetch();
    } catch (err) { notify(err.message); }
  }

  const [settingsForm, setSettingsForm] = useState(null);
  const settings = settingsForm || settingsRes.data;
  async function saveSettings() {
    try {
      await api.admin.updateSettings(settings);
      notify("Settings saved.");
      settingsRes.refetch();
      setSettingsForm(null);
    } catch (err) { notify(err.message); }
  }

  return (
    <Shell roleLabel="Super Admin" roleIcon={Shield} tone={T.secondary} identity={session?.user?.email || ""}
      tabs={tabs} active={tab} onTab={setTab} onExit={onExit}
      badges={{ support: openTickets, notifications: unreadNotifs, license: pendingLicensePayments, referrals: pendingReferralBonuses }}
      notifications={notifications.data} dashboardLang={dashboardLang}>

      <VerificationWarning />
      <SpokenAlerts notifications={notifications.data} />
      {tab === "overview" && (
        <>
          <div style={{ display: "flex", gap: 14, marginBottom: 18, flexWrap: "wrap" }}>
            <StatCard icon={CreditCard} label="SafeLinks revenue (this month)" value={formatMoney(revenue.data?.month || 0, platformCurrency)} sub={`${formatMoney(revenue.data?.allTime || 0, platformCurrency)} all time`} tone={T.success} />
            <StatCard icon={Building2} label="Active resellers" value={activeResellers} sub={`${(resellers.data || []).length} total`} tone={T.secondary} />
            <StatCard icon={Users} label="Total vouchers issued" value={totalVouchers} sub="across all resellers" tone={T.primary} />
            <StatCard icon={LifeBuoy} label="Open support tickets" value={openTickets} sub="awaiting your reply" tone={T.warning} />
            <StatCard icon={CreditCard} label="License payments" value={pendingLicensePayments} sub="awaiting confirmation" tone={pendingLicensePayments ? T.warning : T.success} />
          </div>
          <Panel title="Payments to SafeLinks" style={{ marginBottom: 18 }}>
            {!(revenue.data?.recent || []).length ? (
              <div style={{ fontSize: 13, color: T.sub }}>No licence or fee payments yet.</div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead><tr style={{ color: T.sub, textAlign: "left", fontSize: 11.5 }}>
                    <th style={{ padding: "6px 8px" }}>Date</th><th style={{ padding: "6px 8px" }}>Reseller</th><th style={{ padding: "6px 8px" }}>For</th><th style={{ padding: "6px 8px" }}>How</th><th style={{ padding: "6px 8px", textAlign: "right" }}>Amount</th>
                  </tr></thead>
                  <tbody>
                    {revenue.data.recent.slice(0, 8).map((r) => (
                      <tr key={r.id} style={{ borderTop: `1px solid ${T.border}` }}>
                        <td style={{ padding: "7px 8px", whiteSpace: "nowrap" }}>{new Date(Number(r.at)).toLocaleString()}</td>
                        <td style={{ padding: "7px 8px" }}>{r.company_name || r.reseller_id}</td>
                        <td style={{ padding: "7px 8px" }}>{r.kind}</td>
                        <td style={{ padding: "7px 8px", color: T.sub }}>{String(r.method || "").replace("online:paystack", "Paystack (online)")}</td>
                        <td style={{ padding: "7px 8px", textAlign: "right", fontWeight: 600 }}>{formatMoney(r.amount, r.currency || platformCurrency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          {resellers.loading ? <Loading /> : (
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
              <Panel title="Vouchers by reseller" style={{ flex: 1, minWidth: 340 }}>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={vouchersByReseller}>
                    <CartesianGrid stroke={T.border} vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: T.sub }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: T.sub }} axisLine={false} tickLine={false} width={30} allowDecimals={false} />
                    <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: `1px solid ${T.border}` }} />
                    <Bar dataKey="vouchers" fill={T.primary} radius={[5, 5, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              {monitoring.data && (
                <Panel title="Fleet snapshot" style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ fontSize: 13, lineHeight: 2.1 }}>
                    <div>Router uptime: <b>{monitoring.data.routerUptimePct}%</b> ({monitoring.data.onlineRouters}/{monitoring.data.totalRouters} online)</div>
                    <div>Command queue pending: <b>{monitoring.data.commandQueuePending}</b></div>
                    <div>Failed deliveries pending retry: <b>{monitoring.data.deliveryQueuePending}</b></div>
                  </div>
                </Panel>
              )}
            </div>
          )}
            <LiveRouters url="/api/admin/routers/live" />
        </>
      )}

      {tab === "resellers" && (
        <Panel title="All resellers" action={<Badge tone={T.primary}>{(resellers.data || []).length} total</Badge>}>
          {resellers.loading ? <Loading /> : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", color: T.sub, fontSize: 11.5, textTransform: "uppercase", letterSpacing: 0.4 }}>
                  <th style={{ padding: "6px 8px" }}>WiFi business</th><th>License key</th><th>Plan</th><th>Vouchers</th><th>Status</th><th>Expiry</th><th></th>
                </tr>
              </thead>
              <tbody>
                {(resellers.data || []).map((r) => {
                  const expired = r.subscriptionExpiry < Date.now();
                  const planName = (platformPlans.data || []).find((p) => p.id === r.subscriptionPlan)?.name || r.subscriptionPlan;
                  return (
                    <tr key={r.id} style={{ borderTop: `1px solid ${T.border}` }}>
                      <td style={{ padding: "10px 8px", fontWeight: 600, color: T.ink }}>{r.companyName}
                        <div style={{ fontWeight: 400, color: T.sub, fontSize: 12 }}>{r.email}</div>
                      </td>
                      <td style={{ fontFamily: "monospace", fontSize: 12.5 }}>{r.licenseKey}</td>
                      <td>{planName}</td>
                      <td>{r.voucherCount}</td>
                      <td><Badge tone={statusColor(r.status)}>{r.status}</Badge></td>
                      <td style={{ color: expired ? T.danger : T.sub, fontWeight: expired ? 700 : 400 }}>
                        {new Date(r.subscriptionExpiry).toLocaleDateString()}
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {r.status !== "active" && <Btn size="sm" variant="soft" tone={T.success} onClick={() => setResellerStatus(r.id, "active")}>Activate</Btn>}
                          {r.status !== "suspended" && <Btn size="sm" variant="soft" tone={T.danger} onClick={() => setResellerStatus(r.id, "suspended")}>Suspend</Btn>}
                          <Btn size="sm" variant="outline" onClick={() => resetResellerPassword(r)}>Reset password</Btn>
                          <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => deleteReseller(r)}><Trash2 size={12} /> Delete</Btn>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {!resellers.loading && (resellers.data || []).length === 0 && <EmptyRow text="No resellers yet." />}
        </Panel>
      )}

      {tab === "plans" && (
        <Panel title="Platform plans (what resellers pay you)" action={<Btn size="sm" onClick={() => setPlanEdits({ id: "plan_" + Date.now().toString(36), isNew: true, name: "New plan", description: "", pool_start: "192.168.88.10", pool_end: "192.168.88.254", bandwidth_percent: 5, maxDevices: 5, maxClients: 50, maxRouters: 1, maxVouchers: 200, bandwidthCapMbps: 50, features: {}, prices: [], availableCurrencies: [], activeCurrency: null, pricesLoading: false, pricesError: null })}><Plus size={14} /> New plan</Btn>}>
          {platformPlans.loading ? <Loading /> : (
            <>
              {viewCurrency && (
                <div style={{ marginBottom: 14, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: T.sub }}>Viewing prices in:</div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {["NGN","USD","GBP","EUR","XOF","XAF","GHS","KES","UGX","TZS","RWF","ZAR","ZMW","EGP","MAD"].map((cur) => {
                      const active = viewCurrency === cur;
                      return (
                        <button key={cur} type="button"
                          onClick={() => setViewCurrency(cur)}
                          style={{
                            padding: "4px 12px",
                            borderRadius: 20,
                            border: active ? `2px solid ${T.primary}` : `1px solid ${T.border}`,
                            background: active ? `${T.primary}18` : "white",
                            color: active ? T.primary : T.sub,
                            fontWeight: active ? 700 : 500,
                            fontSize: 12,
                            cursor: "pointer",
                          }}>{cur}</button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px,1fr))", gap: 12 }}>
                {(platformPlans.data || []).map((p) => {
                  const editing = planEdits?.id === p.id;
                  const priceInfo = planPriceRows[p.id] || { prices: [], currencies: [], default: null };
                  const row = priceInfo.prices.find((x) => x.currency === viewCurrency);
                  // No price in the viewed currency: fall back to the plan's
                  // default-currency price row (plans have no base price, so
                  // Number(p.price) gave NaN).
                  const fbRow = row || priceInfo.prices.find((x) => x.currency === priceInfo.default)
                    || priceInfo.prices.find((x) => x.enabled) || null;
                  const rawPrice = fbRow ? Number(fbRow.price) : Number(p.price ?? p.monthly_price_ngn);
                  const displayPrice = Number.isFinite(rawPrice) ? rawPrice : null;
                  const displayCur = fbRow ? fbRow.currency : (p.monthly_price_ngn != null ? "NGN" : (priceInfo.default || viewCurrency));
                  const isFallback = !row && displayCur !== viewCurrency;
                  const hasAnyCurrencies = priceInfo.prices.filter((x) => x.enabled).length;
                  return (
                    <div key={p.id} style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: 14 }}>
                      {editing ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          <Field label="Plan name">
                            <input style={inputStyle} value={planEdits.name}
                              onChange={(e) => setPlanEdits({ ...planEdits, name: e.target.value })} />
                          </Field>
                          <Field label="Short description (resellers see this)">
                            <input style={inputStyle} value={planEdits.description || ""}
                              onChange={(e) => setPlanEdits({ ...planEdits, description: e.target.value })} />
                          </Field>

                          <div style={{ fontSize: 12, fontWeight: 600, color: T.sub, marginTop: 4 }}>How resellers can pay (tick one or both)</div>
                          {(() => {
                            const bt = planEdits.billingType || "fixed";
                            const on = { fixed: bt !== "percent", percent: bt !== "fixed" };
                            const toggle = (k) => {
                              const next = { ...on, [k]: !on[k] };
                              if (!next.fixed && !next.percent) return notify("A plan needs at least one way to pay.");
                              setPlanEdits({ ...planEdits, billingType: next.fixed && next.percent ? "both" : next.fixed ? "fixed" : "percent" });
                            };
                            return (
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                {[["fixed", "Fixed monthly fee"], ["percent", "% of each sale (pay as you go)"]].map(([k, label]) => (
                                  <label key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 20, fontSize: 12.5, cursor: "pointer",
                                    border: on[k] ? `2px solid ${T.primary}` : `1px solid ${T.border}`, background: on[k] ? `${T.primary}18` : "#fff", fontWeight: on[k] ? 600 : 400 }}>
                                    <input type="checkbox" checked={on[k]} onChange={() => toggle(k)} style={{ accentColor: T.primary, margin: 0 }} />
                                    {label}
                                  </label>
                                ))}
                              </div>
                            );
                          })()}
                          {planEdits.billingType === "both" && (
                            <div style={{ fontSize: 11.5, color: T.sub, lineHeight: 1.5 }}>Each reseller on this plan picks one: the monthly fee, or the % of each sale.</div>
                          )}
                          {planEdits.billingType !== "fixed" && (
                            <div style={{ padding: 10, background: "#f8fafc", borderRadius: 8 }}>
                              <Field label="SafeLinks' share of each sale (%)">
                                <input style={inputStyle} type="number" min="0.5" max="50" step="0.5" value={planEdits.feePct}
                                  onChange={(e) => setPlanEdits({ ...planEdits, feePct: e.target.value })} />
                              </Field>
                              <div style={{ fontSize: 11.5, color: T.sub, marginTop: 6, lineHeight: 1.5 }}>
                                {planEdits.billingType === "both" ? "For resellers who choose this option: no monthly fee." : "No monthly fee."} Example: a ₦100 sale gives SafeLinks ₦{(100 * (Number(planEdits.feePct) || 0) / 100).toLocaleString()}.
                                Online payments are split automatically by Paystack; cash sales (printed vouchers, scratch cards) are billed to the reseller.
                              </div>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
                                <Field label="Minimum fee per cash voucher (₦)">
                                  <input style={inputStyle} type="number" min="0" step="1" value={planEdits.minFeeVoucher}
                                    onChange={(e) => setPlanEdits({ ...planEdits, minFeeVoucher: e.target.value })} />
                                </Field>
                                <Field label="Minimum fee per day of access (₦)">
                                  <input style={inputStyle} type="number" min="0" step="1" value={planEdits.minFeeDay}
                                    onChange={(e) => setPlanEdits({ ...planEdits, minFeeDay: e.target.value })} />
                                </Field>
                              </div>
                              <div style={{ fontSize: 11.5, color: T.sub, marginTop: 4, lineHeight: 1.5 }}>
                                Cash prices are set by the reseller, so these stop a reseller listing a plan at ₦1 and charging more in cash.
                              </div>
                            </div>
                          )}

                          {planEdits.billingType === "percent" ? null : planEdits.pricesLoading ? (
                            <div style={{ fontSize: 12, color: T.sub }}>Loading prices…</div>
                          ) : planEdits.pricesError ? (
                            <div style={{ fontSize: 12, color: T.danger }}>{planEdits.pricesError}</div>
                          ) : (
                            <>
                              <div style={{ fontSize: 12, fontWeight: 600, color: T.sub, marginTop: 4 }}>Prices (per currency)</div>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                                {(planEdits.availableCurrencies || []).map((cur) => {
                                  const r2 = planEdits.prices.find((x) => x.currency === cur);
                                  const active = planEdits.activeCurrency === cur;
                                  const has = !!r2 && r2.enabled;
                                  return (
                                    <button key={cur} type="button"
                                      onClick={() => setPlanEdits({ ...planEdits, activeCurrency: cur, currencyPrice: undefined, currencyEnabled: undefined })}
                                      style={{
                                        padding: "4px 10px",
                                        borderRadius: 20,
                                        border: active ? `2px solid ${T.primary}` : `1px solid ${T.border}`,
                                        background: active ? `${T.primary}18` : (has ? "#f0fff4" : "#fff"),
                                        color: has ? T.ink : T.sub,
                                        fontWeight: has ? 600 : 400,
                                        fontSize: 12,
                                        cursor: "pointer",
                                      }}>
                                      {cur}{r2?.is_platform_default ? " ★" : ""}
                                    </button>
                                  );
                                })}
                              </div>

                              {planEdits.activeCurrency && (() => {
                                const cur = planEdits.activeCurrency;
                                const r2 = planEdits.prices.find((x) => x.currency === cur) || { price: "", enabled: false, is_platform_default: false };
                                const priceVal = planEdits.currencyPrice !== undefined ? planEdits.currencyPrice : r2.price;
                                const enabledVal = planEdits.currencyEnabled !== undefined ? planEdits.currencyEnabled : r2.enabled;
                                return (
                                  <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, background: "#f8fafc", borderRadius: 8 }}>
                                    <Field label={`Price in ${cur}${r2.is_platform_default ? " (platform default ★)" : ""}`}>
                                      <input style={inputStyle} type="number" min="0"
                                        value={priceVal}
                                        onChange={(e) => setPlanEdits({ ...planEdits, currencyPrice: e.target.value })} />
                                    </Field>
                                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                                      <input type="checkbox"
                                        checked={!!enabledVal}
                                        onChange={(e) => setPlanEdits({ ...planEdits, currencyEnabled: e.target.checked })} />
                                      Enabled for new subscriptions
                                    </label>
                                  </div>
                                );
                              })()}
                            </>
                          )}

                          <div style={{ display: "flex", gap: 8 }}>
                            <Field label="Pool start">
                              <input style={{ ...inputStyle, fontFamily: "monospace" }} value={planEdits.pool_start}
                                onChange={(e) => setPlanEdits({ ...planEdits, pool_start: e.target.value })} />
                            </Field>
                            <Field label="Pool end">
                              <input style={{ ...inputStyle, fontFamily: "monospace" }} value={planEdits.pool_end}
                                onChange={(e) => setPlanEdits({ ...planEdits, pool_end: e.target.value })} />
                            </Field>
                          </div>

                          <Field label={`Bandwidth per user: ${planEdits.bandwidth_percent}% ≈ ${Math.max(1, Math.round(100 * Number(planEdits.bandwidth_percent) / 100))} Mbps`}>
                            <input type="range" min="1" max="100"
                              value={planEdits.bandwidth_percent}
                              onChange={(e) => setPlanEdits({ ...planEdits, bandwidth_percent: Number(e.target.value) })}
                              style={{ width: "100%" }} />
                          </Field>

                          <div style={{ fontSize: 12, fontWeight: 700, color: T.sub, marginTop: 10, textTransform: "uppercase", letterSpacing: 0.4 }}>Tier limits</div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                            <Field label="Max clients (reseller-wide)">
                              <input style={inputStyle} type="number" min="0"
                                value={planEdits.maxClients}
                                onChange={(e) => setPlanEdits({ ...planEdits, maxClients: e.target.value })} />
                            </Field>
                            <Field label="Max devices per voucher">
                              <input style={inputStyle} type="number" min="1"
                                value={planEdits.maxDevices}
                                onChange={(e) => setPlanEdits({ ...planEdits, maxDevices: e.target.value })} />
                            </Field>
                            <Field label="Max routers">
                              <input style={inputStyle} type="number" min="0"
                                value={planEdits.maxRouters}
                                onChange={(e) => setPlanEdits({ ...planEdits, maxRouters: e.target.value })} />
                            </Field>
                            <Field label="Max vouchers">
                              <input style={inputStyle} type="number" min="0"
                                value={planEdits.maxVouchers}
                                onChange={(e) => setPlanEdits({ ...planEdits, maxVouchers: e.target.value })} />
                            </Field>
                            <Field label="Bandwidth cap (Mbps)">
                              <input style={inputStyle} type="number" min="0"
                                value={planEdits.bandwidthCapMbps}
                                onChange={(e) => setPlanEdits({ ...planEdits, bandwidthCapMbps: e.target.value })} />
                            </Field>
                          </div>

                          <div style={{ fontSize: 12, fontWeight: 700, color: T.sub, marginTop: 10, textTransform: "uppercase", letterSpacing: 0.4 }}>Feature flags</div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 4 }}>
                            {[
                              ["custom_branding", "Custom branding"],
                              ["custom_domain", "Custom domain"],
                              ["api_access", "API access"],
                              ["reports_export", "Reports export"],
                              ["sms_alerts", "SMS alerts"],
                              ["priority_support", "Priority support"],
                              ["hourly_plans", "Hourly plans"],
                              ["white_label", "White label"],
                            ].map(([k, label]) => (
                              <label key={k} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                                <input type="checkbox"
                                  checked={!!(planEdits.features && planEdits.features[k])}
                                  onChange={(e) => setPlanEdits({
                                    ...planEdits,
                                    features: { ...(planEdits.features || {}), [k]: e.target.checked },
                                  })} />
                                {label}
                              </label>
                            ))}
                          </div>

                          <div style={{ display: "flex", gap: 6 }}>
                            <Btn size="sm" onClick={() => savePlatformPlan(planEdits)}><Save size={12} /> Save</Btn>
                            <Btn size="sm" variant="ghost" onClick={() => setPlanEdits(null)}>Cancel</Btn>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</div>
                          <div style={{ fontSize: 12, color: T.sub, marginBottom: 8 }}>{p.description}</div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            {p.billing_type === "percent" ? (
                              <div style={{ fontSize: 20, fontWeight: 700, color: T.secondary }}>
                                {Number(p.fee_pct)}%<span style={{ fontSize: 11, color: T.sub, fontWeight: 500 }}> of each sale · no monthly fee</span>
                              </div>
                            ) : (
                            <div style={{ fontSize: 20, fontWeight: 700, color: T.secondary }}>
                              {displayPrice == null ? <span style={{ fontSize: 13, color: T.danger }}>No price set — click Edit plan</span> : formatMoney(displayPrice, displayCur)}
                              <span style={{ fontSize: 11, color: T.sub, fontWeight: 500 }}>/mo</span>
                              {isFallback && <span style={{ fontSize: 10, color: T.sub, marginLeft: 6 }}>(fallback to {displayCur})</span>}
                              {p.billing_type === "both" && <div style={{ fontSize: 12, color: T.sub, fontWeight: 600 }}>or {Number(p.fee_pct)}% of each sale, no monthly fee</div>}
                            </div>
                            )}
                            <Btn size="sm" variant="outline" onClick={() => openPlanEditor(p)}>Edit plan</Btn>
                          </div>
                          <div style={{ fontSize: 11.5, color: T.sub, marginTop: 8 }}>
                            Up to {p.maxClients ?? p.max_clients} clients · {p.maxDevicesPerClient ?? p.max_devices_per_client} devices/client
                          </div>
                          <div style={{ fontSize: 11.5, color: T.sub, marginTop: 4, fontFamily: "monospace" }}>
                            Pool: {p.pool_start || "192.168.88.10"} – {p.pool_end || "192.168.88.254"} · {p.bandwidth_percent ?? 5}% BW/user
                          </div>
                          <div style={{ fontSize: 11, color: T.sub, marginTop: 6 }}>
                            {hasAnyCurrencies > 0
                              ? `Priced in ${priceInfo.prices.filter((x) => x.enabled).map((x) => x.currency).join(", ")}`
                              : "No per-currency prices set yet"}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </Panel>
      )}

      {tab === "installs" && (
        <Panel title="Installation log">
          {installations.loading ? <Loading /> : (installations.data || []).length === 0 ? <EmptyRow text="No installations yet." /> : (
            (installations.data || []).slice().sort((a, b) => b.time - a.time).map((i) => (
              <div key={i.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: T.ink }}>{i.company_name}{i.router_id ? <span style={{ fontWeight: 400, color: T.sub, fontSize: 12 }}> · {i.router_id}</span> : null}</div>
                  <div style={{ fontSize: 12, color: T.sub }}>{i.ip} · {i.location} · {timeAgo(i.time)}</div>
                </div>
                <Badge tone={statusColor(i.status)}>{i.status}</Badge>
              </div>
            ))
          )}
        </Panel>
      )}

      {tab === "sessions" && (
        <>
          {sessions.data?.backend && (
            <div style={{ display: "flex", gap: 14, marginBottom: 14, flexWrap: "wrap" }}>
              <StatCard icon={Gauge} label="API p99 (5 min)" value={`${sessions.data.backend.p99Ms || 0}ms`} tone={T.primary} />
              <StatCard icon={Cpu} label="API calls (5 min)" value={String(sessions.data.backend.calls || 0)} tone={T.success} />
              <StatCard icon={Router} label="Error rate" value={`${((sessions.data.backend.errorRate || 0) * 100).toFixed(2)}%`} tone={(sessions.data.backend.errorRate || 0) > 0.05 ? T.warning : T.success} />
            </div>
          )}
          <Panel title="Active sessions — platform-wide" action={<Badge tone={T.primary}>{(sessions.data?.sessions || []).length} router(s)</Badge>}>
            {sessions.loading ? <Loading /> : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", color: T.sub, fontSize: 11.5, textTransform: "uppercase" }}>
                    <th style={{ padding: "6px 8px" }}>Reseller</th>
                    <th>Router</th>
                    <th>Users</th>
                    <th>CPU</th>
                    <th>RAM</th>
                    <th>Uptime</th>
                    <th>Location</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(sessions.data?.sessions || []).map((s) => (
                    <tr key={s.resellerId + "|" + (s.routerId || "")} style={{ borderTop: `1px solid ${T.border}` }}>
                      <td style={{ padding: "9px 8px", fontWeight: 600 }}>{s.resellerName}</td>
                      <td style={{ fontFamily: "monospace", fontSize: 12 }}>{s.routerModel || "—"}</td>
                      <td>{s.activeUsers || 0}</td>
                      <td>{s.cpuLoad != null ? s.cpuLoad + "%" : "—"}</td>
                      <td>{s.ramPct != null ? s.ramPct + "%" : "—"}</td>
                      <td style={{ color: T.sub }}>{s.uptimeDays != null ? s.uptimeDays + "d" : "—"}</td>
                      <td style={{ color: T.sub, fontSize: 12 }}>{s.location ? (s.location.city ? s.location.city + ", " + s.location.country : s.location.country) : "—"}</td>
                      <td><Badge tone={s.online ? T.success : T.danger}>{s.online ? "online" : "offline"}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!sessions.loading && (sessions.data?.sessions || []).length === 0 && <EmptyRow text="No routers connected yet." />}
          </Panel>
        </>
      )}

      {tab === "monitoring" && (
        <>
          {monitoring.loading ? <Loading /> : monitoring.data && (
            <>
              <div style={{ display: "flex", gap: 14, marginBottom: 14, flexWrap: "wrap" }}>
                <StatCard icon={Cpu} label="API health" value="Operational" tone={T.success} />
                <StatCard icon={Router} label="Router uptime" value={`${monitoring.data.routerUptimePct}%`} sub={`${monitoring.data.onlineRouters}/${monitoring.data.totalRouters} routers online`} tone={monitoring.data.routerUptimePct > 80 ? T.success : T.warning} />
                <StatCard icon={Mail} label="Delivery queue" value={monitoring.data.deliveryQueuePending} sub="failed deliveries pending retry" tone={monitoring.data.deliveryQueuePending ? T.warning : T.success} />
                <StatCard icon={Gauge} label="Avg API response" value={`${monitoring.data.avgApiResponseMs}ms`} tone={T.primary} />
              </div>
              <Panel title="Router fleet">
                {(monitoring.data.routers || []).length === 0 && <EmptyRow text="No routers registered yet." />}
                {(monitoring.data.routers || []).map((rt) => (
                  <div key={rt.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 4px", borderBottom: `1px solid ${T.border}` }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{rt.router_id} <span style={{ fontWeight: 400, color: T.sub }}>· {rt.company_name}</span></div>
                      <div style={{ fontSize: 11.5, color: T.sub }}>{rt.model} · {rt.firmware} · last check-in {timeAgo(rt.last_check_in)}</div>
                    </div>
                    <Badge tone={statusColor(rt.status)}>{rt.status}</Badge>
                  </div>
                ))}
              </Panel>
            </>
          )}
        </>
      )}

      {tab === "license" && (
        <Panel title="Reseller license payments" action={<Badge tone={pendingLicensePayments ? T.warning : T.success}>{pendingLicensePayments} pending</Badge>}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14 }}>
            Resellers transfer their license fee straight to your bank account (set it under Settings) and submit a reference here. Confirming extends their subscription by 30 days.
          </div>
          {licensePayments.loading ? <Loading /> : (licensePayments.data || []).length === 0 ? <EmptyRow text="No license payment submissions yet." /> : (
            licensePayments.data.slice().sort((a, b) => b.time - a.time).map((p) => (
              <div key={p.id} style={{ padding: "13px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{p.company_name} <span style={{ fontWeight: 400, color: T.sub }}>— {p.kind === "fees" ? "pay-as-you-go fees" : p.plan_name}</span></div>
                    <div style={{ fontSize: 12, color: T.sub, marginTop: 2 }}>
                      {formatMoney(p.amount, platformCurrency)} via {p.method} · ref: <span style={{ fontFamily: "monospace" }}>{p.reference}</span> · {timeAgo(p.time)}
                      {p.receipt_url && (
                        <> · <a href={fileUrl(p.receipt_url)} target="_blank" rel="noreferrer" style={{ color: T.primary, fontWeight: 600 }}>view receipt</a></>
                      )}
                    </div>
                  </div>
                  {p.status === "pending" ? (
                    <div style={{ display: "flex", gap: 6 }}>
                      <Btn size="sm" tone={T.success} onClick={() => decideLicensePayment(p.id, "confirmed")}>Confirm</Btn>
                      <Btn size="sm" variant="soft" tone={T.danger} onClick={() => decideLicensePayment(p.id, "rejected")}>Reject</Btn>
                    </div>
                  ) : (
                    <Badge tone={statusColor(p.status)}>{p.status}</Badge>
                  )}
                </div>
              </div>
            ))
          )}
        </Panel>
      )}

      {tab === "referrals" && (
        <Panel title="Referral program" action={<Badge tone={pendingReferralBonuses ? T.warning : T.success}>{pendingReferralBonuses} awaiting payout</Badge>}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, maxWidth: 600 }}>
            Every reseller has their own referral code (see their Referrals tab) they can hand to prospective resellers or marketers. When someone signs up with a code, it shows up here as "signed up" — you send the bonus by hand (same manual-transfer pattern as everything else) and mark it paid once you have. A flagged referral looks like a self-referral (see backend README) and can't be paid until you've reviewed it.
          </div>
          {referrals.loading ? <Loading /> : (
            <>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 18 }}>
                <StatCard icon={Users} label="Signed up — pending" value={referrals.data?.summary?.signedUp ?? 0} tone={T.warning} />
                <StatCard icon={Gift} label="Bonuses paid" value={referrals.data?.summary?.bonusPaid ?? 0} tone={T.success} />
                <StatCard icon={AlertCircle} label="Flagged (self-referral)" value={referrals.data?.summary?.flagged ?? 0} tone={T.danger} />
                <StatCard icon={DollarSign} label="Pending payout" value={formatMoney(referrals.data?.summary?.totalPending, platformCurrency)} tone={T.warning} />
                <StatCard icon={DollarSign} label="Total paid out" value={formatMoney(referrals.data?.summary?.totalPaidOut, platformCurrency)} tone={T.success} />
              </div>
              {(referrals.data?.referrals || []).length === 0 ? (
                <EmptyRow text="No referrals yet." />
              ) : (
                referrals.data.referrals.map((r) => (
                  <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "13px 4px", borderBottom: `1px solid ${T.border}`, flexWrap: "wrap" }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                        {r.referrer_company_name} <span style={{ fontWeight: 400, color: T.sub }}>referred</span> {r.referred_company_name || r.name || r.email || r.phone || "—"}
                      </div>
                      <div style={{ fontSize: 11.5, color: T.sub, marginTop: 2 }}>
                        {r.referrer_email}{r.email ? ` · invited: ${r.email}` : ""}{r.phone ? ` · ${r.phone}` : ""} · {timeAgo(r.created_at)}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {editingBonusId === r.id ? (
                        <>
                          <input style={{ ...inputStyle, width: 90 }} type="number" min="0" step="0.01" value={editingBonusValue} onChange={(e) => setEditingBonusValue(e.target.value)} autoFocus />
                          <Btn size="sm" onClick={() => saveReferralBonus(r.id)}><Save size={12} /></Btn>
                          <Btn size="sm" variant="ghost" onClick={() => setEditingBonusId(null)}>Cancel</Btn>
                        </>
                      ) : (
                        <div
                          style={{ fontSize: 12.5, color: T.sub, cursor: r.status === "signed_up" ? "pointer" : "default", textDecoration: r.status === "signed_up" ? "underline dotted" : "none" }}
                          title={r.status === "signed_up" ? "Click to adjust this bonus amount" : undefined}
                          onClick={() => { if (r.status === "signed_up") { setEditingBonusId(r.id); setEditingBonusValue(String(r.bonus_amount)); } }}
                        >
                          {formatMoney(r.bonus_amount, platformCurrency)}
                        </div>
                      )}
                      {r.status === "signed_up" ? (
                        <Btn size="sm" tone={T.success} onClick={() => markReferralPaid(r.id)}><Gift size={13} /> Mark bonus paid</Btn>
                      ) : r.status === "flagged" ? (
                        <Badge tone={T.danger}>Flagged — possible self-referral</Badge>
                      ) : (
                        <Badge tone={statusColor(r.status === "bonus_paid" ? "confirmed" : "pending")}>
                          {r.status === "bonus_paid" ? "Bonus paid" : "Invited — not yet signed up"}
                        </Badge>
                      )}
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </Panel>
      )}

      {tab === "productKeys" && (
        <>
          <Panel title="Generate keys">
            <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, maxWidth: 640 }}>
              For manual/offline distribution — generate a batch of one-time activation keys for a plan you've already been paid for outside this system, then hand them out however fits (printed, texted, read over the phone). A reseller enters one in their License tab for <b>instant</b> activation — no confirmation step, because the vetting already happened before you generated the key.
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1.4fr", gap: 12, alignItems: "end", maxWidth: 780, marginBottom: 12 }}>
              <Field label="How many">
                <input style={inputStyle} type="number" min="1" max="5000" value={keyGenForm.count}
                  onChange={(e) => setKeyGenForm({ ...keyGenForm, count: e.target.value })} />
              </Field>
              <Field label="Plan">
                <select style={inputStyle} value={keyGenForm.planId} onChange={(e) => setKeyGenForm({ ...keyGenForm, planId: e.target.value })}>
                  <option value="">Choose…</option>
                  {(platformPlans.data || []).map((p) => <option key={p.id} value={p.id}>{p.name} ({formatMoney(p.price, platformCurrency)})</option>)}
                </select>
              </Field>
              <Field label="Duration (days)">
                <input style={inputStyle} type="number" min="1" value={keyGenForm.durationDays}
                  onChange={(e) => setKeyGenForm({ ...keyGenForm, durationDays: e.target.value })} />
              </Field>
              <Field label="Batch label (optional)" hint="For your own tracking — e.g. 'Lagos Expo Aug 2026'">
                <input style={inputStyle} value={keyGenForm.batchLabel} onChange={(e) => setKeyGenForm({ ...keyGenForm, batchLabel: e.target.value })} placeholder="defaults to today's date" />
              </Field>
            </div>
            <Btn onClick={generateKeys} disabled={keyGenerating}><KeyRound size={14} /> {keyGenerating ? "Generating…" : "Generate keys"}</Btn>

            {lastGeneratedBatch && (
              <div style={{ marginTop: 16, background: T.bg, borderRadius: 10, padding: 14, maxWidth: 780 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Just generated: {lastGeneratedBatch.count} keys — "{lastGeneratedBatch.batchLabel}"</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn size="sm" variant="outline" onClick={() => { navigator.clipboard?.writeText(lastGeneratedBatch.keys.join("\n")); notify("Keys copied to clipboard."); }}>
                      <Copy size={12} /> Copy all
                    </Btn>
                    <Btn size="sm" variant="outline" onClick={() => downloadKeys(lastGeneratedBatch.batchLabel, "unused")}>
                      <Download size={12} /> Download .txt
                    </Btn>
                  </div>
                </div>
                <div style={{ maxHeight: 160, overflowY: "auto", fontFamily: "monospace", fontSize: 12, color: T.sub, lineHeight: 1.7, columns: 2 }}>
                  {lastGeneratedBatch.keys.slice(0, 200).map((k) => <div key={k}>{k}</div>)}
                  {lastGeneratedBatch.keys.length > 200 && <div>…and {lastGeneratedBatch.keys.length - 200} more (download for the full list)</div>}
                </div>
              </div>
            )}
          </Panel>

          <div style={{ height: 20 }} />

          <Panel title="Batches">
            {keySummary.loading ? <Loading /> : (keySummary.data || []).length === 0 ? (
              <EmptyRow text="No keys generated yet." />
            ) : (
              keySummary.data.map((b) => (
                <div key={b.batch_label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "13px 4px", borderBottom: `1px solid ${T.border}`, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{b.batch_label}</div>
                    <div style={{ fontSize: 11.5, color: T.sub, marginTop: 2 }}>
                      {b.total} total · {timeAgo(b.created_at)}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <Badge tone={T.sub}>{b.unused} unused</Badge>
                    <Badge tone={T.success}>{b.used} used</Badge>
                    {b.revoked > 0 && <Badge tone={T.danger}>{b.revoked} revoked</Badge>}
                    <Btn size="sm" variant="outline" onClick={() => downloadKeys(b.batch_label, "unused")} disabled={b.unused === 0}>
                      <Download size={12} /> Download unused
                    </Btn>
                    <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => { if (confirm(`Revoke all ${b.unused} unused keys in "${b.batch_label}"? This can't be undone.`)) revokeBatch(b.batch_label); }} disabled={b.unused === 0}>
                      <Ban size={12} /> Revoke unused
                    </Btn>
                  </div>
                </div>
              ))
            )}
          </Panel>
        </>
      )}

      {tab === "support" && (
        <Panel title="Reseller support tickets" action={<Badge tone={openTickets ? T.warning : T.success}>{openTickets} open</Badge>}>
          {support.loading ? <Loading /> : (support.data || []).length === 0 ? <EmptyRow text="No tickets from resellers yet." /> : (
            support.data.slice().sort((a, b) => b.time - a.time).map((t) => (
              <div key={t.id} style={{ padding: "14px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{t.subject}</div>
                  <Badge tone={statusColor(t.status)}>{t.status}</Badge>
                </div>
                <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 6 }}>
                  {t.company_name}{t.reseller_email ? ` · ${t.reseller_email}` : ""}{t.reseller_whatsapp ? ` · ${t.reseller_whatsapp}` : ""} · {timeAgo(t.time)}
                </div>
                <div style={{ fontSize: 13, color: T.ink, background: T.bg, borderRadius: 8, padding: 10, marginBottom: 8 }}>
                  {t.message}
                  {t.attachment_url && (
                    <div style={{ marginTop: 6 }}><a href={fileUrl(t.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.primary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                  )}
                </div>
                {(t.messages || []).map((m) => (
                  <div key={m.id} style={{
                    fontSize: 13, color: T.ink, borderRadius: 6, padding: 10, marginBottom: 8,
                    background: m.sender === "admin" ? `${T.secondary}0d` : T.bg,
                    borderLeft: m.sender === "admin" ? `3px solid ${T.secondary}` : "none",
                    marginLeft: m.sender === "admin" ? 0 : 16,
                  }}>
                    <b>{m.sender === "admin" ? "You" : t.company_name}:</b> {m.message || <i style={{ color: T.sub }}>(voice note / attachment)</i>}
                    {m.attachment_url && (
                      <div style={{ marginTop: 4 }}><a href={fileUrl(m.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.secondary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                    )}
                    <div style={{ fontSize: 10.5, color: T.sub, marginTop: 3 }}>{timeAgo(m.time)}</div>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8 }}>
                  <input style={inputStyle} placeholder="Write a reply…" value={reply[t.id] || ""} onChange={(e) => setReply((r2) => ({ ...r2, [t.id]: e.target.value }))} />
                  <Btn size="sm" onClick={() => sendReply(t.id)}><MessageSquare size={13} /> {dt(dashboardLang, "sendReply")}</Btn>
                  {t.status === "open" ? (
                    <Btn size="sm" variant="soft" tone={T.success} onClick={() => setTicketStatus(t.id, "resolved")}><CheckCircle2 size={13} /> {dt(dashboardLang, "resolve")}</Btn>
                  ) : (
                    <Btn size="sm" variant="ghost" onClick={() => setTicketStatus(t.id, "open")}>{dt(dashboardLang, "reopen")}</Btn>
                  )}
                </div>
                <AttachmentPicker
                  onUpload={uploadSupportAttachment}
                  attachmentUrl={replyAttachment[t.id] || null}
                  setAttachmentUrl={(url) => setReplyAttachment((r2) => ({ ...r2, [t.id]: url }))}
                  lang={dashboardLang}
                />
              </div>
            ))
          )}
        </Panel>
      )}

      {tab === "notifications" && (
        <Panel title="Notification center" action={<span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}><SoundToggle /><Btn size="sm" variant="ghost" onClick={markAllRead}>{dt(dashboardLang, "markAllRead")}</Btn></span>}>
          {notifications.loading ? <Loading /> : (notifications.data || []).length === 0 ? <EmptyRow text="You're all caught up." /> : (
            notifications.data.slice().sort((a, b) => b.time - a.time).map((n) => (
              <div key={n.id} onClick={() => onNotificationClick(n)}
                style={{
                  display: "flex", gap: 12, padding: "12px 4px", borderBottom: `1px solid ${T.border}`, opacity: n.read ? 0.6 : 1,
                  cursor: n.action_tab ? "pointer" : "default",
                }}>
                <div style={{ width: 30, height: 30, borderRadius: 8, background: `${T.secondary}18`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {n.type === "install" ? <Router size={14} color={T.secondary} /> : n.type === "payment" ? <DollarSign size={14} color={T.success} /> : n.type === "referral" ? <Gift size={14} color={T.secondary} /> : <AlertCircle size={14} color={T.warning} />}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: T.ink }}>{n.title}</div>
                  <div style={{ fontSize: 12.5, color: T.sub }}>{n.message}</div>
                  <div style={{ fontSize: 11, color: T.sub, marginTop: 3 }}>{timeAgo(n.time)}</div>
                </div>
                {n.action_tab && <ChevronRight size={16} color={T.sub} style={{ marginTop: 6, flexShrink: 0 }} />}
                {!n.read && <span style={{ width: 8, height: 8, borderRadius: "50%", background: T.primary, marginTop: 5, flexShrink: 0 }} />}
              </div>
            ))
          )}
        </Panel>
      )}

      {tab === "marketing" && <MarketingTab />}
      {tab === "usage" && <UsageFeesTab />}

      {tab === "settings" && (
        <Panel title="Contact & bank settings">
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 16, maxWidth: 520 }}>
            There is no automated email/WhatsApp sending anywhere in SAFE_Links — every notice is sent by hand. This is simply the contact info resellers see when they need to reach you, and the account they transfer license fees to.
          </div>
          {settingsRes.loading || !settings ? <Loading /> : (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, maxWidth: 640 }}>
              <Field label="Contact email">
                <input style={inputStyle} value={settings.contactEmail ?? settings.contact_email ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, contactEmail: e.target.value })} placeholder="contact@safelinks.com.ng" />
              </Field>
              <Field label="Contact WhatsApp number">
                <input style={inputStyle} value={settings.contactWhatsapp ?? settings.contact_whatsapp ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, contactWhatsapp: e.target.value })} placeholder="+1 555 010 1000" />
              </Field>
              <Field label="Bank name">
                <input style={inputStyle} value={settings.bankName ?? settings.bank_name ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, bankName: e.target.value })} />
              </Field>
              <Field label="Account name">
                <input style={inputStyle} value={settings.bankAccountName ?? settings.bank_account_name ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, bankAccountName: e.target.value })} />
              </Field>
              <Field label="Account number">
                <input style={inputStyle} value={settings.bankAccountNumber ?? settings.bank_account_number ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, bankAccountNumber: e.target.value })} />
              </Field>
              <Field label="USSD code (optional)">
                <input style={inputStyle} value={settings.ussdCode ?? settings.ussd_code ?? ""}
                  onChange={(e) => setSettingsForm({ ...settings, ussdCode: e.target.value })} />
              </Field>
              <Field label="Platform currency (what you charge resellers)">
                <select style={inputStyle} value={settings.platformCurrency ?? settings.platform_currency ?? "USD"}
                  onChange={(e) => setSettingsForm({ ...settings, platformCurrency: e.target.value })}>
                  {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                </select>
              </Field>
              <Field label="Dashboard language (this console, for you)">
                <select style={inputStyle} value={settings.dashboardLanguage ?? settings.dashboard_language ?? "en"}
                  onChange={(e) => setSettingsForm({ ...settings, dashboardLanguage: e.target.value })}>
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </Field>
              <Field label="Referral bonus amount" hint="Paid to a reseller when someone signs up with their code — snapshotted onto each new invite, so changing this doesn't affect bonuses already promised.">
                <input style={inputStyle} type="number" min="0" step="0.01"
                  value={settings.referralBonusAmount ?? settings.referral_bonus_amount ?? 10}
                  onChange={(e) => setSettingsForm({ ...settings, referralBonusAmount: Number(e.target.value) })} />
              </Field>
              <Field label="Free trial for new resellers (days)" hint="0 = no free trial: new resellers stay locked until they pay for a license, redeem a product key, or you press Activate. Set e.g. 7 to let them try first.">
                <input style={inputStyle} type="number" min="0" max="90" step="1"
                  value={settings.resellerTrialDays ?? settings.reseller_trial_days ?? 0}
                  onChange={(e) => setSettingsForm({ ...settings, resellerTrialDays: Number(e.target.value) })} />
              </Field>
              <div style={{ gridColumn: "1 / -1" }}>
                <Btn onClick={saveSettings}><Save size={14} /> {dt(dashboardLang, "saveSettings")}</Btn>
              </div>
            </div>
          )}
        </Panel>
      )}
      {tab === "settings" && <div style={{ marginTop: 16 }}><TwoFactorPanel notify={notify} /></div>}
    </Shell>
  );
}


import { fileUrl } from "./ui.jsx";
import React, { useState, useEffect } from "react";
import PaymentButton from "./PaymentButton.jsx";
import {
  Building2, Users, Activity, Router, Mail, Package, Palette, Zap, Inbox,
  DollarSign, Key, Smartphone, LifeBuoy, Plus, Trash2, Pause, Play, Save,
  RotateCw, ChevronRight, Clock, CreditCard, TrendingUp, MessageSquare,
  CheckCircle2, XCircle, Lock, Wifi, Bell, AlertCircle, Gift, Copy, Phone,
} from "lucide-react";
import {
  T, Shell, Panel, StatCard, Badge, Btn, Field, inputStyle, EmptyRow, Loading,
  statusColor, timeAgo, TransferPayBlock, formatMoney, CURRENCIES, AttachmentPicker,
} from "./ui.jsx";
import { api, fileToBase64 } from "./api.js";
import { useResource, usePollingResource } from "./hooks.js";
import SpokenAlerts, { SoundToggle } from "./SpokenAlerts.jsx";
import { useOfflineResource } from "./offline/useOfflineResource.js";
import { SyncProvider, useSyncStatus, queueOfflineAction } from "./offline/syncContext.jsx";
import { getPendingBlob, deletePendingBlob } from "./offline/offlineStore.js";
import { isPlaceholder, extractBlobId } from "./offline/attachmentPlaceholder.js";
import InstallerWizard from "./InstallerWizard.jsx";
import GrowthTab, { RouterSetupPanel } from "./GrowthTab.jsx";
import { http } from "./api.js";
import { LANGUAGES, t } from "./i18n.js";
import { dt } from "./dashboardI18n.js";

const DURATIONS = [
  { key: "daily", label: "Daily" }, { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" }, { key: "3months", label: "3 months" },
  { key: "6months", label: "6 months" }, { key: "yearly", label: "Yearly" },
];

const DURATION_UNITS = [
  { key: "minute", label: "Minutes" },
  { key: "hour",   label: "Hours"   },
  { key: "day",    label: "Days"    },
  { key: "week",   label: "Weeks"   },
  { key: "month",  label: "Months"  },
  { key: "year",   label: "Years"   },
];

function formatPlanDuration(p) {
  if (p && p.duration_value && p.duration_unit) {
    const n = Number(p.duration_value);
    const unit = p.duration_unit + (n === 1 ? "" : "s");
    return n + " " + unit;
  }
  const legacy = DURATIONS.find((d) => d.key === p?.duration);
  return legacy ? legacy.label.toLowerCase() : (p?.duration || "");
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// Helper: Format countdown timer for expiry
function getExpiryCountdown(expiresAt) {
  if (!expiresAt) return "—";
  const now = Date.now();
  const expires = Number(expiresAt);
  const diff = expires - now;
  
  if (diff < 0) return "Expired";
  if (diff < 60000) return `${Math.ceil(diff / 1000)}s`; // Less than 1 minute
  if (diff < 3600000) return `${Math.ceil(diff / 60000)}m`; // Less than 1 hour
  if (diff < 86400000) return `${Math.ceil(diff / 3600000)}h`; // Less than 1 day
  return `${Math.ceil(diff / 86400000)}d`; // Days
}

export default function ResellerApp({ session, onExit, notify }) {
  const [tab, setTab] = useState("growth");
  // Pay-as-you-go: yesterday's fees unpaid -> only the License tab (to pay).
  const feesState = useResource(() => http.get("/api/reseller/fees"), []);
  const feesLocked = !!feesState.data?.locked;
  useEffect(() => { if (feesLocked && tab !== "license") setTab("license"); }, [feesLocked, tab]);
  const [countdownNow, setCountdownNow] = useState(Date.now());
  const [voucherGenForm, setVoucherGenForm] = useState({ count: 10, planId: "" });
  const [generatedVouchers, setGeneratedVouchers] = useState(null);

  const vouchers = useResource(() => api.reseller.vouchers(), [], (r) => r.vouchers);
  const sessions = usePollingResource(() => api.reseller.activeSessions(), [], (r) => r.sessions, 10000);
  const routers = useResource(() => api.reseller.routers(), [], (r) => r.routers);
  const deliveryLogs = useResource(() => api.reseller.deliveryLogs(), [], (r) => r.deliveryLogs);
  const plans = useResource(() => api.reseller.plans(), [], (r) => r.plans);
  const portalSettingsRes = useResource(() => api.reseller.portalSettings(), []);
  const pending = useOfflineResource(() => api.reseller.pendingActivations(), "pendingActivations", [], (r) => r.pendingActivations);
  const billing = useResource(() => api.reseller.billing(), []);
  const license = useResource(() => api.reseller.license(), []);
  const sessionsRes = useResource(() => api.reseller.sessions(), []);
  const bankInfo = useResource(() => api.reseller.platformBankInfo(), []);
  const support = useOfflineResource(() => api.reseller.support(), "support", [], (r) => r.tickets);
  const customerSupport = useOfflineResource(() => api.reseller.customerSupport(), "customerSupport", [], (r) => r.tickets);
  const notifications = usePollingResource(() => api.reseller.notifications(), [], (r) => r.notifications, 15000);
  const referrals = useResource(() => api.reseller.referrals(), []);

  const openTickets = (support.data || []).filter((t) => t.status === "open").length;
  const openCustomerTickets = (customerSupport.data || []).filter((t) => t.status === "open").length;
  const unreadNotifs = (notifications.data || []).filter((n) => !n.read).length;
  const pendingCount = (pending.data || []).filter((r) => r.status === "pending").length;
  const accountPending = license.data?.status === "pending";
  const accountSuspended = license.data?.status === "suspended";
  const licenseExpired = license.data && !accountPending
    ? (accountSuspended || (license.data.billing !== "percent" && Number(license.data.subscription_expiry) > 0 && Number(license.data.subscription_expiry) < Date.now()))
    : false;
  // Applies to everything the reseller charges their own end-users
  // (plans, vouchers, revenue) — NOT the platform license fee paid to
  // Super Admin, which is set by Super Admin (see platformCurrency below,
  // sourced from bankInfo, not assumed to be USD).
  const currency = portalSettingsRes.data?.currency || "USD";
  const platformCurrency = bankInfo.data?.platformCurrency || "USD";
  const dashboardLang = portalSettingsRes.data?.dashboardLanguage || portalSettingsRes.data?.dashboard_language || "en";
  const companyName = session?.user?.companyName || "";

  // Update countdown timer every second for live expiry timers
  useEffect(() => {
    const interval = setInterval(() => setCountdownNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const tabs = [
    { key: "growth", label: "Growth", icon: TrendingUp },
    { key: "vouchers", label: dt(dashboardLang, "tabVouchers"), icon: Users },
    { key: "clients", label: "Clients", icon: Activity },
    { key: "sessions", label: dt(dashboardLang, "tabSessions"), icon: Activity },
    { key: "routers", label: dt(dashboardLang, "tabRouters"), icon: Router },
    { key: "delivery", label: dt(dashboardLang, "tabDelivery"), icon: Mail },
    { key: "plans", label: dt(dashboardLang, "tabPlans"), icon: Package },
    { key: "portal", label: dt(dashboardLang, "tabPortal"), icon: Palette },
    { key: "pending", label: dt(dashboardLang, "tabPending"), icon: Inbox },
    { key: "billing", label: dt(dashboardLang, "tabBilling"), icon: DollarSign },
    { key: "license", label: dt(dashboardLang, "tabResellerLicense"), icon: Key },
    { key: "referrals", label: dt(dashboardLang, "tabReferrals"), icon: Gift },
    { key: "installer", label: dt(dashboardLang, "tabInstaller"), icon: Smartphone },
    { key: "support", label: dt(dashboardLang, "tabSupport"), icon: LifeBuoy },
    { key: "notifications", label: dt(dashboardLang, "tabNotifications"), icon: Bell },
  ];

  // --- Vouchers ---
  const [revealPw, setRevealPw] = useState({});
  async function generateVouchers() {
    if (!voucherGenForm.planId) return notify("Choose a plan first.");
    try {
      const res = await api.reseller.generateVouchers(voucherGenForm);
      if (res.needsPayment) {
        // A flat fee per batch, paid on Paystack; the vouchers are made when they come back.
        if (!window.confirm(`Pay ₦${Number(res.amount).toLocaleString()} to generate ${voucherGenForm.count || ""} vouchers?`.replace("  ", " "))) return;
        window.location.href = res.checkoutUrl;
        return;
      }
      setGeneratedVouchers(res.vouchers);
      notify(`Generated ${res.count} vouchers.`);
      vouchers.refetch();
    } catch (err) { notify(err.message); }
  }

  // Back from paying the generation fee: make the batch now.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const ref = p.get("reference") || p.get("trxref");
    if (!p.get("genpay") || !ref) return;
    window.history.replaceState({}, "", window.location.pathname);
    setTab("vouchers");
    notify("Payment received. Generating your vouchers…");
    let tries = 0;
    const attempt = () => api.reseller.confirmVoucherGeneration(ref).then((res) => {
      if (res.generating && ++tries < 15) return setTimeout(attempt, 2000);
      if (res.vouchers?.length) setGeneratedVouchers(res.vouchers);
      notify(res.generating ? "Your vouchers are being made. They'll appear in the list shortly." : `Generated ${res.count} vouchers.`);
      vouchers.refetch();
    }).catch((err) => {
      // Paystack can take a moment to confirm.
      if (/hasn't gone through/.test(err.message) && ++tries < 8) return setTimeout(attempt, 3000);
      notify(err.message);
    });
    attempt();
  }, []);

  function downloadVouchersCsv(only) {
    const list = Array.isArray(only) ? only : (generatedVouchers && generatedVouchers.length > 0) ? generatedVouchers : (vouchers.data || []);
    if (!list.length) return;
    const header = "Voucher Code,Password,Plan,Expires At\n";
    const rows = list.map(v => {
      const planName = v.plan_name || ((plans.data || []).find(p => p.id === v.plan_id)?.name) || 'Standard';
      const exp = v.expires_at ? new Date(Number(v.expires_at)).toISOString() : '';
      return v.username + "," + (v.password || "") + "," + planName + "," + exp;
    }).join("\n");
    const blob = new Blob([header + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "vouchers-" + Date.now() + ".csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadQrCodes(only) {
    const list = Array.isArray(only) ? only : (generatedVouchers && generatedVouchers.length > 0) ? generatedVouchers : (vouchers.data || []);
    if (!list.length) return;
    const rid = session?.user?.id || session?.user?.resellerId || "";
    const cards = list.map(function(v) {
      var url = "https://safelinks.com.ng/portal/" + encodeURIComponent(rid) + "?voucher=" + encodeURIComponent(v.username);
      var qr = "https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=" + encodeURIComponent(url);
      var pi = (plans.data || []).find(function(p) { return p.id === v.plan_id; });
      var pname = pi ? pi.name : 'Standard';
      var durStr = pi ? (pi.duration_value + ' ' + pi.duration_unit) : '30 days';
      return '<div class="card">' +
        '<img src="' + qr + '" alt="QR" />' +
        '<div class="cred" style="font-weight:bold;font-size:14px;margin:8px 0;">' + v.username + '</div>' +
        '<div style="font-size:11px;color:#666;">' + pname + ' - ' + durStr + '</div>' +
      '</div>';
    }).join("");
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Voucher QR Codes</title>' +
      '<style>body{font-family:sans-serif;padding:20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px;background:#f8fafc;}' +
      '.card{border:1px solid #cbd5e1;border-radius:10px;padding:14px;text-align:center;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,0.05);}' +
      'img{width:150px;height:150px;display:block;margin:0 auto 8px;}' +
      '.cred{font-family:monospace;font-size:12px;color:#334155;margin-top:4px;}</style>' +
      '</head><body>' + cards + '</body></html>';
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "voucher-qr-codes-" + Date.now() + ".html";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function setVoucherStatus(id, status) {
    try {
      await api.reseller.setVoucherStatus(id, status);
      notify(`Voucher ${status === "active" ? "resumed" : "paused"} — router will pick this up on its next check-in.`);
      vouchers.refetch();
    } catch (err) { notify(err.message); }
  }
  const [selV, setSelV] = useState(() => new Set());
  const toggleV = (id) => setSelV((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectedVouchers = () => (vouchers.data || []).filter((v) => selV.has(v.id));
  async function deleteSelectedVouchers() {
    const ids = [...selV];
    if (!ids.length) return;
    if (!window.confirm(`Delete ${ids.length} voucher${ids.length > 1 ? "s" : ""}?\n\nAnyone using them is disconnected and the codes stop working. This can't be undone.`)) return;
    try {
      const r = await api.reseller.bulkDeleteVouchers(ids);
      notify(`${r.deleted} voucher${r.deleted === 1 ? "" : "s"} deleted.`);
      setSelV(new Set());
      vouchers.refetch();
    } catch (err) { notify(err.message); }
  }
  async function deleteVoucher(id) {
    try {
      await api.reseller.deleteVoucher(id);
      notify("Voucher deleted.");
      vouchers.refetch();
    } catch (err) { notify(err.message); }
  }

  // --- Sessions ---
  async function disconnectSession(id) {
    try {
      await api.reseller.disconnectSession(id);
      notify("Device disconnected.");
      sessions.refetch();
    } catch (err) { notify(err.message); }
  }

  // --- Delivery logs ---
  async function retryDelivery(id) {
    try {
      await api.reseller.retryDelivery(id);
      notify("Marked as delivered.");
      deliveryLogs.refetch();
    } catch (err) { notify(err.message); }
  }

  // --- Plans ---
  const [planForm, setPlanForm] = useState(null);

  // ── Client devices (persistent record + management) ──
  const clients = useResource(() => api.reseller.clients(), []);
  const [clientForm, setClientForm] = useState(null);
  async function saveClient() {
    if (!clientForm) return;
    if (!clientForm.mac) { notify("MAC address is required."); return; }
    try {
      if (clientForm.isNew) {
        await api.reseller.addClient({
          mac: clientForm.mac,
          label: clientForm.label || "",
          deviceType: clientForm.deviceType || "unknown",
          priority: clientForm.priority || "medium",
          voucherId: clientForm.voucherId || null,
        });
        notify("Device added.");
      } else {
        await api.reseller.updateClient(clientForm.mac, {
          label: clientForm.label || "",
          deviceType: clientForm.deviceType || "unknown",
          priority: clientForm.priority || "medium",
        });
        notify("Device updated.");
      }
      setClientForm(null);
      clients.refetch();
    } catch (e) {
      notify(e.message || "Could not save device.");
    }
  }
  async function unbindClient(mac) {
    if (!window.confirm("Unbind this device? The client will lose internet.")) return;
    try {
      await api.reseller.unbindClient(mac);
      notify("Device unbound.");
      clients.refetch();
    } catch (e) { notify(e.message || "Could not unbind."); }
  }
  async function savePlan() {
    if (!planForm.name || !planForm.price) return;
    try {
      const body = {
        name: planForm.name,
      duration: planForm.duration || (planForm.durationValue && planForm.durationUnit ? (planForm.durationValue + "_" + planForm.durationUnit) : "monthly"),
      durationUnit: planForm.durationUnit || "day",
      durationValue: Number(planForm.durationValue) || null,
      price: Number(planForm.price),
        deviceLimit: Number(planForm.deviceLimit), bandwidth: Number(planForm.bandwidth), dataMb: Number(planForm.dataMb || 0),
        priority: planForm.priority, popular: !!planForm.popular,
      };
      if (planForm.isNew) await api.reseller.createPlan(body);
      else await api.reseller.updatePlan(planForm.id, body);
      notify(`Plan "${planForm.name}" saved.`);
      setPlanForm(null);
      plans.refetch();
    } catch (err) { notify(err.message); }
  }
  async function deletePlan(id) {
    try {
      await api.reseller.deletePlan(id);
      plans.refetch();
    } catch (err) { notify(err.message); }
  }

  // --- Captive portal settings ---
  const [portalForm, setPortalForm] = useState(null);
  const portal = portalForm || portalSettingsRes.data;
  async function savePortal() {
    try {
      await api.reseller.updatePortalSettings({
        ssid: portal.ssid, portalTitle: portal.portalTitle ?? portal.portal_title,
        color: portal.color, currency: portal.currency, language: portal.language,
        dashboardLanguage: portal.dashboardLanguage ?? portal.dashboard_language,
        contactEmail: portal.contactEmail ?? portal.contact_email,
        contactWhatsapp: portal.contactWhatsapp ?? portal.contact_whatsapp,
        bankName: portal.bankName ?? portal.bank_name,
        bankAccountName: portal.bankAccountName ?? portal.bank_account_name,
        bankAccountNumber: portal.bankAccountNumber ?? portal.bank_account_number,
        ussdCode: portal.ussdCode ?? portal.ussd_code,
        logoUrl: portal.logoUrl ?? portal.logo_url ?? "",
        faviconUrl: portal.faviconUrl ?? portal.favicon_url ?? "",
        welcomeMessage: portal.welcomeMessage ?? portal.welcome_message ?? "",
        supportPhone: portal.supportPhone ?? portal.support_phone ?? "",
        termsUrl: portal.termsUrl ?? portal.terms_url ?? "",
        privacyUrl: portal.privacyUrl ?? portal.privacy_url ?? "",
        backgroundImageUrl: portal.backgroundImageUrl ?? portal.background_image_url ?? "",
      });
      notify("Captive portal settings saved.");
      // Wait for the refetch to actually land before dropping the local
      // form override — otherwise there's a window where `portal` falls
      // back to the pre-save `portalSettingsRes.data` (refetch is async
      // and hasn't resolved yet), which visibly flashes the dashboard
      // back to the OLD language for a moment right after saving a new
      // one. Awaiting first makes the switch atomic.
      await portalSettingsRes.refetch();
      setPortalForm(null);
    } catch (err) { notify(err.message); }
  }

  // --- Pending activations ---
  async function decideActivation(id, decision) {
    try {
      const res = await api.reseller.decidePendingActivation(id, decision);
      notify(decision === "confirmed"
        ? `Payment confirmed — voucher ${res.voucher?.username} issued. Send the credentials to the customer by email/WhatsApp yourself.`
        : "Request rejected.");
      pending.refetch();
      vouchers.refetch();
      return;
    } catch (err) {
      // A real rejection from the server (e.g. "already decided") has
      // a specific message and should surface immediately, not be
      // treated as "must be offline" and silently queued — that would
      // hide a real problem instead of reporting it.
      if (err.status && err.status < 500 && err.status !== 0) {
        notify(err.message);
        return;
      }
    }

    // Reached only on what looks like a connectivity failure (network
    // error, timeout, or 5xx) - queue the decision for later instead
    // of losing it, and reflect it in the UI immediately so the
    // reseller isn't left wondering whether their tap registered.
    await queueOfflineAction("decide_pending_activation", { id, decision });
    pending.setData((prev) => (prev || []).map((p) => (p.id === id ? { ...p, status: decision, _pendingSync: true } : p)));
    notify(decision === "confirmed"
      ? "No connection right now — this confirmation is saved and will go through as soon as you're back online."
      : "No connection right now — this rejection is saved and will go through as soon as you're back online.");
  }

  // Shared by every sync handler below: a permanent (4xx) rejection
  // is recorded and NOT retried; anything else (network failure, 5xx)
  // is rethrown so syncEngine retries the whole batch later, in order.
  async function replayViaApi(apiCall) {
    try {
      const res = await apiCall();
      return { ok: true, res };
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) {
        return { rejected: true, reason: err.message };
      }
      throw err;
    }
  }

  // If payload.attachmentUrl is a local placeholder (see
  // offline/attachmentPlaceholder.js), actually uploads the stored
  // blob now and substitutes the real URL before the caller replays
  // the action that references it. Deletes the local copy once it's
  // safely on the server. Left untouched (and the blob left in place)
  // if the upload itself still fails - syncEngine will retry the
  // whole action later, and the blob needs to still be there then.
  async function resolveAttachmentForSync(payload) {
    if (!payload.attachmentUrl || !isPlaceholder(payload.attachmentUrl)) return payload;
    const blobId = extractBlobId(payload.attachmentUrl);
    const stored = await getPendingBlob(blobId);
    if (!stored) {
      // Blob is gone (cleared by the user, or already synced by a
      // previous attempt) - proceed without an attachment rather than
      // fail the whole action over a missing file.
      return { ...payload, attachmentUrl: null };
    }
    const dataBase64 = await fileToBase64(stored.blob);
    const { url } = await api.reseller.uploadSupportAttachment({
      filename: stored.filename, mimeType: stored.mimeType, dataBase64,
    });
    await deletePendingBlob(blobId);
    return { ...payload, attachmentUrl: url };
  }

  // Replays a queued confirm/reject against the real API once back
  // online — same endpoint decideActivation calls directly, so a
  // synced decision behaves identically to one made while online.
  async function syncPendingActivationDecision({ id, decision }) {
    return replayViaApi(() => api.reseller.decidePendingActivation(id, decision));
  }

  async function syncCreateSupportTicket(formSnapshot) {
    const resolved = await resolveAttachmentForSync(formSnapshot);
    return replayViaApi(() => api.reseller.createSupportTicket(resolved));
  }
  async function syncSendSupportMessage(payload) {
    const resolved = await resolveAttachmentForSync(payload);
    return replayViaApi(() => api.reseller.sendSupportMessage(resolved.ticketId, resolved.message, resolved.attachmentUrl));
  }
  async function syncSetSupportStatus({ ticketId, status }) {
    return replayViaApi(() => api.reseller.setSupportStatus(ticketId, status));
  }
  async function syncSendCustomerSupportMessage(payload) {
    const resolved = await resolveAttachmentForSync(payload);
    return replayViaApi(() => api.reseller.sendCustomerSupportMessage(resolved.ticketId, resolved.message, resolved.attachmentUrl));
  }
  async function syncSetCustomerSupportStatus({ ticketId, status }) {
    return replayViaApi(() => api.reseller.setCustomerSupportStatus(ticketId, status));
  }

  // --- License renewal (manual transfer -> Super Admin confirms) ---
  const [licenseStep, setLicenseStep] = useState("view");
  const [chosenPlanId, setChosenPlanId] = useState(null);
  const [licenseMethod, setLicenseMethod] = useState("Bank Transfer");
  const [licenseReference, setLicenseReference] = useState("");
  const [licenseReceiptUrl, setLicenseReceiptUrl] = useState(null);
  const [licenseSubmitting, setLicenseSubmitting] = useState(false);
  // Lifted up (rather than fetched inside PlanChooser) so the payment
  // step below can also look up the chosen plan's real price instead
  // of showing a "—" placeholder for the amount to transfer.
  const platformPlans = useResource(() => api.reseller.platformPlans(), [], (r) => r.plans);
  const chosenPlanPrice = (platformPlans.data || []).find((p) => p.id === chosenPlanId)?.price;
  async function uploadLicenseReceiptFile(file) {
    const dataBase64 = await fileToBase64(file);
    return api.reseller.uploadReceipt({ filename: file.name, mimeType: file.type, dataBase64 });
  }
  async function submitLicenseRenewal() {
    setLicenseSubmitting(true);
    try {
      await api.reseller.renewLicense({ planId: chosenPlanId, method: licenseMethod, reference: licenseReference, receiptUrl: licenseReceiptUrl });
      notify("Submitted — Super Admin will confirm once the transfer lands.");
      setLicenseStep("view");
      setLicenseReference("");
      setLicenseReceiptUrl(null);
      license.refetch();
    } catch (err) { notify(err.message); }
    setLicenseSubmitting(false);
  }

  const [productKeyInput, setProductKeyInput] = useState("");
  const [redeemingKey, setRedeemingKey] = useState(false);
  async function redeemProductKey() {
    if (!productKeyInput.trim()) return notify("Enter a product key first.");
    setRedeemingKey(true);
    try {
      const res = await api.reseller.redeemProductKey(productKeyInput.trim());
      notify(`Activated! ${res.plan} plan through ${new Date(res.subscriptionExpiry).toLocaleDateString()}.`);
      setProductKeyInput("");
      license.refetch();
    } catch (err) { notify(err.message); }
    setRedeemingKey(false);
  }

  // --- Referrals ---
  const [referralForm, setReferralForm] = useState({ name: "", email: "", phone: "" });
  const [referralSubmitting, setReferralSubmitting] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  async function submitReferral() {
    if (!referralForm.email && !referralForm.phone) return notify("Give at least an email or phone number to invite.");
    setReferralSubmitting(true);
    try {
      await api.reseller.createReferral(referralForm);
      notify("Referral invite recorded.");
      setReferralForm({ name: "", email: "", phone: "" });
      referrals.refetch();
    } catch (err) { notify(err.message); }
    setReferralSubmitting(false);
  }
  async function withdrawReferral(id) {
    try {
      await api.reseller.deleteReferral(id);
      referrals.refetch();
    } catch (err) { notify(err.message); }
  }
  function copyReferralLink() {
    const link = `${window.location.origin}/?ref=${referrals.data?.referralCode || ""}`;
    navigator.clipboard?.writeText(link);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 1800);
  }

  async function onNotificationClick(n) {
    if (!n.read) {
      try { await api.reseller.markNotificationRead(n.id); notifications.refetch(); } catch { /* non-fatal */ }
    }
    if (n.action_tab) setTab(n.action_tab);
  }
  async function markAllNotificationsRead() {
    try { await api.reseller.markNotificationsRead(); notifications.refetch(); } catch (err) { notify(err.message); }
  }

  // --- Support ---
  const [ticketForm, setTicketForm] = useState({ subject: "", message: "" });
  const [ticketAttachmentUrl, setTicketAttachmentUrl] = useState(null);
  async function uploadSupportAttachment(blob, mimeType, filename) {
    const dataBase64 = await fileToBase64(blob);
    return api.reseller.uploadSupportAttachment({ filename, mimeType, dataBase64 });
  }
  async function submitTicket() {
    if (!ticketForm.subject || !ticketForm.message) return;
    const formSnapshot = { ...ticketForm, attachmentUrl: ticketAttachmentUrl };
    try {
      await api.reseller.createSupportTicket(formSnapshot);
      setTicketForm({ subject: "", message: "" });
      setTicketAttachmentUrl(null);
      notify("Support ticket sent to Super Admin.");
      support.refetch();
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) { notify(err.message); return; }
      await queueOfflineAction("create_support_ticket", formSnapshot);
      setTicketForm({ subject: "", message: "" });
      setTicketAttachmentUrl(null);
      notify("No connection — this ticket is saved and will send as soon as you're back online.");
    }
  }

  const [adminReply, setAdminReply] = useState({});
  const [adminReplyAttachment, setAdminReplyAttachment] = useState({});
  async function sendAdminReply(id) {
    const msg = adminReply[id];
    const attachment = adminReplyAttachment[id];
    if (!msg && !attachment) return;
    try {
      await api.reseller.sendSupportMessage(id, msg || "", attachment || null);
      setAdminReply((r) => ({ ...r, [id]: "" }));
      setAdminReplyAttachment((r) => ({ ...r, [id]: null }));
      support.refetch();
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) { notify(err.message); return; }
      await queueOfflineAction("send_support_message", { ticketId: id, message: msg || "", attachmentUrl: attachment || null });
      setAdminReply((r) => ({ ...r, [id]: "" }));
      setAdminReplyAttachment((r) => ({ ...r, [id]: null }));
      support.setData((prev) => (prev || []).map((t) => t.id === id
        ? { ...t, messages: [...(t.messages || []), { from: "reseller", message: msg || "", time: Date.now(), _pendingSync: true }] }
        : t));
      notify("No connection — this reply is saved and will send as soon as you're back online.");
    }
  }
  async function setAdminTicketStatus(id, status) {
    try {
      await api.reseller.setSupportStatus(id, status);
      support.refetch();
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) { notify(err.message); return; }
      await queueOfflineAction("set_support_status", { ticketId: id, status });
      support.setData((prev) => (prev || []).map((t) => (t.id === id ? { ...t, status, _pendingSync: true } : t)));
      notify("No connection — this will apply as soon as you're back online.");
    }
  }

  const [customerReply, setCustomerReply] = useState({});
  const [customerReplyAttachment, setCustomerReplyAttachment] = useState({});
  async function sendCustomerReply(id) {
    const msg = customerReply[id];
    const attachment = customerReplyAttachment[id];
    if (!msg && !attachment) return;
    try {
      await api.reseller.sendCustomerSupportMessage(id, msg || "", attachment || null);
      setCustomerReply((r) => ({ ...r, [id]: "" }));
      setCustomerReplyAttachment((r) => ({ ...r, [id]: null }));
      customerSupport.refetch();
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) { notify(err.message); return; }
      await queueOfflineAction("send_customer_support_message", { ticketId: id, message: msg || "", attachmentUrl: attachment || null });
      setCustomerReply((r) => ({ ...r, [id]: "" }));
      setCustomerReplyAttachment((r) => ({ ...r, [id]: null }));
      customerSupport.setData((prev) => (prev || []).map((t) => t.id === id
        ? { ...t, messages: [...(t.messages || []), { from: "reseller", message: msg || "", time: Date.now(), _pendingSync: true }] }
        : t));
      notify("No connection — this reply is saved and will send as soon as you're back online.");
    }
  }
  async function setCustomerTicketStatus(id, status) {
    try {
      await api.reseller.setCustomerSupportStatus(id, status);
      notify(status === "resolved" ? "Marked resolved — remember to reach the customer directly." : "Reopened.");
      customerSupport.refetch();
    } catch (err) {
      if (err.status && err.status < 500 && err.status !== 0) { notify(err.message); return; }
      await queueOfflineAction("set_customer_support_status", { ticketId: id, status });
      customerSupport.setData((prev) => (prev || []).map((t) => (t.id === id ? { ...t, status, _pendingSync: true } : t)));
      notify("No connection — this will apply as soon as you're back online.");
    }
  }

  // --- Installer ---
  const [installerKey, setInstallerKey] = useState(0);
  const routerOnline = (routers.data || []).some((r) => r.status === "online");
  function onInstallerComplete() {
    notify("Installation recorded — Super Admin notified, router linked.");
    routers.refetch();
    setInstallerKey((k) => k + 1);
    setTab("routers");
  }

  const content = (
    <>
      {accountPending && (
        <div style={{ background: `${T.primary}12`, border: `1px solid ${T.primary}55`, borderRadius: 10, padding: "12px 16px", marginBottom: 16, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Lock size={16} color={T.primary} />
            <div style={{ fontSize: 13, color: T.ink }}><b>Your account isn't active yet.</b> Pay for a license (or redeem a product key) to start adding routers and selling WiFi. You can look around in the meantime.</div>
          </div>
          <Btn size="sm" onClick={() => setTab("license")}>Activate my account</Btn>
        </div>
      )}
      {licenseExpired && (
        <div style={{ background: `${T.warning}15`, border: `1px solid ${T.warning}55`, borderRadius: 10, padding: "12px 16px", marginBottom: 16, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Lock size={16} color={T.warning} />
            <div style={{ fontSize: 13, color: T.ink }}><b>{accountSuspended ? "Account suspended." : "License expired."}</b> Renew your license to keep vouchers running.</div>
          </div>
          <Btn size="sm" tone={T.warning} onClick={() => setTab("license")}>Go to License</Btn>
        </div>
      )}

      <SpokenAlerts notifications={notifications.data} />
      <VerifyAccount notify={notify} />

      {tab === "vouchers" && (
        <Panel title="Generate Vouchers" style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, maxWidth: 640 }}>
            Generate a batch of vouchers for a plan. Clients can use these credentials to log in, or scan the QR code to connect.
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, alignItems: "end", maxWidth: 440, marginBottom: 12 }}>
            <Field label="How many">
              <input style={inputStyle} type="number" min="1" max="500" value={voucherGenForm.count} onChange={(e) => setVoucherGenForm({ ...voucherGenForm, count: e.target.value })} />
            </Field>
            <Field label="Plan">
              <select style={inputStyle} value={voucherGenForm.planId} onChange={(e) => setVoucherGenForm({ ...voucherGenForm, planId: e.target.value })}>
                <option value="">Choose…</option>
                {(plans.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          </div>
          {voucherGenForm.planId && (
            <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 12 }}>
              Duration: {plans.data?.find(p => p.id === voucherGenForm.planId)?.duration_value || 30} {plans.data?.find(p => p.id === voucherGenForm.planId)?.duration_unit || 'days'}
            </div>
          )}
          <Btn onClick={generateVouchers}><Users size={14} /> Generate vouchers</Btn>
          
          {generatedVouchers && (
            <div style={{ marginTop: 16, background: T.bg, borderRadius: 10, padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>Just generated: {generatedVouchers.length} vouchers</div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={downloadVouchersCsv} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', padding: '5px 12px', fontSize: 12, fontWeight: 500 }}>Download CSV</button>
                  <button onClick={downloadQrCodes} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', padding: '5px 12px', fontSize: 12, fontWeight: 500 }}>Download QR Codes</button>
                </div>
              </div>
              <div style={{ maxHeight: 200, overflowY: "auto", fontFamily: "monospace", fontSize: 12, color: T.sub, lineHeight: 1.7 }}>
                {generatedVouchers.map((v) => (
                  <div key={v.id} style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontWeight: 600 }}>{v.username}</span>
                    <button
                      onClick={() => window.open('https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=' + encodeURIComponent('https://safelinks.com.ng/portal/' + encodeURIComponent(session?.user?.id || '') + '?voucher=' + v.username), '_blank')}
                      style={{ background: 'none', border: '1px solid #cbd5e1', borderRadius: 4, cursor: 'pointer', padding: '2px 8px', fontSize: 11 }}
                    >
                      QR
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Panel>
      )}
      {tab === "vouchers" && (
        <Panel title="Vouchers" action={<Badge tone={T.primary}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, color: T.sub }}>Manage your issued vouchers. Click QR to view the code.</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={downloadVouchersCsv} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', padding: '5px 12px', fontSize: 12, fontWeight: 500 }}>Download CSV</button>
              <button onClick={downloadQrCodes} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', padding: '5px 12px', fontSize: 12, fontWeight: 500 }}>Download QR Codes</button>
            </div>
          </div>{(vouchers.data || []).length} issued</Badge>}>
          {selV.size > 0 && (
            <div style={{ position: "sticky", top: 0, zIndex: 2, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "10px 12px", marginBottom: 10, borderRadius: 10, background: T.primary + "12", border: `1px solid ${T.primary}33` }}>
              <b style={{ fontSize: 13 }}>{selV.size} selected</b>
              <div style={{ flex: 1 }} />
              <Btn size="sm" variant="outline" onClick={() => downloadVouchersCsv(selectedVouchers())}>Download CSV</Btn>
              <Btn size="sm" variant="outline" onClick={() => downloadQrCodes(selectedVouchers())}>Download QR codes</Btn>
              <Btn size="sm" variant="soft" tone={T.danger} onClick={deleteSelectedVouchers}><Trash2 size={12} /> Delete</Btn>
              <Btn size="sm" variant="ghost" onClick={() => setSelV(new Set())}>Clear</Btn>
            </div>
          )}
          {vouchers.loading ? <Loading /> : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", color: T.sub, fontSize: 11.5, textTransform: "uppercase" }}>
                  <th style={{ padding: "6px 8px", width: 28 }}>
                    <input type="checkbox" aria-label="Select all vouchers"
                      checked={(vouchers.data || []).length > 0 && selV.size === (vouchers.data || []).length}
                      ref={(el) => { if (el) el.indeterminate = selV.size > 0 && selV.size < (vouchers.data || []).length; }}
                      onChange={(e) => setSelV(e.target.checked ? new Set((vouchers.data || []).map((v) => v.id)) : new Set())} />
                  </th>
                  <th style={{ padding: "6px 8px" }}>Voucher Code</th><th>Plan</th><th>Sessions</th><th>Expires</th><th>Status</th><th></th>
                </tr>
              </thead>
              <tbody>
                {(vouchers.data || []).map((v) => {
                  const revealed = revealPw[v.id];
                  return (
                    <tr key={v.id} style={{ borderTop: `1px solid ${T.border}`, background: selV.has(v.id) ? T.primary + "0d" : undefined }}>
                      <td style={{ padding: "10px 8px" }}><input type="checkbox" aria-label={"Select " + v.username} checked={selV.has(v.id)} onChange={() => toggleV(v.id)} /></td>
                      <td style={{ padding: "10px 8px", fontWeight: 600, fontFamily: "monospace" }}>{v.username}
                        <div style={{ fontWeight: 400, color: T.sub, fontSize: 11.5, fontFamily: "inherit" }}>{v.business}</div>
                      </td>
                      
                      <td>{v.plan_name || "—"} <span style={{ color: T.sub, fontSize: 11 }}>({v.device_limit} devices)</span></td>
                      <td>{v.session_count}</td>
                      <td style={{ color: Number(v.expires_at) < Date.now() ? T.danger : T.primary, fontWeight: 600 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Clock size={12} />
                          {getExpiryCountdown(v.expires_at)}
                        </div>
                        <div style={{ fontSize: 10.5, color: T.sub, fontWeight: 400, marginTop: 2 }}>{v.expires_at ? new Date(Number(v.expires_at)).toLocaleDateString() : '—'}</div>
                      </td>
                      <td><Badge tone={statusColor(v.status)}>{v.status}</Badge></td>
                      <td>
                        <div style={{ display: "flex", gap: 4 }}>
                          {v.status === "active" ? (
                            <Btn size="sm" variant="soft" tone={T.warning} onClick={() => setVoucherStatus(v.id, "paused")}><Pause size={11} /></Btn>
                          ) : v.status === "paused" ? (
                            <Btn size="sm" variant="soft" tone={T.success} onClick={() => setVoucherStatus(v.id, "active")}><Play size={11} /></Btn>
                          ) : null}
                          <Btn size="sm" variant="ghost" onClick={() => window.open('https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=' + encodeURIComponent('https://safelinks.com.ng/portal/' + (session?.user?.id || '') + '?voucher=' + v.username), '_blank')}>QR</Btn>
                          <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => deleteVoucher(v.id)}><Trash2 size={12} /></Btn>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {!vouchers.loading && (vouchers.data || []).length === 0 && <EmptyRow text="No vouchers issued yet — they're created once you confirm a Pending payment." />}
        </Panel>
      )}

      {tab === "clients" && (
        <Panel title="Client devices" action={<Btn size="sm" onClick={() => setClientForm({ isNew: true, mac: "", label: "", deviceType: "laptop", priority: "medium", voucherId: "" })}><Plus size={14} /> Add device</Btn>}>
          {clients.loading ? <Loading /> : (clients.data || []).length === 0 ? <EmptyRow text="No client devices yet. Add one by entering its MAC address." /> : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", color: T.sub, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4 }}>
                    <th style={{ padding: "6px 8px" }}>Status</th>
                    <th>Label</th>
                    <th>MAC</th>
                    <th>Voucher</th>
                    <th>Priority</th>
                    <th>Last seen</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {(clients.data || []).map((c) => (
                    <tr key={c.id} style={{ borderTop: "1px solid " + T.border }}>
                      <td style={{ padding: "10px 8px" }}>
                        <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 50, background: c.online ? "#38a169" : "#e53e3e", marginRight: 6, verticalAlign: "middle" }} />
                        {c.online ? "online" : "offline"}
                      </td>
                      <td><strong>{c.label || "(unnamed)"}</strong><div style={{ fontSize: 11, color: T.sub }}>{c.deviceType}</div></td>
                      <td style={{ fontFamily: "monospace", fontSize: 12 }}>{c.mac}</td>
                      <td>{c.voucherUsername ? <span style={{ fontFamily: "monospace", fontSize: 12 }}>{c.voucherUsername}</span> : <span style={{ color: T.sub }}>—</span>}</td>
                      <td><Badge tone={c.priority === "high" ? T.danger : c.priority === "low" ? T.success : T.warning}>{c.priority}</Badge></td>
                      <td style={{ color: T.sub, fontSize: 12 }}>{c.lastSeen ? timeAgo(c.lastSeen) : "never"}</td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <Btn size="sm" variant="outline" onClick={() => setClientForm({ ...c, isNew: false })}>Edit</Btn>
                        <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => unbindClient(c.mac)}>Unbind</Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {clientForm && (
            <div style={{ marginTop: 18, borderTop: `1px solid ${T.border}`, paddingTop: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>{clientForm.isNew ? "Add device" : "Edit device"}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="MAC address">
                  <input style={{ ...inputStyle, fontFamily: "monospace" }} value={clientForm.mac} disabled={!clientForm.isNew}
                    onChange={(e) => setClientForm({ ...clientForm, mac: e.target.value.toUpperCase() })}
                    placeholder="AA:BB:CC:DD:EE:FF" />
                </Field>
                <Field label="Label"><input style={inputStyle} value={clientForm.label} onChange={(e) => setClientForm({ ...clientForm, label: e.target.value })} placeholder="e.g. CEO Laptop" /></Field>
                <Field label="Device type">
                  <select style={inputStyle} value={clientForm.deviceType} onChange={(e) => setClientForm({ ...clientForm, deviceType: e.target.value })}>
                    <option value="laptop">Laptop</option>
                    <option value="phone">Phone</option>
                    <option value="tablet">Tablet</option>
                    <option value="tv">Smart TV</option>
                    <option value="desktop">Desktop</option>
                    <option value="unknown">Other</option>
                  </select>
                </Field>
                <Field label="Priority">
                  <select style={inputStyle} value={clientForm.priority} onChange={(e) => setClientForm({ ...clientForm, priority: e.target.value })}>
                    <option value="high">High (2× bandwidth)</option>
                    <option value="medium">Medium (plan bandwidth)</option>
                    <option value="low">Low (0.5× bandwidth)</option>
                  </select>
                </Field>
              </div>
              {clientForm.isNew && (
                <Field label="Link voucher (optional — activates immediately)">
                  <select style={inputStyle} value={clientForm.voucherId || ""} onChange={(e) => setClientForm({ ...clientForm, voucherId: e.target.value })}>
                    <option value="">— no voucher —</option>
                    {(vouchers.data || []).filter((v) => v.status === "active").map((v) => (
                      <option key={v.id} value={v.id}>{v.username} ({v.plan_id})</option>
                    ))}
                  </select>
                </Field>
              )}
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <Btn onClick={saveClient}><Save size={14} /> {clientForm.isNew ? "Add device" : "Save"}</Btn>
                <Btn variant="ghost" onClick={() => setClientForm(null)}>Cancel</Btn>
              </div>
            </div>
          )}
        </Panel>
      )}

      {tab === "sessions" && (
        <Panel title="Active sessions" action={<Badge tone={T.primary}>{(sessionsRes.data?.sessions || sessionsRes.data || []).length} connected</Badge>}>
          {sessionsRes.loading ? <Loading /> : (
            (sessionsRes.data?.sessions || sessionsRes.data || []).length === 0 ? (
              <EmptyRow text="No devices connected right now." />
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${T.border}`, textAlign: "left" }}>
                    <th style={{ padding: "10px 8px", fontWeight: 600 }}>Device / MAC</th>
                    <th style={{ padding: "10px 8px", fontWeight: 600 }}>IP Address</th>
                    <th style={{ padding: "10px 8px", fontWeight: 600 }}>User</th>
                    <th style={{ padding: "10px 8px", fontWeight: 600 }}>Data</th>
                    <th style={{ padding: "10px 8px", fontWeight: 600 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(sessionsRes.data?.sessions || sessionsRes.data || []).map((s) => (
                    <tr key={s.id || s.mac} style={{ borderBottom: `1px solid ${T.border}` }}>
                      <td style={{ padding: "10px 8px", fontFamily: "monospace" }}>{s.mac}</td>
                      <td style={{ padding: "10px 8px", fontFamily: "monospace" }}>{s.ip || "-"}</td>
                      <td style={{ padding: "10px 8px" }}>{s.username || "Unknown"}</td>
                      <td style={{ padding: "10px 8px", color: T.sub }}>
                        ↓ {Math.round((s.bytes_in || 0) / 1024 / 1024)}MB / ↑ {Math.round((s.bytes_out || 0) / 1024 / 1024)}MB
                      </td>
                      <td style={{ padding: "10px 8px" }}>
                        <Btn size="sm" tone={T.danger} onClick={async () => {
                          if (!confirm("Disconnect this device?")) return;
                          try {
                            await api.reseller.disconnectSession(s.mac);
                            sessionsRes.refetch();
                            notify("Device disconnected");
                          } catch(e) { notify(e.message); }
                        }}>Disconnect</Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}
        </Panel>
      )}

      {tab === "growth" && (
        <GrowthTab currency={currency} plans={plans.data || []} notify={notify} />
      )}
      {tab === "routers" && (
        <div style={{ marginBottom: 14 }}><RouterSetupPanel notify={notify} defaultSsid={portalSettingsRes.data?.ssid || ""} /></div>
      )}
      {tab === "routers" && (
          <LiveRouters url="/api/reseller/routers/live" />
        )}
        {tab === "routers" && (
        <Panel title="Connected routers" action={<Btn size="sm" onClick={() => setTab("installer")}><Plus size={13} /> Provision new router</Btn>}>
          {routers.loading ? <Loading /> : (routers.data || []).map((rt) => (
            <div key={rt.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "11px 4px", borderBottom: `1px solid ${T.border}` }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, fontFamily: "monospace" }}>{rt.router_id}</div>
                <div style={{ fontSize: 11.5, color: T.sub }}>{({ openwrt: "OpenWrt / GL.iNet", omada: "TP-Link Omada", unifi: "Ubiquiti UniFi", ruijie: "Ruijie / Reyee" })[rt.platform] || "MikroTik"} · {rt.model} · {rt.firmware} · last check-in {timeAgo(rt.last_check_in)} · {rt.pendingCommands} command(s) pending</div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Badge tone={statusColor(rt.status)}>{rt.status}</Badge>
                {["omada", "unifi"].includes(rt.platform) && (
                  <Btn size="sm" variant="outline" tone={T.danger} onClick={async () => {
                    if (!window.confirm("Disconnect this controller from SafeLinks?\n\nPhones already online keep their time. New customers can't buy until you connect it again.")) return;
                    try {
                      const list = await api.reseller.controllers();
                      const c = (list.controllers || []).find((x) => x.routerId === rt.router_id);
                      if (c) await api.reseller.removeController(c.id);
                      notify("Controller disconnected"); routers.refetch?.();
                    } catch (e) { notify(e.message); }
                  }}><Trash2 size={12} /> Disconnect</Btn>
                )}
                {!["omada", "unifi"].includes(rt.platform) && <Btn size="sm" variant="outline" onClick={async () => { try { const r = await http.post(`/api/reseller/routers/${rt.router_id}/reboot`, {}); notify(r.message); } catch (e) { notify(e.message); } }}><RotateCw size={12} /> Reboot</Btn>}
                {(!rt.platform || rt.platform === "mikrotik") && <Btn size="sm" variant="outline" onClick={async () => {
                  if (!window.confirm("Reset this router and set it up again?\n\nIt wipes all the router's settings, then sets up the WiFi, hotspot and payments again by itself with your last WiFi name and password. Customers drop off for about 2-3 minutes and are reconnected automatically, with their time kept.")) return;
                  try { const r = await http.post(`/api/reseller/routers/${rt.router_id}/reconfigure`, {}); notify(r.message); } catch (e) { notify(e.message); }
                }}><RotateCw size={12} /> Reset &amp; set up again</Btn>}
              </div>
            </div>
          ))}
          {!routers.loading && (routers.data || []).length === 0 && <EmptyRow text="No routers linked yet — run the installer to connect your first one." />}
        </Panel>
      )}

      {tab === "delivery" && (
        <Panel title="Credential delivery logs">
          <div style={{ fontSize: 12, color: T.sub, marginBottom: 12 }}>
            Sending is manual — you email/WhatsApp the voucher's credentials yourself. This is just a log of when that happened, so you can retry marking one as sent if it slipped through.
          </div>
          {deliveryLogs.loading ? <Loading /> : (deliveryLogs.data || []).slice().sort((a, b) => b.time - a.time).map((d) => (
            <div key={d.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 4px", borderBottom: `1px solid ${T.border}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                {d.channel === "email" ? <Mail size={14} color={T.sub} /> : <MessageSquare size={14} color={T.sub} />}
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{d.username} <span style={{ fontWeight: 400, color: T.sub, fontSize: 11.5 }}>via {d.channel}</span></div>
                  <div style={{ fontSize: 11, color: T.sub }}>{timeAgo(d.time)}</div>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Badge tone={statusColor(d.status)}>{d.status}</Badge>
                {d.status === "failed" && <Btn size="sm" variant="soft" onClick={() => retryDelivery(d.id)}><RotateCw size={12} /> Mark sent</Btn>}
              </div>
            </div>
          ))}
          {!deliveryLogs.loading && (deliveryLogs.data || []).length === 0 && <EmptyRow text="No delivery attempts yet." />}
        </Panel>
      )}

      {tab === "plans" && (
        <Panel title="Subscription plans" action={<Btn size="sm" onClick={() => setPlanForm({ isNew: true, name: "", duration: "monthly", durationUnit: "day", durationValue: 30, price: "", deviceLimit: 3, bandwidth: 25, priority: "medium", popular: false })}><Plus size={14} /> New plan</Btn>}>
          {plans.loading ? <Loading /> : (
            <div style={{ opacity: licenseExpired ? 0.45 : 1, pointerEvents: licenseExpired ? "none" : "auto", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px,1fr))", gap: 12 }}>
              {(plans.data || []).map((p) => (
                <div key={p.id} style={{ border: `1px solid ${p.popular ? T.primary : T.border}`, borderRadius: 10, padding: 14, position: "relative" }}>
                  {!!p.popular && <div style={{ position: "absolute", top: -10, right: 12, background: T.primary, color: "#fff", fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 20 }}>MOST POPULAR</div>}
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</div>
                  <div style={{ fontSize: 22, fontWeight: 700, margin: "6px 0", color: T.primary }}>{formatMoney(p.price, currency)}<span style={{ fontSize: 12, color: T.sub, fontWeight: 500 }}> / {formatPlanDuration(p)}</span></div>
                  <div style={{ fontSize: 12, color: T.sub, marginBottom: 10 }}>{p.device_limit} devices · {p.bandwidth} Mbps · {p.priority} priority</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <Btn size="sm" variant="outline" onClick={() => setPlanForm({ ...p, dataMb: p.data_mb || 0, deviceLimit: p.device_limit, durationUnit: p.duration_unit || "day", durationValue: p.duration_value || 30 })}><Save size={12} /> Edit</Btn>
                    <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => deletePlan(p.id)}><Trash2 size={12} /></Btn>
                  </div>
                </div>
              ))}
              {(plans.data || []).length === 0 && <EmptyRow text="No plans yet — create your first one." />}
            </div>
          )}

          {planForm && (
            <div style={{ marginTop: 18, borderTop: `1px solid ${T.border}`, paddingTop: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>{planForm.isNew ? "New plan" : "Edit plan"}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Plan name"><input style={inputStyle} value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} placeholder="e.g. Weekly Standard" /></Field>
                <Field label="Price (USD)"><input style={inputStyle} type="number" value={planForm.price} onChange={(e) => setPlanForm({ ...planForm, price: e.target.value })} /></Field>
                <Field label="Duration">
                  <div style={{ display: "flex", gap: 8 }}>
                    <input style={{ ...inputStyle, maxWidth: 90 }} type="number" min="1"
                      value={planForm.durationValue || 1}
                      onChange={(e) => setPlanForm({ ...planForm, durationValue: e.target.value })} />
                    <select style={inputStyle} value={planForm.durationUnit || "day"}
                      onChange={(e) => setPlanForm({ ...planForm, durationUnit: e.target.value })}>
                      {DURATION_UNITS.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}
                    </select>
                  </div>
                </Field>
                <Field label="Device limit"><input style={inputStyle} type="number" value={planForm.deviceLimit} onChange={(e) => setPlanForm({ ...planForm, deviceLimit: e.target.value })} /></Field>
                <Field label="Bandwidth (Mbps)"><input style={inputStyle} type="number" value={planForm.bandwidth} onChange={(e) => setPlanForm({ ...planForm, bandwidth: e.target.value })} /></Field>
                <Field label="Data cap (MB)" hint="0 = unlimited"><input style={inputStyle} type="number" value={planForm.dataMb ?? 0} onChange={(e) => setPlanForm({ ...planForm, dataMb: e.target.value })} /></Field>
                <Field label="Priority level">
                  <select style={inputStyle} value={planForm.priority} onChange={(e) => setPlanForm({ ...planForm, priority: e.target.value })}>
                    <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
                  </select>
                </Field>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, fontSize: 13 }}>
                <input type="checkbox" checked={!!planForm.popular} onChange={(e) => setPlanForm({ ...planForm, popular: e.target.checked })} /> Mark as "Most Popular"
              </label>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <Btn onClick={savePlan}><Save size={14} /> Save plan</Btn>
                <Btn variant="ghost" onClick={() => setPlanForm(null)}>Cancel</Btn>
              </div>
            </div>
          )}
        </Panel>
      )}

      {tab === "portal" && (
        <Panel title={dt(dashboardLang, "portalConfigTitle")}>
          {portalSettingsRes.loading || !portal ? <Loading /> : (
            <div style={{ opacity: licenseExpired ? 0.45 : 1, pointerEvents: licenseExpired ? "none" : "auto", display: "flex", gap: 24, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 260 }}>
                <Field label={dt(dashboardLang, "fieldSsid")}><input style={inputStyle} value={portal.ssid || ""} onChange={(e) => setPortalForm({ ...portal, ssid: e.target.value })} /></Field>

                <Field label="Logo (upload)">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {portal.logoUrl || portal.logo_url ? (
                      <img src={portal.logoUrl || portal.logo_url} alt="logo" style={{ height: 40, maxWidth: 120, objectFit: "contain", border: `1px solid ${T.border}`, borderRadius: 6, padding: 4 }} />
                    ) : (
                      <div style={{ width: 40, height: 40, borderRadius: 6, background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>📶</div>
                    )}
                    <input type="file" accept="image/*" onChange={async (e) => {
                      const f = e.target.files && e.target.files[0];
                      if (!f) return;
                      if (f.size > 200 * 1024) { notify("Logo must be under 200 KB."); return; }
                      const url = await readFileAsDataURL(f);
                      setPortalForm({ ...portal, logoUrl: url });
                    }} />
                    {(portal.logoUrl || portal.logo_url) && (
                      <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => setPortalForm({ ...portal, logoUrl: "" })}>Remove</Btn>
                    )}
                  </div>
                </Field>

                <Field label="Welcome message (optional)">
                  <textarea style={{ ...inputStyle, minHeight: 60, fontFamily: "inherit" }} value={portal.welcomeMessage ?? portal.welcome_message ?? ""} onChange={(e) => setPortalForm({ ...portal, welcomeMessage: e.target.value })} placeholder="Connect to our high-speed internet — pick a plan to get online." />
                </Field>

                <Field label="Support phone (shown as click-to-call)">
                  <input style={inputStyle} type="tel" value={portal.supportPhone ?? portal.support_phone ?? ""} onChange={(e) => setPortalForm({ ...portal, supportPhone: e.target.value })} placeholder="+234 800 000 0000" />
                </Field>

                <Field label="Favicon (upload, optional)">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {(portal.faviconUrl || portal.favicon_url) && (
                      <img src={portal.faviconUrl || portal.favicon_url} alt="favicon" style={{ width: 20, height: 20, border: `1px solid ${T.border}`, borderRadius: 4 }} />
                    )}
                    <input type="file" accept="image/x-icon,image/png" onChange={async (e) => {
                      const f = e.target.files && e.target.files[0];
                      if (!f) return;
                      if (f.size > 100 * 1024) { notify("Favicon must be under 100 KB."); return; }
                      const url = await readFileAsDataURL(f);
                      setPortalForm({ ...portal, faviconUrl: url });
                    }} />
                  </div>
                </Field>

                <Field label="Terms of Service URL (optional)">
                  <input style={inputStyle} value={portal.termsUrl ?? portal.terms_url ?? ""} onChange={(e) => setPortalForm({ ...portal, termsUrl: e.target.value })} placeholder="https://yoursite.com/terms" />
                </Field>

                <Field label="Privacy Policy URL (optional)">
                  <input style={inputStyle} value={portal.privacyUrl ?? portal.privacy_url ?? ""} onChange={(e) => setPortalForm({ ...portal, privacyUrl: e.target.value })} placeholder="https://yoursite.com/privacy" />
                </Field>

                <Field label="Background image (upload, optional)">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {(portal.backgroundImageUrl || portal.background_image_url) && (
                      <img src={portal.backgroundImageUrl || portal.background_image_url} alt="bg" style={{ height: 40, maxWidth: 80, objectFit: "cover", border: `1px solid ${T.border}`, borderRadius: 6 }} />
                    )}
                    <input type="file" accept="image/*" onChange={async (e) => {
                      const f = e.target.files && e.target.files[0];
                      if (!f) return;
                      if (f.size > 400 * 1024) { notify("Background must be under 400 KB."); return; }
                      const url = await readFileAsDataURL(f);
                      setPortalForm({ ...portal, backgroundImageUrl: url });
                    }} />
                    {(portal.backgroundImageUrl || portal.background_image_url) && (
                      <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => setPortalForm({ ...portal, backgroundImageUrl: "" })}>Remove</Btn>
                    )}
                  </div>
                </Field>
                <Field label={dt(dashboardLang, "fieldPortalTitle")}><input style={inputStyle} value={portal.portalTitle ?? portal.portal_title ?? ""} onChange={(e) => setPortalForm({ ...portal, portalTitle: e.target.value })} /></Field>
                <Field label={dt(dashboardLang, "fieldBrandColor")}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input type="color" value={portal.color || "#667eea"} onChange={(e) => setPortalForm({ ...portal, color: e.target.value })} style={{ width: 40, height: 34, border: `1px solid ${T.border}`, borderRadius: 6, padding: 2 }} />
                    <input style={inputStyle} value={portal.color || ""} onChange={(e) => setPortalForm({ ...portal, color: e.target.value })} />
                  </div>
                </Field>
                <div style={{ display: "flex", gap: 12 }}>
                  <div style={{ flex: 1 }}>
                    <Field label={dt(dashboardLang, "fieldCurrency")}>
                      <select style={inputStyle} value={portal.currency || "USD"} onChange={(e) => setPortalForm({ ...portal, currency: e.target.value })}>
                        {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                      </select>
                    </Field>
                  </div>
                  <div style={{ flex: 1 }}>
                    <Field label={dt(dashboardLang, "fieldPortalLanguage")}>
                      <select style={inputStyle} value={portal.language || "en"} onChange={(e) => setPortalForm({ ...portal, language: e.target.value })}>
                        {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                    </Field>
                  </div>
                </div>
                <Field label={dt(dashboardLang, "fieldDashboardLanguage")}>
                  <select style={inputStyle} value={portal.dashboardLanguage ?? portal.dashboard_language ?? "en"} onChange={(e) => setPortalForm({ ...portal, dashboardLanguage: e.target.value })}>
                    {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                  </select>
                </Field>
                <Field label={dt(dashboardLang, "fieldContactEmail")}><input style={inputStyle} value={portal.contactEmail ?? portal.contact_email ?? ""} onChange={(e) => setPortalForm({ ...portal, contactEmail: e.target.value })} /></Field>
                <Field label={dt(dashboardLang, "fieldContactWhatsapp")}><input style={inputStyle} value={portal.contactWhatsapp ?? portal.contact_whatsapp ?? ""} onChange={(e) => setPortalForm({ ...portal, contactWhatsapp: e.target.value })} /></Field>
                <div style={{ fontSize: 12, fontWeight: 600, color: T.sub, margin: "14px 0 8px" }}>{dt(dashboardLang, "fieldPayoutSectionTitle")}</div>
                <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 10 }}>{dt(dashboardLang, "fieldPayoutSectionHint")}</div>
                <Field label={dt(dashboardLang, "fieldBankName")}><input style={inputStyle} value={portal.bankName ?? portal.bank_name ?? ""} onChange={(e) => setPortalForm({ ...portal, bankName: e.target.value })} /></Field>
                <Field label={dt(dashboardLang, "fieldBankAccountName")}><input style={inputStyle} value={portal.bankAccountName ?? portal.bank_account_name ?? ""} onChange={(e) => setPortalForm({ ...portal, bankAccountName: e.target.value })} /></Field>
                <div style={{ display: "flex", gap: 12 }}>
                  <div style={{ flex: 1 }}>
                    <Field label={dt(dashboardLang, "fieldBankAccountNumber")}><input style={inputStyle} value={portal.bankAccountNumber ?? portal.bank_account_number ?? ""} onChange={(e) => setPortalForm({ ...portal, bankAccountNumber: e.target.value })} /></Field>
                  </div>
                  <div style={{ flex: 1 }}>
                    <Field label={dt(dashboardLang, "fieldUssdCode")}><input style={inputStyle} value={portal.ussdCode ?? portal.ussd_code ?? ""} onChange={(e) => setPortalForm({ ...portal, ussdCode: e.target.value })} /></Field>
                  </div>
                </div>
                <Btn onClick={savePortal}><Save size={14} /> {dt(dashboardLang, "saveSettings")}</Btn>
              </div>
              <div style={{ flex: 1, minWidth: 260 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: T.sub, marginBottom: 8 }}>{dt(dashboardLang, "livePreview")}</div>
                <div style={{ border: `1px solid ${T.border}`, borderRadius: 14, overflow: "hidden" }}>
                  <div style={{ background: (portal.backgroundImageUrl || portal.background_image_url) ? `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.55)), url(${portal.backgroundImageUrl || portal.background_image_url}) center/cover no-repeat` : `linear-gradient(135deg, ${portal.color || T.primary}, ${T.secondary})`, padding: "26px 20px", color: "#fff", textAlign: "center" }}>
                    {(portal.logoUrl || portal.logo_url) ? (
                      <img src={portal.logoUrl || portal.logo_url} alt="" style={{ height: 34, maxWidth: 110, objectFit: "contain", marginBottom: 6 }} />
                    ) : (
                      <Wifi size={26} style={{ marginBottom: 8 }} />
                    )}
                    <div style={{ fontWeight: 700, fontSize: 15 }}>{(portal.portalTitle ?? portal.portal_title) || dt(dashboardLang, "portalTitlePlaceholder")}</div>
                    {(portal.welcomeMessage ?? portal.welcome_message) && (
                      <div style={{ fontSize: 11.5, opacity: 0.9, marginTop: 4, lineHeight: 1.35 }}>{portal.welcomeMessage ?? portal.welcome_message}</div>
                    )}
                    <div style={{ fontSize: 12, opacity: 0.85, marginTop: 6 }}>📡 {portal.ssid}</div>
                    {(portal.supportPhone ?? portal.support_phone) && (
                      <div style={{ fontSize: 11.5, opacity: 0.9, marginTop: 6 }}>📞 {portal.supportPhone ?? portal.support_phone}</div>
                    )}
                  </div>
                  {((portal.termsUrl ?? portal.terms_url) || (portal.privacyUrl ?? portal.privacy_url)) && (
                    <div style={{ padding: "8px 12px", textAlign: "center", fontSize: 10.5, color: T.sub, background: "#fafafa", borderTop: `1px solid ${T.border}` }}>
                      {(portal.termsUrl ?? portal.terms_url) && <span style={{ textDecoration: "underline" }}>Terms</span>}
                      {(portal.termsUrl ?? portal.terms_url) && (portal.privacyUrl ?? portal.privacy_url) && <span style={{ margin: "0 6px" }}>·</span>}
                      {(portal.privacyUrl ?? portal.privacy_url) && <span style={{ textDecoration: "underline" }}>Privacy</span>}
                    </div>
                  )}
                  <div style={{ padding: 16, fontSize: 12.5, color: T.sub, textAlign: "center" }}>
                    {t(portal.language || "en", "choosePlan")} — {t(portal.language || "en", "continueToPayment")}, e.g. {formatMoney(10, portal.currency || "USD")}/mo
                  </div>
                </div>
              </div>
            </div>
          )}
        </Panel>
      )}

      {tab === "pending" && (
        <Panel title="Pending payment confirmations" action={<Badge tone={pendingCount ? T.warning : T.success}>{pendingCount} pending</Badge>}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14 }}>Every portal signup is a manual bank transfer or USSD push — nothing activates automatically. Verify the receipt against your account before confirming; that's what issues the voucher.</div>
          {pending.loading ? <Loading /> : (pending.data || []).length === 0 ? <EmptyRow text="No pending signups." /> : (
            pending.data.slice().sort((a, b) => b.time - a.time).map((req) => (
              <div key={req.id} style={{ padding: "13px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{req.name} <span style={{ fontWeight: 400, color: T.sub }}>— {req.plan_name}</span></div>
                    <div style={{ fontSize: 12, color: T.sub, marginTop: 2 }}>
                      {formatMoney(req.amount, currency)} via {req.method} · ref: <span style={{ fontFamily: "monospace" }}>{req.reference}</span> · {timeAgo(req.time)}
                      {req.receipt_url && (
                        <> · <a href={fileUrl(req.receipt_url)} target="_blank" rel="noreferrer" style={{ color: T.primary, fontWeight: 600 }}>view receipt</a></>
                      )}
                    </div>
                  </div>
                  {req.status === "pending" ? (
                    <div style={{ display: "flex", gap: 6 }}>
                      <Btn size="sm" tone={T.success} onClick={() => decideActivation(req.id, "confirmed")}><CheckCircle2 size={13} /> Confirm</Btn>
                      <Btn size="sm" variant="soft" tone={T.danger} onClick={() => decideActivation(req.id, "rejected")}><XCircle size={13} /> Reject</Btn>
                    </div>
                  ) : (
                    <Badge tone={statusColor(req.status)}>{req.status}</Badge>
                  )}
                </div>
              </div>
            ))
          )}
        </Panel>
      )}

      {tab === "billing" && (
        <Panel title="Revenue & billing">
          {billing.loading ? <Loading /> : billing.data && (
            <div style={{ opacity: licenseExpired ? 0.45 : 1, pointerEvents: licenseExpired ? "none" : "auto" }}>
              <div style={{ display: "flex", gap: 14, marginBottom: 16, flexWrap: "wrap" }}>
                <StatCard icon={TrendingUp} label="Monthly revenue" value={formatMoney(billing.data.monthlyRevenue.toFixed(0), currency)} tone={T.success} />
                <StatCard icon={CreditCard} label={`Platform license fee (${platformCurrency})`} value={formatMoney(billing.data.licenseFee, platformCurrency)} tone={T.secondary} />
                {currency === platformCurrency ? (
                  <StatCard icon={DollarSign} label="Net profit" value={formatMoney(billing.data.netProfit.toFixed(0), platformCurrency)} tone={T.primary} />
                ) : (
                  <div style={{ maxWidth: 220, fontSize: 11.5, color: T.sub, display: "flex", alignItems: "center", padding: "0 4px" }}>
                    Net profit isn't shown here since your revenue is in {currency} and the license fee is billed in {platformCurrency} — there's no currency conversion in SAFE_Links, so subtracting them directly would be misleading.
                  </div>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>Recent voucher payments</div>
              {(billing.data.payments || []).length === 0 && <EmptyRow text="No payments yet." />}
              {(billing.data.payments || []).map((p) => (
                <div key={p.id} style={{ display: "flex", justifyContent: "space-between", padding: "9px 4px", borderBottom: `1px solid ${T.border}`, fontSize: 13 }}>
                  <span>{p.note}</span>
                  <span><Badge tone={statusColor(p.status)}>{p.status} · {formatMoney(p.amount, currency)}</Badge></span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {tab === "license" && (
        <>
        <FeesPanel notify={notify} bankInfo={bankInfo.data} onChange={() => feesState.refetch()} />
        <Panel title="License & subscription">
          {license.loading ? <Loading /> : license.data && (
            <>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 16 }}>
                <StatCard icon={Key} label="License key" value={license.data.license_key} tone={T.secondary} />
                {license.data.billing === "percent"
                  ? <StatCard icon={Clock} label="Billing" value={`Pay as you go · ${Number((platformPlans.data || []).find((p) => p.id === license.data.subscription_plan)?.fee_pct || 0)}% of sales`} tone={T.success} />
                  : <StatCard icon={Clock} label="Expiry" value={licenseExpired ? "Expired" : new Date(license.data.subscription_expiry).toLocaleDateString()} tone={licenseExpired ? T.danger : T.success} />}
                <StatCard icon={Package} label="Current tier" value={(platformPlans.data || []).find((p) => p.id === license.data.subscription_plan)?.name || license.data.subscription_plan} tone={T.primary} />
              </div>

              {license.data.pendingPayment ? (
                <div style={{ background: `${T.warning}12`, border: `1px solid ${T.warning}44`, borderRadius: 10, padding: 14, fontSize: 13 }}>
                  A renewal for <b>{formatMoney(license.data.pendingPayment.amount, platformCurrency)}</b> via {license.data.pendingPayment.method} (ref: <span style={{ fontFamily: "monospace" }}>{license.data.pendingPayment.reference}</span>) is awaiting Super Admin confirmation.
                </div>
              ) : licenseStep === "view" ? (
                <Btn onClick={() => { setChosenPlanId(license.data.subscription_plan); setLicenseStep("choose"); }}>
                  {licenseExpired ? "Renew & submit payment" : "Change plan / renew early"}
                </Btn>
              ) : licenseStep === "choose" ? (
                <PlanChooser
                  chosenPlanId={chosenPlanId} setChosenPlanId={setChosenPlanId} platformPlans={platformPlans} platformCurrency={platformCurrency}
                  onContinue={() => setLicenseStep("pay")} onCancel={() => setLicenseStep("view")}
                  onPayg={async () => {
                    try {
                      const r = await http.post("/api/reseller/license/pay-as-you-go", { planId: chosenPlanId });
                      notify(`You're on ${r.plan}: SafeLinks takes ${r.feePct}% of each sale, no monthly fee.`);
                      setLicenseStep("view"); license.refetch(); platformPlans.refetch();
                    } catch (e) { notify(e.message); }
                  }}
                />
              ) : (
                bankInfo.data && (
                  <div style={{ maxWidth: 380 }}>
                    {chosenPlanPrice != null && (
                      <>
                        <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Pay instantly with card or mobile money</div>
                        <PaymentButton
                          purpose="license"
                          amountMajor={chosenPlanPrice}
                          currency={platformCurrency}
                          email={session?.user?.email}
                          customerName={session?.user?.companyName}
                          metadata={{ user_id: session?.user?.id, plan_id: chosenPlanId }}
                          label={`Pay ${formatMoney(chosenPlanPrice, platformCurrency)} instantly`}
                          onError={(msg) => notify(msg)}
                        />
                        <div style={{ margin: "24px 0", textAlign: "center", fontSize: 12, color: T.sub }}>— or pay by bank transfer —</div>
                      </>
                    )}
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Submit your license renewal transfer</div>
                    <TransferPayBlock
                      payee={{ name: "SAFE_Links (Super Admin)", bankName: bankInfo.data.bank_name, accountName: bankInfo.data.bank_account_name, accountNumber: bankInfo.data.bank_account_number, ussdCode: bankInfo.data.ussd_code }}
                      amount={chosenPlanPrice != null ? formatMoney(chosenPlanPrice, platformCurrency) : "—"} method={licenseMethod} setMethod={setLicenseMethod}
                      reference={licenseReference} setReference={setLicenseReference}
                      onSubmit={submitLicenseRenewal} submitLabel="Submit for confirmation" submitting={licenseSubmitting}
                      onUploadFile={uploadLicenseReceiptFile} receiptUrl={licenseReceiptUrl} setReceiptUrl={setLicenseReceiptUrl}
                    />
                    <Btn variant="ghost" onClick={() => setLicenseStep("choose")} style={{ marginTop: 8 }}>Back</Btn>
                  </div>
                )
              )}
            </>
          )}
        </Panel>

        <div style={{ height: 20 }} />

        <Panel title="Activate with a product key">
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, maxWidth: 520 }}>
            Got a key from Super Admin instead of doing a bank transfer? Enter it here — activation is instant, no waiting on confirmation.
          </div>
          <div style={{ display: "flex", gap: 10, maxWidth: 420 }}>
            <input
              style={{ ...inputStyle, fontFamily: "monospace", letterSpacing: 1, textTransform: "uppercase" }}
              value={productKeyInput}
              onChange={(e) => setProductKeyInput(e.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              onKeyDown={(e) => { if (e.key === "Enter") redeemProductKey(); }}
            />
            <Btn onClick={redeemProductKey} disabled={redeemingKey}><Key size={14} /> {redeemingKey ? "Activating…" : "Activate"}</Btn>
          </div>
        </Panel>
        </>
      )}

      {tab === "referrals" && (
        <>
          <Panel title="Your referral code">
            <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, maxWidth: 560 }}>
              Refer another reseller or a marketer using the email/phone form below, or just share your link. When someone signs up with your code, you earn a bonus — Super Admin confirms and marks it paid once they've actually sent it, same manual-payment pattern as everything else here.
            </div>
            {referrals.loading ? <Loading /> : (
              <>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginBottom: 18 }}>
                  <div style={{ background: T.bg, borderRadius: 10, padding: "10px 16px", fontFamily: "monospace", fontWeight: 700, fontSize: 15, letterSpacing: 1, color: T.ink }}>
                    {referrals.data?.referralCode || "—"}
                  </div>
                  <Btn variant="outline" size="sm" onClick={copyReferralLink}><Copy size={12} /> {linkCopied ? "Link copied!" : "Copy referral link"}</Btn>
                  <div style={{ fontSize: 12.5, color: T.sub }}>
                    Bonus per signup: <b style={{ color: T.ink }}>{formatMoney(referrals.data?.bonusAmount, referrals.data?.currency)}</b>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                  <StatCard icon={Users} label="Invited" value={referrals.data?.summary?.invited ?? 0} tone={T.sub} />
                  <StatCard icon={Clock} label="Signed up — pending" value={referrals.data?.summary?.signedUp ?? 0} tone={T.warning} />
                  <StatCard icon={Gift} label="Bonuses paid" value={referrals.data?.summary?.bonusPaid ?? 0} tone={T.success} />
                  <StatCard icon={DollarSign} label="Total earned" value={formatMoney(referrals.data?.summary?.totalEarned, referrals.data?.currency)} tone={T.success} />
                  <StatCard icon={DollarSign} label="Pending" value={formatMoney(referrals.data?.summary?.totalPending, referrals.data?.currency)} tone={T.warning} />
                </div>
              </>
            )}
          </Panel>

          <div style={{ height: 20 }} />

          <Panel title="Invite someone">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, alignItems: "end", maxWidth: 720 }}>
              <Field label="Name"><input style={inputStyle} value={referralForm.name} onChange={(e) => setReferralForm({ ...referralForm, name: e.target.value })} placeholder="e.g. Amina Yusuf" /></Field>
              <Field label="Email"><input style={inputStyle} type="email" value={referralForm.email} onChange={(e) => setReferralForm({ ...referralForm, email: e.target.value })} placeholder="amina@example.com" /></Field>
              <Field label="Phone"><input style={inputStyle} value={referralForm.phone} onChange={(e) => setReferralForm({ ...referralForm, phone: e.target.value })} placeholder="+254 700 000 000" /></Field>
            </div>
            <Btn onClick={submitReferral} disabled={referralSubmitting}><Gift size={14} /> {referralSubmitting ? "Adding…" : "Add referral"}</Btn>
          </Panel>

          <div style={{ height: 20 }} />

          <Panel title="Your referrals" action={<Badge tone={T.primary}>{(referrals.data?.referrals || []).length} total</Badge>}>
            {referrals.loading ? <Loading /> : (referrals.data?.referrals || []).length === 0 ? (
              <EmptyRow text="No referrals yet — invite someone above to get started." />
            ) : (
              (referrals.data.referrals || []).map((r) => (
                <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "12px 4px", borderBottom: `1px solid ${T.border}`, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{r.name || r.referred_company_name || r.email || r.phone}</div>
                    <div style={{ fontSize: 11.5, color: T.sub, display: "flex", gap: 10, marginTop: 2 }}>
                      {r.email && <span style={{ display: "flex", alignItems: "center", gap: 4 }}><Mail size={11} /> {r.email}</span>}
                      {r.phone && <span style={{ display: "flex", alignItems: "center", gap: 4 }}><Phone size={11} /> {r.phone}</span>}
                      <span>{timeAgo(r.created_at)}</span>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ fontSize: 12.5, color: T.sub }}>{formatMoney(r.bonus_amount, referrals.data?.currency)}</div>
                    <Badge tone={r.status === "bonus_paid" ? T.success : r.status === "signed_up" ? T.warning : r.status === "flagged" ? T.danger : T.sub}>
                      {r.status === "bonus_paid" ? "Bonus paid" : r.status === "signed_up" ? "Signed up — bonus pending" : r.status === "flagged" ? "Flagged for review" : "Invited"}
                    </Badge>
                    {r.status === "invited" && (
                      <Btn size="sm" variant="ghost" tone={T.danger} onClick={() => withdrawReferral(r.id)}><Trash2 size={12} /></Btn>
                    )}
                  </div>
                </div>
              ))
            )}
          </Panel>
        </>
      )}

      {tab === "installer" && (
        <Panel title="Zero-touch installer" action={<Badge tone={routerOnline ? T.success : T.sub}>{routerOnline ? "Router online" : "No router linked yet"}</Badge>}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 16, maxWidth: 480 }}>
            Run this on your phone at a new location — it registers the router with your account and generates its polling API key. This can also be reached directly at <code>/install</code> for a field technician.
          </div>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <InstallerWizard key={installerKey} onComplete={onInstallerComplete} embedded />
          </div>
        </Panel>
      )}

      {tab === "support" && (
        <>
        <Panel title="Customer support requests" action={<Badge tone={openCustomerTickets ? T.warning : T.success}>{openCustomerTickets} open</Badge>}>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14 }}>
            Raised by your own end-users from the Captive Portal's "Need help?" link. There's no automated email in SAFE_Links — nothing here notifies the customer, so reach them yourself at the contact they gave.
          </div>
          {customerSupport.loading ? <Loading /> : (customerSupport.data || []).length === 0 ? <EmptyRow text="No requests from customers yet." /> : (
            customerSupport.data.slice().sort((a, b) => b.time - a.time).map((ct) => (
              <div key={ct.id} style={{ padding: "12px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{ct.subject}</div>
                  <Badge tone={statusColor(ct.status)}>{ct.status}</Badge>
                </div>
                <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 6 }}>
                  {ct.customer_name}{ct.customer_email ? ` · ${ct.customer_email}` : ""}{ct.customer_phone ? ` · ${ct.customer_phone}` : ""} · {timeAgo(ct.time)}
                </div>
                <div style={{ fontSize: 12.5, color: T.ink, background: T.bg, borderRadius: 8, padding: 9, marginBottom: 8 }}>
                  {ct.message}
                  {ct.attachment_url && (
                    <div style={{ marginTop: 6 }}><a href={fileUrl(ct.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.primary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                  )}
                </div>
                {(ct.messages || []).map((m) => (
                  <div key={m.id} style={{ fontSize: 12.5, color: T.ink, background: `${T.secondary}0d`, borderLeft: `3px solid ${T.secondary}`, borderRadius: 6, padding: 9, marginBottom: 8 }}>
                    <b>Your note:</b> {m.message || <i style={{ color: T.sub }}>(voice note / attachment)</i>}
                    {m.attachment_url && (
                      <div style={{ marginTop: 4 }}><a href={fileUrl(m.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.secondary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                    )}
                    <div style={{ fontSize: 10.5, color: T.sub, marginTop: 3 }}>{timeAgo(m.time)}</div>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8 }}>
                  <input style={inputStyle} placeholder="Note what you did / told them…" value={customerReply[ct.id] || ""} onChange={(e) => setCustomerReply((r2) => ({ ...r2, [ct.id]: e.target.value }))} />
                  <Btn size="sm" onClick={() => sendCustomerReply(ct.id)}><MessageSquare size={13} /> {dt(dashboardLang, "addNote")}</Btn>
                  {ct.status === "open" ? (
                    <Btn size="sm" variant="soft" tone={T.success} onClick={() => setCustomerTicketStatus(ct.id, "resolved")}><CheckCircle2 size={13} /> {dt(dashboardLang, "resolve")}</Btn>
                  ) : (
                    <Btn size="sm" variant="ghost" onClick={() => setCustomerTicketStatus(ct.id, "open")}>{dt(dashboardLang, "reopen")}</Btn>
                  )}
                </div>
                <AttachmentPicker
                  onUpload={uploadSupportAttachment}
                  attachmentUrl={customerReplyAttachment[ct.id] || null}
                  setAttachmentUrl={(url) => setCustomerReplyAttachment((r2) => ({ ...r2, [ct.id]: url }))}
                  lang={dashboardLang}
                />
              </div>
            ))
          )}
        </Panel>
        <div style={{ height: 20 }} />
        <Panel title="Contact Super Admin support" action={openTickets > 0 && <Badge tone={T.warning}>{openTickets} open</Badge>}>
          <div style={{ marginBottom: 18 }}>
            <Field label="Subject"><input style={inputStyle} value={ticketForm.subject} onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })} placeholder="e.g. Question about license renewal" /></Field>
            <Field label="Message">
              <textarea style={{ ...inputStyle, minHeight: 80, resize: "vertical", fontFamily: "inherit" }} value={ticketForm.message} onChange={(e) => setTicketForm({ ...ticketForm, message: e.target.value })} placeholder="Describe your issue or question…" />
            </Field>
            <AttachmentPicker onUpload={uploadSupportAttachment} attachmentUrl={ticketAttachmentUrl} setAttachmentUrl={setTicketAttachmentUrl} lang={dashboardLang} />
            <div style={{ height: 10 }} />
            <Btn onClick={submitTicket}><MessageSquare size={14} /> Send to Super Admin</Btn>
          </div>
          <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8, borderTop: `1px solid ${T.border}`, paddingTop: 14 }}>Your tickets</div>
          {support.loading ? <Loading /> : (support.data || []).length === 0 ? <EmptyRow text="No tickets sent yet." /> : (
            support.data.slice().sort((a, b) => b.time - a.time).map((st) => (
              <div key={st.id} style={{ padding: "12px 4px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{st.subject}</div>
                  <Badge tone={statusColor(st.status)}>{st.status}</Badge>
                </div>
                <div style={{ fontSize: 12.5, color: T.sub, margin: "4px 0" }}>
                  {st.message}
                  {st.attachment_url && (
                    <div style={{ marginTop: 4 }}><a href={fileUrl(st.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.primary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                  )}
                </div>
                {(st.messages || []).map((m) => (
                  <div key={m.id} style={{
                    fontSize: 12.5, color: T.ink, borderRadius: 6, padding: 9, marginTop: 6,
                    background: m.sender === "admin" ? `${T.secondary}0d` : T.bg,
                    borderLeft: m.sender === "admin" ? `3px solid ${T.secondary}` : "none",
                    marginLeft: m.sender === "admin" ? 0 : 16,
                  }}>
                    <b>{m.sender === "admin" ? "Super Admin" : "You"}:</b> {m.message || <i style={{ color: T.sub }}>(voice note / attachment)</i>}
                    {m.attachment_url && (
                      <div style={{ marginTop: 4 }}><a href={fileUrl(m.attachment_url)} target="_blank" rel="noreferrer" style={{ color: T.secondary, fontSize: 11.5, fontWeight: 600 }}>📎 view attachment</a></div>
                    )}
                    <div style={{ fontSize: 10.5, color: T.sub, marginTop: 3 }}>{timeAgo(m.time)}</div>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <input style={inputStyle} placeholder="Reply…" value={adminReply[st.id] || ""} onChange={(e) => setAdminReply((r2) => ({ ...r2, [st.id]: e.target.value }))} />
                  <Btn size="sm" onClick={() => sendAdminReply(st.id)}><MessageSquare size={13} /> {dt(dashboardLang, "sendReply")}</Btn>
                  {st.status === "open" ? (
                    <Btn size="sm" variant="ghost" onClick={() => setAdminTicketStatus(st.id, "resolved")}>{dt(dashboardLang, "markResolved")}</Btn>
                  ) : (
                    <Btn size="sm" variant="ghost" onClick={() => setAdminTicketStatus(st.id, "open")}>{dt(dashboardLang, "reopen")}</Btn>
                  )}
                </div>
                <AttachmentPicker
                  onUpload={uploadSupportAttachment}
                  attachmentUrl={adminReplyAttachment[st.id] || null}
                  setAttachmentUrl={(url) => setAdminReplyAttachment((r2) => ({ ...r2, [st.id]: url }))}
                  lang={dashboardLang}
                />
              </div>
            ))
          )}
        </Panel>
        </>
      )}
      {tab === "notifications" && (
        <Panel title="Notification center" action={<span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}><SoundToggle /><Btn size="sm" variant="ghost" onClick={markAllNotificationsRead}>{dt(dashboardLang, "markAllRead")}</Btn></span>}>
          {notifications.loading ? <Loading /> : (notifications.data || []).length === 0 ? <EmptyRow text="You're all caught up." /> : (
            notifications.data.slice().sort((a, b) => b.time - a.time).map((n) => (
              <div key={n.id} onClick={() => onNotificationClick(n)}
                style={{
                  display: "flex", gap: 12, padding: "12px 4px", borderBottom: `1px solid ${T.border}`, opacity: n.read ? 0.6 : 1,
                  cursor: n.action_tab ? "pointer" : "default",
                }}>
                <div style={{ width: 30, height: 30, borderRadius: 8, background: `${T.primary}18`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {n.type === "payment_confirmation" ? <Inbox size={14} color={T.primary} /> : n.type === "support_ticket" ? <MessageSquare size={14} color={T.primary} /> : n.type === "referral" ? <Gift size={14} color={T.primary} /> : <AlertCircle size={14} color={T.warning} />}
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
    </>
  );

  return (
    <SyncProvider actionHandlers={{
      decide_pending_activation: syncPendingActivationDecision,
      create_support_ticket: syncCreateSupportTicket,
      send_support_message: syncSendSupportMessage,
      set_support_status: syncSetSupportStatus,
      send_customer_support_message: syncSendCustomerSupportMessage,
      set_customer_support_status: syncSetCustomerSupportStatus,
    }}>
      <SyncStatusBanner onSynced={() => { pending.refetch(); vouchers.refetch(); support.refetch(); customerSupport.refetch(); }} />
      <Shell roleLabel="Reseller Admin" roleIcon={Building2} tone={T.primary} identity={companyName}
        tabs={tabs} active={tab} onTab={setTab} onExit={onExit}
        badges={{ pending: pendingCount, support: openTickets + openCustomerTickets, notifications: unreadNotifs }}
        notifications={notifications.data} dashboardLang={dashboardLang}>
        {content}
      </Shell>
    </SyncProvider>
  );
}

// Small, unobtrusive status line — only visible when there's actually
// something to say (offline, or something's queued waiting to sync).
// Silent the rest of the time, so it never nags anyone with a normal
// connection.
function SyncStatusBanner({ onSynced }) {
  const { online, pendingCount, lastSyncResult } = useSyncStatus();
  const prevSyncResult = React.useRef(null);

  React.useEffect(() => {
    if (lastSyncResult && lastSyncResult !== prevSyncResult.current) {
      prevSyncResult.current = lastSyncResult;
      if (lastSyncResult.syncedCount > 0) onSynced?.();
    }
  }, [lastSyncResult, onSynced]);

  if (online !== false && pendingCount === 0) return null;

  return (
    <div style={{
      background: online === false ? "#fef3c7" : "#dbeafe",
      color: online === false ? "#92400e" : "#1e40af",
      fontSize: 12.5, fontWeight: 600, textAlign: "center", padding: "6px 12px",
    }}>
      {online === false
        ? pendingCount > 0
          ? `No connection — ${pendingCount} change${pendingCount === 1 ? "" : "s"} saved and waiting to sync`
          : "No connection — showing your last saved data"
        : `Syncing ${pendingCount} pending change${pendingCount === 1 ? "" : "s"}…`}
    </div>
  );
}

// Pay-as-you-go: SafeLinks' share of sales. Online sales are split by
// Paystack automatically; cash sales are owed and paid here.
// WhatsApp number + email, each confirmed with a 6-digit code. Until both
// are done the dashboard is view-only (the server enforces it too).
function VerifyAccount({ notify }) {
  const v = useResource(() => http.get("/api/reseller/verification"), []);
  const d = v.data;
  if (!d || d.complete) return null;
  const needPhone = d.phoneRequired && !d.phoneVerified;
  const needEmail = d.emailRequired && !d.emailVerified;
  return (
    <Panel title="Verify your account to continue">
      <div style={{ fontSize: 13.5, color: T.ink, lineHeight: 1.6, marginBottom: 12 }}>
        Confirm your WhatsApp number and email, and add the bank account your customers' payments go to. Each can be used by one SafeLinks account only. Until then you can look around but not make changes.
      </div>
      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
        {d.phoneRequired && <VerifyStep channel="phone" label="WhatsApp number" done={d.phoneVerified} initial={d.phone} notify={notify} onDone={v.refetch} />}
        {d.emailRequired && <VerifyStep channel="email" label="Email" done={d.emailVerified} initial={d.email} notify={notify} onDone={v.refetch} />}
        {d.payoutRequired && <PayoutStep done={d.payoutDone} accountName={d.payoutAccountName} notify={notify} onDone={v.refetch} />}
      </div>
      {!needPhone && !needEmail ? null : null}
    </Panel>
  );
}

function PayoutStep({ done, accountName, notify, onDone }) {
  const [banks, setBanks] = useState(null);
  const [bankCode, setBankCode] = useState("");
  const [acct, setAcct] = useState("");
  const [busy, setBusy] = useState(false);
  const box = { border: `1px solid ${done ? T.success : T.border}`, borderRadius: 10, padding: 14, background: done ? `${T.success}10` : "#fff" };
  useEffect(() => { if (!done) http.get("/api/reseller/payout/banks").then((r) => setBanks(r.banks || [])).catch((e) => { setBanks([]); notify(e.message); }); }, [done]);
  if (done) return <div style={box}><b>Bank account for payouts</b><div style={{ marginTop: 6, color: T.success, fontWeight: 600 }}>✓ Added{accountName ? ` · ${accountName}` : ""}</div></div>;
  const save = async () => {
    setBusy(true);
    try { const r = await http.post("/api/reseller/payout", { bankCode, accountNumber: acct }); notify(`Payouts go to ${r.accountName || "your account"}`); onDone(); }
    catch (e) { notify(e.message); }
    setBusy(false);
  };
  return (
    <div style={box}>
      <b>Bank account for payouts</b>
      <div style={{ fontSize: 12.5, color: T.sub, marginTop: 4 }}>Your share of every online payment is sent here automatically the next business day.</div>
      <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
        <select style={inputStyle} value={bankCode} onChange={(e) => setBankCode(e.target.value)}>
          <option value="">{banks === null ? "Loading banks…" : "Choose your bank"}</option>
          {(banks || []).map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
        </select>
        <div style={{ display: "flex", gap: 8 }}>
          <input style={{ ...inputStyle, flex: 1 }} value={acct} onChange={(e) => setAcct(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="10-digit account number" inputMode="numeric" />
          <Btn size="sm" disabled={busy || !bankCode || acct.length !== 10} onClick={save}>Save</Btn>
        </div>
      </div>
    </div>
  );
}

function VerifyStep({ channel, label, done, initial, notify, onDone }) {
  const [target, setTarget] = useState(initial || "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const box = { border: `1px solid ${done ? T.success : T.border}`, borderRadius: 10, padding: 14, background: done ? `${T.success}10` : "#fff" };
  if (done) return <div style={box}><b>{label}</b><div style={{ marginTop: 6, color: T.success, fontWeight: 600 }}>✓ Verified · {initial}</div></div>;
  const send = async () => {
    setBusy(true);
    try { const r = await http.post("/api/reseller/verify/send", { channel, phone: channel === "phone" ? target : undefined }); setSent(true); notify(`Code sent to ${r.sentTo}${r.via === "sms" ? " by SMS" : channel === "phone" ? " on WhatsApp" : ""}`); }
    catch (e) { notify(e.message); }
    setBusy(false);
  };
  const confirm = async () => {
    setBusy(true);
    try { await http.post("/api/reseller/verify/confirm", { channel, code }); notify(`${label} verified`); onDone(); }
    catch (e) { notify(e.message); }
    setBusy(false);
  };
  return (
    <div style={box}>
      <b>{label}</b>
      <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
        {channel === "phone"
          ? <input style={{ ...inputStyle, flex: 1, minWidth: 160 }} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="08031234567" inputMode="tel" />
          : <div style={{ flex: 1, alignSelf: "center", fontSize: 13 }}>{target}</div>}
        <Btn size="sm" disabled={busy} onClick={send}>{sent ? "Send again" : channel === "phone" ? "Send WhatsApp code" : "Email me a code"}</Btn>
      </div>
      {sent && (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <input style={{ ...inputStyle, flex: 1, letterSpacing: 4, fontSize: 16 }} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit code" inputMode="numeric" />
          <Btn size="sm" disabled={busy || code.length !== 6} onClick={confirm}>Verify</Btn>
        </div>
      )}
    </div>
  );
}

function FeesPanel({ notify, bankInfo, onChange }) {
  const fees = useResource(() => http.get("/api/reseller/fees"), []);
  const refresh = () => { fees.refetch(); onChange?.(); };
  const [ref, setRef] = useState("");
  const f = fees.data;
  if (!f || !(f.feePct > 0 || f.owed > 0)) return null;
  const naira = (n) => "₦" + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

  return (
    <div style={{ marginBottom: 14 }}>
    <Panel title={`Pay as you go · ${f.feePct}% of each sale`}>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 12 }}>
        <StatCard icon={TrendingUp} label="Sales this month" value={naira(f.monthSales)} tone={T.primary} />
        <StatCard icon={CheckCircle2} label="SafeLinks fees paid this month" value={naira(f.monthCollected)} tone={T.success} />
        <StatCard icon={AlertCircle} label="Fees owed (cash sales)" value={naira(f.owed)} tone={f.owed > 0 ? T.warning : T.success} />
      </div>
      {f.customersCut ? (
        <div style={{ background: `${T.danger}18`, border: `2px solid ${T.danger}`, borderRadius: 10, padding: 12, fontSize: 13.5, marginBottom: 12, color: T.ink }}>
          <b>Your customers are disconnected</b> because fees of <b>{naira(f.dueNow)}</b> are 2 days overdue, and your WiFi page has stopped selling.
          Pay now: everyone reconnects automatically and their paused time is added back.
        </div>
      ) : f.locked && (
        <div style={{ background: `${T.danger}12`, border: `1px solid ${T.danger}55`, borderRadius: 10, padding: 12, fontSize: 13.5, marginBottom: 12, color: T.ink }}>
          <b>Your dashboard is paused</b> until yesterday's fees of <b>{naira(f.dueNow)}</b> are paid. Your customers are still online
          {f.cutOffAt ? <>, but <b>they will be disconnected {new Date(f.cutOffAt).toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" })}</b> if this is not paid</> : null}.
        </div>
      )}
      <div style={{ fontSize: 12.5, color: T.sub, lineHeight: 1.6, marginBottom: 10 }}>
        Online payments: SafeLinks' {f.feePct}% is taken automatically, you receive the rest. Cash sales (each printed voucher when it is first used, scratch cards): the {f.feePct}% is added here. Pay each day's fees by the next day to keep your dashboard open. Fees unpaid for 2 days disconnect your customers until paid.
      </div>
      {f.pendingPayment ? (
        <div style={{ background: `${T.warning}12`, border: `1px solid ${T.warning}44`, borderRadius: 10, padding: 12, fontSize: 13 }}>
          Your payment of <b>{naira(f.pendingPayment.amount)}</b> (ref {f.pendingPayment.reference}) is waiting for confirmation.
        </div>
      ) : f.owed > 0 && (
        <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 13, marginBottom: 10 }}>
            You owe <b>{naira(f.owed)}</b>{f.dueNow > 0 ? <> (<b>{naira(f.dueNow)}</b> from before today)</> : <> from today's cash sales, due by tomorrow</>}.
          </div>
          <Btn onClick={async () => {
            try { const r = await http.post("/api/reseller/fees/pay-online", {}); window.location.href = r.checkoutUrl; }
            catch (e) { notify(e.message); }
          }}>Pay {naira(f.owed)} now (card or transfer)</Btn>
          <div style={{ fontSize: 12, color: T.sub, margin: "12px 0 6px" }}>
            Or pay by bank transfer{bankInfo?.bank_account_number && <> to <b>{bankInfo.bank_name}</b> · {bankInfo.bank_account_number} · {bankInfo.bank_account_name}</>}, then enter the reference:
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input style={{ ...inputStyle, maxWidth: 260 }} placeholder="Transfer reference" value={ref} onChange={(e) => setRef(e.target.value)} />
            <Btn disabled={!ref.trim()} onClick={async () => {
              try { const r = await http.post("/api/reseller/fees/pay", { reference: ref.trim() }); notify(`Payment of ${naira(r.amount)} sent for confirmation.`); setRef(""); refresh(); }
              catch (e) { notify(e.message); }
            }}>I have paid</Btn>
          </div>
        </div>
      )}
    </Panel>
    </div>
  );
}

function PlanChooser({ chosenPlanId, setChosenPlanId, platformPlans, platformCurrency, onContinue, onCancel, onPayg }) {
  const list = platformPlans.data || [];
  const chosen = list.find((p) => p.id === chosenPlanId);
  const [mode, setMode] = useState("fixed"); // for plans that offer both
  const isPayg = chosen?.billing_type === "percent" || (chosen?.billing_type === "both" && mode === "percent");
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Choose your platform plan</div>
      {platformPlans.loading ? <Loading /> : list.length === 0 ? <EmptyRow text="No platform plans available — contact Super Admin support." /> : (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px,1fr))", gap: 12, marginBottom: 14 }}>
        {list.map((p) => (
          <div key={p.id} onClick={() => { if (p.id !== chosenPlanId) setMode("fixed"); setChosenPlanId(p.id); }} style={{ border: `2px solid ${chosenPlanId === p.id ? T.primary : T.border}`, borderRadius: 10, padding: 14, cursor: "pointer" }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</div>
            {p.billing_type === "percent" ? (
              <>
                <div style={{ fontSize: 20, fontWeight: 700, color: T.primary, margin: "6px 0" }}>{Number(p.fee_pct)}%<span style={{ fontSize: 11, color: T.sub, fontWeight: 500 }}> of each sale</span></div>
                <div style={{ fontSize: 11.5, color: T.success, fontWeight: 600, marginBottom: 4 }}>No monthly fee · pay as you go</div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 20, fontWeight: 700, color: T.primary, margin: "6px 0" }}>{formatMoney(p.price, platformCurrency)}<span style={{ fontSize: 11, color: T.sub, fontWeight: 500 }}>/mo</span></div>
                {p.billing_type === "both" && <div style={{ fontSize: 11.5, color: T.success, fontWeight: 600, marginBottom: 4 }}>or {Number(p.fee_pct)}% of each sale, no monthly fee</div>}
              </>
            )}
            {p.description && <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 4 }}>{p.description}</div>}
            <div style={{ fontSize: 11.5, color: T.sub }}>Up to {p.maxClients ?? p.max_clients} clients · {p.maxDevicesPerClient ?? p.max_devices_per_client ?? p.max_devices} devices/client</div>
          </div>
        ))}
      </div>
      )}
      {chosen?.billing_type === "both" && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>How do you want to pay for {chosen.name}?</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px,1fr))", gap: 10 }}>
            {[
              ["fixed", `${formatMoney(chosen.price, platformCurrency)} every month`, "Keep 100% of every sale. Best when you sell a lot."],
              ["percent", `${Number(chosen.fee_pct)}% of each sale`, "Nothing to pay now or monthly. Best when you're starting out."],
            ].map(([k, title, sub]) => (
              <label key={k} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: 12, borderRadius: 10, cursor: "pointer",
                border: `2px solid ${mode === k ? T.primary : T.border}`, background: mode === k ? `${T.primary}0d` : "#fff" }}>
                <input type="radio" name="billmode" checked={mode === k} onChange={() => setMode(k)} style={{ accentColor: T.primary, marginTop: 3 }} />
                <span><b style={{ fontSize: 13.5 }}>{title}</b><div style={{ fontSize: 12, color: T.sub, marginTop: 2 }}>{sub}</div></span>
              </label>
            ))}
          </div>
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        {isPayg ? (
          <Btn onClick={onPayg}>Start pay-as-you-go (no payment now) <ChevronRight size={14} /></Btn>
        ) : (
          <Btn onClick={onContinue} disabled={!chosenPlanId}>Continue to payment <ChevronRight size={14} /></Btn>
        )}
        <Btn variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  );
}

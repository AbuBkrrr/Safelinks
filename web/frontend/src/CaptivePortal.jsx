import React, { useEffect, useState, useRef } from "react";
import { ChevronRight, ArrowLeft, Wifi, Clock, Mail, MessageCircle, AlertCircle, CheckCircle, Zap } from "lucide-react";
import { T, Btn, Field, inputStyle, TransferPayBlock, Loading, formatMoney, AttachmentPicker } from "./ui.jsx";
import { UsageCard, TrialCard, PromoFields, AccountPanel } from "./PortalExtras.jsx";
import { api, fileToBase64 } from "./api.js";
import { useResource } from "./hooks.js";
import { t } from "./i18n.js";

// The router hands over mac, ip, dst and login after "#" (never sent to the
// server: the web host's firewall rejects queries containing "http://").
// Older routers still use "?"; values after "#" win.
function pageParams() {
  const p = new URLSearchParams(window.location.search);
  const h = window.location.hash.replace(/^#/, "");
  if (h.includes("=")) for (const [k, v] of new URLSearchParams(h)) p.set(k, v);
  return p;
}

/**
 * SAFE_Links Captive Portal - Complete end-to-end payment & voucher flow
 * 
 * States:
 * - connect: Initial landing (voucher entry or subscribe)
 * - plans: Select a data plan
 * - form: Enter customer details
 * - payment: Choose payment method
 * - paying_online: Redirect to payment gateway (Flutterwave/Paystack/etc)
 * - waiting: Bank transfer pending reseller confirmation
 * - confirmed: Payment confirmed, internet access granted
 * 
 * Features:
 * - QR code scanner (inline, no duplicates)
 * - Multiple payment methods (Card, Bank Transfer, USSD, Mobile Money)
 * - Instant internet for card/online payments
 * - Manual confirmation for bank transfers
 * - Responsive mobile-first UI
 * - Real-time WebSocket sync with desktop installer
 * - Professional typography & spacing
 */

// "2 min", "1 hour", "30 days" from a plan's length fields.
function planLength(p) {
  const v = Number(p?.duration_value);
  if (v > 0) {
    const u = String(p.duration_unit || "day").replace(/s$/, "");
    const word = u === "minute" ? "min" : u;
    return `${v} ${word}${v > 1 && word !== "min" ? "s" : ""}`;
  }
  const m = String(p?.duration || "").match(/^(\d+)\s*(m|min|h|d|w)$/i);
  if (m) { const n = Number(m[1]); const w = { m: "min", min: "min", h: "hour", d: "day", w: "week" }[m[2].toLowerCase()]; return `${n} ${w}${n > 1 && w !== "min" ? "s" : ""}`; }
  return p?.duration || "";
}

export default function CaptivePortal({ resellerId, notify, onExit }) {
  const info = useResource(() => api.portalInfo(resellerId), [resellerId]);
  const plansRes = useResource(() => api.portalPlans(resellerId), [resellerId], (r) => r.plans);

  // ===== STATE =====
  const [step, setStep] = useState("connect");
  const [selectedPlan, setSelectedPlan] = useState(null);
  const [form, setForm] = useState({ name: "", email: "", phone: "", business: "" });
  const [method, setMethod] = useState("Card");
  const [manualPay, setManualPay] = useState(false);
  const [reference, setReference] = useState("");
  const [receiptUrl, setReceiptUrl] = useState(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState(null);
  const [pendingId, setPendingId] = useState(null);
  const [voucher, setVoucher] = useState(null);
  const [clientMac, setClientMac] = useState(null);
  const [clientIp, setClientIp] = useState(null);
  const [countdown, setCountdown] = useState(0);
  const [showScanner, setShowScanner] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 480);
  const [isExpired, setIsExpired] = useState(false);
  const [helpForm, setHelpForm] = useState({ name: "", email: "", phone: "", subject: "", message: "" });
  const [helpAttachmentUrl, setHelpAttachmentUrl] = useState(null);
  const [helpSubmitting, setHelpSubmitting] = useState(false);
  const [helpSent, setHelpSent] = useState(false);
  const [helpError, setHelpError] = useState(null);
  const [voucherInput, setVoucherInput] = useState("");
  const [suspended, setSuspended] = useState(false);
  const [routerReady, setRouterReady] = useState(false);
  const [promo, setPromo] = useState("");
  const [referral, setReferral] = useState("");
  const [renewToken, setRenewToken] = useState(null);
  const [transfer, setTransfer] = useState(null); // { reference, accountNumber, bankName, accountName, amount, expiresAt }
  const scannerRef = useRef(null);
  const wsRef = useRef(null);

  // ===== EXTRACT CLIENT MAC & IP =====
  useEffect(() => {
    try {
      const params = pageParams();
      // MikroTik/OpenWrt send ?mac=, Omada ?clientMac=, UniFi ?id=.
      setClientMac(params.get("mac") || params.get("clientMac") || params.get("id") || null);
      setClientIp(params.get("ip") || null);
    } catch (_) {}
  }, []);

  // ===== ONE-TAP RENEW LINK (?renew=<token>&plan=<id>&phone=<n>) =====
  useEffect(() => {
    const q = pageParams();
    const tok = q.get("renew"), planId = q.get("plan");
    if (!tok || !planId || !plansRes.data) return;
    const p = (plansRes.data || []).find((x) => x.id === planId);
    if (!p) return;
    setRenewToken(tok);
    setSelectedPlan(p);
    setForm((f) => ({ ...f, phone: q.get("phone") || f.phone, name: q.get("name") || f.name }));
    setStep("form");
  }, [plansRes.data]);

  // ===== RESPONSIVE HANDLER =====
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 480);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // ===== CHECK VOUCHER EXPIRY & REDIRECT =====
  useEffect(() => {
    if (!voucher || !voucher.expires_at) return;
    const now = Date.now();
    const expiry = Number(voucher.expires_at);
    if (expiry < now) {
      setIsExpired(true);
      setError("Subscription expired. Renew to continue.");
      setStep("connect");
    }
  }, [voucher]);

  // ===== RETURNING DEVICE: ask the server what this MAC's plan state is =====
  // A device the router just cut off lands here with no voucher in memory,
  // so the expired/suspended screens must come from the server.
  useEffect(() => {
    if (!clientMac || !resellerId) return;
    let cancelled = false;
    (async () => {
      try {
        const base = import.meta.env.VITE_API_URL || "";
        const r = await fetch(`${base}/api/portal/${resellerId}/status?mac=${encodeURIComponent(clientMac)}`);
        const j = r.ok ? await r.json() : null;
        if (cancelled || !j) return;
        if (j.status === "expired") { setIsExpired(true); setStep("expired"); }
        else if (j.status === "suspended") { setSuspended(true); }
      } catch (_) {}
    })();
    return () => { cancelled = true; };
  }, [clientMac, resellerId]);

  // ===== WEBSOCKET SYNC =====
  // The production deployment uses HTTP polling for portal state. Avoid opening
  // a WebSocket here because the public static frontend has no WS upgrade route.
  useEffect(() => {}, []);

  // ===== BROADCAST UPDATE TO WEBSOCKET =====
  const broadcastUpdate = (type, data) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type, resellerId, ...data }));
    }
  };

  // ===== FILE UPLOAD HELPERS =====
  async function uploadReceiptFile(file) {
    const dataBase64 = await fileToBase64(file);
    return api.portalUploadReceipt(resellerId, { filename: file.name, mimeType: file.type, dataBase64 });
  }

  async function uploadHelpAttachment(blob, mimeType, filename) {
    const dataBase64 = await fileToBase64(blob);
    return api.portalUploadSupportAttachment(resellerId, { filename, mimeType, dataBase64 });
  }

  // ===== VOUCHER REDEMPTION =====
  async function redeemCode(vCode) {
    if (!vCode) return;
    setProcessing(true);
    setError(null);
    try {
      const res = await api.portalRedeemVoucher(resellerId, { voucherCode: vCode, clientMac });
      setVoucher(res.voucher);
      setStep("confirmed");
      setCountdown(30);
      notify?.(`Voucher redeemed! Starting in ${30}s...`);
      broadcastUpdate("voucher_redeemed", { mac: clientMac, voucher: res.voucher });
    } catch (err) {
      setError(err.message || "Invalid voucher code");
    } finally {
      setProcessing(false);
    }
  }

  // ===== QR SCANNER (SINGLE IMPLEMENTATION) =====
  async function startScanner() {
    setShowScanner(true);
    setError(null);
    setTimeout(async () => {
      let scanner = null;
      try {
        if (!window.isSecureContext && window.location.hostname !== "localhost") {
          throw new Error("Camera access requires HTTPS");
        }
        // Loaded only when someone scans: it is most of the page weight.
        const { Html5Qrcode } = await import("html5-qrcode");
        scanner = new Html5Qrcode("qr-reader");
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 250, height: 250 } },
          (decodedText) => {
            scanner.stop().catch(() => {}).finally(() => {
              scannerRef.current = null;
              setShowScanner(false);
              let code = decodedText;
              try {
                const url = new URL(decodedText);
                if (url.searchParams.has('voucher')) {
                  code = url.searchParams.get('voucher');
                }
              } catch (_) {}
              redeemCode(code);
            });
          },
          () => {}
        );
      } catch (err) {
        if (scanner) scanner.clear().catch(() => {});
        scannerRef.current = null;
        setShowScanner(false);
        setError("Camera unavailable. Allow camera access in browser settings, or enter the voucher manually.");
      }
    }, 100);
  }

  function stopScanner() {
    if (scannerRef.current) {
      scannerRef.current.stop().catch(() => {});
      scannerRef.current = null;
    }
    setShowScanner(false);
  }

  // ===== AUTO-REDEEM FROM URL PARAMETER =====
  useEffect(() => {
    try {
      const params = pageParams();
      const vCode = params.get('voucher');
      if (vCode && step === "connect" && clientMac) {
        redeemCode(vCode);
      }
    } catch (_) {}
  }, [clientMac, step]);

  // ===== COUNTDOWN TIMER =====
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  // ===== BANK TRANSFER SUBMISSION =====
  async function submitTransfer() {
    setProcessing(true);
    setError(null);
    try {
      const res = await api.portalSignup(resellerId, {
        name: form.name,
        email: form.email,
        phone: form.phone,
        business: form.business || form.name,
        planId: selectedPlan.id,
        method,
        reference,
        receiptUrl,
        clientMac,
        clientIp,
      });
      if (res?.pendingActivationId) {
        setPendingId(res.pendingActivationId);
        setStep("waiting");
        notify?.("Payment submitted — waiting on reseller confirmation.");
      }
    } catch (err) {
      setError(err.message || "Payment submission failed");
    }
    setProcessing(false);
  }

  // ===== POLL FOR BANK TRANSFER CONFIRMATION =====
  useEffect(() => {
    if (step !== "waiting" || !pendingId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const base = import.meta.env.VITE_API_URL || "";
        const r = await fetch(`${base}/api/portal/${resellerId}/activation-status/${pendingId}`);
        if (!r.ok || stopped) return;
        const j = await r.json();
        if (j.status === "confirmed" && j.voucher) {
          setVoucher(j.voucher);
          setStep("confirmed");
          setCountdown(30);
          notify?.("Payment confirmed! Your internet is ready.");
          broadcastUpdate("payment_confirmed", { pendingId, voucher: j.voucher });
        } else if (j.status === "rejected") {
          setError("Payment rejected. Contact the reseller.");
          setStep("connect");
        }
      } catch (_) {}
    };
    tick();
    const tid = setInterval(tick, 3000);
    return () => { stopped = true; clearInterval(tid); };
  }, [step, pendingId, resellerId, notify]);

  // ===== RESUME FROM CARD PAYMENT REDIRECT =====
  useEffect(() => {
    try {
      const pid = localStorage.getItem("safelinks_pending_id");
      const rid = localStorage.getItem("safelinks_reseller_id");
      if (pid && rid && rid === resellerId) {
        setPendingId(pid);
        setStep("waiting");
        localStorage.removeItem("safelinks_pending_id");
        localStorage.removeItem("safelinks_reseller_id");
      }
    } catch (_) {}
  }, [resellerId]);

  // Log this device in on the hotspot router with the voucher. The router's
  // login page URL arrives as ?login= (from its login.html hand-off); the
  // router then enforces the plan's speed, device limit, data and time.
  async function loginThroughController(params) {
    const base = import.meta.env.VITE_API_URL || "";
    const g = (k) => params.get(k) || "";
    try {
      const r = await fetch(`${base}/api/portal/${resellerId}/controller-login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          controllerId: g("c"), username: voucher.username, password: voucher.password || voucher.username,
          clientMac: g("clientMac") || g("id") || g("mac"), apMac: g("apMac") || g("ap"), gatewayMac: g("gatewayMac"), vid: g("vid"),
          ssidName: g("ssidName") || g("ssid"), radioId: g("radioId"), site: g("site"), clientIp: g("clientIp"),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error || "Could not connect you. Please try again."); return; }
      window.location.assign(g("redirectUrl") || g("url") || g("dst") || "http://neverssl.com");
    } catch (_) {
      setError("Could not connect you. Please try again.");
    }
  }

  function openBrowsingDestination() {
    const params = pageParams();
    // Omada / UniFi: SafeLinks tells the WiFi controller to let this phone on.
    if (params.get("c") && voucher?.username) { loginThroughController(params); return; }
    const dst = params.get("dst") || "http://neverssl.com";
    const loginUrl = params.get("login") || "http://login.wifi/login";
    if (voucher?.username) {
      const q = new URLSearchParams({ username: voucher.username, password: voucher.password || voucher.username, dst });
      window.location.assign(`${loginUrl}${loginUrl.includes("?") ? "&" : "?"}${q.toString()}`);
      return;
    }
    const isTauri = typeof window !== "undefined" && (window.__TAURI__ || window.__TAURI_INTERNALS__);

    if (isTauri && window.__TAURI__?.window?.getCurrentWindow) {
      window.__TAURI__.window.getCurrentWindow().close().catch(() => {});
      return;
    }

    // Same-tab navigation works in captive-portal browsers that block window.open popups.
    window.location.assign(dst);
  }

  // ===== WAIT FOR THE ROUTER, THEN LOG IN =====
  // The router picks up the new login on its next check-in (<=15s).
  useEffect(() => {
    if (step !== "confirmed" || !voucher?.username) return;
    // Controller WiFi: nothing to wait for, the login goes through SafeLinks.
    if (pageParams().get("c")) { setRouterReady(true); return; }
    setRouterReady(false);
    let stopped = false, tries = 0;
    const base = import.meta.env.VITE_API_URL || "";
    const tick = async () => {
      tries += 1;
      try {
        const r = await fetch(`${base}/api/portal/${resellerId}/ready/${encodeURIComponent(voucher.username)}`);
        const j = r.ok ? await r.json() : {};
        if (!stopped && (j.ready || tries > 45)) { setRouterReady(true); return; }
      } catch (_) {}
      if (!stopped) setTimeout(tick, 2000);
    };
    tick();
    return () => { stopped = true; };
  }, [step, voucher?.username, resellerId]);

  useEffect(() => {
    if (step !== "confirmed" || !routerReady) return;
    const t = setTimeout(openBrowsingDestination, 1200);
    return () => clearTimeout(t);
  }, [step, routerReady]);
  // ===== INSTANT TRANSFER (Paystack one-time account) =====
  async function startInstantTransfer() {
    setProcessing(true);
    setError(null);
    try {
      const base = import.meta.env.VITE_API_URL || "";
      const r = await fetch(`${base}/api/portal/${resellerId}/transfer-checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name, email: form.email, phone: form.phone, planId: selectedPlan.id, clientMac, clientIp, promoCode: promo, referralCode: referral, renewToken }),
      });
      const j = await r.json();
      if (r.ok && j.free) { setTransfer({ reference: j.reference, free: true }); return; }
      if (!r.ok || !j.accountNumber) throw new Error(j.error || "Could not create a transfer account");
      setTransfer(j);
    } catch (err) {
      setError(err.message || "Instant transfer failed");
    }
    setProcessing(false);
  }

  useEffect(() => {
    if (!transfer?.reference || step !== "payment") return;
    let stopped = false;
    const tick = async () => {
      try {
        const base = import.meta.env.VITE_API_URL || "";
        const r = await fetch(`${base}/api/portal/${resellerId}/transfer-status/${encodeURIComponent(transfer.reference)}`);
        if (!r.ok || stopped) return;
        const j = await r.json();
        if (j.status === "paid") {
          setVoucher(j.voucher);
          setTransfer(null);
          setStep("confirmed");
          setCountdown(5);
          notify?.("Transfer received! You're connected.");
        }
      } catch (_) {}
    };
    const tid = setInterval(tick, 4000);
    return () => { stopped = true; clearInterval(tid); };
  }, [transfer, step, resellerId, notify]);

  // ===== CARD PAYMENT SUBMISSION =====
  async function submitCard(channel) {
    const ch = typeof channel === "string" ? channel : undefined;
    setProcessing(true);
    setError(null);
    try {
      const base = import.meta.env.VITE_API_URL || "";
      const gws = info.data?.gateways || [];
      const provider = gws.includes("paystack") ? "paystack" : (gws[0] || "flutterwave");
      
      const r = await fetch(`${base}/api/portal/${resellerId}/card-checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          phone: form.phone,
          business: form.business || form.name,
          planId: selectedPlan.id,
          provider,
          promoCode: promo, referralCode: referral, renewToken,
          clientMac,
          clientIp,
          channel: ch,
          returnUrl: window.location.href,
        }),
      });

      const j = await r.json();
      if (r.ok && j.free) { setMethod("Bank Transfer"); setTransfer({ reference: j.reference, free: true }); setProcessing(false); return; }
      if (!r.ok || !j.checkoutUrl) {
        throw new Error(j.error || "Payment initialization failed");
      }

      try {
        localStorage.setItem("safelinks_pending_id", j.pendingActivationId);
        localStorage.setItem("safelinks_reseller_id", resellerId);
        localStorage.setItem("safelinks_portal_url", window.location.href);
      } catch (_) {}

      window.location.href = j.checkoutUrl;
    } catch (err) {
      setError(err.message || "Card payment failed");
    }
    setProcessing(false);
  }

  // ===== SUPPORT SUBMISSION =====
  async function submitHelp() {
    setHelpSubmitting(true);
    setHelpError(null);
    try {
      await api.portalSupport(resellerId, { ...helpForm, attachmentUrl: helpAttachmentUrl });
      setHelpSent(true);
    } catch (err) {
      setHelpError(err.message || "Failed to send support request");
    }
    setHelpSubmitting(false);
  }

  // ===== RENDER: LOADING =====
  if (info.loading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.bg }}>
        <a href={"mailto:" + (info.data?.contactEmail || "contact@safelinks.com.ng")} style={{ position: "fixed", bottom: 20, right: 20, background: "#1e293b", color: "#fff", padding: "12px 16px", borderRadius: "50px", textDecoration: "none", fontWeight: 600, boxShadow: "0 4px 12px rgba(0,0,0,0.2)", zIndex: 999 }}>💬 Support</a>
        <Loading text="Loading portal…" />
      </div>
    );
  }

  // ===== RENDER: ERROR =====
  if (info.error || !info.data) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: T.bg, gap: 12, padding: 20, textAlign: "center" }}>
        <AlertCircle size={36} color={T.danger} />
        <div style={{ fontSize: 14, color: T.danger, fontWeight: 600 }}>Portal Not Found</div>
        <div style={{ fontSize: 12.5, color: T.sub }}>{info.error || "Reseller not found"}</div>
        <Btn variant="ghost" onClick={onExit}>Back</Btn>
      </div>
    );
  }

  // ===== RENDER: SUSPENDED =====
  if (suspended) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.bg, padding: 20 }}>
        <a href={`mailto:${info.data?.contactEmail || "contact@safelinks.com.ng"}`} 
          style={{ position: "fixed", bottom: 20, right: 20, background: T.primary, color: "#fff", padding: "10px 14px", borderRadius: "50px", textDecoration: "none", fontWeight: 600, fontSize: 13, boxShadow: "0 4px 12px rgba(0,0,0,0.2)", zIndex: 999 }}>
          Support
        </a>
        <div style={{ maxWidth: 420, width: "100%", background: "#fff", borderRadius: 16, padding: 28, textAlign: "center", boxShadow: "0 8px 24px rgba(0,0,0,0.08)" }}>
          <div style={{ fontSize: 44, marginBottom: 12 }}>⏸️</div>
          <div style={{ fontWeight: 700, fontSize: 20, marginBottom: 8 }}>Access Paused</div>
          <div style={{ fontSize: 13.5, color: T.sub, marginBottom: 20, lineHeight: 1.5 }}>
            Your subscription has expired or been suspended. Renew to reconnect.
          </div>
          <Btn onClick={() => {
            const params = pageParams();
            params.delete("suspended");
            // Keep router values after "#": the web host's firewall rejects
            // any query holding "http://" (403 Forbidden).
            window.location.hash = params.toString();
            window.location.reload();
          }} style={{ width: "100%", justifyContent: "center", padding: "12px 0" }}>
            Renew Subscription
          </Btn>
        </div>
      </div>
    );
  }

  // ===== RENDER: QR SCANNER =====
  if (showScanner) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: T.bg, padding: 20 }}>
        <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 20, color: T.ink }}>Scan Voucher QR Code</div>
        <div id="qr-reader" style={{ width: "100%", maxWidth: 350, borderRadius: 12, overflow: "hidden", border: `2px solid ${T.primary}` }}></div>
        <Btn onClick={stopScanner} style={{ marginTop: 20 }}>Cancel</Btn>
      </div>
    );
  }

  const reseller = info.data;
  const plans = plansRes.data || [];
  const lang = reseller.language || "en";
  const cur = reseller.currency || "USD";

  // ===== RENDER: HELP MODAL =====
  if (showHelp) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.5)", padding: 20 }}>
        <div style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 420, maxHeight: "90vh", overflow: "auto", padding: 24 }}>
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 16 }}>Contact Support</div>
          {helpSent ? (
            <div style={{ textAlign: "center", padding: "20px 0" }}>
              <CheckCircle size={48} color={T.success} style={{ marginBottom: 12 }} />
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Message Sent!</div>
              <div style={{ fontSize: 12.5, color: T.sub }}>The team will respond shortly.</div>
              <Btn onClick={() => setShowHelp(false)} style={{ marginTop: 16, width: "100%", justifyContent: "center", padding: "10px 0" }}>Close</Btn>
            </div>
          ) : (
            <>
              <Field label="Full Name"><input style={inputStyle} value={helpForm.name} onChange={(e) => setHelpForm({ ...helpForm, name: e.target.value })} /></Field>
              <Field label="Email"><input style={inputStyle} type="email" value={helpForm.email} onChange={(e) => setHelpForm({ ...helpForm, email: e.target.value })} /></Field>
              <Field label="Phone"><input style={inputStyle} value={helpForm.phone} onChange={(e) => setHelpForm({ ...helpForm, phone: e.target.value })} /></Field>
              <Field label="Subject"><input style={inputStyle} value={helpForm.subject} onChange={(e) => setHelpForm({ ...helpForm, subject: e.target.value })} /></Field>
              <Field label="Message"><textarea style={{ ...inputStyle, minHeight: 80, resize: "vertical", fontFamily: "inherit" }} value={helpForm.message} onChange={(e) => setHelpForm({ ...helpForm, message: e.target.value })} /></Field>
              <AttachmentPicker onUpload={uploadHelpAttachment} attachmentUrl={helpAttachmentUrl} setAttachmentUrl={setHelpAttachmentUrl} lang={lang} />
              {helpError && <div style={{ color: T.danger, fontSize: 12.5, margin: "8px 0" }}>{helpError}</div>}
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <Btn disabled={!helpForm.name || !helpForm.subject || !helpForm.message || (!helpForm.email && !helpForm.phone)} onClick={submitHelp}>
                  {helpSubmitting ? "Sending…" : "Send"}
                </Btn>
                <Btn variant="ghost" onClick={() => setShowHelp(false)}>Cancel</Btn>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // ===== MAIN PORTAL UI =====
  return (
    <div style={{
      minHeight: "100vh",
      background: `linear-gradient(160deg, ${reseller.color || T.primary}22, ${T.secondary}22)`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "20px 16px",
      fontFamily: "'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif",
    }}>
      {/* TOP BAR */}
      <div style={{ position: "absolute", top: 16, left: 16, right: 16, display: "flex", justifyContent: "space-between", alignItems: "center", zIndex: 10 }}>
        {step !== "connect" && (
          <Btn variant="ghost" size="sm" style={{ color: T.ink }} onClick={() => {
            setError(null);
            if (step === "plans") setStep("connect");
            else if (step === "form") setStep("plans");
            else if (step === "payment") setStep("form");
          }}>
            <ArrowLeft size={14} /> Back
          </Btn>
        )}
        <div style={{ flex: 1 }} />
        <Btn variant="ghost" size="sm" style={{ color: T.ink }} onClick={() => { setShowHelp(true); setHelpSent(false); setHelpError(null); }}>
          📞 Support
        </Btn>
      </div>

      {/* MAIN CARD */}
      <div style={{ background: "#fff", borderRadius: 18, width: "100%", maxWidth: 440, overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.12)", marginTop: 40 }}>
        {/* HEADER */}
        <div style={{
          background: (reseller.background_image_url || reseller.backgroundImageUrl)
            ? `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.55)), url(${reseller.background_image_url || reseller.backgroundImageUrl}) center/cover`
            : `linear-gradient(135deg, ${reseller.color || T.primary}, ${T.secondary})`,
          padding: "32px 24px",
          textAlign: "center",
          color: "#fff",
        }}>
          {(reseller.logo_url || reseller.logoUrl) && (
            <img src={reseller.logo_url || reseller.logoUrl} alt="Logo" style={{ height: 48, maxWidth: 160, objectFit: "contain", marginBottom: 12 }} />
          )}
          {!(reseller.logo_url || reseller.logoUrl) && <Wifi size={32} style={{ marginBottom: 12 }} />}
          <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 4 }}>{reseller.portalTitle || "Welcome"}</div>
          {reseller.welcome_message && (
            <div style={{ fontSize: 13, opacity: 0.9, marginBottom: 8, lineHeight: 1.4 }}>{reseller.welcome_message}</div>
          )}
          <div style={{ fontSize: 12.5, opacity: 0.85, marginTop: 10 }}>📡 {reseller.ssid}</div>
          {reseller.support_phone && (
            <div style={{ fontSize: 12, opacity: 0.9, marginTop: 8 }}>
              <a href={`tel:${reseller.support_phone.replace(/[^+0-9]/g, "")}`} style={{ color: "#fff", textDecoration: "underline" }}>
                📞 {reseller.support_phone}
              </a>
            </div>
          )}
        </div>

        {/* LEGAL LINKS */}
        {(reseller.terms_url || reseller.privacy_url) && (
          <div style={{ padding: "10px 16px", textAlign: "center", fontSize: 11, color: T.sub, background: "#f8f9fa", borderBottom: `1px solid ${T.border}` }}>
            {reseller.terms_url && <a href={reseller.terms_url} target="_blank" rel="noreferrer" style={{ color: T.sub, textDecoration: "underline" }}>Terms</a>}
            {reseller.terms_url && reseller.privacy_url && <span style={{ margin: "0 8px" }}>·</span>}
            {reseller.privacy_url && <a href={reseller.privacy_url} target="_blank" rel="noreferrer" style={{ color: T.sub, textDecoration: "underline" }}>Privacy</a>}
          </div>
        )}

        {/* CONTENT */}
        <div style={{ padding: isMobile ? "14px 12px" : "24px 16px" }}>
          {step === "connect" && (
            <div>
              <div style={{ fontSize: 14, color: T.sub, marginBottom: 16, textAlign: "center" }}>
                Connected to <strong>{reseller.ssid}</strong>
              </div>
              {reseller.serviceAvailable === false && (
                <div style={{ background: "#fff7ed", border: "1px solid #fdba74", color: "#9a3412", borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 13, textAlign: "center" }}>
                  New purchases are temporarily unavailable on this WiFi. If you already have time, you can keep using it.
                </div>
              )}
              <UsageCard resellerId={resellerId} clientMac={clientMac} color={reseller.color} onRenew={() => setStep("plans")} />

              {clientMac && (
                <div style={{ background: "#f0f9ff", border: `1px solid ${T.primary}22`, borderRadius: 12, padding: 16, marginBottom: 16 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10, color: T.ink }}>Already have a voucher?</div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    <input
                      type="text"
                      placeholder="Enter code or scan QR"
                      value={voucherInput}
                      onChange={(e) => setVoucherInput(e.target.value)}
                      style={{ flex: 1, ...inputStyle }}
                      onKeyPress={(e) => e.key === "Enter" && redeemCode(voucherInput)}
                    />
                    <Btn onClick={() => redeemCode(voucherInput)} disabled={!voucherInput || processing} style={{ whiteSpace: "nowrap" }}>
                      {processing ? "…" : "Verify"}
                    </Btn>
                  </div>
                  <Btn variant="outline" onClick={startScanner} style={{ width: "100%", justifyContent: "center", padding: "8px 0", fontSize: 12 }}>
                    📷 Scan QR Code
                  </Btn>
                  {error && <div style={{ color: T.danger, fontSize: 11.5, marginTop: 8, textAlign: "center" }}>{error}</div>}
                </div>
              )}

              <div style={{ textAlign: "center", color: T.sub, fontSize: 12, margin: "16px 0" }}>or</div>

              <Btn onClick={() => setStep("plans")} style={{ width: "100%", justifyContent: "center", padding: "12px 0", fontSize: 15 }}>
                Subscribe Now <Zap size={14} />
              </Btn>
              {reseller.happyHour && (
                <div style={{ textAlign: "center", fontSize: 12, color: T.success, marginTop: 8 }}>
                  Happy hour {String(reseller.happyHour.start).padStart(2, "0")}:00–{String(reseller.happyHour.end).padStart(2, "0")}:00 · {reseller.happyHour.pct}% off
                </div>
              )}
              <TrialCard resellerId={resellerId} minutes={reseller.trialMinutes} clientMac={clientMac}
                onVoucher={(v) => { setVoucher(v); setStep("confirmed"); notify?.("Free trial started"); }} />
              <Btn variant="ghost" onClick={() => setStep("account")} style={{ width: "100%", justifyContent: "center", fontSize: 13 }}>
                My account · wallet · auto-renew
              </Btn>
            </div>
          )}

          {step === "account" && (
            <AccountPanel resellerId={resellerId} plans={plansRes.data || []} cur={cur} clientMac={clientMac} instantTransfer={reseller.instantTransfer}
              notify={notify} onClose={() => setStep("connect")} onVoucher={(v) => { setVoucher(v); setStep("confirmed"); }} />
          )}

          {/* PLANS - Select a Data Plan */}
          {step === "plans" && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14, color: T.ink }}>Choose Your Plan</div>
              {plansRes.loading && <Loading />}
              {!plansRes.loading && plans.length === 0 && (
                <div style={{ fontSize: 13, color: T.sub, textAlign: "center", padding: "16px 0" }}>No plans available</div>
              )}
              {plans.map((p, idx) => (
                <div
                  key={p.id}
                  onClick={() => { setSelectedPlan(p); setError(null); setStep("form"); }}
                  style={{
                    border: `1.5px solid ${p.popular ? (reseller.color || T.primary) : T.border}`,
                    borderRadius: 12,
                    padding: 14,
                    marginBottom: 10,
                    cursor: "pointer",
                    position: "relative",
                    background: p.popular ? `${reseller.color || T.primary}08` : "#fff",
                    transition: "all 0.2s",
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.borderColor = reseller.color || T.primary}
                  onMouseLeave={(e) => e.currentTarget.style.borderColor = p.popular ? (reseller.color || T.primary) : T.border}
                >
                  {!!p.popular && (
                    <div style={{ position: "absolute", top: -10, right: 12, background: reseller.color || T.primary, color: "#fff", fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 20 }}>
                      Most Popular
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14, color: T.ink }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: T.sub, marginTop: 4 }}>
                        {p.device_limit} {Number(p.device_limit) === 1 ? "device" : "devices"} · {p.bandwidth} Mbps · {planLength(p)}
                      </div>
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 16, color: reseller.color || T.primary, whiteSpace: "nowrap", marginLeft: 8 }}>
                      {formatMoney(p.price, cur)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* FORM - Enter Customer Details */}
          {step === "form" && selectedPlan && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4, color: T.ink }}>
                {selectedPlan.name}
              </div>
              <div style={{ fontSize: 12, color: T.sub, marginBottom: 16 }}>
                {formatMoney(selectedPlan.price, cur)} for {planLength(selectedPlan)}
              </div>
              <Field label="Full Name"><input style={inputStyle} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="John Doe" /></Field>
              <Field label="Email (optional)"><input style={inputStyle} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="john@example.com" /></Field>
              <Field label="Phone"><input style={inputStyle} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+234..." /></Field>
              <PromoFields resellerId={resellerId} plan={selectedPlan} cur={cur} promo={promo} setPromo={setPromo} referral={referral} setReferral={setReferral} />
              {error && <div style={{ color: T.danger, fontSize: 12.5, marginBottom: 12 }}>{error}</div>}
              <Btn
                disabled={!form.name || !form.phone}
                onClick={() => { setError(null); setMethod(reseller.instantTransfer ? "OPay" : "Card"); setStep("payment"); }}
                style={{ width: "100%", justifyContent: "center", padding: "12px 0" }}
              >
                Continue to Payment
              </Btn>
            </div>
          )}

          {/* PAYMENT - Choose Payment Method */}
          {step === "payment" && selectedPlan && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 14, color: T.ink }}>Choose Payment Method</div>

              <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
                {(reseller.instantTransfer ? ["OPay", "Card", "USSD", "Bank Transfer"] : ["Card", "USSD", "Bank Transfer"]).map((m) => (
                  <div
                    key={m}
                    onClick={() => { setMethod(m); setError(null); setManualPay(false); }}
                    style={{
                      flex: 1,
                      minWidth: 80,
                      textAlign: "center",
                      padding: "10px 8px",
                      borderRadius: 8,
                      cursor: "pointer",
                      border: `1.5px solid ${method === m ? (reseller.color || T.primary) : T.border}`,
                      fontSize: 12,
                      fontWeight: 600,
                      color: method === m ? (reseller.color || T.primary) : T.sub,
                      background: method === m ? `${reseller.color || T.primary}08` : "#fff",
                    }}
                  >
                    {m === "Card" ? "💳 Card" : m === "USSD" ? "📱 USSD" : m === "OPay" ? "⚡ Instant (OPay)" : "🏦 Bank Transfer"}
                  </div>
                ))}
              </div>

              {method === "OPay" ? (
                <div>
                  <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 12, lineHeight: 1.5 }}>
                    Pay {formatMoney(selectedPlan.price, cur)} from your OPay account (or another bank app) right here. Choose <b>OPay</b> on the next screen and approve; you're connected straight after.
                  </div>
                  <Btn disabled={processing} onClick={() => submitCard("bank")} style={{ width: "100%", justifyContent: "center", padding: "12px 0", fontSize: 15 }}>
                    {processing ? "Opening…" : "Pay with OPay"}
                  </Btn>
                  {error && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 8 }}>{error}</div>}
                </div>
              ) : method === "Bank Transfer" && ((reseller.instantTransfer && !manualPay) || transfer?.free) ? (
                <div>
                  {transfer?.free ? (
                    <div style={{ textAlign: "center", padding: 12, fontSize: 13, color: T.success, fontWeight: 600 }}>Free with your code — activating…</div>
                  ) : !transfer ? (
                    <>
                      <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 12, lineHeight: 1.5 }}>
                        Get a one-time account number, transfer exactly {formatMoney(selectedPlan.price, cur)}, and you're connected automatically. No receipt needed.
                      </div>
                      <Btn disabled={processing} onClick={startInstantTransfer} style={{ width: "100%", justifyContent: "center", padding: "12px 0", fontSize: 15 }}>
                        {processing ? "Getting account…" : "Get account number"}
                      </Btn>
                    </>
                  ) : (
                    <div>
                      <div style={{ background: "#f8f9fa", borderRadius: 12, padding: 16, marginBottom: 12 }}>
                        <div style={{ fontSize: 12, color: T.sub }}>Transfer exactly</div>
                        <div style={{ fontSize: 24, fontWeight: 800, color: T.ink, marginBottom: 10 }}>{formatMoney(transfer.amount, "NGN")}</div>
                        <div style={{ fontSize: 12, color: T.sub }}>Bank</div>
                        <div style={{ fontWeight: 700, color: T.ink, marginBottom: 8 }}>{transfer.bankName || "—"}</div>
                        <div style={{ fontSize: 12, color: T.sub }}>Account number</div>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                          <div style={{ fontWeight: 800, fontSize: 22, letterSpacing: 1.5, color: T.ink }}>{transfer.accountNumber}</div>
                          <Btn variant="outline" onClick={() => { try { navigator.clipboard.writeText(transfer.accountNumber); notify?.("Account number copied"); } catch (_) {} }} style={{ padding: "6px 12px", fontSize: 12 }}>Copy</Btn>
                        </div>
                        {transfer.accountName && (<><div style={{ fontSize: 12, color: T.sub }}>Account name</div><div style={{ fontWeight: 600, color: T.ink }}>{transfer.accountName}</div></>)}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: T.ink, marginBottom: 8 }}>
                        <Clock size={16} color={T.warning} /> Waiting for your transfer… this page updates by itself.
                      </div>
                      <div style={{ fontSize: 11.5, color: T.sub, lineHeight: 1.5 }}>
                        No data? Use your bank's USSD code (e.g. *737#, *894#, *919#) — it works without internet.
                        {transfer.expiresAt && <> Account valid until {new Date(transfer.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</>}
                      </div>
                    </div>
                  )}
                  {error && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 8 }}>{error}</div>}
                  {!transfer && (
                    <button type="button" onClick={() => setManualPay(true)} style={{ background: "none", border: 0, color: T.sub, fontSize: 12, textDecoration: "underline", cursor: "pointer", marginTop: 12, padding: 0 }}>
                      Or pay {reseller.companyName} directly and send proof
                    </button>
                  )}
                </div>
              ) : method === "Card" || method === "USSD" ? (
                <div>
                  <div style={{ fontSize: 12, color: T.sub, marginBottom: 12 }}>
                    {method === "Card" && "Pay instantly with your debit card"}
                    {method === "USSD" && "Send USSD code to pay instantly"}
                  </div>
                  <Btn disabled={processing} onClick={() => submitCard(method === "Card" ? "card" : "ussd")} style={{ width: "100%", justifyContent: "center", padding: "12px 0", fontSize: 15 }}>
                    {processing ? "Processing…" : `Proceed to ${method === "Card" ? "Payment" : "USSD"}`}
                  </Btn>
                  {error && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 8 }}>{error}</div>}
                </div>
              ) : (
                <div>
                  <TransferPayBlock
                    payee={{
                      name: reseller.companyName,
                      bankName: reseller.bankName,
                      accountName: reseller.bankAccountName,
                      accountNumber: reseller.bankAccountNumber,
                      ussdCode: reseller.ussdCode,
                    }}
                    amount={formatMoney(selectedPlan.price, cur)}
                    method={method}
                    setMethod={setMethod}
                    reference={reference}
                    setReference={setReference}
                    onSubmit={submitTransfer}
                    submitLabel={processing ? "Submitting…" : "Submit Payment"}
                    submitting={processing}
                    onUploadFile={uploadReceiptFile}
                    receiptUrl={receiptUrl}
                    setReceiptUrl={setReceiptUrl}
                  />
                  {error && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 8 }}>{error}</div>}
                </div>
              )}
            </div>
          )}

          {/* WAITING - Bank Transfer Pending Confirmation */}
          {step === "waiting" && (
            <div style={{ textAlign: "center", padding: "10px 0" }}>
              <Clock size={40} color={T.warning} style={{ marginBottom: 12 }} />
              <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 6, color: T.ink }}>Payment Submitted</div>
              <div style={{ fontSize: 13, color: T.sub, marginBottom: 14, lineHeight: 1.5 }}>
                Waiting for {reseller.companyName} to verify and confirm your payment…
              </div>
              {(reseller.contactEmail || reseller.contactWhatsapp) && (
                <div style={{ background: "#f8f9fa", borderRadius: 10, padding: 12, fontSize: 12, color: T.sub, marginBottom: 14, textAlign: "left" }}>
                  <div style={{ fontWeight: 600, color: T.ink, marginBottom: 6 }}>Need help?</div>
                  {reseller.contactEmail && <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}><Mail size={12} /> {reseller.contactEmail}</div>}
                  {reseller.contactWhatsapp && <div style={{ display: "flex", alignItems: "center", gap: 6 }}><MessageCircle size={12} /> {reseller.contactWhatsapp}</div>}
                </div>
              )}
              <Btn onClick={onExit} variant="outline" style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>
                Close Portal
              </Btn>
            </div>
          )}

          {/* EXPIRED - Subscription Expired */}
          {isExpired && (
            <div style={{ textAlign: "center" }}>
              <AlertCircle size={44} color={T.danger} style={{ marginBottom: 12 }} />
              <div style={{ fontWeight: 700, fontSize: isMobile ? 16 : 18, marginBottom: 8, color: T.ink }}>Subscription Expired</div>
              <div style={{ fontSize: isMobile ? 12 : 13, color: T.sub, marginBottom: 16, lineHeight: 1.5 }}>
                Your subscription has expired. Please renew to continue using the internet.
              </div>
              <Btn onClick={() => { setIsExpired(false); setStep("plans"); }} style={{ width: "100%", justifyContent: "center", padding: "12px 0" }}>
                Renew Subscription
              </Btn>
              <Btn variant="outline" onClick={() => { setIsExpired(false); setStep("connect"); }} style={{ width: "100%", justifyContent: "center", padding: "10px 0", marginTop: 10 }}>
                I have a voucher
              </Btn>
            </div>
          )}

          {/* CONFIRMED - Payment Approved, Internet Access Granted */}
          {step === "confirmed" && voucher && !isExpired && (
            <div style={{ textAlign: "center" }}>
              <div style={{ width: 56, height: 56, margin: "0 auto 12px", borderRadius: "50%", background: "#d5f0e4", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 32 }}>✓</div>
              <div style={{ fontWeight: 700, fontSize: isMobile ? 16 : 17, marginBottom: 6, color: T.success }}>Connected!</div>
              <div style={{ fontSize: isMobile ? 12 : 13, color: T.sub, marginBottom: 16, lineHeight: 1.5 }}>
                Your internet access is active. You can now browse freely.
              </div>

              {!routerReady && (
                <div style={{ background: `${reseller.color || T.primary}15`, border: `1px solid ${reseller.color || T.primary}`, borderRadius: 10, padding: 14, marginBottom: 14, textAlign: "center", fontSize: 12, color: T.ink, fontWeight: 600 }}>
                  Activating on the WiFi router… (a few seconds)
                </div>
              )}
              <div style={{ background: "#f8f9fa", borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 12.5, color: T.sub, textAlign: "left" }}>
                Login for your other devices: <b style={{ color: T.ink, fontFamily: "monospace" }}>{voucher.username}</b>
                {voucher.password && voucher.password !== voucher.username && <> / <b style={{ color: T.ink, fontFamily: "monospace" }}>{voucher.password}</b></>}
              </div>

              <Btn
                onClick={openBrowsingDestination}
                disabled={!routerReady}
                style={{ width: "100%", justifyContent: "center", padding: "12px 0", fontSize: isMobile ? 14 : 15 }}
              >
                🚀 Start Browsing
              </Btn>
              {error && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 10 }}>{error}</div>}

              <div style={{ fontSize: 11, color: T.sub, marginTop: 12, opacity: 0.8 }}>
                {routerReady ? "Connecting you now…" : "Hold on, almost there."}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

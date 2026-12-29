import React, { useEffect, useRef, useState } from "react";
import { Router, CheckCircle2, ChevronRight, ChevronLeft, Loader2, Zap, Keyboard, Clock, Copy } from "lucide-react";
import { T, Btn, Field, inputStyle } from "./ui.jsx";
import { api, getSession } from "./api.js";
import LanAutoPair from "./LanAutoPair.jsx";
// Apps are built by CI from source and published as the latest GitHub release.
const DOWNLOAD_BASE = import.meta.env.VITE_DOWNLOAD_BASE || "https://github.com/AbuBkrrr/Safelinks/releases/latest/download";

const MODELS = ["MikroTik hAP ac2", "MikroTik hAP ac3", "GL.iNet (OpenWrt)", "Generic OpenWrt device", "TP-Link Omada", "Ubiquiti UniFi", "Ruijie / Reyee"];

/* Two real paths, not a simulation of either:
 *
 * ZERO-TOUCH (MikroTik only, for now): generates a short-lived pairing
 * code via POST /api/reseller/pairing-codes, then polls
 * GET /api/reseller/pairing-codes/:code waiting for the router itself
 * to call POST /api/agent/register with it — see
 * safelinks-backend/router-scripts/safelinks-agent.rsc, a real RouterOS
 * script (written against documented syntax, not yet hardware-tested —
 * see that file's header). Nobody types in the router's model,
 * firmware, or IP; the router reports those itself.
 *
 * MANUAL (any other vendor, since only MikroTik has a script written
 * yet): the same POST /api/reseller/routers call as before — you type
 * in what you already know about the device.
 */
export default function InstallerWizard({ onComplete, embedded }) {
  const [mode, setMode] = useState(null); // null | 'pairing' | 'manual'

  return (
    <div style={{ width: "100%", maxWidth: 420, background: embedded ? "transparent" : T.card, border: embedded ? "none" : `1px solid ${T.border}`, borderRadius: embedded ? 0 : 14, padding: embedded ? 0 : 22 }}>
      {mode === null && <ModePicker onPick={setMode} />}
      {mode === "pairing" && <PairingFlow onComplete={onComplete} onBack={() => setMode(null)} />}
      {mode === "manual" && <ManualFlow onComplete={onComplete} onBack={() => setMode(null)} />}
      {mode === "controller" && <ControllerFlow onComplete={onComplete} onBack={() => setMode(null)} />}
    </div>
  );
}

function ModePicker({ onPick }) {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <Router size={18} color={T.primary} />
        <div style={{ fontWeight: 700, fontSize: 14.5 }}>Add a router</div>
      </div>
      <div onClick={() => onPick("pairing")} style={{ border: `1.5px solid ${T.primary}`, borderRadius: 10, padding: 14, marginBottom: 10, cursor: "pointer" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 13.5, color: T.primary }}><Zap size={15} /> Pair automatically (MikroTik, OpenWrt, GL.iNet)</div>
        <div style={{ fontSize: 12, color: T.sub, marginTop: 4 }}>Recommended. Plug the router into this computer and click once. SafeLinks recognises the brand and sets it up by itself.</div>
      </div>
      <div onClick={() => onPick("controller")} style={{ border: `1.5px solid ${T.border}`, borderRadius: 10, padding: 14, cursor: "pointer" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 13.5 }}><Keyboard size={15} /> TP-Link Omada or Ubiquiti UniFi</div>
        <div style={{ fontSize: 12, color: T.sub, marginTop: 4 }}>Connect your Omada or UniFi controller once. SafeLinks then sells and controls access on all its access points.</div>
      </div>
    </>
  );
}

function PairingFlow({ onComplete, onBack }) {
  const [code, setCode] = useState(null);
  const [expiresAt, setExpiresAt] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | pending | used | expired | error
  const [router, setRouter] = useState(null);
  const [error, setError] = useState(null);
  const pollRef = useRef(null);
  const [configuringRouter, setConfiguringRouter] = useState(false);
  const [showFallback, setShowFallback] = useState(false);
  const [ssid, setSsid] = useState("SAFE_Links-WiFi");
  const [wifiPass, setWifiPass] = useState("");
  const [routerIp, setRouterIp] = useState("192.168.88.1");
  const [showDownloadGuide, setShowDownloadGuide] = useState(false);

  useEffect(() => {
    generateCode();
    return () => clearInterval(pollRef.current);
  }, []);

  async function generateCode() {
    setStatus("loading");
    setError(null);
    clearInterval(pollRef.current);
    try {
      const res = await api.reseller.createPairingCode();
      setCode(res.code);
      setExpiresAt(res.expiresAt);
      setStatus("pending");
      pollRef.current = setInterval(() => checkStatus(res.code), 3000);
    } catch (err) {
      setError(err.message);
      setStatus("error");
    }
  }

  async function checkStatus(c) {
    try {
      const res = await api.reseller.pairingCodeStatus(c);
      if (res.status === "used") {
        clearInterval(pollRef.current);
        setRouter(res.router);
        setStatus("used");
      } else if (res.status === "expired") {
        clearInterval(pollRef.current);
        setStatus("expired");
      }
    } catch { /* transient poll failure — next tick retries */ }
  }

  function resolveResellerId() {
    try {
      var raw = localStorage.getItem("SAFELINKS_user") || localStorage.getItem("SAFELinks_user");
      if (raw) {
        var u = JSON.parse(raw);
        if (u.id) return u.id;
        if (u.resellerId) return u.resellerId;
      }
    } catch (_) {}
    return localStorage.getItem("reseller_id") || "";
  }

  async function fireInstallerDeepLink() {
    if (!code) return;
    setConfiguringRouter(true);
    setShowFallback(false);
    setShowDownloadGuide(false);

    const session = getSession();
    if (!session || !session.token) { setConfiguringRouter(false); alert('Session expired. Please log in again.'); return; }

    var rid = resolveResellerId();
    var params = new URLSearchParams({
      resellerId: rid,
      pairingCode: code,
      token: session.token,
      role: session.role || 'reseller',
      email: session.email || '',
      companyName: session.companyName || '',
    });
    var deeplink = "safelinks-installer://configure?" + params.toString();
    console.log('[InstallerWizard] Firing deeplink:', deeplink);

    // Inside the Tauri desktop app → postMessage to the native shell
    if (window.parent !== window) {
      console.log('[react] Inside iframe, sending SAFELINKS_CONFIGURE');
      window.parent.postMessage({
        type: 'SAFELINKS_CONFIGURE',
        resellerId: rid,
        pairingCode: code,
        token: session.token,
        role: session.role || 'reseller',
        email: session.email || '',
        companyName: session.companyName || '',
      }, '*');
      setTimeout(function() { setConfiguringRouter(false); }, 5000);
      return;
    }

    // Standard browser → fire the OS deep-link
    console.log('[InstallerWizard] Standard browser mode, attempting to launch deep-link');
    var a = document.createElement("a");
    a.href = deeplink;
    a.style.display = "none";
    document.body.appendChild(a);
    console.log('[InstallerWizard] Created anchor with href:', a.href);
    a.click();
    console.log('[InstallerWizard] Clicked anchor');
    document.body.removeChild(a);
    
    // Fallback: if installer doesn't respond in 500ms, show download/manual guide
    var launchTimeout = setTimeout(() => {
      if (configuringRouter) {
        setShowFallback(true);
        setShowDownloadGuide(true);
      }
    }, 500);
    var clickTime = Date.now();
    var t = setInterval(async function() {
      try {
        var list = await api.reseller.routers();
        var arr = (list && (list.routers || list)) || [];
        // Fresh = registered around the click. Anchoring on clickTime means
        // we correctly find a router that registered a few minutes ago, even
        // if the heartbeat has since gone stale.
        var fresh = arr.find(function(r) {
          var ts = Number(r.last_check_in || 0);
          return ts >= clickTime - 30000;
        });
        if (arr.length && !fresh) {
          console.log("[poll] routers=" + arr.length + " clickTime=" + clickTime + " stamps=" + arr.map(function(r){return r.last_check_in;}).join(","));
        }
        if (fresh) {
          clearInterval(t);
          setConfiguringRouter(false);
          setStatus("used");
          setRouter(fresh);
          return;
        }
      } catch (_) {}
      if (Date.now() - clickTime > 60000) {
        clearInterval(t);
        setConfiguringRouter(false);
        setShowFallback(true);
      }
    }, 3000);
    if (pollRef) { clearInterval(pollRef.current); pollRef.current = t; }
  }

  const minutesLeft = expiresAt ? Math.max(0, Math.round((expiresAt - Date.now()) / 60000)) : null;

  return (
    <>
      <Btn variant="ghost" size="sm" onClick={onBack} style={{ marginBottom: 14 }}><ChevronLeft size={13} /> Back</Btn>

      {status === "loading" && <div style={{ textAlign: "center", padding: "30px 0", color: T.sub, fontSize: 13 }}><Loader2 size={20} style={{ animation: "spin 1s linear infinite" }} /></div>}

      {status === "pending" && (
        <div>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 20, textAlign: "center" }}>
            Click <b>Pair automatically</b> below. The desktop installer will launch, recognise your router (MikroTik, OpenWrt or GL.iNet) and set it up.
          </div>

          <Btn
            disabled={configuringRouter}
            onClick={fireInstallerDeepLink}
            style={{ width: "100%", justifyContent: "center", padding: "12px 0", marginBottom: 14 }}
          >
            {configuringRouter ? <><Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> Launching installer…</> : "Pair automatically"}
          </Btn>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, color: T.sub, fontSize: 11.5, marginBottom: 16 }}>
            <Clock size={11} /> Pairing code {code} · expires {minutesLeft} min
          </div>

          <div style={{ textAlign: "center", fontSize: 11.5, color: T.sub, marginBottom: 12 }}>
            <a onClick={() => setShowDownloadGuide(!showDownloadGuide)} style={{ color: T.primary, cursor: "pointer", textDecoration: "underline" }}>
              {showDownloadGuide ? "Hide install guide" : "Download the installer"}
            </a>
          </div>

          {(showFallback || showDownloadGuide) && (
            <div style={{ marginTop: 14, padding: 14, background: "#fff3cd", border: "1px solid #ffc107", borderRadius: 10 }}>
              <div style={{ fontWeight: 700, marginBottom: 4, color: "#856404", fontSize: 13.5 }}>
                ⚠ Install the desktop installer first
              </div>
              <div style={{ fontSize: 12, color: "#856404", marginBottom: 12, lineHeight: 1.5 }}>
                {showFallback ? "Windows couldn't launch the installer — it isn't installed on this PC yet. Download it once, then click Configure router now again." : "Follow these steps:"}
              </div>

              <ol style={{ marginLeft: 18, marginBottom: 12, lineHeight: 1.85, fontSize: 12, color: "#664d03" }}>
                <li>Click <b>Download installer</b> below</li>
                <li>Open the downloaded <code style={{ background: "#fef3c7", padding: "1px 4px", borderRadius: 3 }}>SAFE_Links-Setup.exe</code> file</li>
                <li style={{ color: "#9a3412", fontWeight: 600 }}>Windows will say <b>"Windows protected your PC"</b> — that's normal for new apps</li>
                <li>Click <b>More info</b>, then click <b>Run anyway</b></li>
                <li>Walk through the install wizard (defaults are fine)</li>
                <li>Come back here and click <b>Configure router now</b></li>
              </ol>

              <div style={{ display: "flex", gap: 8 }}>
                <Btn onClick={() => { window.open(`${DOWNLOAD_BASE}/safelinks-installer.exe`, "_blank"); }} style={{ flex: 1, justifyContent: "center" }}>
                  📥 Download installer
                </Btn>
                <Btn variant="ghost" onClick={() => { setShowFallback(false); setShowDownloadGuide(false); }} style={{ justifyContent: "center" }}>
                  Close
                </Btn>
              </div>

              <details style={{ marginTop: 12, fontSize: 11.5, color: "#664d03" }}>
                <summary style={{ cursor: "pointer", fontWeight: 600 }}>Why does Windows warn me?</summary>
                <div style={{ marginTop: 6, lineHeight: 1.6 }}>
                  Windows SmartScreen warns about every newly-built app until it's been downloaded by enough people or has a paid code-signing certificate (~$200/yr). It's a false alarm for SAFE_Links — the app is open and you can inspect the source on GitHub.
                </div>
              </details>
            </div>
          )}
        </div>
      )}

      {status === "used" && router && (
        <div style={{ textAlign: "center" }}>
          <CheckCircle2 size={40} color={T.success} style={{ marginBottom: 10 }} />
          <div style={{ fontWeight: 700, fontSize: 15.5, marginBottom: 4 }}>Router paired</div>
          <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 16 }}>{router.router_id} checked in — {router.model} running {router.firmware}. It's already syncing your active vouchers.</div>
          <Btn onClick={onComplete} style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>Done</Btn>
        </div>
      )}

      {status === "expired" && (
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 13, color: T.warning, fontWeight: 600, marginBottom: 10 }}>That code expired before the router checked in.</div>
          <Btn onClick={generateCode}>Generate a new code</Btn>
        </div>
      )}

      {status === "error" && (
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 13, color: T.danger, marginBottom: 10 }}>{error}</div>
          <Btn onClick={generateCode}>Try again</Btn>
        </div>
      )}
    </>
  );
}

function ManualFlow({ onComplete, onBack }) {
  const [form, setForm] = useState({ model: MODELS[0], firmware: "", ssid: "", ip: "", location: "" });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);

  async function register() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.reseller.registerRouter(form);
      setResult(res);
      setDone(true);
    } catch (err) {
      setError(err.message || "Registration failed");
    }
    setSubmitting(false);
  }

  function copyKey() {
    if (result?.apiKey) {
      navigator.clipboard?.writeText(result.apiKey);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  }

  if (done && result) {
    return (
      <div style={{ textAlign: "center" }}>
        <CheckCircle2 size={40} color={T.success} style={{ marginBottom: 10 }} />
        <div style={{ fontWeight: 700, fontSize: 15.5, marginBottom: 4 }}>Router registered</div>
        <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 16 }}>
          This device isn't running the SAFE_Links agent, so you'll need to configure it yourself to poll <code>/api/router/checkin</code> — see the backend README's router check-in protocol.
        </div>
        <div style={{ background: T.bg, borderRadius: 10, padding: 14, textAlign: "left", fontSize: 12.5, marginBottom: 14 }}>
          <div style={{ color: T.sub, marginBottom: 4 }}>Router ID</div>
          <div style={{ fontFamily: "monospace", fontWeight: 700, marginBottom: 10 }}>{result.routerId}</div>
          <div style={{ color: T.sub, marginBottom: 4 }}>API key <span style={{ color: T.danger, fontWeight: 600 }}>(shown once — copy it now)</span></div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <div style={{ fontFamily: "monospace", fontWeight: 700, wordBreak: "break-all", flex: 1 }}>{result.apiKey}</div>
            <Btn size="sm" variant="soft" onClick={copyKey}><Copy size={12} /> {copied ? "Copied" : "Copy"}</Btn>
          </div>
        </div>
        <Btn onClick={onComplete} style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>Done</Btn>
      </div>
    );
  }

  return (
    <>
      <Btn variant="ghost" size="sm" onClick={onBack} style={{ marginBottom: 14 }}><ChevronLeft size={13} /> Back</Btn>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <Router size={18} color={T.primary} />
        <div style={{ fontWeight: 700, fontSize: 14.5 }}>Router details</div>
      </div>
      <Field label="Router model">
        <select style={inputStyle} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
          {MODELS.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Field>
      <Field label="Firmware version" hint="Check the device's admin page or its label">
        <input style={inputStyle} value={form.firmware} onChange={(e) => setForm({ ...form, firmware: e.target.value })} placeholder="e.g. RouterOS 7.14" />
      </Field>
      <Field label="WiFi network name (SSID)">
        <input style={inputStyle} value={form.ssid} onChange={(e) => setForm({ ...form, ssid: e.target.value })} placeholder="e.g. MyBusiness-WiFi" />
      </Field>
      <Field label="Router IP address">
        <input style={inputStyle} value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value })} placeholder="e.g. 192.168.88.1" />
      </Field>
      <Field label="Install location">
        <input style={inputStyle} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="e.g. Front counter, Shop 4B" />
      </Field>
      {error && <div style={{ color: T.danger, fontSize: 12.5, marginBottom: 10 }}>{error}</div>}
      <Btn disabled={!form.firmware || !form.ssid || !form.ip || !form.location || submitting} onClick={register} style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>
        {submitting ? <><Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> Registering…</> : <>Register router <ChevronRight size={14} /></>}
      </Btn>
    </>
  );
}


function CopyRow({ label, value }) {
  const [ok, setOk] = useState(false);
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 3 }}>{label}</div>
      <div style={{ display: "flex", gap: 6 }}>
        <code style={{ flex: 1, background: "#f1f5f9", borderRadius: 6, padding: "7px 9px", fontSize: 12, wordBreak: "break-all" }}>{value}</code>
        <Btn variant="ghost" size="sm" onClick={() => { navigator.clipboard?.writeText(value); setOk(true); setTimeout(() => setOk(false), 1500); }}>
          {ok ? <CheckCircle2 size={13} /> : <Copy size={13} />}
        </Btn>
      </div>
    </div>
  );
}

/* Omada / UniFi: the controller sends phones to the SafeLinks portal and
 * SafeLinks lets paid phones online through the controller's API. */
function ControllerFlow({ onComplete, onBack }) {
  const [form, setForm] = useState({ brand: "omada", baseUrl: "", site: "", username: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const omada = form.brand === "omada";

  async function run(save) {
    setBusy(true); setMsg(null);
    try {
      if (save) { const r = await api.reseller.addController(form); setDone(r.controller); }
      else { const r = await api.reseller.testController(form); setMsg({ ok: true, text: `Connected to ${r.version}. Click Connect to finish.` }); }
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  }

  if (done) {
    return (
      <>
        <div style={{ textAlign: "center", marginBottom: 14 }}>
          <CheckCircle2 size={36} color={T.success} />
          <div style={{ fontWeight: 700, fontSize: 15, marginTop: 6 }}>{done.brandName} connected</div>
          <div style={{ fontSize: 12, color: T.sub }}>Last step, in your controller (one time):</div>
        </div>
        {done.brand === "omada" ? (
          <ol style={{ fontSize: 12, lineHeight: 1.7, paddingLeft: 18, marginBottom: 12 }}>
            <li>Settings → Authentication → Portal → <b>Create New Portal</b>, pick your WiFi network(s).</li>
            <li>Authentication Type: <b>External Portal Server</b>, and paste this address:</li>
          </ol>
        ) : (
          <ol style={{ fontSize: 12, lineHeight: 1.7, paddingLeft: 18, marginBottom: 12 }}>
            <li>Settings → Hotspot / Guest Portal: turn on the portal for your WiFi network.</li>
            <li>Authentication: <b>External Portal Server</b>, and enter this address:</li>
          </ol>
        )}
        <CopyRow label={done.brand === "omada" ? "External portal URL" : "External portal server"} value={done.brand === "omada" ? done.portalUrl : done.portalHost} />
        <div style={{ fontSize: 12, margin: "4px 0 6px" }}>3. Allow these before login ({done.brand === "omada" ? "Pre-Authentication Access" : "Pre-Authorization Allowances"}):</div>
        <CopyRow label="Allowed sites" value={done.walledGarden.join(", ")} />
        <Btn onClick={onComplete} style={{ width: "100%", justifyContent: "center", marginTop: 6 }}>Done</Btn>
      </>
    );
  }

  return (
    <>
      <Btn variant="ghost" size="sm" onClick={onBack} style={{ marginBottom: 14 }}><ChevronLeft size={13} /> Back</Btn>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {[["omada", "TP-Link Omada"], ["unifi", "Ubiquiti UniFi"]].map(([k, l]) => (
          <Btn key={k} variant={form.brand === k ? undefined : "ghost"} onClick={() => setForm({ ...form, brand: k })} style={{ flex: 1, justifyContent: "center" }}>{l}</Btn>
        ))}
      </div>
      <div style={{ fontSize: 11.5, color: T.sub, marginBottom: 12, lineHeight: 1.5 }}>
        {omada
          ? <>First create a <b>Hotspot Manager operator</b> in Omada (Hotspot Manager → Operators) and use it below. Omada cloud controllers work as they are; a controller in your building needs its port opened to the internet.</>
          : <>Use a <b>local admin</b> account of your UniFi console (not your ui.com sign-in). The console must be reachable from the internet.</>}
      </div>
      <Field label="Controller address"><input style={inputStyle} value={form.baseUrl} onChange={set("baseUrl")} placeholder={omada ? "https://your-controller:8043" : "https://your-console"} /></Field>
      <Field label={omada ? "Site (leave empty for Default)" : "Site name (as in the address bar, usually default)"}><input style={inputStyle} value={form.site} onChange={set("site")} placeholder={omada ? "Default" : "default"} /></Field>
      <Field label={omada ? "Operator user name" : "Admin user name"}><input style={inputStyle} value={form.username} onChange={set("username")} autoComplete="off" /></Field>
      <Field label="Password"><input style={inputStyle} type="password" value={form.password} onChange={set("password")} autoComplete="new-password" /></Field>
      {msg && <div style={{ fontSize: 12, color: msg.ok ? T.success : T.danger, marginBottom: 10 }}>{msg.text}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="ghost" disabled={busy} onClick={() => run(false)} style={{ flex: 1, justifyContent: "center" }}>Test</Btn>
        <Btn disabled={busy || !form.baseUrl || !form.username} onClick={() => run(true)} style={{ flex: 1, justifyContent: "center" }}>
          {busy ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : "Connect"}
        </Btn>
      </div>
    </>
  );
}

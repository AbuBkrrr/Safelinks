import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { ShieldCheck, ShieldAlert, Copy } from "lucide-react";
import { T, Panel, Btn, Field, inputStyle } from "./ui.jsx";
import { api } from "./api.js";

// Super Admin > Settings > Two-step login (authenticator app codes).
export default function TwoFactorPanel({ notify }) {
  const [st, setSt] = useState(null);          // { enabled, recoveryLeft }
  const [setup, setSetup] = useState(null);    // { secret, uri, qr }
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState(null);    // recovery codes, shown once
  const [mode, setMode] = useState(null);      // "disable" | "recovery"
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.twoFactor.status().then(setSt).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  async function run(fn) {
    setErr(null); setBusy(true);
    try { await fn(); } catch (e) { setErr(e.message || "Something went wrong"); }
    setBusy(false);
  }
  const start = () => run(async () => {
    const r = await api.twoFactor.setup();
    setSetup({ ...r, qr: await QRCode.toDataURL(r.uri, { width: 220, margin: 1 }) }); setCode("");
  });
  const enable = () => run(async () => {
    const r = await api.twoFactor.enable(code.trim());
    setCodes(r.recoveryCodes); setSetup(null); setCode(""); notify?.("Two-step login is on."); load();
  });
  const disable = () => run(async () => {
    await api.twoFactor.disable(password, code.trim());
    setMode(null); setPassword(""); setCode(""); setCodes(null); notify?.("Two-step login is off."); load();
  });
  const regen = () => run(async () => {
    const r = await api.twoFactor.recovery(code.trim());
    setCodes(r.recoveryCodes); setMode(null); setCode(""); load();
  });
  const copy = (t) => { try { navigator.clipboard.writeText(t); notify?.("Copied."); } catch (_) {} };

  const codeInput = (
    <Field label="6-digit code from the app">
      <input style={{ ...inputStyle, letterSpacing: 3, maxWidth: 200 }} value={code} onChange={(e) => setCode(e.target.value)}
        inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={12} />
    </Field>
  );

  return (
    <Panel title="Two-step login (2FA)">
      <div style={{ padding: 18, fontSize: 13, color: T.ink, lineHeight: 1.55 }}>
        {!st ? <div style={{ color: T.sub }}>{err || "Loading…"}</div> : (<>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
            {st.enabled ? <ShieldCheck size={18} color={T.success || "#16a34a"} /> : <ShieldAlert size={18} color={T.warning || "#d97706"} />}
            <b>{st.enabled ? "On" : "Off"}</b>
            <span style={{ color: T.sub }}>
              {st.enabled ? `· after your password, login asks for a code from your phone · ${st.recoveryLeft} recovery codes left`
                : "· turn it on so a stolen password alone can't open this dashboard"}
            </span>
          </div>

          {codes && (
            <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: 10, padding: 14, marginBottom: 14 }}>
              <b>Save these recovery codes now.</b> Each one works once, if you lose your phone. They won't be shown again.
              <pre style={{ fontFamily: "ui-monospace, monospace", fontSize: 14, margin: "10px 0", columns: 2 }}>{codes.join("\n")}</pre>
              <Btn size="sm" variant="ghost" onClick={() => copy(codes.join("\n"))}><Copy size={13} /> Copy codes</Btn>
              <Btn size="sm" variant="ghost" onClick={() => setCodes(null)}>I've saved them</Btn>
            </div>
          )}

          {!st.enabled && !setup && <Btn onClick={start} disabled={busy}>Turn on two-step login</Btn>}

          {!st.enabled && setup && (
            <div>
              <ol style={{ paddingLeft: 18, margin: "0 0 12px" }}>
                <li>Install <b>Google Authenticator</b>, <b>Authy</b> or <b>Microsoft Authenticator</b> on your phone.</li>
                <li>In the app, tap <b>+</b> and scan this code.</li>
                <li>Type the 6-digit code the app shows, then press Confirm.</li>
              </ol>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "flex-start" }}>
                <img src={setup.qr} alt="QR code for the authenticator app" width={180} height={180} style={{ border: `1px solid ${T.border}`, borderRadius: 8 }} />
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontSize: 12, color: T.sub }}>Can't scan? Enter this key in the app:</div>
                  <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 13, wordBreak: "break-all", margin: "4px 0 12px" }}>
                    {setup.secret.match(/.{1,4}/g).join(" ")} <a onClick={() => copy(setup.secret)} style={{ cursor: "pointer", color: T.primary }}>copy</a>
                  </div>
                  {codeInput}
                  <Btn onClick={enable} disabled={busy || code.trim().length < 6}>Confirm</Btn>{" "}
                  <Btn variant="ghost" onClick={() => setSetup(null)}>Cancel</Btn>
                </div>
              </div>
            </div>
          )}

          {st.enabled && !mode && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Btn size="sm" variant="ghost" onClick={() => { setMode("recovery"); setCode(""); setErr(null); }}>New recovery codes</Btn>
              <Btn size="sm" variant="ghost" onClick={() => { setMode("disable"); setCode(""); setErr(null); }}>Turn off</Btn>
            </div>
          )}
          {st.enabled && mode === "recovery" && (
            <div>
              {codeInput}
              <Btn onClick={regen} disabled={busy}>Make new codes</Btn>{" "}
              <Btn variant="ghost" onClick={() => setMode(null)}>Cancel</Btn>
            </div>
          )}
          {st.enabled && mode === "disable" && (
            <div>
              <Field label="Your password"><input style={{ ...inputStyle, maxWidth: 280 }} type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
              {codeInput}
              <Btn onClick={disable} disabled={busy}>Turn off two-step login</Btn>{" "}
              <Btn variant="ghost" onClick={() => setMode(null)}>Cancel</Btn>
            </div>
          )}
          {err && <div style={{ color: T.danger, fontSize: 12.5, marginTop: 10 }}>{err}</div>}
        </>)}
      </div>
    </Panel>
  );
}

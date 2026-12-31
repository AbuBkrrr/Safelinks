import React, { useState } from "react";
import { ChevronLeft, Radio, Lock } from "lucide-react";
import { T, Btn, Field, inputStyle } from "./ui.jsx";
import { api, setSession } from "./api.js";
import GoogleAuthButton from "./GoogleAuthButton.jsx";

export default function Login({ tone, roleLabel, expectedRole, onSuccess, onBack, onSignup, onForgotPassword }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [ticket, setTicket] = useState(null); // password OK, waiting for the 2FA code
  const [code, setCode] = useState("");

  function finish(res) {
    if (expectedRole && res.role !== expectedRole) {
      setError(`This account isn't a ${roleLabel}.`);
      setSubmitting(false);
      return;
    }
    setSession({ token: res.token, role: res.role, user: res.user });
    onSuccess(res);
  }

  async function submitCode(e) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      finish(await api.login2fa(ticket, code.trim()));
    } catch (err) {
      setError(err.message || "Wrong code");
      if (err.status === 401 && /log in again|too long/i.test(err.message || "")) { setTicket(null); setCode(""); }
      setSubmitting(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.login(email.trim(), password);
      if (res.twoFactorRequired) { setTicket(res.ticket); setCode(""); setSubmitting(false); return; }
      finish(res);
    } catch (err) {
      setError(err.message || "Login failed");
      setSubmitting(false);
    }
  }

  return (
    <div style={{ minHeight: "100vh", background: T.bg, fontFamily: "'Segoe UI', system-ui, sans-serif", padding: "50px 20px", display: "flex", flexDirection: "column", alignItems: "center" }}>
      <div style={{ width: "100%", maxWidth: 380 }}>
        <Btn variant="ghost" size="sm" onClick={onBack} style={{ marginBottom: 18 }}><ChevronLeft size={14} /> Back</Btn>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <div style={{ width: 34, height: 34, borderRadius: 9, background: `${tone}18`, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Lock size={17} color={tone} />
          </div>
          <div style={{ fontWeight: 700, fontSize: 17, color: T.ink }}>{roleLabel} Login</div>
        </div>

        {ticket ? (
          <form onSubmit={submitCode} style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, padding: 22 }}>
            <div style={{ fontWeight: 600, fontSize: 14, color: T.ink, marginBottom: 6 }}>Two-step login</div>
            <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 14, lineHeight: 1.5 }}>
              Open your authenticator app (Google Authenticator, Authy…) and type the 6-digit code for SafeLinks. Lost your phone? Type one of your recovery codes instead.
            </div>
            <Field label="Code">
              <input style={{ ...inputStyle, letterSpacing: 3, fontSize: 18, textAlign: "center" }} value={code} onChange={(e) => setCode(e.target.value)}
                inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={12} required autoFocus />
            </Field>
            {error && <div style={{ color: T.danger, fontSize: 12.5, marginBottom: 12 }}>{error}</div>}
            <Btn type="submit" disabled={submitting} style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>
              {submitting ? "Checking…" : "Verify"}
            </Btn>
            <div style={{ marginTop: 12, textAlign: "center", fontSize: 12.5 }}>
              <a onClick={() => { setTicket(null); setCode(""); setError(null); }} style={{ color: T.sub, cursor: "pointer" }}>Start again</a>
            </div>
          </form>
        ) : (<>
        <div style={{ marginBottom: 14 }}>
          <GoogleAuthButton onSuccess={(res) => onSuccess(res)} onError={(msg) => setError(msg)} />
        </div>
        {import.meta.env.VITE_GOOGLE_CLIENT_ID && <div style={{ textAlign: "center", fontSize: 11.5, color: T.sub, marginBottom: 14 }}>— or log in with email —</div>}

        <form onSubmit={submit} style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, padding: 22 }}>
          <Field label="Email"><input style={inputStyle} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></Field>
          <Field label="Password"><input style={inputStyle} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          {error && <div style={{ color: T.danger, fontSize: 12.5, marginBottom: 12 }}>{error}</div>}
          <Btn type="submit" disabled={submitting} style={{ width: "100%", justifyContent: "center", padding: "10px 0" }}>
            {submitting ? "Signing in…" : "Log in"}
          </Btn>
        </form>
        </>)}

        {!ticket && <div style={{ marginTop: 14, display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
          {onSignup && <a onClick={onSignup} style={{ color: T.primary, cursor: "pointer" }}>Create an account</a>}
          {onForgotPassword && <a onClick={onForgotPassword} style={{ color: T.sub, cursor: "pointer" }}>Forgot password?</a>}
        </div>}
      </div>
    </div>
  );
}
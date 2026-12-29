import React, { useEffect, useState } from "react";
import { Megaphone, Trash2, Send } from "lucide-react";
import { T, Panel, Btn, Field, inputStyle, timeAgo } from "./ui.jsx";
import { api } from "./api.js";

// Super Admin > Notifications: write an announcement that lands in resellers' Notifications.
export default function AnnouncementsPanel({ resellers = [], notify }) {
  const [list, setList] = useState(null);
  const [aud, setAud] = useState({});
  const [f, setF] = useState({ title: "", message: "", audience: "all", resellerId: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const load = () => api.admin.announcements().then((r) => { setList(r.announcements); setAud(r.audiences || {}); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  async function send() {
    const who = f.audience === "one" ? (resellers.find((r) => r.id === f.resellerId)?.companyName || "this reseller") : (aud[f.audience] || "all resellers").toLowerCase();
    if (!window.confirm(`Send "${f.title}" to ${who}?`)) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.admin.sendAnnouncement(f);
      notify?.(`Sent to ${r.sent} reseller${r.sent === 1 ? "" : "s"}.`);
      setF({ title: "", message: "", audience: "all", resellerId: "" }); load();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  }
  async function remove(a) {
    if (!window.confirm(`Withdraw "${a.title}"? It disappears from every reseller's notifications.`)) return;
    try { await api.admin.deleteAnnouncement(a.id); notify?.("Announcement withdrawn."); load(); } catch (e) { notify?.(e.message); }
  }

  return (
    <Panel title="Announcements to resellers">
      <div style={{ padding: 18 }}>
        <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 12 }}>
          Shows up in each reseller's Notifications and as a banner on their dashboard until they read it.
        </div>
        <Field label="Title"><input style={inputStyle} value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. New: customers can now pay by USSD" /></Field>
        <Field label="Message"><textarea style={{ ...inputStyle, minHeight: 90, fontFamily: "inherit" }} value={f.message} maxLength={2000} onChange={(e) => setF({ ...f, message: e.target.value })} placeholder="What do you want to tell them?" /></Field>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label="Send to">
            <select style={{ ...inputStyle, width: "auto" }} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}>
              {Object.entries(aud).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          {f.audience === "one" && (
            <Field label="Reseller">
              <select style={{ ...inputStyle, width: "auto", maxWidth: 280 }} value={f.resellerId} onChange={(e) => setF({ ...f, resellerId: e.target.value })}>
                <option value="">Choose…</option>
                {resellers.map((r) => <option key={r.id} value={r.id}>{r.companyName || r.email}</option>)}
              </select>
            </Field>
          )}
          <div style={{ marginBottom: 14 }}>
            <Btn onClick={send} disabled={busy || !f.title.trim() || (f.audience === "one" && !f.resellerId)}><Send size={14} /> {busy ? "Sending…" : "Send announcement"}</Btn>
          </div>
        </div>
        {err && <div style={{ color: T.danger, fontSize: 12.5, marginBottom: 10 }}>{err}</div>}

        {list && list.length > 0 && (
          <div style={{ marginTop: 8, borderTop: `1px solid ${T.border}` }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: T.sub, margin: "12px 0 4px" }}>Sent</div>
            {list.map((a) => (
              <div key={a.id} style={{ display: "flex", gap: 10, padding: "10px 0", borderBottom: `1px solid ${T.border}` }}>
                <Megaphone size={16} color={T.primary} style={{ marginTop: 2, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: T.ink }}>{a.title}</div>
                  {a.message && <div style={{ fontSize: 12.5, color: T.sub, whiteSpace: "pre-wrap" }}>{a.message}</div>}
                  <div style={{ fontSize: 11.5, color: T.sub, marginTop: 3 }}>
                    {timeAgo(Number(a.created_at))} · {a.audience === "one" ? (a.company_name || "one reseller") : (aud[a.audience] || a.audience)} · read by {a.read_count} of {a.sent_count}
                  </div>
                </div>
                <Btn size="sm" variant="ghost" onClick={() => remove(a)} title="Withdraw"><Trash2 size={13} /></Btn>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

// Super admin "Marketing" tab: tracking links + QR codes, same-device vs
// shared detection, where opens come from, leads, bulk follow-up.
import React, { useEffect, useState, useCallback } from "react";
import { T, Panel, Btn, Field, inputStyle, StatCard, Badge, EmptyRow, Loading, timeAgo } from "./ui.jsx";
import { http, getToken } from "./api.js";
import { Megaphone, Eye, Smartphone, Repeat, UserPlus, CheckCircle2, Download, Copy, QrCode, Send, Globe } from "lucide-react";

const BASE = import.meta.env.VITE_API_URL || "";
const PUBLIC = (import.meta.env.VITE_PUBLIC_URL || (typeof window !== "undefined" ? window.location.origin : "")).replace(/\/$/, "");
const linkUrl = (slug) => `${PUBLIC}/go/${slug}`;
const flag = (cc) => (cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map((c) => 127397 + c.charCodeAt(0))) : "🌐");
const COUNTRY = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch (_) { return null; } })();
const cname = (cc) => { try { return (cc && COUNTRY?.of(cc)) || cc || "Unknown"; } catch (_) { return cc; } };

function useLoad(path) {
  const [s, set] = useState({ loading: true, data: null, error: null });
  const reload = useCallback(() => { http.get(path).then((d) => set({ loading: false, data: d, error: null })).catch((e) => set({ loading: false, data: null, error: e.message })); }, [path]);
  useEffect(reload, [reload]);
  return [s, reload];
}

function Bars({ rows, fmt = (k) => k, max = 8 }) {
  if (!rows?.length) return <EmptyRow text="No data yet" />;
  const top = Math.max(1, ...rows.map((r) => r.n));
  return rows.slice(0, max).map((r) => (
    <div key={r.key} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "5px 0" }}>
      <div style={{ width: "40%", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fmt(r.key)}</div>
      <div style={{ flex: 1, background: T.bg, borderRadius: 6, height: 10 }}><div style={{ width: `${(r.n / top) * 100}%`, background: T.primary, height: 10, borderRadius: 6 }} /></div>
      <div style={{ width: 34, textAlign: "right", fontWeight: 600 }}>{r.n}</div>
    </div>
  ));
}

const SHARE_TEXT = "Start your own WiFi business. Turn an internet subscription into a business selling hotspot access; customers can pay with OPay, transfer, card or cash and get online instantly. Free trial for new accounts:";
function share(kind, url) {
  const t = encodeURIComponent(SHARE_TEXT), u = encodeURIComponent(url), both = encodeURIComponent(`${SHARE_TEXT} ${url}`);
  return { whatsapp: `https://wa.me/?text=${both}`, facebook: `https://www.facebook.com/sharer/sharer.php?u=${u}`, x: `https://twitter.com/intent/tweet?text=${t}&url=${u}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`, telegram: `https://t.me/share/url?url=${u}&text=${t}`,
    email: `mailto:?subject=${encodeURIComponent("Start your own WiFi business")}&body=${both}`, sms: `sms:?body=${both}` }[kind];
}

async function download(what) {
  const r = await fetch(`${BASE}/api/admin/marketing/export/${what}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  const blob = await r.blob(); const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `safelinks-${what}.csv`; a.click();
}

// Turns a CSV/Excel export or a pasted list into contacts. Uses the header
// row when there is one (name, email, phone, company); otherwise picks the
// email and phone out of each line and keeps the rest as the name.
/** Split CSV text into rows, honouring "quoted, fields" and "" escapes. */
function csvRows(text, delim) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}

const EMAIL_RE = /[^\s,;<>"]+@[^\s,;<>"]+\.[a-z]{2,}/i;
const PHONE_RE = /\+?\d[\d\s-]{6,}\d/;

/** Contacts from a CSV/TXT upload or pasted text. Reads name, email, phone,
 *  company, state/region, city, country and type columns when there is a
 *  header row; otherwise picks emails and phone numbers out of each line. */
export function parseContacts(text) {
  const raw = String(text || "").replace(/^\uFEFF/, "");
  const first = raw.split(/\r?\n/).find((l) => l.trim()) || "";
  if (!first) return [];
  const delim = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = csvRows(raw, delim);
  const head = rows[0].map((h) => h.toLowerCase());
  const col = (re, not) => head.findIndex((h) => re.test(h) && !(not && not.test(h)));
  const ci = {
    name: col(/^(full ?)?name$|business|company name|contact name|^lead$/),
    email: col(/e-?mail/),
    phone: col(/phone|mobile|whatsapp|tel|number|contact no/, /link|search/),
    company: col(/^company$|organi[sz]ation/),
    region: col(/state|region|area|province|county|lga/),
    city: col(/^city$|^town$/),
    country: col(/country/),
    kind: col(/^type$|category|kind/),
  };
  if (ci.name < 0) ci.name = col(/name/);
  const out = [];
  if (ci.email >= 0 || ci.phone >= 0) {
    for (const c of rows.slice(1)) {
      const g = (k) => (ci[k] >= 0 ? c[ci[k]] || "" : "");
      // "+2348012345678 / +2347012345678": first number is the contact.
      const phone = (g("phone").match(PHONE_RE) || [""])[0].replace(/[\s-]/g, "");
      const email = (g("email").match(EMAIL_RE) || [""])[0];
      out.push({ name: g("name"), email, phone, company: g("company"), region: g("region"), city: g("city"), country: g("country"), kind: g("kind") });
    }
    return out.filter((r) => r.email || r.phone);
  }
  // Block layout (one business per paragraph): "12. Name  [Type]" then detail lines.
  const blocks = raw.split(/\r?\n\s*\r?\n/).map((b) => b.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).filter((b) => b.length > 1);
  if (blocks.length > 2 && blocks.filter((b) => /^\d+\.\s/.test(b[0])).length >= blocks.length / 2) {
    for (const b of blocks) {
      const m = b[0].match(/^\d+\.\s+(.*?)\s*(?:\[(.*)\])?$/);
      if (!m) continue;
      const loc = b[1] && !/:/.test(b[1]) ? b[1].split(",").map((x) => x.trim()) : [];
      const body = b.join("\n");
      const phone = ((body.match(/Phone\/WhatsApp:\s*([^\n]*)/i) || [])[1] || body).match(PHONE_RE);
      const email = body.match(EMAIL_RE);
      out.push({ name: m[1], kind: m[2] || "", phone: phone ? phone[0].replace(/[\s-]/g, "") : "", email: email ? email[0] : "",
        company: "", region: loc.length > 1 ? loc[0] : "", country: loc.length ? loc[loc.length - 1] : "", city: "" });
    }
    return out.filter((r) => r.email || r.phone);
  }
  // Free text: one person per line.
  for (const l of raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const email = (l.match(EMAIL_RE) || [""])[0];
    const phone = (l.replace(email, "").match(PHONE_RE) || [""])[0].replace(/[\s-]/g, "");
    const name = l.replace(email, "").replace(PHONE_RE, "").replace(/^[\w /]+:\s*/, "").replace(/[,;\t<>"]+/g, " ").trim();
    out.push({ name: /^[\d\s+/-]*$/.test(name) ? "" : name, email, phone, company: "" });
  }
  return out.filter((r) => r.email || r.phone);
}

function MessageLeads({ showToast, onSent }) {
  const [ch, setCh] = useState("email");
  const [info, setInfo] = useState(null);
  const [tpls, setTpls] = useState(null);
  const [f, setF] = useState({ subject: "", message: "Hi {name},\n\n", status: "all", template: "", params: [] });
  const [busy, setBusy] = useState(false);
  useEffect(() => { http.get("/api/admin/marketing/channels").then(setInfo).catch(() => {}); }, []);
  useEffect(() => {
    if (ch !== "whatsapp" || tpls || !info?.whatsapp?.ready) return;
    http.get("/api/admin/marketing/whatsapp-templates").then((r) => setTpls(r.templates || [])).catch((e) => { setTpls([]); showToast(e.message, "error"); });
  }, [ch, info]);
  const c = info?.[ch];
  const tpl = (tpls || []).find((t) => `${t.name}|${t.language}` === f.template);
  const smsText = f.message.replace(/\{name\}/g, "Amina") + " Reply STOP to opt out";
  const preview = tpl ? tpl.body.replace(/\{\{(\d+)\}\}/g, (_, n) => (n === "1" ? "Amina" : f.params[Number(n) - 2] || `{{${n}}}`)) : "";
  const tab = (k, label) => (
    <button key={k} onClick={() => setCh(k)} style={{ padding: "7px 14px", borderRadius: 8, border: `1px solid ${ch === k ? T.primary : T.border}`, background: ch === k ? T.primary : "#fff", color: ch === k ? "#fff" : T.text, fontWeight: 600, cursor: "pointer", fontSize: 13 }}>
      {label} {info && <span style={{ opacity: 0.8, fontWeight: 400 }}>{info[k].ready ? `· ${info[k].leads}` : "· not set up"}</span>}
    </button>);
  async function send() {
    const label = { email: "email", sms: "SMS", whatsapp: "WhatsApp message" }[ch];
    if (!window.confirm(`Send this ${label} to your "${f.status}" leads?`)) return;
    setBusy(true);
    try {
      const r = await http.post("/api/admin/marketing/leads/send", { channel: ch, status: f.status, subject: f.subject, message: f.message,
        template: tpl?.name, language: tpl?.language, vars: tpl?.vars || 0, params: f.params });
      showToast(`Sent ${r.sent}${r.failed ? ` · ${r.failed} failed${r.lastError ? ` (${r.lastError})` : ""}` : ""}${r.remaining ? ` · ${r.remaining} still to send, press Send again` : " · all done"}`, r.failed && !r.sent ? "error" : undefined);
      onSent();
    } catch (e) { showToast(e.message, "error"); }
    setBusy(false);
  }
  return (
    <Panel title="Message leads" style={{ marginTop: 12 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>{tab("email", "Email")}{tab("sms", "SMS")}{tab("whatsapp", "WhatsApp")}</div>
      {c && !c.ready ? (
        <div style={{ background: `${T.warning}14`, border: `1px solid ${T.warning}55`, borderRadius: 10, padding: 12, fontSize: 13, lineHeight: 1.55 }}>
          {ch === "email" && <>Email isn't set up on the hosting. Add SMTP settings (SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM) on the Node.js app page, then Restart.</>}
          {ch === "sms" && <>SMS goes through Termii. Create an account at termii.com, register a sender ID (e.g. "SafeLinks"), then add <b>TERMII_API_KEY</b> (and TERMII_SENDER_ID) on the Node.js app page and Restart.</>}
          {ch === "whatsapp" && <>Missing on the Node.js app page: <b>{c.missing}</b>. WHATSAPP_WABA_ID is your WhatsApp Business Account ID (1700543505080685 for "Safelinks"). Then create a <b>Marketing</b> template in WhatsApp Manager and wait for it to be approved.</>}
        </div>
      ) : (<>
        <div style={{ display: "grid", gridTemplateColumns: ch === "email" ? "2fr 1fr" : "1fr", gap: 10 }}>
          {ch === "email" && <Field label="Subject"><input style={inputStyle} value={f.subject} placeholder="Start your own WiFi business this month" onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>}
          <Field label="Send to"><select style={inputStyle} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["all", "new", "contacted", "demo booked", "lost"].map((s) => <option key={s}>{s}</option>)}</select></Field>
        </div>
        {ch !== "whatsapp" ? (<>
          <Field label={`Message${ch === "sms" ? ` (${smsText.length} characters · ${Math.ceil(smsText.length / 160)} SMS each)` : ""}`}>
            <textarea style={{ ...inputStyle, minHeight: ch === "email" ? 120 : 70 }} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
          <div style={{ fontSize: 12, color: T.sub, marginBottom: 10 }}>
            {"{name}"} becomes each person's first name.{" "}
            {ch === "email" ? "An unsubscribe link is added at the bottom." : "\"Reply STOP to opt out\" is added. Numbers on Do-Not-Disturb only receive SMS through Termii's DND route (TERMII_CHANNEL=dnd)."}
          </div>
        </>) : (<>
          <Field label="Approved template">
            <select style={inputStyle} value={f.template} onChange={(e) => setF({ ...f, template: e.target.value, params: [] })}>
              <option value="">{tpls === null ? "Loading templates…" : tpls.length ? "Choose a template" : "No approved marketing templates yet"}</option>
              {(tpls || []).map((t) => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} ({t.language}) · {t.category.toLowerCase()}</option>)}
            </select></Field>
          {tpl && <>
            {tpl.hasHeaderMedia && <div style={{ fontSize: 12, color: T.danger, marginBottom: 8 }}>This template has an image or video header, which isn't supported here. Use a text-only template.</div>}
            {Array.from({ length: Math.max(0, tpl.vars - 1) }, (_, i) => (
              <Field key={i} label={`{{${i + 2}}}`}><input style={inputStyle} value={f.params[i] || ""} onChange={(e) => { const p = [...f.params]; p[i] = e.target.value; setF({ ...f, params: p }); }} /></Field>))}
            <div style={{ background: "#e7fbe9", borderRadius: 10, padding: 12, fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 10 }}>{preview}</div>
          </>}
          <div style={{ fontSize: 12, color: T.sub, marginBottom: 10, lineHeight: 1.5 }}>
            Meta only lets a business message people who haven't written to it first with an approved template. {"{{1}}"} is filled with each person's first name.
            New WhatsApp accounts can reach 250 people a day; this grows as people read your messages.
          </div>
        </>)}
        <Btn disabled={busy || (ch === "whatsapp" && !tpl)} onClick={send}><Send size={13} /> {busy ? "Sending…" : "Send"}</Btn>
        <span style={{ fontSize: 12, color: T.sub, marginLeft: 10 }}>Up to 200 per press. No one gets the same message twice; unsubscribed leads are skipped.</span>
      </>)}
    </Panel>
  );
}

function LeadsSummary({ data, onPickRegion }) {
  if (!data) return null;
  const t = data.totals || {};
  const pct = (n) => (t.phones ? ` (${Math.round((n / t.phones) * 100)}%)` : "");
  const rows = (a, fmt) => a.map((r) => ({ key: fmt ? fmt(r) : r.k, n: r.n }));
  return (<>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 12, marginBottom: 12 }}>
      <StatCard icon={Megaphone} label="Total leads" value={t.total} sub={`${t.phones} with phone · ${t.emails} with email`} />
      <StatCard icon={CheckCircle2} label="On WhatsApp" value={t.wa_yes} sub={`confirmed${pct(t.wa_yes)}`} tone={T.success} />
      <StatCard icon={Smartphone} label="Not on WhatsApp" value={t.wa_no} sub="skipped by WhatsApp sends" tone={T.danger} />
      <StatCard icon={Eye} label="WhatsApp not checked" value={t.wa_unknown} sub="confirmed when a message is delivered" tone={T.warning} />
      <StatCard icon={Globe} label="Location known" value={t.located} sub={`of ${t.total} · ${t.unsubscribed} unsubscribed`} tone={T.primary} />
    </div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 12, marginBottom: 12 }}>
      <Panel title="By state / area">
        <Bars rows={rows(data.byRegion, (r) => r.k)} max={12} />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
          {data.byRegion.slice(0, 30).map((r) => <button key={r.k} onClick={() => onPickRegion(r.k === "Not known" ? "-" : r.k)} style={{ fontSize: 11.5, border: `1px solid ${T.border}`, background: "#fff", borderRadius: 12, padding: "2px 8px", cursor: "pointer" }}>{r.k} · {r.n}</button>)}
        </div>
      </Panel>
      <Panel title="By country"><Bars rows={rows(data.byCountry, (r) => (r.k === "none" ? "Not known" : `${flag(r.k)} ${cname(r.k)}`))} /></Panel>
      <Panel title="By list"><Bars rows={rows(data.bySource)} /><div style={{ marginTop: 10 }}><Bars rows={rows(data.byStatus)} /></div></Panel>
    </div>
  </>);
}

export default function MarketingTab({ showToast = () => {} }) {
  const [days, setDays] = useState(30);
  const [view, setView] = useState("overview");
  const [ov, reloadOv] = useLoad(`/api/admin/marketing/overview?days=${days}`);
  const [opensSlug, setOpensSlug] = useState("");
  const [opens, reloadOpens] = useLoad(`/api/admin/marketing/opens${opensSlug ? `?slug=${encodeURIComponent(opensSlug)}` : ""}`);
  const [leads, reloadLeadsList] = useLoad("/api/admin/marketing/leads");
  const [lsum, reloadSummary] = useLoad("/api/admin/marketing/leads/summary");
  const reloadLeads = () => { reloadLeadsList(); reloadSummary(); };
  const [lf, setLf] = useState({ q: "", region: "", wa: "" });
  const [lim, setLim] = useState(500); // rows shown; "Show more" adds 500
  const [settings] = useLoad("/api/admin/marketing/settings");
  const [nl, setNl] = useState({ label: "", channel: "whatsapp", campaign: "" });
  const [qr, setQr] = useState(null);
  const [imp, setImp] = useState({ text: "", source: "", consent: false, busy: false });
  const parsed = parseContacts(imp.text);
  const [px, setPx] = useState(null);
  const reloadAll = () => { reloadOv(); reloadOpens(); reloadLeads(); };

  useEffect(() => { const t = setInterval(reloadAll, 20000); return () => clearInterval(t); }, [days, opensSlug]);
  useEffect(() => { if (settings.data && px === null) setPx(settings.data); }, [settings.data]);

  const d = ov.data, tot = d?.totals || {};
  async function createLink() {
    try { const r = await http.post("/api/admin/marketing/links", nl); setNl({ ...nl, label: "", campaign: "" }); reloadOv(); setQr(r.slug); showToast("Tracking link created"); }
    catch (e) { showToast(e.message, "error"); }
  }
  const copy = (txt) => { navigator.clipboard?.writeText(txt); showToast("Copied"); };
  const tabBtn = (k, label) => <Btn key={k} size="sm" variant={view === k ? "solid" : "outline"} onClick={() => setView(k)}>{label}</Btn>;

  return (
    <div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
        {tabBtn("overview", "Overview")}{tabBtn("links", "Links & QR")}{tabBtn("opens", "Recent opens")}{tabBtn("audience", "Audience")}{tabBtn("leads", `Leads${leads.data?.leads?.length ? ` (${leads.data.leads.length})` : ""}`)}{tabBtn("settings", "Ads tracking")}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ ...inputStyle, width: "auto", marginLeft: "auto" }}>
          {[1, 7, 30, 90, 365].map((n) => <option key={n} value={n}>Last {n === 1 ? "24 hours" : `${n} days`}</option>)}
        </select>
      </div>

      {ov.loading && !d ? <Loading /> : ov.error ? <EmptyRow text={ov.error} /> : (<>
        {(view === "overview") && (<>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 12, marginBottom: 14 }}>
            <StatCard icon={Eye} label="Opens" value={tot.opens} sub={`${tot.devices} different devices · ${tot.repeatOpens} repeat opens (same device)`} />
            <StatCard icon={Smartphone} label="Different devices" value={tot.devices} tone={T.primary} />
            <StatCard icon={Repeat} label="Repeat opens (same device)" value={tot.repeatOpens} tone={T.warning} />
            <StatCard icon={Megaphone} label="Leads (demo form)" value={tot.leads} />
            <StatCard icon={UserPlus} label="Signups" value={tot.signups} sub={tot.devices ? `${Math.round((tot.signups / tot.devices) * 1000) / 10}% of devices` : null} tone={T.success} />
            <StatCard icon={CheckCircle2} label="Paying resellers" value={tot.paid} tone={T.success} />
          </div>
          <Panel title="Same device or shared?">
            <div style={{ fontSize: 12.5, color: T.sub, marginBottom: 8 }}>For each link: how many times it was opened, by how many different devices. One device opening many times is someone coming back; many devices means the link or QR is being passed around.</div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ textAlign: "left", color: T.sub }}>{["Link", "Opens", "Different devices", "Repeat opens (same device)", "Verdict", "Leads", "Signups", "Paid"].map((h) => <th key={h} style={{ padding: "6px 8px" }}>{h}</th>)}</tr></thead>
                <tbody>
                  {d.links.length === 0 && <tr><td colSpan={8}><EmptyRow text="Create a link in 'Links & QR' and share it" /></td></tr>}
                  {d.links.map((l) => (
                    <tr key={l.slug || "none"} data-testid={`row-${l.slug || "none"}`} style={{ borderTop: `1px solid ${T.border}` }}>
                      <td style={{ padding: "8px" }}><b>{l.label}</b>{l.channel && <div style={{ fontSize: 11.5, color: T.sub }}>{l.channel}</div>}</td>
                      <td style={{ padding: 8 }}>{l.opens}</td><td style={{ padding: 8 }}>{l.devices}</td><td style={{ padding: 8 }}>{l.repeatOpens}</td>
                      <td style={{ padding: 8 }}><Badge tone={l.devices > 1 ? (T.success) : l.opens ? (T.warning) : T.sub}>{l.verdict}</Badge></td>
                      <td style={{ padding: 8 }}>{l.leads}</td><td style={{ padding: 8 }}>{l.signups}</td><td style={{ padding: 8 }}>{l.paid}</td>
                    </tr>))}
                </tbody>
              </table>
            </div>
            <div style={{ fontSize: 11.5, color: T.sub, marginTop: 10, lineHeight: 1.5 }}>
              How devices are told apart: the page stores a random ID in that browser (no personal data) and sends it with every open; if storage is blocked we fall back to a rough signature (phone model, screen size, timezone, language).
              A private window, cleared browser data, or switching browsers (e.g. opening in WhatsApp's built-in browser, then in Chrome) looks like a new device, so "Shared" is a strong hint, not proof.
            </div>
          </Panel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 12, marginTop: 12 }}>
            <Panel title="Top countries"><Bars rows={d.countries} fmt={(k) => `${flag(k)} ${cname(k)}`} /></Panel>
            <Panel title="Where it was opened from"><Bars rows={d.sources} /></Panel>
          </div>
        </>)}

        {view === "links" && (<>
          <Panel title="New tracking link">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10, alignItems: "end" }}>
              <Field label="Name (where you'll share it)"><input style={inputStyle} placeholder="e.g. Lagos flyers" value={nl.label} onChange={(e) => setNl({ ...nl, label: e.target.value })} /></Field>
              <Field label="Channel"><select style={inputStyle} value={nl.channel} onChange={(e) => setNl({ ...nl, channel: e.target.value })}>
                {["whatsapp", "facebook", "instagram", "tiktok", "x", "linkedin", "telegram", "flyer/QR", "email", "sms", "google ads", "influencer", "event", "other"].map((c) => <option key={c}>{c}</option>)}</select></Field>
              <Field label="Campaign (optional)"><input style={inputStyle} placeholder="e.g. December promo" value={nl.campaign} onChange={(e) => setNl({ ...nl, campaign: e.target.value })} /></Field>
              <Btn onClick={createLink}>Create link</Btn>
            </div>
            <div style={{ fontSize: 12, color: T.sub, marginTop: 8 }}>Tip: make one link per place you advertise (each WhatsApp group, flyer batch, influencer, ad) so you can see which one brings resellers.</div>
          </Panel>
          {qr && (
            <Panel title="QR code" style={{ marginTop: 12 }}>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
                <img alt="QR code" width={180} height={180} src={`https://api.qrserver.com/v1/create-qr-code/?size=360x360&margin=10&data=${encodeURIComponent(linkUrl(qr))}`} />
                <div><div style={{ fontWeight: 700 }}>{linkUrl(qr)}</div>
                  <div style={{ fontSize: 12.5, color: T.sub, margin: "6px 0 10px" }}>Print it on flyers, posters, stickers or business cards. Every scan is counted here.</div>
                  <a href={`https://api.qrserver.com/v1/create-qr-code/?size=1000x1000&margin=20&format=png&data=${encodeURIComponent(linkUrl(qr))}`} target="_blank" rel="noreferrer"><Btn size="sm" variant="outline"><Download size={13} /> Print-size PNG</Btn></a></div>
              </div>
            </Panel>)}
          <Panel title="Your links" style={{ marginTop: 12 }}>
            {d.links.filter((l) => l.slug).length === 0 && <EmptyRow text="No links yet" />}
            {d.links.filter((l) => l.slug).map((l) => (
              <div key={l.slug} style={{ borderTop: `1px solid ${T.border}`, padding: "10px 0" }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <b>{l.label}</b><Badge>{l.channel}</Badge><span style={{ fontSize: 12.5, color: T.sub }}>{l.opens} opens · {l.devices} devices · {l.signups} signups</span>
                  <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                    <Btn size="sm" variant="outline" onClick={() => copy(linkUrl(l.slug))}><Copy size={12} /> Copy</Btn>
                    <Btn size="sm" variant="outline" onClick={() => setQr(l.slug)}><QrCode size={12} /> QR</Btn>
                    <Btn size="sm" variant="outline" onClick={() => { setOpensSlug(l.slug); setView("opens"); }}>Opens</Btn>
                    <Btn size="sm" variant="ghost" tone={T.danger} onClick={async () => { await http.del(`/api/admin/marketing/links/${l.slug}`); reloadOv(); }}>Archive</Btn>
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: T.sub, margin: "4px 0 6px", wordBreak: "break-all" }}>{linkUrl(l.slug)}</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {[["whatsapp", "WhatsApp"], ["facebook", "Facebook"], ["x", "X"], ["linkedin", "LinkedIn"], ["telegram", "Telegram"], ["email", "Email"], ["sms", "SMS"]].map(([k, n]) => (
                    <a key={k} href={share(k, linkUrl(l.slug))} target="_blank" rel="noreferrer" style={{ fontSize: 12, padding: "4px 10px", border: `1px solid ${T.border}`, borderRadius: 999, color: T.ink, textDecoration: "none" }}>{n}</a>))}
                </div>
              </div>))}
          </Panel>
        </>)}

        {view === "opens" && (
          <Panel title="Recent opens" action={<div style={{ display: "flex", gap: 6 }}>
            <select value={opensSlug} onChange={(e) => setOpensSlug(e.target.value)} style={{ ...inputStyle, width: "auto" }}>
              <option value="">All links</option>{d.links.map((l) => <option key={l.slug || "none"} value={l.slug || "(no label)"}>{l.label}</option>)}</select>
            <Btn size="sm" variant="outline" onClick={() => download("opens")}><Download size={12} /> CSV</Btn></div>}>
            {opens.loading ? <Loading /> : (opens.data?.opens || []).length === 0 ? <EmptyRow text="No opens yet" /> : (
              <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ textAlign: "left", color: T.sub }}>{["When", "Link", "Device", "Same or new?", "Location", "Device type", "Operating system", "Phone / browser", "Language", "Came from"].map((h) => <th key={h} style={{ padding: "6px 8px" }}>{h}</th>)}</tr></thead>
                <tbody>{opens.data.opens.map((o, i) => (
                  <tr key={i} style={{ borderTop: `1px solid ${T.border}` }}>
                    <td style={{ padding: 8, whiteSpace: "nowrap" }}>{timeAgo(o.at)}</td>
                    <td style={{ padding: 8 }}>{o.label}</td>
                    <td style={{ padding: 8 }}><span style={{ display: "inline-block", minWidth: 26, textAlign: "center", borderRadius: 999, background: T.bg, fontWeight: 700, padding: "2px 6px" }}>#{o.deviceNo}</span></td>
                    <td style={{ padding: 8 }}><Badge tone={o.newDevice ? (T.success) : (T.warning)}>{o.tag}</Badge></td>
                    <td style={{ padding: 8 }}>{flag(o.country)} {[o.city, o.region, cname(o.country)].filter(Boolean).join(", ") || "Unknown"}
                      <div style={{ fontSize: 11, color: T.sub }}>{o.timezone}{o.lat != null && <> · <a href={`https://www.google.com/maps?q=${o.lat},${o.lon}`} target="_blank" rel="noreferrer" style={{ color: T.primary }}>map (approx.)</a></>}</div></td>
                    <td style={{ padding: 8, textTransform: "capitalize" }}>{o.type || "-"}</td>
                    <td style={{ padding: 8, whiteSpace: "nowrap" }}>{[o.os, o.osVersion].filter(Boolean).join(" ") || "-"}</td>
                    <td style={{ padding: 8 }}>{o.model || "Model hidden"}<div style={{ fontSize: 11, color: T.sub }}>{[o.browser, o.screen].filter(Boolean).join(" · ")}</div></td>
                    <td style={{ padding: 8 }}>{o.lang}</td><td style={{ padding: 8 }}>{o.source || "Direct / QR"}</td>
                  </tr>))}</tbody></table></div>)}
          </Panel>)}

        {view === "audience" && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 12 }}>
            <Panel title="Countries"><Bars rows={d.countries} max={15} fmt={(k) => `${flag(k)} ${cname(k)}`} /></Panel>
            <Panel title="Cities"><Bars rows={d.cities} max={15} /></Panel>
            <Panel title="Phones & devices"><Bars rows={d.devices} /></Panel>
            <Panel title="Device type"><Bars rows={d.deviceTypes} fmt={(k) => k.charAt(0).toUpperCase() + k.slice(1)} /></Panel>
            <Panel title="Operating system"><Bars rows={d.os} /></Panel>
            <Panel title="Operating system version"><Bars rows={d.osVersions} max={10} /></Panel>
            <Panel title="Browser / app"><Bars rows={d.browsers} /></Panel>
            <Panel title="Languages (write ads in these)"><Bars rows={d.languages} /></Panel>
            <Panel title="Best hours to post (WAT)">
              <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 90 }}>
                {d.byHour.map((h) => { const m = Math.max(1, ...d.byHour.map((x) => x.n)); return <div key={h.hour} title={`${h.hour}:00 · ${h.n}`} style={{ flex: 1, background: T.primary, opacity: h.n ? 1 : 0.15, height: `${Math.max(4, (h.n / m) * 100)}%`, borderRadius: 2 }} />; })}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: T.sub }}><span>0h</span><span>6h</span><span>12h</span><span>18h</span><span>23h</span></div>
            </Panel>
            <Panel title="Opens per day"><Bars rows={[...d.byDay].reverse()} max={14} /></Panel>
          </div>)}

        {view === "leads" && (<>
          <LeadsSummary data={lsum.data} onPickRegion={(r) => setLf({ ...lf, region: r })} />
          <Panel title="Upload leads" style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 13, color: T.sub, marginBottom: 10, lineHeight: 1.5 }}>
              Choose a CSV file (in Excel or Google Sheets: File → Save as / Download → CSV), or paste emails and phone numbers, one person per line.
              Columns named name, email, phone and company are picked up automatically. Each phone number and email is kept once: people already in your leads are not added again, but missing details (name, state, type) are filled in from the file.
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 10 }}>
              <Field label="File (.csv or .txt)"><input type="file" accept=".csv,.txt,text/csv,text/plain" style={inputStyle}
                onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; f.text().then((t) => setImp((x) => ({ ...x, text: t, source: x.source || f.name.replace(/\.[^.]+$/, "") }))); }} /></Field>
              <Field label="Name this list"><input style={inputStyle} value={imp.source} placeholder="e.g. Kano hostel owners" onChange={(e) => setImp({ ...imp, source: e.target.value })} /></Field>
            </div>
            <Field label="Or paste here"><textarea style={{ ...inputStyle, minHeight: 90, fontFamily: "monospace", fontSize: 12 }} value={imp.text}
              placeholder={"Amina Bello, amina@example.com, 08031234567\nmusa@example.com\n08029876543"} onChange={(e) => setImp({ ...imp, text: e.target.value })} /></Field>
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, margin: "8px 0 10px" }}>
              <input type="checkbox" checked={imp.consent} onChange={(e) => setImp({ ...imp, consent: e.target.checked })} style={{ marginTop: 3 }} />
              <span>These people agreed to hear from SafeLinks (for example they gave you their contact at an event, or are existing customers). Nigerian data-protection law requires this.</span>
            </label>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <Btn disabled={!parsed.length || !imp.consent || imp.busy} onClick={async () => {
                setImp({ ...imp, busy: true });
                try {
                  const r = await http.post("/api/admin/marketing/leads/import", { rows: parsed, source: imp.source, consent: imp.consent });
                  showToast(`Added ${r.added} · ${r.duplicates} already in your leads${r.updated ? ` (${r.updated} of them filled in with new details)` : ""}${r.invalid ? ` · ${r.invalid} without a valid email or phone` : ""}`);
                  setImp({ text: "", source: "", consent: false, busy: false }); reloadLeads();
                } catch (e) { showToast(e.message, "error"); setImp((x) => ({ ...x, busy: false })); }
              }}><UserPlus size={13} /> Upload {parsed.length ? `${parsed.length} contacts` : ""}</Btn>
              {parsed.length > 0 && <span style={{ fontSize: 12, color: T.sub }}>
                {parsed.filter((r) => r.email).length} with email · {parsed.filter((r) => r.phone).length} with phone
                {parsed[0] && <> · first: {[parsed[0].name, parsed[0].email, parsed[0].phone].filter(Boolean).join(", ")}</>}</span>}
            </div>
          </Panel>
          <Panel title="Leads (demo form and uploaded lists)" action={<Btn size="sm" variant="outline" onClick={() => download("leads")}><Download size={12} /> CSV</Btn>}>
            {(() => {
              const all = leads.data?.leads || [];
              const place = (l) => l.region || l.city || "";
              const regions = [...new Set(all.map(place).filter(Boolean))].sort();
              const q = lf.q.trim().toLowerCase();
              const rows = all.filter((l) => (!lf.region || (lf.region === "-" ? !place(l) : place(l) === lf.region))
                && (!lf.wa || (lf.wa === "unknown" ? !l.whatsapp : l.whatsapp === lf.wa))
                && (!q || [l.name, l.phone, l.email, l.company, l.kind, l.source].some((x) => String(x || "").toLowerCase().includes(q))));
              const setWa = async (l, v) => { try { await http.put(`/api/admin/marketing/leads/${l.id}/whatsapp`, { whatsapp: v }); reloadLeads(); } catch (e) { showToast(e.message, "error"); } };
              return (<>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                  <input style={{ ...inputStyle, maxWidth: 240 }} placeholder="Search name, phone, email, list" value={lf.q} onChange={(e) => setLf({ ...lf, q: e.target.value })} />
                  <select style={{ ...inputStyle, width: "auto" }} value={lf.region} onChange={(e) => setLf({ ...lf, region: e.target.value })}>
                    <option value="">All places</option><option value="-">Place not known</option>
                    {regions.map((r) => <option key={r}>{r}</option>)}</select>
                  <select style={{ ...inputStyle, width: "auto" }} value={lf.wa} onChange={(e) => setLf({ ...lf, wa: e.target.value })}>
                    <option value="">WhatsApp: any</option><option value="yes">On WhatsApp</option><option value="no">Not on WhatsApp</option><option value="unknown">Not checked yet</option></select>
                  <span style={{ fontSize: 12.5, color: T.sub, alignSelf: "center" }}>Showing {rows.length} of {all.length}</span>
                </div>
                {rows.length === 0 ? <EmptyRow text={all.length ? "No leads match these filters" : "No leads yet"} /> : (
                <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead><tr style={{ textAlign: "left", color: T.sub }}>{["#", "Added", "Name", "Contact", "Where", "WhatsApp", "List / link", "Status", ""].map((h) => <th key={h} style={{ padding: "6px 8px" }}>{h}</th>)}</tr></thead>
                  <tbody>{rows.slice(0, lim).map((l, i) => (
                    <tr key={l.id} style={{ borderTop: `1px solid ${T.border}` }}>
                      <td style={{ padding: 8, color: T.sub, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{i + 1}</td>
                      <td style={{ padding: 8, whiteSpace: "nowrap" }}>{timeAgo(Number(l.created_at))}</td>
                      <td style={{ padding: 8 }}><b>{l.name || <span style={{ color: T.sub, fontWeight: 400 }}>(no name)</span>}</b><div style={{ fontSize: 11.5, color: T.sub }}>{[l.kind, l.company].filter(Boolean).join(" · ")}</div>{l.message && <div style={{ fontSize: 11.5, color: T.sub, maxWidth: 220 }}>"{l.message}"</div>}</td>
                      <td style={{ padding: 8 }}>{l.phone}<div style={{ fontSize: 11.5, color: T.sub }}>{l.email}</div></td>
                      <td style={{ padding: 8 }}>{place(l) || l.country ? <>{l.country && flag(l.country)} {[place(l), l.country && cname(l.country)].filter(Boolean).join(", ")}</> : <span style={{ color: T.sub }}>-</span>}</td>
                      <td style={{ padding: 8, whiteSpace: "nowrap" }}>
                        {!l.phone ? <span style={{ color: T.sub }}>-</span> : l.whatsapp === "yes" ? <Badge tone={T.success}>On WhatsApp</Badge> : l.whatsapp === "no" ? <Badge tone={T.danger}>Not on WhatsApp</Badge> : <span style={{ fontSize: 12, color: T.sub }}>Not checked</span>}
                        {l.phone && <div style={{ fontSize: 11.5, marginTop: 3 }}>
                          <a href={`https://wa.me/${String(l.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer">Check</a>
                          {l.whatsapp !== "yes" && <> · <a href="#" onClick={(e) => { e.preventDefault(); setWa(l, "yes"); }}>Yes</a></>}
                          {l.whatsapp !== "no" && <> · <a href="#" onClick={(e) => { e.preventDefault(); setWa(l, "no"); }}>No</a></>}
                        </div>}
                      </td>
                      <td style={{ padding: 8 }}>{l.label || l.source || l.slug || "(demo form)"}</td>
                      <td style={{ padding: 8 }}><select value={l.status} style={{ ...inputStyle, width: "auto", padding: "4px 6px" }} onChange={async (e) => { await http.put(`/api/admin/marketing/leads/${l.id}`, { status: e.target.value }); reloadLeads(); }}>
                        {["new", "contacted", "replied", "demo booked", "converted", "lost", "unsubscribed"].map((st) => <option key={st}>{st}</option>)}</select></td>
                      <td style={{ padding: 8, whiteSpace: "nowrap" }}>
                        {l.phone && <a href={`https://wa.me/${String(l.phone).replace(/\D/g, "")}?text=${encodeURIComponent(`Hi${l.name ? " " + l.name : ""}, this is SafeLinks. We help you sell WiFi by the hour, day or month with automatic payments. Can I show you a 2-minute demo?`)}`} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>Message</a>}
                        {l.phone && <a href={`tel:${l.phone}`} style={{ marginRight: 8 }}>Call</a>}
                        {l.email && <a href={`mailto:${l.email}?subject=SafeLinks`}>Email</a>}
                      </td>
                    </tr>))}</tbody></table>
                  {rows.length > lim && <div style={{ fontSize: 12, color: T.sub, marginTop: 8, display: "flex", gap: 10, alignItems: "center" }}>Showing 1 to {lim} of {rows.length}.
                    <Btn size="sm" variant="ghost" onClick={() => setLim(lim + 500)}>Show more</Btn>
                    <Btn size="sm" variant="ghost" onClick={() => setLim(rows.length)}>Show all</Btn></div>}
                </div>)}
              </>);
            })()}
          </Panel>
          <MessageLeads showToast={showToast} onSent={reloadLeads} />
        </>)}

        {view === "settings" && px && (
          <Panel title="Ads tracking (retarget visitors)">
            <div style={{ fontSize: 13, color: T.sub, marginBottom: 10 }}>Add your Meta (Facebook/Instagram) Pixel and Google Analytics IDs. The pitch page then reports visits, demo requests and trial starts so you can retarget people who opened your link and build lookalike audiences in any country.</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10, alignItems: "end" }}>
              <Field label="Meta Pixel ID"><input style={inputStyle} value={px.metaPixelId} onChange={(e) => setPx({ ...px, metaPixelId: e.target.value })} placeholder="123456789012345" /></Field>
              <Field label="Google Analytics ID"><input style={inputStyle} value={px.gaId} onChange={(e) => setPx({ ...px, gaId: e.target.value })} placeholder="G-XXXXXXX" /></Field>
              <Btn onClick={async () => { try { await http.put("/api/admin/marketing/settings", px); showToast("Saved"); } catch (e) { showToast(e.message, "error"); } }}>Save</Btn>
            </div>
            <div style={{ fontSize: 12, color: T.sub, marginTop: 12 }}><Globe size={12} /> Pitch page: <a href={`${PUBLIC}/go`} target="_blank" rel="noreferrer">{PUBLIC}/go</a> · auto-translates (English, French, Portuguese, Swahili) and shows prices in the visitor's currency.</div>
          </Panel>)}
      </>)}
    </div>
  );
}

// SMS / WhatsApp to resellers and customers.
// Provider: Termii (Nigeria; SMS + WhatsApp) when TERMII_API_KEY is set.
//   TERMII_API_KEY, TERMII_SENDER_ID (default "SafeLinks"),
//   TERMII_CHANNEL: "generic" | "dnd" | "whatsapp" (default "generic")
// Every message is recorded in `messages` (the reseller's outbox) whether or
// not a provider is configured, so nothing is lost and the dashboard can
// show what was sent.
import { db, id } from "./db.js";

const TERMII_URL = process.env.TERMII_API_URL || "https://api.ng.termii.com/api/sms/send";

// Nigerian numbers to E.164 without "+": 08031234567 -> 2348031234567.
export function normalizePhone(raw) {
  let p = String(raw || "").replace(/[^\d+]/g, "");
  if (p.startsWith("+")) p = p.slice(1);
  if (/^0\d{10}$/.test(p)) p = "234" + p.slice(1);
  if (/^[789]\d{9}$/.test(p)) p = "234" + p;
  return /^\d{10,15}$/.test(p) ? p : null;
}

export function providerConfigured() {
  return Boolean(process.env.TERMII_API_KEY);
}

async function sendViaTermii(to, body, channel) {
  const r = await fetch(TERMII_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: process.env.TERMII_API_KEY,
      to, from: process.env.TERMII_SENDER_ID || "SafeLinks",
      sms: body, type: "plain", channel,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.code && j.code !== "ok")) throw new Error(j.message || `HTTP ${r.status}`);
  return j.message_id || "sent";
}

/** Send one message. Never throws: failures are recorded and returned. */
export async function sendMessage({ resellerId = null, to, body, kind = "info" }) {
  const phone = normalizePhone(to);
  const channel = process.env.TERMII_CHANNEL || "generic";
  const row = { id: id("msg"), status: "queued", error: null };
  if (!phone) { row.status = "failed"; row.error = "invalid phone"; }
  else if (!providerConfigured()) { row.status = "logged"; row.error = "no SMS provider configured"; }
  else {
    try { await sendViaTermii(phone, body, channel); row.status = "sent"; }
    catch (e) { row.status = "failed"; row.error = String(e.message || e).slice(0, 200); }
  }
  await db.prepare("INSERT INTO messages (id,reseller_id,to_phone,channel,kind,body,status,error,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(row.id, resellerId, phone || String(to || ""), channel, kind, body, row.status, row.error, Date.now());
  if (row.status !== "sent") console.log(`[notify] ${row.status} ${kind} -> ${phone || to}: ${body}`);
  return row;
}

export function naira(n) {
  return "₦" + Number(n || 0).toLocaleString("en-NG", { maximumFractionDigits: 2 });
}

// ---- WhatsApp verification codes ---------------------------------------
// 1) Meta WhatsApp Cloud API with an approved "authentication" template:
//    WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_OTP_TEMPLATE
//    (default "safelinks_code"), WHATSAPP_OTP_LANG (default "en").
// 2) Termii on its WhatsApp channel (TERMII_API_KEY), else Termii SMS.
export function whatsappConfigured() {
  return Boolean((process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) || process.env.TERMII_API_KEY);
}

export async function sendOtp(to, code, resellerId = null) {
  const phone = normalizePhone(to);
  if (!phone) return { sent: false, error: "invalid phone" };
  const text = `Your SafeLinks verification code is ${code}. It expires in 10 minutes. Don't share it.`;
  let via = null, error = null;
  if (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
    try {
      const components = [{ type: "body", parameters: [{ type: "text", text: code }] }];
      if (process.env.WHATSAPP_OTP_BUTTON !== "0") components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] });
      const r = await fetch(`${(process.env.WHATSAPP_API_URL || "https://graph.facebook.com/v21.0").replace(/\/$/, "")}/${encodeURIComponent(process.env.WHATSAPP_PHONE_NUMBER_ID)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to: phone, type: "template",
          template: { name: process.env.WHATSAPP_OTP_TEMPLATE || "safelinks_code", language: { code: process.env.WHATSAPP_OTP_LANG || "en" }, components } }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
      via = "whatsapp";
    } catch (e) { error = String(e.message || e).slice(0, 200); }
  }
  if (!via && process.env.TERMII_API_KEY) {
    try { await sendViaTermii(phone, text, "whatsapp"); via = "whatsapp"; }
    catch (e) {
      error = String(e.message || e).slice(0, 200);
      try { await sendViaTermii(phone, text, process.env.TERMII_CHANNEL || "generic"); via = "sms"; } catch (e2) { error = String(e2.message || e2).slice(0, 200); }
    }
  }
  await db.prepare("INSERT INTO messages (id,reseller_id,to_phone,channel,kind,body,status,error,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id("msg"), resellerId, phone, via || "whatsapp", "verify", "Your SafeLinks verification code is ******", via ? "sent" : "failed", via ? null : (error || "no WhatsApp provider configured"), Date.now());
  if (!via) console.log(`[verify] could not send code to ${phone}: ${error || "no WhatsApp provider configured"}${process.env.NODE_ENV !== "production" ? " (code " + code + ")" : ""}`);
  return { sent: Boolean(via), via, error };
}

// --- Marketing to leads ---------------------------------------------------
const graphUrl = () => (process.env.WHATSAPP_API_URL || "https://graph.facebook.com/v21.0").replace(/\/$/, "");

/** WhatsApp marketing needs Meta's API plus the business account ID, to list templates. */
export function whatsappMarketingConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_WABA_ID);
}

/** Approved templates that can start a conversation, with their text. */
export async function listWhatsAppTemplates() {
  const r = await fetch(`${graphUrl()}/${encodeURIComponent(process.env.WHATSAPP_WABA_ID)}/message_templates?limit=100&fields=name,language,status,category,components`, {
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return (j.data || []).filter((t) => t.status === "APPROVED" && t.category !== "AUTHENTICATION").map((t) => {
    const body = (t.components || []).find((c) => c.type === "BODY")?.text || "";
    const vars = [...new Set((body.match(/\{\{(\d+)\}\}/g) || []).map((m) => Number(m.replace(/\D/g, ""))))].sort((a, b) => a - b);
    return { name: t.name, language: t.language, category: t.category, body, vars: vars.length,
      hasHeaderMedia: (t.components || []).some((c) => c.type === "HEADER" && c.format && c.format !== "TEXT") };
  });
}

/** Send one approved template. params fill {{1}}, {{2}}… in the body. */
export async function sendWhatsAppTemplate({ to, template, language, params = [], kind = "marketing" }) {
  const phone = normalizePhone(to);
  let status = "failed", error = null, wamid = null;
  if (!phone) error = "invalid phone";
  else {
    try {
      const components = params.length ? [{ type: "body", parameters: params.map((p) => ({ type: "text", text: String(p || "-").slice(0, 900) })) }] : [];
      const r = await fetch(`${graphUrl()}/${encodeURIComponent(process.env.WHATSAPP_PHONE_NUMBER_ID)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to: phone, type: "template", template: { name: template, language: { code: language || "en" }, components } }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
      status = "sent"; wamid = j.messages?.[0]?.id || null;
    } catch (e) { error = String(e.message || e).slice(0, 200); }
  }
  await db.prepare("INSERT INTO messages (id,reseller_id,to_phone,channel,kind,body,status,error,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id("msg"), null, phone || String(to || ""), "whatsapp", kind, `[template ${template}] ${params.join(" | ")}`.slice(0, 500), status, error, Date.now());
  return { sent: status === "sent", error, wamid };
}

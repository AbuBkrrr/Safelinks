// Public landing page: convinces people with an internet connection to start
// a WiFi business on SafeLinks. Everything stated here is something the
// product actually does; prices come live from Super Admin's plans.
import React, { useEffect, useMemo, useState } from "react";
import {
  Wifi, Radio, Banknote, Zap, ShieldCheck, Smartphone, Printer, Users, Tag, Gift,
  MessageCircle, Activity, Clock, CheckCircle2, ChevronDown, ArrowRight, Router as RouterIcon,
  Building2, Coffee, GraduationCap, Home, Store, Tv, LogIn, Shield, Languages,
} from "lucide-react";
import { T } from "./ui.jsx";
import SpeedTest from "./SpeedTest.jsx";

const P = T.primary, S = T.secondary;
const naira = (n) => "₦" + Math.round(Number(n) || 0).toLocaleString("en-NG");

const CSS = `
.sl-lp { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; color: ${T.ink}; background: #fff; }
.sl-lp a { color: inherit; text-decoration: none; }
.sl-wrap { max-width: 1120px; margin: 0 auto; padding: 0 20px; }
.sl-nav { position: sticky; top: 0; z-index: 20; background: rgba(255,255,255,.92); backdrop-filter: blur(8px); border-bottom: 1px solid ${T.border}; }
.sl-nav-in { display: flex; align-items: center; justify-content: space-between; height: 64px; gap: 12px; }
.sl-links { display: flex; gap: 22px; font-size: 14px; color: ${T.sub}; font-weight: 600; }
.sl-links a:hover { color: ${T.ink}; }
.sl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 0; cursor: pointer; font-weight: 700; border-radius: 12px; font-size: 15px; padding: 13px 22px; transition: transform .15s, box-shadow .15s; font-family: inherit; }
.sl-btn:hover { transform: translateY(-1px); }
.sl-btn-main { background: linear-gradient(135deg, ${P}, ${S}); color: #fff; box-shadow: 0 8px 24px rgba(102,126,234,.35); }
.sl-btn-ghost { background: #fff; color: ${T.ink}; border: 1px solid ${T.border}; }
.sl-btn-sm { padding: 9px 16px; font-size: 14px; border-radius: 10px; }
.sl-hero { background: radial-gradient(1200px 500px at 80% -10%, rgba(118,75,162,.18), transparent), radial-gradient(900px 500px at 0% 0%, rgba(102,126,234,.16), transparent); padding: 64px 0 72px; }
.sl-hero-grid { display: grid; grid-template-columns: 1.15fr .85fr; gap: 48px; align-items: center; }
.sl-eyebrow { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 700; color: ${S}; background: rgba(118,75,162,.1); padding: 6px 12px; border-radius: 99px; }
.sl-h1 { font-size: 52px; line-height: 1.07; letter-spacing: -1.5px; margin: 18px 0 18px; font-weight: 800; }
.sl-grad { background: linear-gradient(135deg, ${P}, ${S}); -webkit-background-clip: text; background-clip: text; color: transparent; }
.sl-lead { font-size: 19px; line-height: 1.6; color: ${T.sub}; max-width: 560px; }
.sl-cta-row { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 28px; }
.sl-ticks { display: flex; gap: 18px; flex-wrap: wrap; margin-top: 22px; font-size: 14px; color: ${T.sub}; }
.sl-ticks span { display: inline-flex; align-items: center; gap: 6px; }
.sl-sec { padding: 80px 0; }
.sl-sec-alt { background: #f7f8fc; }
.sl-h2 { font-size: 36px; letter-spacing: -.8px; line-height: 1.15; margin: 0 0 12px; font-weight: 800; text-align: center; }
.sl-sub { font-size: 17px; color: ${T.sub}; text-align: center; max-width: 640px; margin: 0 auto 44px; line-height: 1.6; }
.sl-grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
.sl-grid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
.sl-card { background: #fff; border: 1px solid ${T.border}; border-radius: 18px; padding: 24px; }
.sl-icon { width: 44px; height: 44px; border-radius: 12px; display: flex; align-items: center; justify-content: center; background: linear-gradient(135deg, rgba(102,126,234,.14), rgba(118,75,162,.14)); color: ${S}; margin-bottom: 14px; }
.sl-card h3 { margin: 0 0 8px; font-size: 18px; }
.sl-card p { margin: 0; color: ${T.sub}; line-height: 1.6; font-size: 15px; }
.sl-step-n { width: 34px; height: 34px; border-radius: 50%; background: linear-gradient(135deg, ${P}, ${S}); color: #fff; font-weight: 800; display: flex; align-items: center; justify-content: center; margin-bottom: 14px; }
.sl-calc { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; align-items: stretch; }
.sl-range { width: 100%; accent-color: ${S}; }
.sl-big { font-size: 44px; font-weight: 800; letter-spacing: -1px; }
.sl-faq { max-width: 760px; margin: 0 auto; }
.sl-q { border-bottom: 1px solid ${T.border}; }
.sl-q button { width: 100%; background: none; border: 0; text-align: left; padding: 20px 0; font-size: 17px; font-weight: 700; display: flex; justify-content: space-between; gap: 12px; cursor: pointer; color: ${T.ink}; font-family: inherit; }
.sl-q p { margin: 0 0 20px; color: ${T.sub}; line-height: 1.7; font-size: 15.5px; }
.sl-final { background: linear-gradient(135deg, ${P}, ${S}); color: #fff; border-radius: 28px; padding: 56px 32px; text-align: center; }
.sl-foot { padding: 36px 0 48px; color: ${T.sub}; font-size: 14px; }
.sl-phone { width: 290px; margin: 0 auto; background: #11131c; border-radius: 40px; padding: 12px; box-shadow: 0 30px 80px rgba(31,36,51,.28); }
.sl-screen { background: #fff; border-radius: 30px; overflow: hidden; }
.sl-float { position: absolute; background: #fff; border: 1px solid ${T.border}; border-radius: 16px; padding: 12px 14px; box-shadow: 0 12px 30px rgba(31,36,51,.14); font-size: 13px; }
.sl-who { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; }
.sl-who span { display: inline-flex; align-items: center; gap: 8px; background: #fff; border: 1px solid ${T.border}; padding: 10px 16px; border-radius: 99px; font-weight: 600; font-size: 15px; }
@media (max-width: 900px) {
  .sl-hero-grid, .sl-calc { grid-template-columns: 1fr; }
  .sl-grid3 { grid-template-columns: 1fr 1fr; }
  .sl-grid4 { grid-template-columns: 1fr 1fr; }
  .sl-h1 { font-size: 40px; }
  .sl-links { display: none; }
  .sl-float { display: none; }
}
@media (max-width: 560px) {
  .sl-grid3, .sl-grid4 { grid-template-columns: 1fr; }
  .sl-h1 { font-size: 34px; letter-spacing: -1px; }
  .sl-h2 { font-size: 28px; }
  .sl-lead { font-size: 17px; }
  .sl-sec { padding: 56px 0; }
  .sl-hero { padding: 40px 0 56px; }
  .sl-btn { width: 100%; }
  .sl-nav .sl-btn { width: auto; }
  .sl-final { padding: 40px 20px; border-radius: 20px; }
}
`;

function PortalMockup() {
  const plans = [["1 Hour", 100], ["1 Day", 500], ["1 Week", 2500], ["30 Days", 8000]];
  return (
    <div style={{ position: "relative", width: 290, margin: "0 auto" }}>
      <div className="sl-phone">
        <div className="sl-screen">
          <div style={{ background: `linear-gradient(135deg, ${P}, ${S})`, color: "#fff", padding: "26px 18px 20px" }}>
            <div style={{ fontSize: 11, opacity: .85, fontWeight: 600 }}>Welcome to</div>
            <div style={{ fontSize: 20, fontWeight: 800 }}>Amina's WiFi</div>
            <div style={{ fontSize: 12, opacity: .9, marginTop: 4 }}>Pick a plan to get online</div>
          </div>
          <div style={{ padding: 14, display: "grid", gap: 8 }}>
            {plans.map(([n, p], i) => (
              <div key={n} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", border: `1.5px solid ${i === 1 ? S : T.border}`, borderRadius: 12, padding: "10px 12px", background: i === 1 ? "rgba(118,75,162,.06)" : "#fff" }}>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>{n}</div>
                <div style={{ fontWeight: 800, fontSize: 13.5, color: S }}>{naira(p)}</div>
              </div>
            ))}
            <div style={{ background: `linear-gradient(135deg, ${P}, ${S})`, color: "#fff", textAlign: "center", borderRadius: 12, padding: 11, fontWeight: 700, fontSize: 13.5, marginTop: 4 }}>Pay with OPay, card or transfer</div>
            <div style={{ textAlign: "center", fontSize: 12, color: T.sub, padding: "2px 0 6px" }}>Have a voucher? <b style={{ color: S }}>Enter code</b></div>
          </div>
        </div>
      </div>
      <div className="sl-float" style={{ left: -120, top: -28 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}><CheckCircle2 size={18} color={T.success} /><b>Paid ₦500</b></div>
        <div style={{ color: T.sub, marginTop: 2 }}>Customer online in seconds</div>
      </div>
    </div>
  );
}

function Calculator({ feePct }) {
  const [customers, setCustomers] = useState(30);
  const [price, setPrice] = useState(300);
  const monthly = customers * price * 30;
  const fee = feePct ? Math.round(monthly * feePct / 100) : 0;
  const row = (label, value, min, max, step, set, fmt) => (
    <div style={{ marginBottom: 22 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, marginBottom: 8 }}>
        <span>{label}</span><span style={{ color: S }}>{fmt(value)}</span>
      </div>
      <input className="sl-range" type="range" min={min} max={max} step={step} value={value} onChange={(e) => set(Number(e.target.value))} />
    </div>
  );
  return (
    <div className="sl-calc">
      <div className="sl-card">
        {row("Customers per day", customers, 5, 300, 5, setCustomers, (v) => v)}
        {row("Average spend per customer", price, 100, 2000, 50, setPrice, naira)}
        <div style={{ fontSize: 13.5, color: T.sub, lineHeight: 1.6 }}>
          For example, a hostel or estate where 30 people each buy a ₦300 day plan.
        </div>
      </div>
      <div className="sl-card" style={{ background: "#11131c", color: "#fff", border: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
        <div style={{ opacity: .75, fontWeight: 600 }}>Your sales in a month</div>
        <div className="sl-big">{naira(monthly)}</div>
        {feePct > 0 ? (
          <div style={{ marginTop: 14, lineHeight: 1.7, opacity: .9 }}>
            On pay as you go, SafeLinks keeps {feePct}% ({naira(fee)}).<br />
            <b style={{ fontSize: 20 }}>You keep {naira(monthly - fee)}</b>
          </div>
        ) : (
          <div style={{ marginTop: 14, opacity: .9 }}>On a fixed plan you keep every naira of your sales.</div>
        )}
        <div style={{ fontSize: 12, opacity: .6, marginTop: 16 }}>An estimate, not a promise: your sales depend on your location, price and internet speed. Your internet subscription is a separate cost.</div>
      </div>
    </div>
  );
}

function Faq({ items }) {
  const [open, setOpen] = useState(0);
  return (
    <div className="sl-faq">
      {items.map(([q, a], i) => (
        <div key={q} className="sl-q">
          <button onClick={() => setOpen(open === i ? -1 : i)} aria-expanded={open === i}>
            {q}<ChevronDown size={20} style={{ flexShrink: 0, transform: open === i ? "rotate(180deg)" : "none", transition: "transform .2s" }} />
          </button>
          {open === i && <p>{a}</p>}
        </div>
      ))}
    </div>
  );
}

export default function LandingPage({ onCreateAccount, onLogin, onPickSuperAdmin }) {
  const [plans, setPlans] = useState([]);
  useEffect(() => {
    fetch("/api/plans/public?currency=NGN").then((r) => r.json()).then((d) => setPlans(Array.isArray(d) ? d : d.plans || [])).catch(() => {});
    document.title = "SafeLinks · Start your own WiFi business";
    // Count the visit in Super Admin > Marketing as "Homepage". A tracked
    // link opened in the last 30 days keeps the credit for any signup.
    if (window.__slHomeVisit) return; window.__slHomeVisit = true;
    let did = "";
    try {
      did = localStorage.getItem("sl_did");
      if (!did) { did = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, ""); localStorage.setItem("sl_did", did); }
    } catch (_) {}
    const q = new URLSearchParams(location.search);
    (async () => ({ hints: await (async () => { try { const d = navigator.userAgentData; return d ? await d.getHighEntropyValues(["model", "platformVersion"]) : {}; } catch (_) { return {}; } })(), }))().then(({ hints }) => fetch("/api/mkt/visit", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "home", deviceId: did, hints, screen: `${screen.width}x${screen.height}`,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language, referrer: document.referrer || null,
        utm: { source: q.get("utm_source"), medium: q.get("utm_medium"), campaign: q.get("utm_campaign") } }) }))
      .then((r) => r.json()).then((v) => {
        try {
          const prev = JSON.parse(localStorage.getItem("sl_mkt") || "null");
          if (!prev || prev.slug === "home" || Date.now() - Number(prev.at) > 30 * 86400e3)
            localStorage.setItem("sl_mkt", JSON.stringify({ slug: "home", deviceKey: v.deviceKey, at: Date.now() }));
        } catch (_) {}
      }).catch(() => {});
  }, []);
  const payg = useMemo(() => plans.find((p) => (p.billing_type === "percent" || p.billing_type === "both") && p.fee_pct > 0), [plans]);
  const fixed = useMemo(() => plans.filter((p) => p.billing_type !== "percent" && Number(p.price) > 0).sort((a, b) => a.price - b.price), [plans]);

  const features = [
    [Banknote, "Paid straight to your bank", "Customers pay with OPay, card, bank transfer or USSD through Paystack. Your share settles to your own bank account automatically."],
    [Clock, "Cut off on time, every time", "When a customer's time ends, their internet stops and their phone shows your page to buy again. No arguments, no chasing."],
    [Printer, "Printed vouchers & scratch cards", "Sell for cash too. Print vouchers or cards in seconds; each one's time starts when it's first used."],
    [Users, "Sales agents", "Give vouchers to agents around your area and see what each one sells."],
    [Tag, "Promos, happy hours, loyalty", "Discount codes, cheaper hours, every-Nth-purchase free and referral rewards to grow your customers."],
    [MessageCircle, "Reminders that bring money back", "Customers get a message before their time runs out, with a one-tap link to renew."],
    [Activity, "See everything live", "Who is online, what you sold today, which plan sells best and the best hours to sell."],
    [ShieldCheck, "No sharing, no tricks", "One paid login is one device. Passwords can't be passed around and extra routers behind a customer don't work."],
  ];
  const faqs = [
    ["Do I need technical knowledge?", "No. You plug in your router (MikroTik, or OpenWrt / GL.iNet), download the SafeLinks Setup app on a Windows computer and click \"Set up router\". TP-Link Omada and Ubiquiti UniFi connect from your dashboard instead. SafeLinks configures the WiFi, the payment page and the time limits for you. If you ever need to start over, there is a \"Reset & set up again\" button in your dashboard."],
    ["What do I need to start?", "An internet connection (fibre, 4G/5G router or any line with an Ethernet cable), a router (MikroTik is best; OpenWrt / GL.iNet, TP-Link Omada and Ubiquiti UniFi also work), and a phone number on WhatsApp plus an email address to verify your account."],
    ["Which routers work?", "MikroTik routers are fully supported, from small hAP models to bigger ones for estates and campuses: RouterOS 6 and 7 set up in one click, and older MikroTiks are updated for free during setup. OpenWrt and GL.iNet routers work too, and TP-Link Omada or Ubiquiti UniFi controllers can be connected."],
    ["How do I get paid?", "Add your bank account in the dashboard. Online payments by OPay, card, transfer or USSD go through Paystack and your share is sent to your bank automatically. Cash sales from vouchers and scratch cards are yours on the spot."],
    ["What does SafeLinks cost?", "Choose either a fixed plan paid in advance (you keep 100% of your sales) or pay as you go: no upfront fee, SafeLinks keeps a small percentage of each sale. Pay-as-you-go fees on cash sales are settled daily from your dashboard."],
    ["What happens when a customer's time runs out?", "Their internet stops automatically and their phone shows your page to buy again. When they pay, they're back online in seconds."],
    ["Can customers share one plan?", "No. Each login works on the number of devices the plan allows, and connecting another router or phone hotspot behind it doesn't pass the internet on."],
    ["Can my customers buy without data or a bank app?", "Yes. Your page opens on the WiFi before they pay, so they can pay with OPay, card or bank transfer, dial a USSD code, or simply type in a voucher bought from you or your agent."],
  ];

  return (
    <div className="sl-lp">
      <style>{CSS}</style>

      <nav className="sl-nav">
        <div className="sl-wrap sl-nav-in">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: `linear-gradient(135deg, ${P}, ${S})`, display: "flex", alignItems: "center", justifyContent: "center" }}><Radio size={20} color="#fff" /></div>
            <b style={{ fontSize: 18 }}>SafeLinks</b>
          </div>
          <div className="sl-links">
            <a href="#how">How it works</a><a href="#earn">Earnings</a><a href="#speedtest">Speed test</a><a href="#features">Features</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="sl-btn sl-btn-ghost sl-btn-sm" onClick={onLogin}><LogIn size={15} /> Log in</button>
            <button className="sl-btn sl-btn-main sl-btn-sm" onClick={onCreateAccount}>Start free</button>
          </div>
        </div>
      </nav>

      <header className="sl-hero">
        <div className="sl-wrap sl-hero-grid">
          <div>
            <span className="sl-eyebrow"><Wifi size={14} /> For anyone with an internet connection</span>
            <h1 className="sl-h1">Turn your internet into a <span className="sl-grad">WiFi business</span> that runs itself.</h1>
            <p className="sl-lead">
              Sell WiFi by the hour, day or month to the people around you. SafeLinks sets up your router, takes payments by OPay, card, bank transfer and USSD, sends the money to your bank, and cuts customers off when their time ends. Automatically.
            </p>
            <div className="sl-cta-row">
              <button className="sl-btn sl-btn-main" onClick={onCreateAccount}>Start selling WiFi <ArrowRight size={18} /></button>
              <a className="sl-btn sl-btn-ghost" href="#how">See how it works</a>
            </div>
            <div className="sl-ticks">
              <span><CheckCircle2 size={16} color={T.success} /> No upfront fee on pay as you go</span>
              <span><CheckCircle2 size={16} color={T.success} /> No technical skills</span>
              <span><CheckCircle2 size={16} color={T.success} /> Your name, your prices</span>
            </div>
          </div>
          <PortalMockup />
        </div>
      </header>

      <section className="sl-sec" id="how">
        <div className="sl-wrap">
          <h2 className="sl-h2">Up and selling in an afternoon</h2>
          <p className="sl-sub">Click, click, click. SafeLinks does the technical part.</p>
          <div className="sl-grid3">
            {[
              [UserPlus2, "Create your account", "Sign up, verify your WhatsApp number and email, choose a plan and set your WiFi prices."],
              [RouterIcon, "Plug in and click \"Set up\"", "Connect your internet to your router (MikroTik, OpenWrt / GL.iNet and more), open the SafeLinks Setup app and click once. Your branded WiFi is live in minutes."],
              [Banknote, "Customers pay, you earn", "People connect, see your page, pay by OPay, card, transfer or voucher, and get online. You watch the sales come in."],
            ].map(([I, t, d], i) => (
              <div key={t} className="sl-card">
                <div className="sl-step-n">{i + 1}</div>
                <h3>{t}</h3><p>{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="sl-sec sl-sec-alt" id="earn">
        <div className="sl-wrap">
          <h2 className="sl-h2">How much could you make?</h2>
          <p className="sl-sub">Move the sliders to match your place.</p>
          <Calculator feePct={payg?.fee_pct || 0} />
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-wrap">
          <h2 className="sl-h2">Perfect for</h2>
          <p className="sl-sub">Anywhere people need internet and you have a connection to share.</p>
          <div className="sl-who">
            {[[Home, "Hostels & lodges"], [Building2, "Estates & compounds"], [Coffee, "Cafés & restaurants"], [Store, "Shops & plazas"], [GraduationCap, "Schools & lesson centres"], [Tv, "Viewing centres"], [Smartphone, "Business centres"], [Users, "Offices & co-working"]].map(([I, t]) => (
              <span key={t}><I size={18} color={S} /> {t}</span>
            ))}
          </div>
        </div>
      </section>

      <section className="sl-sec sl-sec-alt" id="speedtest">
        <div className="sl-wrap">
          <h2 className="sl-h2">How fast is your internet?</h2>
          <p className="sl-sub">Test your connection, and see how many WiFi customers it could serve at once.</p>
          <SpeedTest />
        </div>
      </section>

      <section className="sl-sec" id="features">
        <div className="sl-wrap">
          <h2 className="sl-h2">Everything a WiFi business needs</h2>
          <p className="sl-sub">One dashboard on your phone or computer, in English or Hausa.</p>
          <div className="sl-grid4">
            {features.map(([I, t, d]) => (
              <div key={t} className="sl-card">
                <div className="sl-icon"><I size={22} /></div>
                <h3 style={{ fontSize: 16.5 }}>{t}</h3><p style={{ fontSize: 14.5 }}>{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="sl-sec sl-sec-alt" id="pricing">
        <div className="sl-wrap">
          <h2 className="sl-h2">Simple pricing. Pick what suits you.</h2>
          <p className="sl-sub">Start with no money down, or pay in advance and keep every naira you sell.</p>
          <div className="sl-grid3" style={{ maxWidth: 980, margin: "0 auto" }}>
            {payg && (
              <div className="sl-card" style={{ border: `2px solid ${S}`, position: "relative" }}>
                <div style={{ position: "absolute", top: -12, left: 20, background: S, color: "#fff", fontSize: 12, fontWeight: 700, padding: "4px 10px", borderRadius: 99 }}>Start with ₦0</div>
                <h3>{payg.billing_type === "both" ? "Pay as you go" : payg.name || "Pay as you go"}</h3>
                <div className="sl-big" style={{ color: S }}>{payg.fee_pct}%<span style={{ fontSize: 16, color: T.sub, fontWeight: 600 }}> of each sale</span></div>
                <p style={{ margin: "10px 0 18px" }}>No monthly fee. Online payments are split automatically; fees on cash sales are settled daily.</p>
                <button className="sl-btn sl-btn-main" style={{ width: "100%" }} onClick={onCreateAccount}>Start free</button>
              </div>
            )}
            {fixed.slice(0, payg ? 2 : 3).map((p) => (
              <div key={p.id} className="sl-card">
                <h3>{p.name}</h3>
                <div className="sl-big">{p.currency === "NGN" ? naira(p.price) : `${p.currency} ${Number(p.price).toLocaleString()}`}<span style={{ fontSize: 16, color: T.sub, fontWeight: 600 }}> / month</span></div>
                <p style={{ margin: "10px 0 18px" }}>{p.description || "Paid in advance. You keep 100% of your sales."}{p.max_clients ? ` Up to ${p.max_clients} customers.` : ""}</p>
                <button className="sl-btn sl-btn-ghost" style={{ width: "100%" }} onClick={onCreateAccount}>Choose {p.name}</button>
              </div>
            ))}
            {!payg && fixed.length === 0 && (
              <div className="sl-card" style={{ gridColumn: "1 / -1", textAlign: "center" }}>
                <p>Create an account to see current plans and prices.</p>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="sl-sec" id="faq">
        <div className="sl-wrap">
          <h2 className="sl-h2">Questions people ask</h2>
          <p className="sl-sub">Still unsure? Call or WhatsApp us, details below.</p>
          <Faq items={faqs} />
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-wrap">
          <div className="sl-final">
            <Zap size={34} />
            <h2 className="sl-h2" style={{ color: "#fff", marginTop: 10 }}>Your connection can pay for itself, and more.</h2>
            <p style={{ fontSize: 18, opacity: .9, maxWidth: 560, margin: "0 auto 26px", lineHeight: 1.6 }}>Create your account in two minutes. No card needed to start on pay as you go.</p>
            <button className="sl-btn" style={{ background: "#fff", color: S }} onClick={onCreateAccount}>Start selling WiFi <ArrowRight size={18} /></button>
          </div>
        </div>
      </section>

      <footer className="sl-foot">
        <div className="sl-wrap" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 16, borderTop: `1px solid ${T.border}`, paddingTop: 24 }}>
          <div>
            <b style={{ color: T.ink }}>SafeLinks</b> · A product of A I Brains Ventures
            <div style={{ marginTop: 6 }}>📞 <a href="tel:+2348032540215">+234 803 254 0215</a> · ✉️ <a href="mailto:contact@safelinks.com.ng" style={{ color: T.primary }}>contact@safelinks.com.ng</a></div>
          </div>
          <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
            <a href="/install">Router setup app</a>
            <button onClick={onLogin} style={{ background: "none", border: 0, color: T.sub, cursor: "pointer", fontSize: 14, fontFamily: "inherit" }}>Reseller log in</button>
            <button onClick={onPickSuperAdmin} style={{ background: "none", border: 0, color: T.sub, cursor: "pointer", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}><Shield size={12} /> Admin</button>
          </div>
        </div>
      </footer>
    </div>
  );
}

function UserPlus2(props) { return <Users {...props} />; }

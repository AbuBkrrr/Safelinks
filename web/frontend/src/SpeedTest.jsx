// Internet speed test for the homepage. Measures against SafeLinks' own
// server (backend/src/speedtest.js): ping and jitter, then download and
// upload with several connections at once for a fixed time each.
import React, { useRef, useState } from "react";
import { Gauge, ArrowDown, ArrowUp, Activity, Users, RotateCcw } from "lucide-react";
import { T } from "./ui.jsx";

const BASE = import.meta.env.VITE_API_URL || "";
const P = T.primary, S = T.secondary;
const SECONDS = 8, WARMUP = 1.5, DOWN_STREAMS = 4, UP_STREAMS = 3;
const MBPS_PER_USER = 1.5; // browsing, WhatsApp, social media

const mbps = (bytes, secs) => (secs > 0 ? (bytes * 8) / secs / 1e6 : 0);
const fmt = (v) => (v == null ? "-" : v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measurePing(onSample) {
  const times = [];
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    const r = await fetch(`${BASE}/api/speedtest/ping?r=${Math.random()}`, { cache: "no-store" });
    await r.text();
    const ms = performance.now() - t0;
    if (i > 1) { times.push(ms); onSample(Math.min(...times)); } // first two warm up the connection
  }
  const sorted = [...times].sort((a, b) => a - b);
  const jitter = times.slice(1).reduce((t, v, i) => t + Math.abs(v - times[i]), 0) / Math.max(1, times.length - 1);
  return { ping: sorted[0], jitter };
}

// Runs `streams` loops for SECONDS; `count(n)` records bytes as they move.
// Speed is worked out after a short warm-up, as TCP needs time to ramp up.
async function timed(streams, startStream, onLive, maxBytes) {
  let total = 0, atWarm = null;
  const t0 = performance.now(), stops = [];
  const count = (n) => { total += n; };
  const runs = Array.from({ length: streams }, () => startStream(count, (stop) => stops.push(stop)));
  let lastT = t0, lastB = 0, smooth = null;
  let ended = false; Promise.allSettled(runs).then(() => { ended = true; });
  while (!ended && total < maxBytes && (performance.now() - t0) / 1000 < SECONDS) {
    await sleep(total > maxBytes * 0.5 ? 50 : 200);
    const now = performance.now(), el = (now - t0) / 1000;
    if (atWarm == null && el >= WARMUP) atWarm = { t: now, b: total };
    smooth = smooth == null ? mbps(total - lastB, (now - lastT) / 1000) : smooth * 0.6 + mbps(total - lastB, (now - lastT) / 1000) * 0.4;
    onLive(smooth, el / SECONDS);
    lastT = now; lastB = total;
  }
  stops.forEach((s) => s());
  const settled = await Promise.allSettled(runs);
  const end = performance.now();
  // Use the time after warm-up, unless too little was measured in it
  // (a test that hit the visitor's limit early): then use the whole run.
  const from = atWarm && total - atWarm.b > total * 0.3 ? atWarm : { t: t0, b: 0 };
  if (!total && settled.some((r) => r.reason?.limit)) throw settled.find((r) => r.reason?.limit).reason;
  return { speed: mbps(total - from.b, (end - from.t) / 1000), bytes: total };
}

function download(onLive) {
  return timed(DOWN_STREAMS, async (count, onStop) => {
    let stopped = false, size = 1 << 20; const ctl = new AbortController();
    onStop(() => { stopped = true; ctl.abort(); });
    while (!stopped) {
      try {
        const t = performance.now();
        const r = await fetch(`${BASE}/api/speedtest/download?bytes=${size}&r=${Math.random()}`, { cache: "no-store", signal: ctl.signal });
        if (r.status === 429) throw Object.assign(new Error("limit"), { limit: true });
        const reader = r.body.getReader();
        for (;;) { const { done, value } = await reader.read(); if (done) break; count(value.length); }
        // Fast connection: ask for bigger pieces, so requests don't slow the test.
        if (performance.now() - t < 1000) size = Math.min(25 << 20, size * 2);
      } catch (e) { if (e.limit) throw e; if (!stopped) await sleep(100); }
    }
  }, onLive, 150e6);
}

let payload = null;
function uploadPayload() {
  if (payload) return payload;
  const a = new Uint8Array(4 << 20);
  for (let i = 0; i < a.length; i += 65536) crypto.getRandomValues(a.subarray(i, i + 65536));
  return (payload = new Blob([a]));
}

function upload(onLive) {
  const body = uploadPayload();
  return timed(UP_STREAMS, async (count, onStop) => {
    let stopped = false, cur = null;
    onStop(() => { stopped = true; cur?.abort(); });
    while (!stopped) {
      await new Promise((resolve) => {
        const x = new XMLHttpRequest(); cur = x; let sent = 0;
        x.upload.onprogress = (e) => { count(e.loaded - sent); sent = e.loaded; };
        // Browsers skip progress events on fast uploads: count what's left when one finishes.
        x.onloadend = () => { if (x.status === 429) stopped = true; else if (x.status === 200 && sent < body.size) count(body.size - sent); resolve(); };
        x.open("POST", `${BASE}/api/speedtest/upload?r=${Math.random()}`);
        x.send(body);
      });
    }
  }, onLive, 60e6);
}

// Half-circle dial on a log scale, 0.5 to 1000 Mbps.
function Dial({ value, label, color }) {
  const frac = value > 0 ? Math.min(1, Math.max(0, Math.log10(value / 0.5) / Math.log10(2000))) : 0;
  const a = Math.PI * (1 - frac), r = 90, cx = 110, cy = 105;
  const x = cx + r * Math.cos(a), y = cy - r * Math.sin(a);
  return (
    <svg viewBox="0 0 220 125" style={{ width: "100%", maxWidth: 320 }} role="img" aria-label={`${fmt(value)} Mbps`}>
      <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke="#e8eaf3" strokeWidth="14" strokeLinecap="round" />
      {frac > 0.001 && <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${x} ${y}`} fill="none" stroke={color} strokeWidth="14" strokeLinecap="round" />}
      <text x={cx} y={cy - 18} textAnchor="middle" style={{ font: "800 34px system-ui, sans-serif", fill: T.ink }}>{fmt(value)}</text>
      <text x={cx} y={cy + 2} textAnchor="middle" style={{ font: "600 12px system-ui, sans-serif", fill: T.sub }}>{label}</text>
    </svg>
  );
}

export default function SpeedTest() {
  const [phase, setPhase] = useState("idle"); // idle | ping | download | upload | done | error
  const [live, setLive] = useState(0);
  const [progress, setProgress] = useState(0);
  const [res, setRes] = useState({});
  const [err, setErr] = useState(null);
  const busy = useRef(false);

  async function run() {
    if (busy.current) return;
    busy.current = true; setErr(null); setRes({}); setLive(0);
    try {
      setPhase("ping");
      const p = await measurePing((v) => setLive(v));
      setRes((r) => ({ ...r, ...p }));
      setPhase("download"); setLive(0);
      const live = (v, f) => { setLive(v); setProgress(f); };
      const d = await download(live);
      setRes((r) => ({ ...r, down: d.speed, used: d.bytes }));
      setPhase("upload"); setLive(0); setProgress(0);
      const u = await upload(live);
      setRes((r) => ({ ...r, up: u.speed, used: (r.used || 0) + u.bytes }));
      setPhase("done");
    } catch (e) {
      setErr(e.limit ? "You've run several tests in a row. Please wait a few minutes and try again." : "The test couldn't finish. Check your connection and try again.");
      setPhase("error");
    }
    busy.current = false;
  }

  const running = ["ping", "download", "upload"].includes(phase);
  const dialColor = phase === "upload" ? S : P;
  const shown = phase === "ping" ? live : running ? live : phase === "done" ? res.down : 0;
  const dialLabel = phase === "ping" ? "ms ping" : phase === "upload" ? "Mbps upload" : "Mbps download";
  const users = res.down ? Math.max(1, Math.floor(res.down / MBPS_PER_USER)) : null;

  const stat = (I, label, value, unit, color) => (
    <div style={{ flex: 1, minWidth: 120, background: "#fff", border: `1px solid ${T.border}`, borderRadius: 14, padding: "14px 16px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: T.sub, fontWeight: 600 }}><I size={15} color={color} /> {label}</div>
      <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{value}<span style={{ fontSize: 13, color: T.sub, fontWeight: 600, marginLeft: 4 }}>{unit}</span></div>
    </div>);

  return (
    <div className="sl-card" style={{ maxWidth: 760, margin: "0 auto", textAlign: "center", padding: 28 }}>
      <Dial value={phase === "ping" ? 0 : shown || 0} label={phase === "ping" ? "measuring ping…" : dialLabel} color={dialColor} />
      {phase === "ping" && <div style={{ fontSize: 15, color: T.sub, marginTop: -6 }}>{fmt(live)} ms</div>}
      {running && phase !== "ping" && (
        <div style={{ height: 6, background: "#eef0f7", borderRadius: 9, overflow: "hidden", maxWidth: 320, margin: "6px auto 0" }}>
          <div style={{ height: "100%", width: `${Math.round(progress * 100)}%`, background: `linear-gradient(90deg, ${P}, ${S})`, transition: "width .2s" }} />
        </div>)}

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "22px 0 18px", textAlign: "left" }}>
        {stat(Activity, "Ping", res.ping != null ? Math.round(res.ping) : "-", "ms", T.success)}
        {stat(Activity, "Jitter", res.jitter != null ? Math.round(res.jitter) : "-", "ms", T.warning)}
        {stat(ArrowDown, "Download", res.down != null ? fmt(res.down) : "-", "Mbps", P)}
        {stat(ArrowUp, "Upload", res.up != null ? fmt(res.up) : "-", "Mbps", S)}
      </div>

      {phase === "done" && users != null && (
        <div style={{ background: "rgba(102,126,234,.08)", border: `1px solid rgba(102,126,234,.25)`, borderRadius: 14, padding: "14px 16px", textAlign: "left", display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 18 }}>
          <Users size={22} color={S} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 15, lineHeight: 1.55 }}>
            This connection could serve {users < 5 ? <b>a few people</b> : <>about <b>{users} people</b></>} browsing and chatting at the same time on a SafeLinks hotspot
            {users >= 5 ? " — enough to start selling WiFi." : ". A faster plan from your provider would let you serve more customers."}
          </div>
        </div>)}
      {err && <div style={{ color: T.danger, fontSize: 14, marginBottom: 14 }}>{err}</div>}

      <button className="sl-btn sl-btn-main" onClick={run} disabled={running} style={{ minWidth: 200, opacity: running ? 0.7 : 1 }}>
        {running ? <><Gauge size={18} /> Testing {phase === "ping" ? "ping" : phase}…</> : phase === "done" || phase === "error" ? <><RotateCcw size={18} /> Test again</> : <><Gauge size={18} /> Start speed test</>}
      </button>
      <div style={{ fontSize: 12.5, color: T.sub, marginTop: 14, lineHeight: 1.6 }}>
        Takes about 20 seconds{res.used ? ` · this test used ${Math.round(res.used / 1e6)} MB of data` : " and uses data (more on faster connections)"}.
        Measures the speed between you and SafeLinks' server, so it can read a little lower than a test to a server in your own city.
      </div>
    </div>
  );
}

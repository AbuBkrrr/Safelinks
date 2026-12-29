import React, { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { T, Btn } from "./ui.jsx";

// Spoken, loud alerts for new notifications ("Payment received...", "New client...").
// Browsers only allow sound after the person has tapped the page once, so until then a
// banner asks for one tap; anything that arrived before that is spoken right after it.

const KEY = "SAFELINKS_sound";
export const soundOn = () => { try { return localStorage.getItem(KEY) !== "off"; } catch (_) { return true; } };

let ctx = null;
function audio() {
  if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (C) ctx = new C(); }
  return ctx;
}
function chime() {
  const a = audio(); if (!a) return;
  if (a.state === "suspended") a.resume().catch(() => {});
  const comp = a.createDynamicsCompressor(); comp.connect(a.destination);
  const notes = [[0, 880], [0.16, 1320], [0.45, 880], [0.61, 1320]];
  for (const [at, f] of notes) {
    const o = a.createOscillator(), g = a.createGain();
    o.type = "triangle"; o.frequency.value = f;
    const t = a.currentTime + at;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g); g.connect(comp); o.start(t); o.stop(t + 0.34);
  }
}
function pickVoice() {
  const vs = window.speechSynthesis?.getVoices?.() || [];
  return vs.find((v) => /en[-_]NG/i.test(v.lang)) || vs.find((v) => /en[-_]GB/i.test(v.lang)) || vs.find((v) => /^en/i.test(v.lang)) || null;
}
function say(text) {
  const s = window.speechSynthesis; if (!s || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-GB";
  u.volume = 1; u.rate = 0.95; u.pitch = 1;
  s.speak(u);
}

// Turns a notification into a short sentence that reads well aloud.
export function phrase(n) {
  const clean = (t) => String(t || "")
    .replace(/(?:₦|NGN\s?)\s?([\d,]+(?:\.\d+)?)/g, "$1 naira")
    .replace(/\$\s?([\d,]+(?:\.\d+)?)/g, "$1 dollars")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+-\s+/g, ", ").replace(/\s+/g, " ").trim();
  const title = clean(n.title), msg = clean(n.message).slice(0, 180);
  if (/^new sale$/i.test(n.title)) return `Payment received. ${msg}`;
  if (/^new client$/i.test(n.title)) return `New client! ${msg}`;
  return msg ? `${title}. ${msg}` : title;
}

export function SoundToggle() {
  const [on, setOn] = useState(soundOn());
  const flip = () => {
    const next = !on; setOn(next);
    try { localStorage.setItem(KEY, next ? "on" : "off"); } catch (_) {}
    window.dispatchEvent(new Event("safelinks-sound"));
    if (next) { chime(); setTimeout(() => say("Spoken alerts are on."), 700); }
  };
  return (
    <span style={{ display: "inline-flex", gap: 6 }}>
      <Btn size="sm" variant="ghost" onClick={flip} title="Read new notifications out loud">
        {on ? <Volume2 size={14} /> : <VolumeX size={14} />} {on ? "Spoken alerts on" : "Spoken alerts off"}
      </Btn>
      {on && <Btn size="sm" variant="ghost" onClick={() => { chime(); setTimeout(() => say("Payment received. 300 naira, 1 Day, for Amina."), 700); }}>Test</Btn>}
    </span>
  );
}

export default function SpokenAlerts({ notifications }) {
  const seen = useRef(null);            // ids already handled
  const queue = useRef([]);             // sentences waiting for the first tap
  const [on, setOn] = useState(soundOn());
  const [unlocked, setUnlocked] = useState(() => !!navigator.userActivation?.hasBeenActive);

  useEffect(() => {
    const f = () => setOn(soundOn());
    window.addEventListener("safelinks-sound", f);
    return () => window.removeEventListener("safelinks-sound", f);
  }, []);

  // First tap anywhere unlocks sound, then plays anything queued.
  useEffect(() => {
    if (unlocked) return;
    const go = () => {
      const a = audio(); if (a?.state === "suspended") a.resume().catch(() => {});
      setUnlocked(true);
    };
    window.addEventListener("pointerdown", go, { once: true });
    window.addEventListener("keydown", go, { once: true });
    return () => { window.removeEventListener("pointerdown", go); window.removeEventListener("keydown", go); };
  }, [unlocked]);

  const speakAll = (lines) => {
    if (!lines.length) return;
    chime();
    const out = lines.length > 3 ? [...lines.slice(0, 2), `And ${lines.length - 2} more notifications.`] : lines;
    setTimeout(() => out.forEach(say), 800);
  };

  useEffect(() => { if (unlocked && on && queue.current.length) { speakAll(queue.current); queue.current = []; } }, [unlocked, on]);

  useEffect(() => {
    if (!Array.isArray(notifications)) return;
    if (seen.current === null) { seen.current = new Set(notifications.map((n) => n.id)); return; } // don't read out old ones on load
    const fresh = notifications.filter((n) => !seen.current.has(n.id));
    fresh.forEach((n) => seen.current.add(n.id));
    const lines = fresh.filter((n) => !n.read).sort((a, b) => a.time - b.time).map(phrase);
    if (!lines.length || !on) return;
    if (unlocked) speakAll(lines); else queue.current.push(...lines);
  }, [notifications]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!on || unlocked) return null;
  return (
    <div onClick={() => setUnlocked(true)} role="button"
      style={{ position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 1000, cursor: "pointer",
        background: T.ink, color: "#fff", borderRadius: 999, padding: "8px 16px", fontSize: 13, display: "flex", gap: 8, alignItems: "center", boxShadow: "0 4px 16px rgba(0,0,0,.2)" }}>
      <Volume2 size={15} /> Tap here to turn on spoken alerts
    </div>
  );
}

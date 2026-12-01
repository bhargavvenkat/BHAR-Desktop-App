/* ═══════════════════════════════════════════════════════════════════════════
   BHAR Music · Studio Recorder
   48 kHz / 24-bit capture · parametric EQ · bus compressor · ADAA overdrive
   · stereo delay · convolution reverb · clean-click metronome.

   Signal flow (mic → file):

     input ─ trim ─ HPF ─ EQ(9) ─ COMP ─ DRIVE ─ DELAY ─ REVERB ─ LIMIT ─┬─ monitor ─▶ out
                                                                          └─ tap ─▶ WAV

   The metronome is a *sibling* bus straight to the speakers. It is never
   connected to the record tap, so ticks cannot land in the take.

   Sections
     01  utils + DOM
     02  preset bank (fetched from ../json/audio-recorder.json, inline fallback)
     03  knob widget
     04  AudioWorklet DSP (compressor · drive · recorder)
     05  engine: graph, params, IR synthesis, metronome, WAV writer
     06  UI: canvases, EQ editor, takes, wiring
   ═══════════════════════════════════════════════════════════════════════════ */
(() => {
'use strict';

/* ─────────────────────────── 01 · utils ─────────────────────────── */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
const dbToGain = (db) => Math.pow(10, db / 20);
const gainToDb = (g) => 20 * Math.log10(Math.max(g, 1e-9));
const midi = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;
const nowMs = () => performance.now();

const fmtTime = (sec, cs = true) => {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const c = Math.floor((sec * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${cs ? '.' + String(c).padStart(2, '0') : ''}`;
};
const fmtHz = (h) => (h >= 1000 ? (h / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz' : Math.round(h) + ' Hz');
const fmtMs = (s) => (s * 1000 >= 1000 ? (s).toFixed(2) + ' s' : Math.round(s * 1000) + ' ms');
const fmtDb = (db) => (db > 0 ? '+' : '') + round(db, 1) + ' dB';
const fmtPct = (v) => Math.round(v * 100) + ' %';
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/* toast */
let toastTimer = 0;
function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

/* seeded PRNG — deterministic reverbs */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ─────────────────────────── 02 · presets ─────────────────────────── */
/* Inline copy of ../json/audio-recorder.json so the app also runs from file://
   (no fetch, no CORS). When the JSON file is reachable it replaces this bank. */
const PRESETS_BANK = {
  "meta": {"name": "BHAR Music · Studio Recorder Preset Bank", "version": "1.0.0", "author": "BHAR Music", "updated": "2026-11-24", "sampleRate": 48000, "bitDepth": 24, "notes": "Reverb + delay preset bank. Reverb IRs are synthesised natively in the browser from these parameters, delay times sync to the metronome grid."},
  "reverb": [
    {"id": "studio-plate", "name": "Studio Plate", "category": "Plate", "params": {"decay": 1.9, "preDelay": 12, "size": 0.45, "damping": 6500, "lowCut": 120, "highCut": 12000, "width": 0.9, "diffusion": 0.85, "mix": 0.22, "trim": 0}},
    {"id": "vocal-plate", "name": "Vocal Plate", "category": "Plate", "params": {"decay": 2.6, "preDelay": 25, "size": 0.5, "damping": 5200, "lowCut": 180, "highCut": 10000, "width": 0.95, "diffusion": 0.9, "mix": 0.26, "trim": -1}},
    {"id": "tight-room", "name": "Tight Room", "category": "Room", "params": {"decay": 0.6, "preDelay": 4, "size": 0.2, "damping": 8000, "lowCut": 90, "highCut": 14000, "width": 0.6, "diffusion": 0.7, "mix": 0.16, "trim": 0}},
    {"id": "drum-room", "name": "Drum Room", "category": "Room", "params": {"decay": 0.95, "preDelay": 8, "size": 0.3, "damping": 7200, "lowCut": 70, "highCut": 13000, "width": 0.78, "diffusion": 0.75, "mix": 0.2, "trim": -1}},
    {"id": "live-chamber", "name": "Live Chamber", "category": "Chamber", "params": {"decay": 1.6, "preDelay": 15, "size": 0.4, "damping": 6000, "lowCut": 110, "highCut": 11000, "width": 0.85, "diffusion": 0.8, "mix": 0.22, "trim": -1}},
    {"id": "concert-hall", "name": "Concert Hall", "category": "Hall", "params": {"decay": 3.4, "preDelay": 30, "size": 0.72, "damping": 4800, "lowCut": 100, "highCut": 9000, "width": 1, "diffusion": 0.88, "mix": 0.28, "trim": -2}},
    {"id": "cathedral", "name": "Cathedral", "category": "Hall", "params": {"decay": 6.2, "preDelay": 55, "size": 1, "damping": 3400, "lowCut": 80, "highCut": 7000, "width": 1, "diffusion": 0.95, "mix": 0.32, "trim": -3}},
    {"id": "ambient-cloud", "name": "Ambient Cloud", "category": "Ambient", "params": {"decay": 8.5, "preDelay": 90, "size": 1, "damping": 2600, "lowCut": 200, "highCut": 6000, "width": 1, "diffusion": 1, "mix": 0.4, "trim": -4}},
    {"id": "spring-tank", "name": "Spring Tank", "category": "Vintage", "params": {"decay": 1.4, "preDelay": 6, "size": 0.35, "damping": 3800, "lowCut": 260, "highCut": 5200, "width": 0.7, "diffusion": 0.55, "mix": 0.28, "trim": -1}},
    {"id": "tape-room", "name": "Lo-Fi Tape Room", "category": "Vintage", "params": {"decay": 1.1, "preDelay": 20, "size": 0.3, "damping": 2800, "lowCut": 160, "highCut": 4500, "width": 0.5, "diffusion": 0.6, "mix": 0.24, "trim": -2}}
  ],
  "delay": [
    {"id": "slapback", "name": "Slapback", "category": "Short", "params": {"sync": false, "division": "1/16", "timeMs": 92, "feedback": 0.12, "damping": 6000, "lowCut": 180, "highCut": 7000, "mix": 0.2, "pingPong": false, "width": 0.4, "wobble": 0.1}},
    {"id": "quarter-note", "name": "Quarter Note", "category": "Rhythmic", "params": {"sync": true, "division": "1/4", "timeMs": 500, "feedback": 0.28, "damping": 5000, "lowCut": 200, "highCut": 8000, "mix": 0.22, "pingPong": false, "width": 0.6, "wobble": 0.05}},
    {"id": "dotted-eighth", "name": "Dotted 8th", "category": "Rhythmic", "params": {"sync": true, "division": "1/8d", "timeMs": 375, "feedback": 0.38, "damping": 4500, "lowCut": 220, "highCut": 7500, "mix": 0.26, "pingPong": false, "width": 0.7, "wobble": 0.08}},
    {"id": "pingpong-eighth", "name": "Ping-Pong 8th", "category": "Stereo", "params": {"sync": true, "division": "1/8", "timeMs": 250, "feedback": 0.42, "damping": 5200, "lowCut": 200, "highCut": 9000, "mix": 0.28, "pingPong": true, "width": 1, "wobble": 0.04}},
    {"id": "tape-echo", "name": "Tape Echo", "category": "Vintage", "params": {"sync": true, "division": "1/4d", "timeMs": 750, "feedback": 0.5, "damping": 2600, "lowCut": 160, "highCut": 4800, "mix": 0.3, "pingPong": false, "width": 0.5, "wobble": 0.55}},
    {"id": "dub-delay", "name": "Dub Delay", "category": "Experimental", "params": {"sync": true, "division": "1/2", "timeMs": 1000, "feedback": 0.74, "damping": 3200, "lowCut": 240, "highCut": 5200, "mix": 0.35, "pingPong": true, "width": 1, "wobble": 0.3}},
    {"id": "doubler", "name": "Doubler", "category": "Short", "params": {"sync": false, "division": "1/16", "timeMs": 34, "feedback": 0, "damping": 9000, "lowCut": 160, "highCut": 12000, "mix": 0.3, "pingPong": false, "width": 0.9, "wobble": 0.15}},
    {"id": "ambient-wash", "name": "Ambient Wash", "category": "Stereo", "params": {"sync": true, "division": "1/2d", "timeMs": 1500, "feedback": 0.68, "damping": 3800, "lowCut": 300, "highCut": 6000, "mix": 0.34, "pingPong": true, "width": 1, "wobble": 0.2}}
  ],
  "eq": [
    {"id": "flat", "name": "Flat / Off", "bands": {"hpf": [80, 0.707, true, 12], "low": [120, 0, 0.707], "b1": [250, 0, 1], "b2": [500, 0, 1], "b3": [1000, 0, 1], "b4": [2500, 0, 1], "b5": [6000, 0, 1], "high": [10000, 0, 0.707], "lpf": [18000, 0.707, false, 12]}},
    {"id": "broadcast-voice", "name": "Broadcast Voice", "bands": {"hpf": [95, 0.707, true, 24], "low": [160, -2.5, 0.707], "b1": [260, 2.2, 0.9], "b2": [700, -1.5, 1.4], "b3": [1600, 1.8, 1.1], "b4": [3400, 3.2, 1.2], "b5": [7200, 2.4, 0.9], "high": [11000, 3.5, 0.707], "lpf": [19000, 0.707, false, 12]}},
    {"id": "vocal-air", "name": "Vocal Air", "bands": {"hpf": [75, 0.707, true, 24], "low": [140, -1.5, 0.707], "b1": [300, -1.8, 1.1], "b2": [900, 1.2, 1.2], "b3": [2200, 1.6, 1], "b4": [4200, 1.4, 1.3], "b5": [8500, 2.8, 1.1], "high": [12000, 4.5, 0.707], "lpf": [20000, 0.707, false, 12]}},
    {"id": "acoustic-guitar", "name": "Acoustic Guitar", "bands": {"hpf": [55, 0.707, true, 12], "low": [110, 1.5, 0.707], "b1": [220, -2, 0.9], "b2": [520, 1.2, 1.2], "b3": [1400, -1.4, 1.6], "b4": [3200, 1.6, 1.1], "b5": [6800, 2.2, 0.9], "high": [11000, 2, 0.707], "lpf": [19000, 0.707, false, 12]}},
    {"id": "bass-di", "name": "Bass DI", "bands": {"hpf": [35, 0.707, true, 24], "low": [80, 3.5, 0.707], "b1": [140, 1.8, 0.9], "b2": [380, -2.2, 1.2], "b3": [900, 1.2, 1.1], "b4": [2200, 1.5, 1], "b5": [3800, 1.2, 1.2], "high": [8000, -1, 0.707], "lpf": [12000, 0.707, false, 12]}},
    {"id": "drums-glue", "name": "Drums Glue", "bands": {"hpf": [30, 0.707, true, 12], "low": [70, 2.5, 0.707], "b1": [200, -1.5, 0.9], "b2": [450, 1.4, 1.4], "b3": [1200, -1.2, 1.6], "b4": [3600, 1.8, 1.1], "b5": [8000, 2, 0.9], "high": [12000, 1.5, 0.707], "lpf": [20000, 0.707, false, 24]}},
    {"id": "master-sweet", "name": "Master Sweet", "bands": {"hpf": [24, 0.707, true, 24], "low": [90, 1.2, 0.707], "b1": [250, -0.8, 1], "b2": [600, 0.6, 1], "b3": [1500, -0.5, 1.2], "b4": [3000, 0.8, 1], "b5": [7000, 1.2, 0.9], "high": [11000, 1.8, 0.707], "lpf": [20000, 0.707, true, 24]}}
  ],
  "compressor": [
    {"id": "off", "name": "Off (Clean)", "params": {"threshold": 0, "ratio": 1, "attack": 10, "release": 200, "knee": 0, "makeup": 0, "lookahead": 0, "mix": 0}},
    {"id": "vocal-level", "name": "Vocal Level", "params": {"threshold": -20, "ratio": 3, "attack": 12, "release": 180, "knee": 8, "makeup": 3, "lookahead": 3, "mix": 100}},
    {"id": "voice-tamer", "name": "Voice Tamer", "params": {"threshold": -26, "ratio": 4.5, "attack": 5, "release": 130, "knee": 6, "makeup": 6, "lookahead": 5, "mix": 100}},
    {"id": "acoustic-glue", "name": "Acoustic Glue", "params": {"threshold": -18, "ratio": 2.2, "attack": 22, "release": 260, "knee": 12, "makeup": 2, "lookahead": 2, "mix": 100}},
    {"id": "bass-punch", "name": "Bass Punch", "params": {"threshold": -22, "ratio": 4, "attack": 8, "release": 120, "knee": 4, "makeup": 4, "lookahead": 4, "mix": 100}},
    {"id": "drum-snatch", "name": "Drum Snatch", "params": {"threshold": -16, "ratio": 6, "attack": 3, "release": 90, "knee": 3, "makeup": 4, "lookahead": 2, "mix": 100}},
    {"id": "parallel-smash", "name": "Parallel Smash", "params": {"threshold": -32, "ratio": 10, "attack": 1, "release": 160, "knee": 2, "makeup": 10, "lookahead": 1, "mix": 55}},
    {"id": "gentle-bus", "name": "Gentle Bus", "params": {"threshold": -14, "ratio": 1.6, "attack": 30, "release": 300, "knee": 16, "makeup": 1.5, "lookahead": 0, "mix": 100}}
  ],
  "drive": [
    {"id": "off", "name": "Off (Bypass)", "params": {"drive": 0, "tone": 0, "bias": 0, "mix": 0, "output": 0, "character": 0}},
    {"id": "warm-tape", "name": "Warm Tape", "params": {"drive": 4, "tone": -8, "bias": 0, "mix": 35, "output": -1, "character": 15}},
    {"id": "console-sat", "name": "Console Sat", "params": {"drive": 8, "tone": 4, "bias": 2, "mix": 60, "output": -2, "character": 30}},
    {"id": "tube-glow", "name": "Tube Glow", "params": {"drive": 14, "tone": -4, "bias": 6, "mix": 70, "output": -3, "character": 55}},
    {"id": "vocal-grit", "name": "Vocal Grit", "params": {"drive": 18, "tone": 8, "bias": 0, "mix": 45, "output": -2.5, "character": 40}},
    {"id": "bass-hair", "name": "Bass Hair", "params": {"drive": 12, "tone": -14, "bias": 4, "mix": 55, "output": -2, "character": 35}},
    {"id": "crunch", "name": "Crunch", "params": {"drive": 26, "tone": 6, "bias": 0, "mix": 85, "output": -5, "character": 70}},
    {"id": "fuzz-wall", "name": "Fuzz Wall", "params": {"drive": 36, "tone": 2, "bias": 12, "mix": 100, "output": -7, "character": 90}}
  ],
  "metronome": {"defaults": {"bpm": 120, "signature": "4/4", "subdivision": 1, "volume": 0.6, "countInBars": 1, "accent": true}, "signatures": ["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8"], "subdivisions": [{"value": 1, "label": "Quarter / Beat"}, {"value": 2, "label": "8ths"}, {"value": 3, "label": "Triplets"}, {"value": 4, "label": "16ths"}], "tempos": {"largo": 56, "andante": 84, "moderato": 108, "allegro": 132, "presto": 176}},
  "tone": {"notes": ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"], "octaves": [1, 2, 3, 4, 5, 6], "tunings": [432, 440, 442], "defaults": {"note": 9, "octave": 4, "calib": 440, "volume": -20, "sub": 0.28}, "notes_hint": "12-TET reference drone. Index 9 = A. Frequency = calib * 2^((midi-69)/12)."}
};

const PRESETS = JSON.parse(JSON.stringify(PRESETS_BANK));

async function loadPresets() {
  /* file:// cannot fetch — go straight to the inline bank instead of letting
     the browser log a failed request */
  if (location.protocol === 'file:') return 'local';
  try {
    const res = await fetch('../json/audio-recorder.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json && json.reverb && json.delay) {
      PRESETS.reverb = json.reverb;
      PRESETS.delay = json.delay;
      PRESETS.eq = json.eq || [];
      PRESETS.compressor = json.compressor || [];
      PRESETS.drive = json.drive || [];
      PRESETS.metronome = json.metronome || PRESETS.metronome;
      PRESETS.tone = json.tone || PRESETS.tone;
      PRESETS.meta = Object.assign(PRESETS.meta, json.meta || {});
      return 'remote';
    }
  } catch (e) {
    /* file:// or offline — the inline bank keeps everything working */
  }
  return 'local';
}

/* ─────────────────────────── 03 · knob ─────────────────────────── */
const KNOB_R = 21, KNOB_SWEEP = 135; // degrees each side of centre

function polar(cx, cy, r, deg) {
  const a = (deg - 90) * Math.PI / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arcPath(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

let knobGradReady = false;
function ensureKnobGradient() {
  if (knobGradReady) return;
  knobGradReady = true;
  const div = document.createElement('div');
  div.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  div.innerHTML = `<svg width="0" height="0" aria-hidden="true"><defs>
    <linearGradient id="knobGrad" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0%" stop-color="#4fe0c8"/>
      <stop offset="52%" stop-color="#f6c878"/>
      <stop offset="100%" stop-color="#ff8a6b"/>
    </linearGradient></defs></svg>`;
  document.body.appendChild(div);
}

class Knob {
  constructor(opt) {
    ensureKnobGradient();
    this.o = Object.assign({
      min: 0, max: 1, value: 0, step: 0.001, curve: 'lin', unit: '', label: '', mini: false,
      format: null, onChange: null
    }, opt);
    if (this.o.defaultValue === undefined) this.o.defaultValue = this.o.value;
    this.size = this.o.mini ? 44 : 56;
    this.build();
    this.set(this.o.value, true);
  }

  toNorm(v) {
    const { min, max, curve } = this.o;
    if (curve === 'log') {
      const a = Math.max(min, 1e-4);
      return midi(Math.log(Math.max(v, a)), Math.log(a), Math.log(max));
    }
    return midi(v, min, max);
  }
  fromNorm(n) {
    const { min, max, curve, step } = this.o;
    let v;
    if (curve === 'log') {
      const a = Math.max(min, 1e-4);
      v = Math.exp(lerp(Math.log(a), Math.log(max), n));
    } else v = lerp(min, max, n);
    if (step) v = Math.round(v / step) * step;
    return clamp(v, min, max);
  }
  fmt(v) {
    if (this.o.format) return this.o.format(v);
    return (Math.abs(v) >= 100 ? Math.round(v) : round(v, 2)) + (this.o.unit ? ' ' + this.o.unit : '');
  }

  build() {
    const S = this.size, c = S / 2, r = S === 44 ? 17 : KNOB_R;
    const el = document.createElement('div');
    el.className = 'knob' + (this.o.mini ? ' mini' : '');
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', this.o.label);
    el.innerHTML = `
      <svg viewBox="0 0 ${S} ${S}">
        <path class="knob-track" d="${arcPath(c, c, r, -KNOB_SWEEP, KNOB_SWEEP)}"/>
        <path class="knob-arc" d=""/>
        <circle class="knob-cap" cx="${c}" cy="${c}" r="${r - 6.5}"/>
        <line class="knob-ind" x1="${c}" y1="${c - (r - 6.5) + 1.5}" x2="${c}" y2="${c - (r - 6.5) + 6.5}" />
      </svg>
      ${this.o.mini ? '' : `<span class="knob-label">${this.o.label}</span>`}
      <span class="knob-val mono">—</span>`;
    this.el = el;
    this.arcEl = el.querySelector('.knob-arc');
    this.indEl = el.querySelector('.knob-ind');
    this.valEl = el.querySelector('.knob-val');
    this.cx = c; this.r = r;

    const start = (e) => {
      e.preventDefault();
      this.el.focus();
      this.el.classList.add('active');
      this.drag = { y: e.clientY, x: e.clientX, n: this.n, id: e.pointerId };
      this.el.setPointerCapture(e.pointerId);
    };
    const move = (e) => {
      if (!this.drag) return;
      const dy = this.drag.y - e.clientY;
      const dx = e.clientX - this.drag.x;
      const sens = (e.shiftKey ? 900 : 190);
      const nn = clamp(this.drag.n + (dy + dx * 0.35) / sens, 0, 1);
      this.set(this.fromNorm(nn));
    };
    const end = () => { this.drag = null; this.el.classList.remove('active'); };

    el.addEventListener('pointerdown', start);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => this.set(this.o.defaultValue ?? this.o.min));
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const d = (e.deltaY > 0 ? -1 : 1) * (e.shiftKey ? 0.004 : 0.02);
      this.set(this.fromNorm(clamp(this.n + d, 0, 1)));
    }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const big = e.shiftKey ? 0.1 : 0.02;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { this.set(this.fromNorm(clamp(this.n + big, 0, 1))); e.preventDefault(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { this.set(this.fromNorm(clamp(this.n - big, 0, 1))); e.preventDefault(); }
      if (e.key === 'Home') { this.set(this.o.min); e.preventDefault(); }
      if (e.key === 'End') { this.set(this.o.max); e.preventDefault(); }
    });
  }

  mount(parent) { parent.appendChild(this.el); return this; }

  set(v, silent = false) {
    this.value = clamp(v, this.o.min, this.o.max);
    this.n = this.toNorm(this.value);
    const a = -KNOB_SWEEP + this.n * KNOB_SWEEP * 2;
    if (this.n <= 0.0015) this.arcEl.setAttribute('d', '');
    else this.arcEl.setAttribute('d', arcPath(this.cx, this.cx, this.r, -KNOB_SWEEP, a));
    const [ix, iy] = polar(this.cx, this.cx, this.r - 6.5, a);
    const [jx, jy] = polar(this.cx, this.cx, this.r - 13.5, a);
    this.indEl.setAttribute('x1', ix.toFixed(2)); this.indEl.setAttribute('y1', iy.toFixed(2));
    this.indEl.setAttribute('x2', jx.toFixed(2)); this.indEl.setAttribute('y2', jy.toFixed(2));
    this.valEl.textContent = this.fmt(this.value);
    this.el.setAttribute('aria-valuenow', round(this.value, 3));
    this.el.setAttribute('aria-valuetext', this.fmt(this.value));
    if (!silent && this.o.onChange) this.o.onChange(this.value, this);
  }
  disable(on) {
    this.el.style.opacity = on ? 0.35 : 1;
    this.el.style.pointerEvents = on ? 'none' : '';
  }
}

const KNOBS = {}; // registry: KNOBS.comp.threshold, etc.

function buildKnobRow(container, group, specs) {
  KNOBS[group] = KNOBS[group] || {};
  specs.forEach((spec) => {
    const stGroup = spec.stateGroup || group;
    const k = new Knob(Object.assign({}, spec, {
      onChange: (v, inst) => {
        if (spec.onInput) spec.onInput(v, inst);
        applyParam(stGroup, spec.key, v);
      }
    }));
    KNOBS[group][spec.key] = k;
    k.mount(container);
  });
}

/* value formatters shared by knobs */
const F = {
  db: (v) => fmtDb(v),
  hz: (v) => fmtHz(v),
  ms: (v) => Math.round(v) + ' ms',
  pct1: (v) => Math.round(v * 100) + ' %',
  pct: (v) => round(v * 100, 0) + ' %',
  ms1: (v) => round(v, 1) + ' ms',
  sec: (v) => round(v, 2) + ' s',
  s1: (v) => round(v, 1) + ' s'
};

/* ══════════════════ 04 · AudioWorklet DSP (source strings) ══════════════════
   Three processors are registered from one module:
     comp-processor    feed-forward, soft-knee, look-ahead, stereo-linked
     drive-processor   first-order ADAA tanh/clip saturator + tilt tone
     rec-processor     sample-accurate capture tap (never sees the metronome)
   ══════════════════════════════════════════════════════════════════════════ */

const COMP_SRC = `
class CompProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.p = { threshold:-20, ratio:3, knee:8, attack:0.012, release:0.18, makeup:0, mix:1, lookahead:0 };
    this.grDb = 0; this.tick = 0; this.laSamples = -1; this.laBuf = null; this.laPos = 0;
    this.aCoef = 0.9; this.rCoef = 0.999;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'params') { Object.assign(this.p, d.params); this.recalc(); }
    };
    this.recalc();
  }
  recalc() {
    const sr = sampleRate;
    const la = Math.max(0, Math.min(480, Math.round(this.p.lookahead * 0.001 * sr)));
    if (la !== this.laSamples) {
      this.laSamples = la;
      this.laBuf = la > 0 ? new Float32Array(la * 2) : null;
      this.laPos = 0;
    }
    this.aCoef = Math.exp(-1 / (Math.max(0.0004, this.p.attack) * sr));
    this.rCoef = Math.exp(-1 / (Math.max(0.004, this.p.release) * sr));
  }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0];
    const out = output[0];
    const n = out.length;
    if (!input || !input.length) { for (let c = 0; c < output.length; c++) output[c].fill(0); return true; }
    const chans = Math.min(output.length, input.length);
    const P = this.p;
    const thr = P.threshold, ratio = Math.max(1, P.ratio), knee = Math.max(0.0001, P.knee);
    const mk = P.makeup, dryW = 1 - P.mix, wetW = P.mix, inv = 1 / ratio - 1;
    const laS = this.laSamples, buf = this.laBuf;

    for (let i = 0; i < n; i++) {
      let det = 0;
      for (let c = 0; c < chans; c++) { const v = Math.abs(input[c][i]); if (v > det) det = v; }

      let target = 0;
      if (det > 1e-7) {
        const x = 20 * Math.log10(det);
        const over = x - thr;
        if (over >= knee * 0.5) target = inv * over;
        else if (over > -knee * 0.5) { const q = over + knee * 0.5; target = inv * (q * q) / (2 * knee); }
      }
      const coef = target < this.grDb ? this.aCoef : this.rCoef;
      this.grDb = target + (this.grDb - target) * coef;
      const g = Math.pow(10, (this.grDb + mk) * 0.05);

      for (let c = 0; c < chans; c++) {
        const x = input[c][i];
        let d = x;
        if (laS > 0) { const idx = this.laPos * 2 + c; const w = buf[idx]; buf[idx] = x; d = w; }
        output[c][i] = dryW * d + wetW * d * g;
      }
      if (laS > 0) this.laPos = (this.laPos + 1) % laS;
    }
    for (let c = chans; c < output.length; c++) output[c].fill(0);
    if ((++this.tick & 7) === 0) this.port.postMessage({ gr: this.grDb });
    return true;
  }
}
registerProcessor('comp-processor', CompProcessor);
`;

const DRIVE_SRC = `
function adaaTanhF(x) {
  const ax = x < 0 ? -x : x;
  return ax + Math.log1p(Math.exp(-2 * ax)) - 0.6931471805599453;
}
function adaaClipF(x) {
  const ax = x < 0 ? -x : x;
  if (ax <= 1) return 0.5 * ax * ax;
  return ax - 0.5;
}
class DriveProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.p = { drive:12, tone:0, bias:0, mix:0.6, output:0, character:40 };
    this.prev = [0, 0]; this.lp = [0, 0]; this.dcX = [0, 0]; this.dcY = [0, 0];
    this.aLp = 0.2;
    this.port.onmessage = (e) => { if (e.data.type === 'params') Object.assign(this.p, e.data.params); };
  }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0];
    const n = output[0].length;
    if (!input || !input.length) { for (let c = 0; c < output.length; c++) output[c].fill(0); return true; }
    const chans = Math.min(output.length, input.length);
    const P = this.p;
    const pre = Math.pow(10, P.drive / 20);
    const post = Math.pow(10, P.output / 20);
    const bias = P.bias * 0.1;
    const c2 = Math.max(0, Math.min(1, P.character / 100));   // 0 = pure tanh, 1 = hard clip
    const c1 = 1 - c2;
    const wet = P.mix, dry = 1 - wet;
    const toneG = Math.pow(10, P.tone / 20);
    const lpA = 1 - Math.exp(-2 * Math.PI * 2000 / sampleRate);
    const dcR = 1 - (2 * Math.PI * 12 / sampleRate);

    for (let c = 0; c < chans; c++) {
      const inp = input[c], out = output[c];
      let x1 = this.prev[c], z = this.lp[c], dx = this.dcX[c], dy = this.dcY[c];
      for (let i = 0; i < n; i++) {
        const dryS = inp[i];
        const x = dryS * pre + bias;
        const d = x - x1;
        let y;
        if (d > 1e-4 || d < -1e-4) {
          const f1 = adaaTanhF(x) - adaaTanhF(x1);
          const f2 = adaaClipF(x) - adaaClipF(x1);
          y = (c1 * f1 + c2 * f2) / d;
        } else {
          const m = 0.5 * (x + x1);
          const t = Math.tanh(m);
          const cl = m > 1 ? 1 : (m < -1 ? -1 : m);
          y = c1 * t + c2 * cl;
        }
        x1 = x;
        // tone tilt around 2 kHz
        z += lpA * (y - z);
        y = z + (y - z) * toneG;
        // DC blocker (asymmetry / bias removal)
        const yy = y - dx + dcR * dy;
        dx = y; dy = yy;
        out[i] = (dry * dryS + wet * yy) * post;
      }
      this.prev[c] = x1; this.lp[c] = z; this.dcX[c] = dx; this.dcY[c] = dy;
    }
    for (let c = chans; c < output.length; c++) output[c].fill(0);
    return true;
  }
}
registerProcessor('drive-processor', DriveProcessor);
`;

const REC_SRC = `
class RecProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.delay = 0;
    this.chans = 2;
    this.acc = [];
    this.accFrames = 0;
    this.frames = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'start') {
        this.chans = Math.max(1, Math.min(2, d.channels || 2));
        this.acc = [];
        for (let c = 0; c < this.chans; c++) this.acc.push([]);
        this.accFrames = 0; this.frames = 0;
        this.delay = Math.max(0, Math.round((d.at - currentTime) * sampleRate));
        this.recording = true;
      } else if (d.type === 'stop') {
        this.recording = false;
        this.flush();
        this.port.postMessage({ type: 'done', frames: this.frames, channels: this.chans });
      }
    };
  }
  flush() {
    if (!this.accFrames) return;
    const out = [];
    for (let c = 0; c < this.chans; c++) {
      const merged = new Float32Array(this.accFrames);
      let o = 0;
      for (let k = 0; k < this.acc[c].length; k++) { merged.set(this.acc[c][k], o); o += this.acc[c][k].length; }
      out.push(merged);
    }
    this.acc = [];
    for (let c = 0; c < this.chans; c++) this.acc.push([]);
    this.accFrames = 0;
    this.port.postMessage({ type: 'chunk', channels: out, frames: this.frames }, out.map((a) => a.buffer));
  }
  process(inputs) {
    const input = inputs[0] || [];
    if (this.recording) {
      const n = 128;
      const skip = Math.min(this.delay, n);
      this.delay -= skip;
      const len = n - skip;
      if (len > 0) {
        for (let c = 0; c < this.chans; c++) {
          const buf = new Float32Array(len);
          const src = input.length ? input[Math.min(c, input.length - 1)] : null;
          if (src) buf.set(src.subarray(skip, skip + len));
          this.acc[c].push(buf);
        }
        this.accFrames += len;
        this.frames += len;
        if (this.accFrames >= 12288) this.flush();
      }
    }
    return true;
  }
}
registerProcessor('rec-processor', RecProcessor);
`;

const WORKLET_MODULE = [COMP_SRC, DRIVE_SRC, REC_SRC].join('\n');

/* ═══════════════════════════ 05 · engine ═══════════════════════════ */

const EQ_SLOPES = [12, 24, 36, 48];        /* dB per octave = 1…4 cascaded sections */
const EQ_MAX_STAGES = 4;
/* Butterworth section Qs — cascading n of these gives a maximally flat
   n·12 dB/oct filter with no ripple and an accurate −3 dB corner */
const BUTTER_Q = {
  1: [0.7071],
  2: [0.5412, 1.3066],
  3: [0.5176, 0.7071, 1.9319],
  4: [0.5098, 0.6013, 0.8999, 2.5629]
};

const EQ_SPEC = [
  { id: 'hpf',  label: 'HPF',  type: 'highpass', freq: 80,    gain: 0, q: 0.707, slope: 12, on: true,  knob: 'q' },
  { id: 'low',  label: 'Low',  type: 'lowshelf', freq: 120,   gain: 0, q: 0.707 },
  { id: 'b1',   label: 'B1',   type: 'peaking',  freq: 250,   gain: 0, q: 1.0 },
  { id: 'b2',   label: 'B2',   type: 'peaking',  freq: 500,   gain: 0, q: 1.0 },
  { id: 'b3',   label: 'B3',   type: 'peaking',  freq: 1000,  gain: 0, q: 1.0 },
  { id: 'b4',   label: 'B4',   type: 'peaking',  freq: 2500,  gain: 0, q: 1.0 },
  { id: 'b5',   label: 'B5',   type: 'peaking',  freq: 6000,  gain: 0, q: 1.0 },
  { id: 'high', label: 'High', type: 'highshelf', freq: 10000, gain: 0, q: 0.707 },
  { id: 'lpf',  label: 'LPF',  type: 'lowpass',  freq: 18000, gain: 0, q: 0.707, slope: 12, on: false, knob: 'q' }
];

const state = {
  mode: 'pro',
  sampleRate: 48000,
  worklets: false,
  input:  { gain: 0, mute: false, monitorDb: -60, monitorLevel: -6, channels: 2, device: '', monitorSrc: 'postFx',
            echo: 'auto', micClean: null },
  eq:     { on: true, bands: EQ_SPEC.map((b) => ({ id: b.id, freq: b.freq, gain: b.gain, q: b.q, slope: b.slope || 12, on: b.on !== false })) },
  comp:   { on: true, threshold: -20, ratio: 3, attack: 12, release: 180, knee: 8, makeup: 3, lookahead: 3, mix: 100 },
  drive:  { on: false, drive: 12, tone: 0, bias: 0, character: 40, output: -2, mix: 60 },
  delay:  { on: true, sync: true, division: '1/8', timeMs: 250, feedback: 0.35, damping: 5000, lowCut: 200, highCut: 9000, mix: 0.26, pingPong: false, width: 0.6, wobble: 0.08 },
  reverb: { on: true, decay: 1.9, preDelay: 12, size: 0.45, damping: 6500, lowCut: 120, highCut: 12000, width: 0.9, diffusion: 0.85, mix: 0.22, trim: 0 },
  metro:  { on: false, bpm: 120, signature: '4/4', subdivision: 1, volume: 0.6, countInBars: 1, accent: true, sound: 'studio' },
  rec:    { depth: 24, dither: true, filename: 'bhar-take' },
  tone:   { on: false, note: 9, octave: 4, calib: 440, volume: -20, sub: 0.28 },
  track:  { on: false, volume: -6, loop: false, name: '', dur: 0, kind: '' }
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const toneFreq = () => {
  const midi = 12 * (state.tone.octave + 1) + state.tone.note;
  return state.tone.calib * Math.pow(2, (midi - 69) / 12);
};
const toneLabel = () => `${NOTE_NAMES[state.tone.note]}${state.tone.octave} · ${toneFreq().toFixed(2)} Hz`;

/* ═══════════════ lite / pro ═══════════════
   Lite targets low-end devices: 44.1 kHz, recorder + input + metronome +
   backing track only. The EQ, compressor, drive, delay and reverb are not
   in circuit at all — no convolution, no 36-biquad chain, no IR synthesis.
   Pro is the full 48 kHz studio chain.                                   */
const MODES = {
  lite: { label: 'Lite', rate: 44100, blurb: '44.1 kHz · 16-bit · recorder, metronome and backing track only — no monitoring, no FX. Switch to Pro for the full chain.' },
  pro:  { label: 'Pro',  rate: 48000, blurb: '48 kHz · 16 / 24 / 32-bit capture — parametric EQ, bus compression, drive, stereo delay & convolution reverb, with a metronome that never bleeds into the take.' }
};
const FX_GROUPS = ['eq', 'comp', 'drive', 'delay', 'reverb'];
const sessionRate = () => (MODES[state.mode] || MODES.pro).rate;
const fmtRate = (r) => (r / 1000).toFixed(r % 1000 ? 1 : 0) + ' kHz';
const isLite = () => state.mode === 'lite';

/* a phone, a tablet or a low-core laptop gets Lite unless it asked otherwise */
function isLowEndDevice() {
  try {
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 0;               /* GB, Chromium only */
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return cores <= 4 || (mem > 0 && mem <= 4) || (coarse && cores <= 6);
  } catch (e) { return true; }
}
function readSavedMode() {
  try { const m = localStorage.getItem('bhar.mode'); return m === 'lite' || m === 'pro' ? m : null; } catch (e) { return null; }
}
function persistMode() {
  try { localStorage.setItem('bhar.mode', state.mode); } catch (e) {}
}

let proToggles = null;   /* remembered module on/off states while in Lite */
let proDepth = null;     /* Pro bit depth, restored when leaving Lite */
let proMonitorDb = null; /* Pro monitor level, restored when leaving Lite */

function applyModeState(next) {
  if (next === 'lite' || next === 'pro') state.mode = next;
  const lite = isLite();
  document.body.classList.toggle('mode-lite', lite);
  const sw = $('#modeSeg');
  if (sw) sw.dataset.mode = state.mode;
  $$('#modeSeg button').forEach((b) => {
    const on = b.dataset.mode === state.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (lite) {
    if (!proToggles) {
      proToggles = {};
      FX_GROUPS.forEach((k) => { proToggles[k] = state[k].on; });
      proDepth = state.rec.depth;
      proMonitorDb = state.input.monitorDb > -59.5 ? state.input.monitorDb : null;
    }
    FX_GROUPS.forEach((k) => { state[k].on = false; });
    /* lite has no monitor path and a fixed 16-bit output */
    state.input.monitorDb = -60;
    state.rec.depth = 16;
  } else if (proToggles) {
    FX_GROUPS.forEach((k) => { state[k].on = proToggles[k] !== false; });
    if (proDepth != null) state.rec.depth = proDepth;
    state.input.monitorDb = proMonitorDb != null ? proMonitorDb : -60;
    proToggles = null; proDepth = null; proMonitorDb = null;
  }
  state.sampleRate = sessionRate();
  const tag = $('#tagline');
  if (tag) tag.textContent = MODES[state.mode].blurb;
}

/* ── wiring audit ──────────────────────────────────────────────────
   Every AudioNode.connect() is logged while the engine is built, so
   "nothing but the mic reaches the recorder" can be *checked* instead of
   trusted. BHAR.audit() walks the real graph from the metronome / tone /
   backing-track / monitor / audition buses and reports any path that ends
   at the record tap. Cost: one array push per connection, at build time. */
const GRAPH = { edges: [], traced: false };
function traceConnects() {
  const proto = window.AudioNode && window.AudioNode.prototype;
  if (!proto || proto.__bharTraced) return;
  const orig = proto.connect;
  proto.connect = function (dst, ...rest) {
    try { if (dst instanceof AudioNode) GRAPH.edges.push([this, dst]); } catch (e) {}
    return orig.call(this, dst, ...rest);
  };
  proto.__bharTraced = true;
}
function auditClean() {
  const rec = N.recNode || N.tapGain;
  if (!rec) return { ok: true, leaks: {}, note: 'no recorder yet' };
  const src = [
    ['metronome', N.metroBus], ['reference tone', N.toneGain], ['backing track', N.trackGain],
    ['monitor', N.monitorGain], ['take audition', N.playGain]
  ].filter((x) => x[1]);
  const leaks = {};
  src.forEach(([name, node]) => {
    const seen = new Set([node]);
    const q = [node];
    let hit = false;
    while (q.length && !hit) {
      const n = q.shift();
      if (n === rec) { hit = true; break; }
      for (let i = 0; i < GRAPH.edges.length; i++) {
        const e = GRAPH.edges[i];
        if (e[0] === n && !seen.has(e[1])) { seen.add(e[1]); q.push(e[1]); }
      }
    }
    leaks[name] = hit;
  });
  return { ok: !Object.keys(leaks).some((k) => leaks[k]), leaks, edges: GRAPH.edges.length };
}

const N = {};                     // audio nodes
const takes = [];                 // recorded takes
let takeSeq = 0;
let stream = null;
let irTimer = 0;
let eqMathCtx = null;
let clickNoise = null;

const sig = () => {
  const p = state.metro.signature.split('/');
  return { n: Number(p[0]) || 4, d: Number(p[1]) || 4 };
};
const secPerBeat = () => (60 / state.metro.bpm) * (4 / sig().d);
const barDur = () => secPerBeat() * sig().n;

const BPM_MIN = 30, BPM_MAX = 300;
/* single source of truth for the tempo readouts (typed field + preset sync) */
function showBpm(force) {
  const el = $('#bpmInput');
  if (!el) return;
  if (force || document.activeElement !== el) el.value = state.metro.bpm;
}

const DIV_MAP = { '1/16': 0.25, '1/8': 0.5, '1/8d': 0.75, '1/8t': 1 / 3, '1/4': 1, '1/4d': 1.5, '1/4t': 2 / 3, '1/2': 2, '1/2d': 3 };
const delaySeconds = () => state.delay.sync
  ? clamp(secPerBeat() * (DIV_MAP[state.delay.division] ?? 0.5), 0.005, 4.9)
  : clamp(state.delay.timeMs / 1000, 0.005, 4.9);

const g = (v = 1) => { const n = N.ctx.createGain(); n.gain.value = v; return n; };
const bq = (type, f, q, gain) => {
  const n = N.ctx.createBiquadFilter();
  n.type = type; n.frequency.value = f; n.Q.value = q; if (gain !== undefined) n.gain.value = gain;
  return n;
};
const stereo = (node) => { node.channelCount = 2; node.channelCountMode = 'explicit'; node.channelInterpretation = 'speakers'; return node; };

let engineInit = null;

async function ensureEngine() {
  if (N.ready) {
    if (N.ctx.state === 'suspended') { try { await N.ctx.resume(); } catch (e) {} }
    return N.ctx;
  }
  if (engineInit) { await engineInit; return N.ctx; }

  engineInit = (async () => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio is not supported in this browser');

    let ctx;
    try { ctx = new AC({ sampleRate: sessionRate(), latencyHint: 'interactive' }); }
    catch (e) { ctx = new AC({ latencyHint: 'interactive' }); }
    N.ctx = ctx;
    state.sampleRate = ctx.sampleRate;

    /* worklets (best quality) with graceful degradation */
    if (ctx.audioWorklet) {
      try {
        const url = URL.createObjectURL(new Blob([WORKLET_MODULE], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        state.worklets = true;
      } catch (e) { state.worklets = false; }
    }

    buildGraph(ctx);
    N.ready = true;
    syncAll(true);
    updateChips();
    try { await ctx.resume(); } catch (e) {}
  })();

  try { await engineInit; }
  catch (e) { engineInit = null; throw e; }
  return N.ctx;
}

/* tear the engine down so the next one can be created at a different rate.
   Takes live in memory (with their own sampleRate) so nothing is lost. */
function disposeEngine() {
  try { metro.stop(); } catch (e) {}
  clearTimeout(irTimer); irTimer = 0;
  if (play.src) { try { play.src.stop(); } catch (e) {} play.src = null; play.take = null; }
  if (trackSrc) { try { trackSrc.onended = null; trackSrc.stop(); trackSrc.disconnect(); } catch (e) {} trackSrc = null; }
  trackBuf = null;
  if (stream) { try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {} stream = null; }
  if (N.ctx) { try { N.ctx.close(); } catch (e) {} }
  Object.keys(N).forEach((k) => { delete N[k]; });
  engineInit = null;
  clickNoise = null;
  eqMathCtx = null;
  if (scope) { scope.buf.fill(0); scope.w = 0; scope.last = 0; }
  takeLayer = null;
  met.inPeak = met.outPeak = met.holdIn = met.holdOut = 0;
  meter.gr = 0;
  N.ready = false;
}

/* Pro is a CPU commitment — always ask before leaving Lite */
let modeModalResolver = null;
function askPro() {
  const m = $('#modalMode');
  if (!m) return Promise.resolve(true);
  const dev = $('#modeDevice');
  if (dev) {
    const cores = navigator.hardwareConcurrency || 0;
    const mem = navigator.deviceMemory || 0;
    dev.textContent = (cores ? cores + ' core' + (cores > 1 ? 's' : '') : 'unknown') + (mem ? ' · ' + mem + ' GB' : '');
  }
  return new Promise((resolve) => {
    const finish = (ok) => {
      m.classList.remove('open');
      m.setAttribute('aria-hidden', 'true');
      document.removeEventListener('keydown', onKey, true);
      modeModalResolver = null;
      if (!ok) toast('Stayed in Lite · 44.1 kHz · recorder only');
      resolve(ok);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(true); }
    };
    modeModalResolver = finish;
    $('#btnModeStay').onclick = () => finish(false);
    $('#btnModePro').onclick = () => finish(true);
    m.onclick = (e) => { if (e.target === m) finish(false); };
    m.classList.add('open');
    m.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', onKey, true);
    try { $('#btnModeStay').focus(); } catch (e) {}
  });
}

/* every user-facing route into Pro goes through here */
async function requestMode(next) {
  if (next === 'pro' && isLite()) {
    const ok = await askPro();
    if (!ok) return false;
  }
  return setMode(next);
}

let modeBusy = false;
async function setMode(next) {
  if (next !== 'lite' && next !== 'pro') return false;
  if (modeBusy) return false;
  modeBusy = true;
  try { return await setModeInner(next); } finally { modeBusy = false; }
}
async function setModeInner(next) {
  const seg = $$('#modeSeg button');
  if (next === state.mode) { applyModeState(next); return true; }
  if (rec.active || rec.pending) {
    toast('Stop the take before switching mode', true);
    $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    return false;
  }
  const wasArmed = !!stream;
  const wasPlaying = !!trackSrc;
  const file = trackFileRef;

  applyModeState(next);
  disposeEngine();

  try { await ensureEngine(); }
  catch (e) { toast('Could not start the ' + MODES[next].label + ' engine — ' + (e && e.message ? e.message : e), true); }

  if (wasArmed) { try { await armInput(true); } catch (e) {} }
  if (file) {
    try {
      await loadTrackFile(file);
      if (wasPlaying) playTrack(0);
    } catch (e) {}
  }

  syncKnobs();
  syncControls();
  syncTrack();
  updateTrackTime();
  updateChips();
  renderTakes();
  setCurrentTake(currentTake);
  syncTrimUI();
  drawScope();
  redrawAll();
  persistMode();
  toast(`${MODES[state.mode].label} mode · ${fmtRate(sessionRate())}${isLite() ? ' · recorder only' : ' · full chain'}`);
  return true;
}

function buildGraph(ctx) {
  traceConnects();
  GRAPH.edges.length = 0;          /* edges belong to this engine only */
  N.sink = g(0); N.sink.connect(ctx.destination);

  /* ── input ── */
  N.inputGain = stereo(g(1));
  N.analyserIn = ctx.createAnalyser(); N.analyserIn.fftSize = 2048; N.analyserIn.smoothingTimeConstant = 0.6;
  N.inputGain.connect(N.analyserIn); N.analyserIn.connect(N.sink);

  /* ── EQ ── */
  const eq = { in: stereo(g(1)), out: g(1), dry: g(0), wet: g(1) };
  eq.in.connect(eq.dry); eq.dry.connect(eq.out); eq.wet.connect(eq.out);
  /* every band owns a fixed four-section chain, so a slope change
     (12/24/36/48 dB per octave) never has to rebuild the graph —
     unused sections are parked at unity gain */
  eq.stages = EQ_SPEC.map(() => Array.from({ length: EQ_MAX_STAGES }, () => bq('peaking', 1000, 1, 0)));
  const eqChain = eq.stages.flat();
  eq.in.connect(eqChain[0]);
  for (let i = 0; i < eqChain.length - 1; i++) eqChain[i].connect(eqChain[i + 1]);
  eqChain[eqChain.length - 1].connect(eq.wet);
  N.eq = eq;

  /* ── compressor ── */
  const comp = { in: stereo(g(1)), out: g(1), dry: g(0), wet: g(1) };
  comp.in.connect(comp.dry); comp.dry.connect(comp.out); comp.wet.connect(comp.out);
  if (state.worklets) {
    comp.node = new AudioWorkletNode(ctx, 'comp-processor', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit'
    });
    comp.node.port.onmessage = (e) => { if (e.data && e.data.gr !== undefined) meter.gr = e.data.gr; };
    comp.makeup = g(0);
    comp.node.connect(comp.makeup).connect(comp.wet);
  } else {
    comp.node = ctx.createDynamicsCompressor();
    comp.node.knee.value = 6;
    comp.makeup = g(0);
    comp.node.connect(comp.makeup).connect(comp.wet);
  }
  comp.in.connect(comp.node);
  N.comp = comp;

  /* ── drive ── */
  const drv = { in: stereo(g(1)), out: g(1), dry: g(0), wet: g(1) };
  drv.in.connect(drv.dry); drv.dry.connect(drv.out); drv.wet.connect(drv.out);
  if (state.worklets) {
    drv.node = new AudioWorkletNode(ctx, 'drive-processor', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit'
    });
    drv.in.connect(drv.node).connect(drv.wet);
  } else {
    drv.node = ctx.createWaveShaper();
    drv.node.oversample = '4x';
    drv.trim = g(1);
    drv.in.connect(drv.node).connect(drv.trim).connect(drv.wet);
  }
  N.drive = drv;

  /* ── delay (single topology, dual-mode) ── */
  const dl = { in: stereo(g(1)), out: g(1), dry: g(1), wet: g(0) };
  dl.in.connect(dl.dry); dl.dry.connect(dl.out);
  dl.mono = g(1); dl.mono.channelCount = 1; dl.mono.channelCountMode = 'explicit'; dl.mono.channelInterpretation = 'speakers';
  dl.in.connect(dl.mono);
  dl.L = ctx.createDelay(5); dl.R = ctx.createDelay(5);
  dl.inL = g(1); dl.inR = g(0);
  dl.mono.connect(dl.inL).connect(dl.L);
  dl.mono.connect(dl.inR).connect(dl.R);
  dl.dampL = bq('lowpass', 5000, 0.5); dl.dampR = bq('lowpass', 5000, 0.5);
  dl.hpL = bq('highpass', 200, 0.5); dl.hpR = bq('highpass', 200, 0.5);
  dl.fbL = g(0); dl.fbR = g(0);
  dl.selfL = g(1); dl.selfR = g(1); dl.crossL = g(1); dl.crossR = g(1);
  dl.L.connect(dl.dampL).connect(dl.hpL).connect(dl.fbL);
  dl.R.connect(dl.dampR).connect(dl.hpR).connect(dl.fbR);
  dl.fbL.connect(dl.selfL).connect(dl.L);
  dl.fbL.connect(dl.crossL).connect(dl.R);
  dl.fbR.connect(dl.selfR).connect(dl.R);
  dl.fbR.connect(dl.crossR).connect(dl.L);
  dl.wL = g(1); dl.wR = g(1);
  dl.merger = ctx.createChannelMerger(2);
  dl.L.connect(dl.wL).connect(dl.merger, 0, 0);
  dl.R.connect(dl.wR).connect(dl.merger, 0, 1);
  dl.merger.connect(dl.wet).connect(dl.out);
  dl.lfo = ctx.createOscillator(); dl.lfo.type = 'sine'; dl.lfo.frequency.value = 0.33;
  dl.wob = g(0);
  dl.lfo.connect(dl.wob); dl.wob.connect(dl.L.delayTime); dl.wob.connect(dl.R.delayTime);
  try { dl.lfo.start(); } catch (e) {}
  N.delay = dl;

  /* ── reverb ── */
  const rv = { in: stereo(g(1)), out: g(1), dry: g(1), wet: g(0) };
  rv.in.connect(rv.dry); rv.dry.connect(rv.out);
  rv.pre = ctx.createDelay(0.5);
  rv.conv = ctx.createConvolver(); rv.conv.normalize = false;
  rv.hp = bq('highpass', 100, 0.7);
  rv.lp = bq('lowpass', 12000, 0.7);
  rv.in.connect(rv.pre).connect(rv.conv).connect(rv.hp).connect(rv.lp).connect(rv.wet).connect(rv.out);
  N.reverb = rv;

  /* ── master chain ── */
  N.masterGain = g(1);
  N.limiter = ctx.createDynamicsCompressor();
  N.limiter.threshold.value = -1.5; N.limiter.knee.value = 0; N.limiter.ratio.value = 20;
  N.limiter.attack.value = 0.002; N.limiter.release.value = 0.12;
  N.softClip = ctx.createWaveShaper();
  const curve = new Float32Array(2048);
  for (let i = 0; i < curve.length; i++) { const x = (i / (curve.length - 1)) * 2 - 1; curve[i] = Math.tanh(x * 1.02); }
  N.softClip.curve = curve; N.softClip.oversample = '4x';

  N.monitorGain = g(1);
  N.analyserOut = ctx.createAnalyser(); N.analyserOut.fftSize = 8192; N.analyserOut.smoothingTimeConstant = 0.25;
  N.analyserOut.connect(N.sink);

  /* lite: the input goes straight to the master bus, so the EQ/comp/drive/
     delay/reverb nodes are never pulled and cost nothing per sample */
  if (isLite()) {
    N.inputGain.connect(N.masterGain);
    N.reverb.conv.buffer = null;         /* no IR to convolve */
  } else {
    N.inputGain.connect(N.eq.in);
  }
  N.eq.out.connect(N.comp.in);
  N.comp.out.connect(N.drive.in);
  N.drive.out.connect(N.delay.in);
  N.delay.out.connect(N.reverb.in);
  N.reverb.out.connect(N.masterGain);
  N.masterGain.connect(N.limiter);
  N.limiter.connect(N.softClip);
  N.softClip.connect(N.analyserOut);

  /* ── monitor: two selectable taps — Pre EQ and Post FX ──
     exactly one is open at a time, and neither touches the record tap */
  N.monPre = g(0); N.monFx = g(0);
  N.monPre.connect(N.monitorGain);
  N.monFx.connect(N.monitorGain);
  N.inputGain.connect(N.monPre);
  N.softClip.connect(N.monFx);

  /* ── backing track bus — speakers only, never part of the take ── */
  N.trackGain = g(0);
  N.trackGain.connect(ctx.destination);
  N.monitorGain.connect(ctx.destination);

  /* ── record tap: post-limiter, pre-monitor, metronome-free ── */
  N.tapGain = g(1);
  N.softClip.connect(N.tapGain);
  if (state.worklets) {
    N.recNode = new AudioWorkletNode(ctx, 'rec-processor', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit'
    });
    N.recNode.port.onmessage = onRecMessage;
    N.tapGain.connect(N.recNode);
    N.recNode.connect(N.sink);
  } else {
    const sp = ctx.createScriptProcessor(4096, 2, 2);
    sp.onaudioprocess = (ev) => {
      if (!rec.active) return;
      const n = ev.inputBuffer.length;
      for (let c = 0; c < rec.chans; c++) {
        const src = ev.inputBuffer.getChannelData(Math.min(c, ev.inputBuffer.numberOfChannels - 1));
        rec.chanData[c].push(new Float32Array(src));
      }
      rec.frames += n;
    };
    N.tapGain.connect(sp); sp.connect(N.sink);
    N.recNode = sp;
  }

  /* ── metronome bus — parallel, never tapped ── */
  N.metroBus = g(1);
  N.metroBus.connect(ctx.destination);

  /* ── reference-tone bus — also parallel, also never tapped ── */
  N.toneGain = g(0);
  N.toneGain.connect(ctx.destination);
  N.toneOsc = ctx.createOscillator(); N.toneOsc.type = 'sine';
  N.toneSubOsc = ctx.createOscillator(); N.toneSubOsc.type = 'sine';
  N.toneSub = g(0.28);
  N.toneOsc.connect(N.toneGain);
  N.toneSubOsc.connect(N.toneSub).connect(N.toneGain);
  N.toneOsc.frequency.value = 440;
  N.toneSubOsc.frequency.value = 220;
  try { N.toneOsc.start(); N.toneSubOsc.start(); } catch (e) {}

  /* ── take playback bus ── */
  N.playGain = g(1);
  N.playGain.connect(ctx.destination);

  N.inputGain.connect(N.sink);
}

/* ── parameter sync ─────────────────────────────────────────────── */
function tNow() { return N.ctx ? N.ctx.currentTime : 0; }
const ramp = (param, v, tc = 0.02) => { try { param.setTargetAtTime(v, tNow(), tc); } catch (e) { param.value = v; } };

const MONITOR_LABEL = { pre: 'Pre EQ', postFx: 'Post FX' };
const monitorLabel = () => MONITOR_LABEL[state.input.monitorSrc] || 'Post FX';

function syncMonitor() {
  if (!N.ready) return;
  let src = state.input.monitorSrc || 'postFx';
  if (!MONITOR_LABEL[src]) src = 'postFx';
  if (state.input.monitorSrc !== src) state.input.monitorSrc = src;
  const open = state.input.monitorDb > -59.5;
  ramp(N.monPre.gain, open && src === 'pre' ? 1 : 0, 0.02);
  ramp(N.monFx.gain, open && src === 'postFx' ? 1 : 0, 0.02);
  $$('#monSeg button').forEach((b) => {
    const on = b.dataset.src === src;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const seg = $('#monSeg');
  if (seg) seg.classList.toggle('idle', !open);
}

function syncInput() {
  if (!N.ready) return;
  ramp(N.inputGain.gain, state.input.mute ? 0 : dbToGain(state.input.gain), 0.015);
  const muted = state.input.monitorDb <= -59.5;
  if (!muted) state.input.monitorLevel = state.input.monitorDb;
  ramp(N.monitorGain.gain, muted ? 0 : dbToGain(state.input.monitorDb), 0.03);
  const mon = $('#monitorOn');
  if (mon) mon.checked = !muted;
  syncMonitor();
  if (KNOBS.input && KNOBS.input.monitorDb) KNOBS.input.monitorDb.set(state.input.monitorDb, true);
  if (KNOBS.transport && KNOBS.transport.monitorDb) KNOBS.transport.monitorDb.set(state.input.monitorDb, true);
}

const isCutType = (spec) => spec.type === 'highpass' || spec.type === 'lowpass';
const eqStageCount = (band) => clamp(Math.round((band.slope || 12) / 12), 1, EQ_MAX_STAGES);

function eqStageQ(band, spec, i) {
  if (!isCutType(spec)) return clamp(band.q, 0.05, 30);
  const n = eqStageCount(band);
  const w = BUTTER_Q[n] || BUTTER_Q[1];
  return clamp(clamp(band.q, 0.3, 12) * (w[i] / 0.7071), 0.05, 30);
}

/* Web Audio reads Q in *decibels* for lowpass/highpass (a spec quirk), so a
   linear Q has to be converted before it reaches the node — otherwise every
   cut filter is mistuned by 10^(Q/20) */
const qToNode = (spec, qLin) => (isCutType(spec) ? 20 * Math.log10(Math.max(0.0001, qLin)) : qLin);

function eqFilterFor(band, stages) {
  const spec = EQ_SPEC.find((s) => s.id === band.id);
  const cut = isCutType(spec);
  const used = band.on === false ? 0 : eqStageCount(band);
  stages.forEach((node, i) => {
    if (i < used) {
      node.type = spec.type;
      ramp(node.frequency, band.freq, 0.015);
      ramp(node.Q, qToNode(spec, eqStageQ(band, spec, i)), 0.015);
      ramp(node.gain, cut ? 0 : band.gain, 0.02);
    } else if (node.type !== 'peaking' || node.gain.value !== 0) {
      node.type = 'peaking';
      ramp(node.frequency, 1000, 0.015); ramp(node.Q, 1, 0.015); ramp(node.gain, 0, 0.015);
    }
  });
}

function syncEq() {
  if (!N.ready) return;
  state.eq.bands.forEach((b, i) => eqFilterFor(b, N.eq.stages[i]));
  ramp(N.eq.wet.gain, state.eq.on ? 1 : 0, 0.02);
  ramp(N.eq.dry.gain, state.eq.on ? 0 : 1, 0.02);
  eqDirty = true;
}

function syncComp() {
  if (!N.ready) return;
  ramp(N.comp.wet.gain, state.comp.on ? 1 : 0, 0.02);
  ramp(N.comp.dry.gain, state.comp.on ? 0 : 1, 0.02);
  if (state.worklets) {
    N.comp.node.port.postMessage({
      type: 'params',
      params: {
        threshold: state.comp.threshold, ratio: state.comp.ratio, knee: state.comp.knee,
        attack: state.comp.attack / 1000, release: state.comp.release / 1000,
        makeup: state.comp.makeup, mix: state.comp.mix / 100, lookahead: state.comp.lookahead
      }
    });
  } else {
    N.comp.node.threshold.value = state.comp.threshold;
    N.comp.node.ratio.value = state.comp.ratio;
    N.comp.node.knee.value = state.comp.knee;
    N.comp.node.attack.value = state.comp.attack / 1000;
    N.comp.node.release.value = state.comp.release / 1000;
  }
  /* the worklet applies threshold/makeup internally, so the external trim stays at unity */
  ramp(N.comp.makeup.gain, state.worklets ? 1 : dbToGain(state.comp.makeup) * (state.comp.mix / 100), 0.03);
}

function syncDrive() {
  if (!N.ready) return;
  ramp(N.drive.wet.gain, state.drive.on ? 1 : 0, 0.02);
  ramp(N.drive.dry.gain, state.drive.on ? 0 : 1, 0.02);
  if (state.worklets) {
    N.drive.node.port.postMessage({
      type: 'params',
      params: {
        drive: state.drive.drive, tone: state.drive.tone, bias: state.drive.bias,
        mix: state.drive.mix / 100, output: state.drive.output, character: state.drive.character
      }
    });
  } else {
    const k = 400, c = new Float32Array(k), d = dbToGain(state.drive.drive), ch = state.drive.character / 100;
    for (let i = 0; i < k; i++) {
      const x = (i / (k - 1)) * 2 - 1;
      const s = Math.tanh(x * d) * (1 - ch) + clamp(x * d, -1, 1) * ch;
      c[i] = s;
    }
    N.drive.node.curve = c;
    ramp(N.drive.trim.gain, dbToGain(state.drive.output) * (state.drive.mix / 100), 0.03);
  }
}

function syncDelay() {
  if (!N.ready) return;
  const dl = N.delay, t = tNow();
  const sec = delaySeconds();
  dl.L.delayTime.setTargetAtTime(sec, t, 0.04);
  dl.R.delayTime.setTargetAtTime(sec, t, 0.04);
  const fb = clamp(state.delay.feedback, 0, 0.92);
  dl.fbL.gain.setTargetAtTime(fb, t, 0.03);
  dl.fbR.gain.setTargetAtTime(fb, t, 0.03);
  const pp = !!state.delay.pingPong;
  dl.selfL.gain.setTargetAtTime(pp ? 0 : 1, t, 0.02);
  dl.selfR.gain.setTargetAtTime(pp ? 0 : 1, t, 0.02);
  dl.crossL.gain.setTargetAtTime(pp ? 1 : 0, t, 0.02);
  dl.crossR.gain.setTargetAtTime(pp ? 1 : 0, t, 0.02);
  dl.inR.gain.setTargetAtTime(pp ? 0 : 1, t, 0.02);
  dl.dampL.frequency.setTargetAtTime(clamp(state.delay.damping, 400, 20000), t, 0.03);
  dl.dampR.frequency.setTargetAtTime(clamp(state.delay.damping, 400, 20000), t, 0.03);
  dl.hpL.frequency.setTargetAtTime(clamp(state.delay.lowCut, 20, 2000), t, 0.03);
  dl.hpR.frequency.setTargetAtTime(clamp(state.delay.lowCut, 20, 2000), t, 0.03);
  const width = clamp(state.delay.width, 0, 1);
  dl.wL.gain.setTargetAtTime(1, t, 0.02);
  dl.wR.gain.setTargetAtTime(lerp(0.35, 1, width), t, 0.02);
  dl.wob.gain.setTargetAtTime(state.delay.wobble * 0.0022, t, 0.05);
  dl.wet.gain.setTargetAtTime(state.delay.on ? clamp(state.delay.mix, 0, 0.9) : 0, t, 0.03);
}

function syncReverb(key) {
  if (!N.ready) return;
  const rv = N.reverb;
  rv.pre.delayTime.setTargetAtTime(clamp(state.reverb.preDelay / 1000, 0, 0.4), tNow(), 0.05);
  rv.hp.frequency.setTargetAtTime(clamp(state.reverb.lowCut, 20, 2000), tNow(), 0.05);
  rv.lp.frequency.setTargetAtTime(clamp(state.reverb.highCut, 500, 20000), tNow(), 0.05);
  rv.wet.gain.setTargetAtTime(state.reverb.on ? clamp(lerp(0, 1.4, state.reverb.mix), 0, 1.2) * dbToGain(state.reverb.trim) : 0, tNow(), 0.04);
  if (key && key !== 'mix' && key !== 'preDelay' && key !== 'lowCut' && key !== 'highCut') scheduleIR();
}

function scheduleIR() {
  if (isLite()) {
    if (N.reverb && N.reverb.conv) N.reverb.conv.buffer = null;
    drawIR();
    return;
  }
  clearTimeout(irTimer);
  irTimer = setTimeout(() => {
    if (!N.ctx) return;
    try {
      const buf = makeImpulse(N.ctx, state.reverb);
      N.reverb.conv.buffer = buf;
      drawIR();
      const el = $('#irInfo');
      if (el) el.textContent = `IR ${buf.duration.toFixed(2)} s · ${buf.length} taps · generated at ${Math.round(N.ctx.sampleRate / 1000)} kHz`;
    } catch (e) { /* ignore */ }
  }, 110);
}

function syncTone() {
  if (!N.ready) return;
  const t = tNow(), f = toneFreq();
  N.toneOsc.frequency.setTargetAtTime(f, t, 0.014);
  N.toneSubOsc.frequency.setTargetAtTime(Math.max(24, f / 2), t, 0.014);
  ramp(N.toneSub.gain, clamp(state.tone.sub, 0, 1) * 0.7, 0.03);
  const muted = state.tone.volume <= -59.5;
  ramp(N.toneGain.gain, state.tone.on && !muted ? dbToGain(state.tone.volume) : 0, 0.03);
  const ro = $('#toneReadout');
  if (ro) {
    ro.textContent = toneLabel();
    ro.classList.toggle('off', !state.tone.on);
  }
  $$('#noteGrid .notebtn').forEach((b, i) => b.classList.toggle('active', i === state.tone.note));
}

function syncMetro() {
  if (!N.ready) return;
  if (state.metro.on || rec.counting) metro.start(); else metro.stop();
  /* only rebuild the dots when the beat count actually changed —
     rebuilding on every BPM nudge cleared the dots mid-flash */
  const n = sig().n;
  const host = $('#beatDots');
  if (host && host.children.length !== n) buildBeatDots(n);
  if (state.delay.sync) syncDelay();
  metro.retimePending();
}

function syncAll(first) {
  syncInput(); syncEq(); syncComp(); syncDrive(); syncDelay(); syncTone();
  if (first) scheduleIR(); else syncReverb();
  syncMetro();
}

function applyParam(group, key, value) {
  const s = state[group];
  if (!s) return;
  s[key] = value;
  switch (group) {
    case 'input': syncInput(); break;
    case 'comp': syncComp(); break;
    case 'drive': syncDrive(); break;
    case 'delay': syncDelay(); break;
    case 'reverb': syncReverb(key); break;
    case 'track': syncTrack(); break;
    case 'metro':
      if (key === 'bpm' || key === 'signature' || key === 'subdivision' || key === 'on') syncMetro();
      if (key === 'bpm' && state.delay.sync) syncDelay();
      break;
    case 'tone': syncTone(); break;
  }
}

/* ── impulse response synthesis ─────────────────────────────────── */
function makeImpulse(ctx, p) {
  const sr = ctx.sampleRate;
  const decay = clamp(p.decay, 0.1, 12);
  const seconds = Math.min(12, decay * 1.45 + 0.06);
  const len = Math.max(512, Math.round(seconds * sr));
  const buf = ctx.createBuffer(2, len, sr);
  const tau = decay / 6.907755;
  const seed = (Math.round(decay * 977) ^ Math.round(p.damping) ^ (Math.round(p.size * 613) << 3) ^ (Math.round(p.diffusion * 271) << 7) ^ Math.round(p.highCut)) >>> 0;
  const chans = [new Float32Array(len), new Float32Array(len)];

  for (let ch = 0; ch < 2; ch++) {
    const rnd = mulberry32((seed + ch * 7919 + 1) >>> 0);
    const d = chans[ch];
    const dampTop = clamp(p.damping, 300, sr * 0.45);
    const hpF = clamp(p.lowCut, 20, sr * 0.2);
    const hpCoef = Math.exp(-TAU * hpF / sr);
    let z1 = 0, z2 = 0, hpPrev = 0, hpOut = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const frac = clamp(t / (decay * 1.15), 0, 1);
      const cut = dampTop * Math.pow(0.26, frac);
      const a = 1 - Math.exp(-TAU * cut / sr);
      const white = rnd() * 2 - 1;
      z1 += a * (white - z1);
      z2 += a * (z1 - z2);
      hpOut = hpCoef * (hpOut + z2 - hpPrev); hpPrev = z2;
      const env = Math.exp(-t / Math.max(0.004, tau));
      // slight diffusion shimmer (denser early tail)
      const shimmer = 1 - clamp(p.diffusion, 0, 1) * 0.35 * Math.exp(-t / (tau * 0.25));
      d[i] = hpOut * env * (0.75 + 0.25 * Math.sin(t * 37.1 + ch)) * shimmer;
    }
    // discrete early reflections
    const erCount = 5 + Math.round(p.size * 14);
    const spread = 0.003 + p.size * 0.05;
    const erGain = (1 - clamp(p.diffusion, 0, 1) * 0.5) * (0.55 + p.size * 0.45);
    for (let k = 0; k < erCount; k++) {
      const tt = 0.0005 + rnd() * spread * (1 + k * 0.3);
      const idx = Math.round(tt * sr) + (ch ? Math.round(rnd() * 0.0009 * sr) : 0);
      if (idx < len) {
        const amp = (0.3 + rnd() * 0.7) * (rnd() > 0.5 ? 1 : -1) * erGain * Math.exp(-tt / Math.max(0.02, tau * 0.7));
        d[idx] += amp;
      }
    }
  }

  // stereo width (mid/side blend)
  const w = clamp(p.width, 0, 1);
  if (w < 0.999) {
    const a = chans[0], b = chans[1];
    for (let i = 0; i < len; i++) { const m = (a[i] + b[i]) * 0.5; a[i] = lerp(m, a[i], w); b[i] = lerp(m, b[i], w); }
  }

  // energy-normalise, then peak-safe
  let energy = 0, peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const d = chans[ch];
    for (let i = 0; i < len; i++) { energy += d[i] * d[i]; const a = Math.abs(d[i]); if (a > peak) peak = a; }
  }
  let scale = energy > 1e-9 ? Math.sqrt(0.35 / energy) : 1;
  if (peak * scale > 0.92) scale = 0.92 / Math.max(peak, 1e-9);
  for (let ch = 0; ch < 2; ch++) {
    const d = chans[ch], out = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) out[i] = d[i] * scale;
  }
  return buf;
}

/* ── session helpers ───────────────────────────────────────────── */
function buildBeatDots(n) {
  const host = $('#beatDots');
  if (!host) return;
  dotOffAt.clear();
  host.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const d = document.createElement('span');
    d.className = 'beatdot' + (i === 0 ? ' accent' : '');
    d.dataset.beat = i;
    host.appendChild(d);
  }
}

function clickBuffer(ctx) {
  if (clickNoise) return clickNoise;
  const len = Math.round(ctx.sampleRate * 0.04);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  const rnd = mulberry32(0xC0FFEE);
  for (let i = 0; i < len; i++) d[i] = (rnd() * 2 - 1) * Math.pow(1 - i / len, 6);
  clickNoise = b;
  return b;
}

function scheduleClick(t, accent, isSub) {
  const ctx = N.ctx;
  if (!ctx || !N.metroBus) return;
  const v = state.metro.volume * (isSub ? 0.45 : 1) * (accent ? 1 : 0.72);
  const sound = state.metro.sound;

  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  const base = sound === 'wood' ? 950 : sound === 'beep' ? 1760 : 1320;
  const f = accent ? base * 1.34 : base;
  osc.type = sound === 'wood' ? 'triangle' : 'sine';
  osc.frequency.setValueAtTime(f, t);
  if (sound === 'wood') osc.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.055);
  const dec = sound === 'wood' ? 0.07 : sound === 'beep' ? 0.05 : 0.032;
  env.gain.setValueAtTime(0.0001, t);
  env.gain.linearRampToValueAtTime(Math.max(0.001, v * 0.55), t + 0.0015);
  env.gain.exponentialRampToValueAtTime(0.0004, t + dec);
  osc.connect(env).connect(N.metroBus);
  osc.start(t); osc.stop(t + dec + 0.02);
  metro.live.add(osc);
  osc.onended = () => metro.live.delete(osc);

  if (sound !== 'beep') {
    const nb = ctx.createBufferSource();
    nb.buffer = clickBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = accent ? 3400 : 2400; bp.Q.value = 1.1;
    const ng = ctx.createGain();
    /* 0.8 ms attack — a sample-exact onset can spit on some devices */
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(Math.max(0.001, v * 0.5), t + 0.0008);
    ng.gain.exponentialRampToValueAtTime(0.0003, t + 0.014);
    nb.connect(bp).connect(ng).connect(N.metroBus);
    nb.start(t); nb.stop(t + 0.03);
    metro.live.add(nb);
    nb.onended = () => metro.live.delete(nb);
  }
}

/* ── metronome scheduler ────────────────────────────────────────
   Chris-Wilson style lookahead scheduler on the audio clock.
   Tempo / signature / subdivision are read live on every iteration,
   so a change applies from the very next click with the grid phase
   untouched — the click, the beat dots and the count-in number are
   all derived from this one grid and can never drift apart.        */
const METRO_LOOKAHEAD = 0.2;   /* schedule this far ahead (s) — 8x the timer tick */
const METRO_TIMER = 25;        /* scheduler wake-up interval (ms) */
const metro = {
  running: false, timer: null, nextTime: 0, subIdx: 0, beatIdx: 0,
  queue: [], live: new Set(), visCursor: 0,
  subDiv() { return clamp(state.metro.subdivision | 0, 1, 4); },
  start() {
    if (this.running || !N.ctx) return;
    this.running = true; this.subIdx = 0; this.beatIdx = 0;
    this.queue.length = 0; this.visCursor = 0;
    this.nextTime = N.ctx.currentTime + 0.08;
    this.loop();
  },
  stop() {
    this.running = false;
    clearTimeout(this.timer); this.timer = null;
    this.queue.length = 0; this.visCursor = 0;
    /* cancel clicks already scheduled into the future — without this,
       up to one lookahead window of ticks rings out after stop */
    for (const src of this.live) {
      try { src.stop(); } catch (e) {}
      try { src.disconnect(); } catch (e) {}
    }
    this.live.clear();
    clearBeatDots();
  },
  loop() {
    if (!this.running || !N.ctx) return;
    const ctx = N.ctx;
    /* stall guard: if the main thread was blocked longer than the
       lookahead (tab switch, WAV export, GC pause), nextTime is in
       the past. Fast-forward along the grid instead of scheduling a
       burst of stale clicks that would all fire at once. */
    if (this.nextTime < ctx.currentTime - 0.02) this.resync(ctx.currentTime + 0.06);
    const sub = this.subDiv();
    while (this.nextTime < ctx.currentTime + METRO_LOOKAHEAD) {
      const isBeat = this.subIdx === 0;
      const accent = isBeat && this.beatIdx % sig().n === 0;
      scheduleClick(this.nextTime, accent, !isBeat);
      this.queue.push({ t: this.nextTime, beat: this.beatIdx % sig().n, accent, isBeat });
      this.nextTime += secPerBeat() / sub;
      this.subIdx++;
      if (this.subIdx >= sub) { this.subIdx = 0; this.beatIdx++; }
    }
    /* prune played entries only — never drop a future click */
    if (this.queue.length > 128) {
      const cut = ctx.currentTime - 0.5;
      let drop = 0;
      while (drop < this.queue.length && this.queue[drop].t < cut) drop++;
      if (drop) { this.queue.splice(0, drop); this.visCursor = Math.max(0, this.visCursor - drop); }
    }
    checkPendingStart();
    this.timer = setTimeout(() => this.loop(), METRO_TIMER);
  },
  /* advance the grid to the first step at/after `at` without scheduling */
  resync(at) {
    if (!this.running) return;
    const sub = this.subDiv();
    const step = secPerBeat() / sub;
    if (step <= 0) return;
    let guard = 0;
    while (this.nextTime < at && guard++ < 100000) {
      this.nextTime += step;
      this.subIdx++;
      if (this.subIdx >= sub) { this.subIdx = 0; this.beatIdx++; }
    }
    const cut = N.ctx.currentTime - 0.05;
    let drop = 0;
    while (drop < this.queue.length && this.queue[drop].t < cut) drop++;
    if (drop) { this.queue.splice(0, drop); this.visCursor = Math.max(0, this.visCursor - drop); }
  },
  /* next downbeat at or after `after` (seconds, ctx clock). Already-
     scheduled clicks are checked first, so a downbeat that is queued
     a few ms away is never skipped for a whole extra bar. */
  nextBarFrom(after) {
    if (!this.running) return after;
    for (const q of this.queue) {
      if (q.accent && q.t >= after) return q.t;
    }
    const sub = this.subDiv();
    const step = secPerBeat() / sub;
    const n = sig().n;
    let t = this.nextTime, beat = this.beatIdx, subIdx = this.subIdx;
    for (let i = 0; i < 4096; i++) {
      if (subIdx === 0 && beat % n === 0 && t >= after) return t;
      t += step; subIdx++;
      if (subIdx >= sub) { subIdx = 0; beat++; }
    }
    return after;
  },
  /* exact number of beat clicks in (now, at] on the live grid — the
     count-in number is derived from the clicks themselves, so it
     changes on the very sample the click sounds */
  beatsUntil(at) {
    if (!this.running || !N.ctx) return 0;
    const now = N.ctx.currentTime;
    let count = 0;
    for (const q of this.queue) {
      if (q.isBeat && q.t > now && q.t <= at + 1e-6) count++;
    }
    const sub = this.subDiv();
    const step = secPerBeat() / sub;
    let t = this.nextTime, subIdx = this.subIdx;
    for (let i = 0; i < 8192 && t <= at + 1e-6; i++) {
      if (subIdx === 0 && t > now) count++;
      t += step; subIdx++;
      if (subIdx >= sub) subIdx = 0;
    }
    return count;
  },
  /* tempo / signature changed mid count-in: re-anchor the pending
     record start onto the new grid so number, clicks and capture
     stay locked together */
  retimePending() {
    if (!rec.pending || !N.ctx || !this.running) return;
    const bars = state.metro.countInBars | 0;
    rec.pending.at = this.nextBarFrom(N.ctx.currentTime + 0.06) + bars * barDur();
  }
};
function clearBeatDots() {
  $$('#beatDots .beatdot').forEach((d) => d.classList.remove('on'));
  dotOffAt.clear();
}

function checkPendingStart() {
  if (!rec.pending || !N.ctx) return;
  if (N.ctx.currentTime >= rec.pending.at - 0.25) {
    sendRecStart(rec.pending.at);
    rec.pending = null;
  }
}

/* ── recording ────────────────────────────────────────────────── */
const rec = {
  active: false, counting: false, pending: null, countAt: 0, t0: 0, chans: 2, chanData: [[], []], frames: 0, finalizing: false
};
const meter = { gr: 0, peakIn: 0, peakOut: 0, holdIn: 0, holdOut: 0 };

/* ═══════════════════ backing track (wav / mp3 / midi) ═══════════════════ */
let trackBuf = null, trackSrc = null, trackT0 = 0, trackAutoStarted = false, trackLoading = false, trackFileRef = null, trackFade = null;

const fmtClock = (sec) => {
  const s = Math.max(0, sec | 0);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

function syncTrack() {
  if (!N.ready) return;
  ramp(N.trackGain.gain, trackSrc ? dbToGain(state.track.volume) : 0, 0.02);
  const btn = $('#btnTrackPlay');
  if (btn) {
    btn.disabled = !trackBuf;
    btn.textContent = trackSrc ? '■ Stop' : '▶ Play';
    btn.classList.toggle('on', !!trackSrc);
  }
  const clr = $('#btnTrackClear');
  if (clr) clr.disabled = !trackBuf;
  const nm = $('#trackName');
  if (nm) {
    nm.textContent = trackLoading ? 'Rendering…' : (state.track.name || 'No backing track');
    nm.classList.toggle('dim', !state.track.name);
  }
  const meta = $('#trackMeta');
  if (meta) meta.textContent = state.track.kind
    ? `${state.track.kind} · ${fmtClock(state.track.dur)}${state.track.kind === 'MIDI' ? ' · synthesised' : ''}`
    : 'wav · mp3 · midi';
  const bar = $('#trackBar');
  if (bar) bar.classList.toggle('playing', !!trackSrc);
}

function updateTrackTime() {
  const el = $('#trackTime');
  if (!el) return;
  const dur = state.track.dur || 0;
  let pos = 0;
  if (trackSrc && N.ctx) {
    pos = N.ctx.currentTime - trackT0;
    if (state.track.loop && dur) pos = pos % dur;
    pos = clamp(pos, 0, dur);
  }
  el.textContent = `${fmtClock(pos)} / ${fmtClock(dur)}`;
}

function stopTrack() {
  const src = trackSrc, g = trackFade;
  trackSrc = null; trackFade = null;
  state.track.on = false;
  if (src) {
    src.onended = null;
    fadeStop(src, g, 0.04);        /* 40 ms tail — no pop, no ringing */
  }
  syncTrack();
}

function playTrack(when) {
  if (!trackBuf || !N.ready) return;
  stopTrack();
  const src = N.ctx.createBufferSource();
  src.buffer = trackBuf;
  src.loop = !!state.track.loop;
  const at = Math.max(N.ctx.currentTime + 0.03, when || 0);
  const g = fadeSrc(src, N.trackGain, 0.025, at);
  src.start(at);
  trackFade = g;
  src.onended = () => {
    try { g.disconnect(); } catch (e) {}
    if (trackSrc === src) { trackSrc = null; trackFade = null; state.track.on = false; syncTrack(); }
  };
  trackSrc = src;
  trackT0 = at;
  state.track.on = true;
  syncTrack();
}

function setTrackBuffer(buf, kind, name) {
  trackBuf = buf;
  queueMicPolicy();
  state.track.kind = kind;
  state.track.name = name;
  state.track.dur = buf.duration;
  syncTrack();
  updateTrackTime();
}

/* ── Standard MIDI file → AudioBuffer (tiny oscillator renderer) ── */
function parseMidi(data) {
  const dv = new DataView(data);
  let p = 0;
  const tag = () => { let s = ''; for (let i = 0; i < 4; i++) s += String.fromCharCode(dv.getUint8(p + i)); p += 4; return s; };
  if (dv.byteLength < 14 || tag() !== 'MThd') throw new Error('Not a MIDI file');
  const hdrLen = dv.getUint32(p); p += 4;
  const ntrks = dv.getUint16(p + 2);
  const div = dv.getUint16(p + 4);
  p += hdrLen;
  const ppq = (div & 0x8000) ? 96 : (div || 96);
  const tempos = [{ tick: 0, us: 500000 }];
  const notes = [];
  let maxTick = 0, guard = 0;
  try {
  while (p + 8 <= dv.byteLength && guard++ < 512) {
    const id = tag();
    const len = dv.getUint32(p); p += 4;
    if (id !== 'MTrk') { p += len; continue; }
    const end = Math.min(p + len, dv.byteLength);
    let tick = 0, running = 0;
    const open = {};
    while (p < end) {
      if (p + 1 > end) break;
      let delta = 0, b;
      do { b = dv.getUint8(p++); delta = (delta << 7) | (b & 0x7f); } while (b & 0x80);
      tick += delta;
      let st = dv.getUint8(p);
      if (st & 0x80) p++; else st = running;
      running = st;
      if (st === 0xff) {
        const meta = dv.getUint8(p++);
        let l = 0;
        do { b = dv.getUint8(p++); l = (l << 7) | (b & 0x7f); } while (b & 0x80);
        if (meta === 0x51 && l === 3) {
          tempos.push({ tick, us: (dv.getUint8(p) << 16) | (dv.getUint8(p + 1) << 8) | dv.getUint8(p + 2) });
        }
        p += l;
      } else if (st === 0xf0 || st === 0xf7) {
        let l = 0;
        do { b = dv.getUint8(p++); l = (l << 7) | (b & 0x7f); } while (b & 0x80);
        p += l;
      } else {
        const hi = st & 0xf0, ch = st & 0x0f;
        if (hi === 0x90 || hi === 0x80) {
          const note = dv.getUint8(p), vel = dv.getUint8(p + 1); p += 2;
          const key = (ch << 8) | note;
          if (hi === 0x90 && vel > 0) open[key] = { tick, vel };
          else if (open[key]) { notes.push({ note, ch, vel: open[key].vel, t0: open[key].tick, t1: tick }); delete open[key]; }
        } else if (hi === 0xc0 || hi === 0xd0) p += 1;
        else p += 2;
      }
    }
    for (const key in open) {
      notes.push({ note: +key & 0xff, ch: (+key >> 8) & 0x0f, vel: open[key].vel, t0: open[key].tick, t1: tick });
    }
    maxTick = Math.max(maxTick, tick);
    p = end;
  }
  } catch (e) { /* damaged event stream — keep what parsed cleanly */ }
  tempos.sort((a, b) => a.tick - b.tick);
  return { notes, tempos, ppq, maxTick };
}

async function renderMidi(data, sr, name) {
  const { notes, tempos, ppq } = parseMidi(data);
  const time = (tick) => {
    let t = 0, last = 0, us = 500000;
    for (const e of tempos) {
      if (e.tick > tick) break;
      t += ((e.tick - last) / ppq) * (us / 1e6);
      last = e.tick; us = e.us;
    }
    return t + ((tick - last) / ppq) * (us / 1e6);
  };
  const ev = [];
  for (const n of notes) {
    if (n.ch === 9) continue;                     /* skip percussion */
    const t0 = time(n.t0), t1 = Math.max(time(n.t1), t0 + 0.04);
    ev.push({ f: 440 * Math.pow(2, (n.note - 69) / 12), t0, t1, v: clamp(n.vel / 127, 0.05, 1) });
    if (ev.length >= 4000) break;                 /* keep the render snappy */
  }
  if (!ev.length) throw new Error('This MIDI file has no playable notes');
  /* how many voices overlap at the busiest moment → one sane master gain */
  const marks = [];
  ev.forEach((e) => { marks.push([e.t0, 1], [e.t1, -1]); });
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, poly = 1;
  marks.forEach((m) => { cur += m[1]; poly = Math.max(poly, cur); });
  const gain = Math.min(0.7, 1.5 / Math.sqrt(poly));
  const dur = Math.max(...ev.map((e) => e.t1)) + 1.0;
  const oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const bus = oc.createGain(); bus.gain.value = gain;
  const lp = oc.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7200; lp.Q.value = 0.5;
  const hp = oc.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 32;
  bus.connect(lp).connect(hp).connect(oc.destination);
  for (const e of ev) {
    const osc = oc.createOscillator();
    const sub = oc.createOscillator();
    osc.type = 'triangle'; sub.type = 'sine';
    osc.frequency.value = e.f; sub.frequency.value = e.f;
    const g = oc.createGain();
    const subG = oc.createGain(); subG.gain.value = 0.35;
    const peak = 0.16 * e.v;
    const a = 0.008, d = 0.16, rel = 0.22;
    const hold = Math.max(e.t0 + a + d, e.t1);
    g.gain.setValueAtTime(0.0001, e.t0);
    g.gain.linearRampToValueAtTime(peak, e.t0 + a);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.55), e.t0 + a + d);
    g.gain.setValueAtTime(Math.max(0.0002, peak * 0.55), hold);
    g.gain.exponentialRampToValueAtTime(0.0001, hold + rel);
    osc.connect(g); sub.connect(subG).connect(g);
    g.connect(bus);
    osc.start(e.t0); sub.start(e.t0);
    osc.stop(hold + rel + 0.02); sub.stop(hold + rel + 0.02);
  }
  const buffer = await oc.startRendering();
  return { buffer, notes: ev.length };
}

async function loadTrackFile(file) {
  if (!file) return;
  trackFileRef = file;
  trackLoading = true; syncTrack();
  try {
    await ensureEngine();
    const isMidi = /\.(mid|midi)$/i.test(file.name) || /midi/.test(file.type || '');
    let buf, kind;
    if (isMidi) {
      const data = await file.arrayBuffer();
      const out = await renderMidi(data, N.ctx.sampleRate, file.name);
      buf = out.buffer; kind = 'MIDI';
    } else {
      const data = await file.arrayBuffer();
      buf = await N.ctx.decodeAudioData(data);       /* wav, mp3, ogg, flac, m4a… */
      kind = (file.type && file.type.split('/')[1] ? file.type.split('/')[1] : (file.name.split('.').pop() || 'audio')).toUpperCase();
    }
    stopTrack();
    trackAutoStarted = false;
    setTrackBuffer(buf, kind, file.name.replace(/\.[^.]+$/, ''));
    toast(`Backing track · ${file.name} · ${fmtClock(buf.duration)}`);
  } catch (err) {
    toast('Could not load track — ' + (err && err.message ? err.message : err), true);
  } finally {
    trackLoading = false;
    syncTrack();
  }
}

let monitorBusy = false;
async function setMonitor(on, opts = {}) {
  if (on && isLite()) {   /* lite has no monitor path at all */
    state.input.monitorDb = -60;
    const cb0 = $('#monitorOn');
    if (cb0) cb0.checked = false;
    syncInput();
    return false;
  }
  const cb = $('#monitorOn');
  if (on && monitorBusy) return;
  let ok = !!on;
  if (on) {
    monitorBusy = true;
    try {
      await ensureEngine();
      if (!stream) await armInput();          /* monitoring needs a live input */
      state.input.monitorDb = state.input.monitorLevel > -59.5 ? state.input.monitorLevel : -4;
    } catch (err) {
      ok = false;
      state.input.monitorDb = -60;
      if (!opts.quiet) toast('Microphone unavailable — monitoring stays off');
    } finally {
      monitorBusy = false;
    }
  } else {
    state.input.monitorDb = -60;
  }
  if (cb) cb.checked = ok;
  ['input', 'transport', 'monitor'].forEach((g) => {
    if (KNOBS[g] && KNOBS[g].monitorDb) KNOBS[g].monitorDb.set(state.input.monitorDb, true);
  });
  syncInput();
  if (ok && !opts.quiet) toast('Monitoring · ' + monitorLabel() + ' · ' + Math.round(state.input.monitorDb) + ' dB');
  return ok;
}

/* Anything the app itself plays (click, tone, backing track) can still be
   picked up by the microphone in the room. 'auto' asks the browser for echo
   cancellation exactly while one of those is running, so the take stays
   clean, and leaves the mic raw when nothing is playing. */
function cleanMicNeeded() {
  if (state.input.echo === 'on') return true;
  if (state.input.echo === 'off') return false;
  return !!(state.metro.on || state.tone.on || state.track.on || trackSrc);
}
let micPolicyTimer = 0;
function queueMicPolicy() { clearTimeout(micPolicyTimer); micPolicyTimer = setTimeout(applyMicPolicy, 140); }
function applyMicPolicy() {
  if (!stream || rec.active || rec.pending) return;      /* never swap the mic mid-take */
  const want = cleanMicNeeded();
  if (want === !!state.input.micClean) return;
  armInput(true).catch(() => {});
}
function syncMicUI() {
  const sel = $('#selEcho');
  if (sel) {
    sel.value = state.input.echo;
    sel.title = 'Echo cancellation removes anything the app itself plays — metronome, reference tone, backing track — from the microphone signal';
  }
  const hint = $('#inputHint');
  if (hint && stream) {
    const now = !!state.input.micClean;
    hint.innerHTML = now
      ? 'Click-free mic: <b>echo cancel on</b> — the click, tone and backing track are cancelled out of the room sound, and never enter the record path at all. Headphones still give the cleanest take.'
      : 'Raw mic: <b>echo cancel off</b> — use headphones, or the click and tone can bleed into the take through the room. Neither ever enters the record path directly.';
  }
}

async function armInput(force) {
  await ensureEngine();
  if (stream && !force) return stream;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('getUserMedia unavailable');
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  const clean = cleanMicNeeded();       /* cancel the app's own output at the mic */
  const base = {
    echoCancellation: clean, noiseSuppression: clean, autoGainControl: false,
    channelCount: state.input.channels === 2 ? 2 : 1, sampleRate: sessionRate(), latency: 0
  };
  if (state.input.device) base.deviceId = { exact: state.input.device };
  let s;
  try { s = await navigator.mediaDevices.getUserMedia({ audio: base, video: false }); }
  catch (e1) {
    try { s = await navigator.mediaDevices.getUserMedia({ audio: state.input.device ? { deviceId: { exact: state.input.device } } : true, video: false }); }
    catch (e2) { throw e2; }
  }
  stream = s;
  let applied = clean;                  /* read back what the browser really gave us */
  try {
    const st = s.getAudioTracks()[0] && s.getAudioTracks()[0].getSettings();
    if (st && typeof st.echoCancellation === 'boolean') applied = st.echoCancellation;
  } catch (e) {}
  state.input.micClean = applied;
  if (N.srcNode) { try { N.srcNode.disconnect(); } catch (e) {} }
  N.srcNode = N.ctx.createMediaStreamSource(stream);
  N.srcNode.connect(N.inputGain);
  N.ctx.resume();
  const dot = $('#dotEngine');
  if (dot) dot.classList.add('live');
  $('#chipEngine').textContent = 'Engine live';
  $('#srcTag').textContent = state.input.channels === 2 ? 'mic · st' : 'mic · mono';
  setBadge('armed');
  syncMicUI();
  listDevices();
  return stream;
}

async function listDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const inputs = devs.filter((d) => d.kind === 'audioinput');
    const sel = $('#selDevice');
    const cur = sel.value;
    sel.innerHTML = '<option value="">Default input</option>' +
      inputs.map((d, i) => `<option value="${d.deviceId}">${(d.label || 'Input ' + (i + 1)).replace(/</g, '&lt;')}</option>`).join('');
    if (cur) sel.value = cur;
  } catch (e) {}
}

function sendRecStart(at) {
  if (!N.recNode) return;
  scope.mode = 'live';
  rec.frames = 0;
  rec.chanData = [[], []];
  if (state.worklets && N.recNode && N.recNode.port) {
    N.recNode.port.postMessage({ type: 'start', at, channels: state.input.channels });
  }
  rec.active = true;
  rec.t0 = at;
  rec.counting = false;
  rec.countAt = at;   /* keep the count-in overlay up until the downbeat itself */
  setRecordUI(true);
  /* the backing track starts on the very sample the capture starts */
  if (trackBuf && !trackSrc) { playTrack(at); trackAutoStarted = true; }
  setState('Recording', 'capturing · ' + (state.input.channels === 2 ? 'stereo' : 'mono'));
  setBadge('live');
  /* count-in-only click: keep the final downbeat click, then silence
     the grid — stop() now cancels clicks already scheduled past it */
  if (!state.metro.on) {
    const ms = Math.max(0, (at - N.ctx.currentTime) * 1000) + 120;
    setTimeout(() => { if (!state.metro.on) metro.stop(); }, ms);
  }
}

function computeStartPlan() {
  const ctx = N.ctx;
  /* the count-in is part of the click track: no metronome → record starts instantly */
  const bars = state.metro.on ? (state.metro.countInBars | 0) : 0;
  const needsClick = state.metro.on || bars > 0;
  if (needsClick) metro.start();
  if (!needsClick) return { at: ctx.currentTime + 0.08, bars: 0 };
  /* grab the very next downbeat: the scheduler already looks 160 ms ahead, so the
     first count-in click still lands on time even if it is only a few ms away */
  const grid = metro.running ? metro.nextBarFrom(ctx.currentTime + 0.06) : ctx.currentTime + 0.06;
  return { at: grid + bars * barDur(), bars };
}

async function startRecording() {
  if (rec.active || rec.pending) return;
  if (play.src) stopAudition();
  try { await armInput(!!stream && cleanMicNeeded() !== !!state.input.micClean); }   /* click/tone running → clean mic */
  catch (e) { toast('Microphone access failed — ' + (e && e.message ? e.message : e), true); return; }
  if (!N.recNode) { toast('Recording is not supported in this browser', true); return; }

  const plan = computeStartPlan();
  rec.chans = state.input.channels === 2 ? 2 : 1;
  rec.pending = { at: plan.at };
  rec.counting = plan.bars > 0 || plan.at - N.ctx.currentTime > 0.35;
  $('#btnRecord').classList.add('countin');
  if (rec.counting) setState('Count-in', plan.bars ? `${plan.bars} bar${plan.bars > 1 ? 's' : ''} · ${state.metro.bpm} BPM` : 'pre-roll');
  else setState('Arming', 'starting…');

  /* if the start is within a block, fire immediately */
  checkPendingStart();
  if (state.metro.on || plan.bars > 0) metro.start();
}

function cancelRecording() {
  rec.pending = null;
  rec.countAt = 0;
  rec.counting = false;
  $('#btnRecord').classList.remove('countin');
  if (!state.metro.on) metro.stop();
  if (trackAutoStarted) { stopTrack(); trackAutoStarted = false; }
  setState('Ready', takes.length ? currentTake ? currentTake.name : 'ready' : 'awaiting input');
  setBadge('armed');
  if (!rec.active) $('#timer').textContent = fmtTime(0);
  toast('Count-in cancelled');
}

function stopRecording() {
  if (!rec.active) { if (rec.pending) cancelRecording(); return; }
  rec.active = false;
  rec.counting = false;
  $('#btnRecord').classList.remove('countin');
  if (state.worklets) N.recNode.port.postMessage({ type: 'stop' });
  else finalizeTake();
  if (trackAutoStarted) { stopTrack(); trackAutoStarted = false; }
  if (!state.metro.on) metro.stop();
  queueMicPolicy();
  setState('Finishing', 'writing WAV…');
}

function onRecMessage(e) {
  const d = e.data;
  if (!d) return;
  if (d.type === 'chunk') {
    d.channels.forEach((arr, i) => { if (rec.chanData[i]) rec.chanData[i].push(arr); });
    rec.frames = rec.chanData[0].reduce((a, b) => a + b.length, 0);
  } else if (d.type === 'done') {
    finalizeTake();
  }
}

async function finalizeTake() {
  if (rec.finalizing) return;
  rec.finalizing = true;
  try { await finalizeTakeBody(); }
  catch (e) { console.error('[BHAR] finalizeTake', e && e.stack); toast('Take failed to save — ' + (e && e.message ? e.message : e), true); }
  finally { rec.finalizing = false; }
}

async function finalizeTakeBody() {
  const arrays = [];
  for (let c = 0; c < rec.chans; c++) {
    const list = rec.chanData[c] || [];
    const total = list.reduce((a, b) => a + b.length, 0);
    const merged = new Float32Array(total);
    let o = 0;
    for (const b of list) { merged.set(b, o); o += b.length; }
    arrays.push(merged);
  }
  rec.chanData = [[], []];
  const frames = arrays[0] ? arrays[0].length : 0;
  if (frames < 800) {
    setState('Ready', 'take too short');
    setRecordUI(false);
    toast('Take too short — nothing saved');
    return;
  }
  const rate = sessionRate();
  let chans = arrays;
  try { chans = await resampleTo(arrays, N.ctx.sampleRate, rate); } catch (e) {}
  const take = {
    id: 'take-' + (++takeSeq),
    name: nextTakeName(),
    channels: chans,
    sampleRate: rate,
    frames: chans[0].length,
    duration: chans[0].length / rate,
    depth: state.rec.depth,
    peaks: computePeaks(chans[0], chans[1]),
    createdAt: new Date()
  };
  takes.unshift(take);
  renderTakes();
  setCurrentTake(take);
  setRecordUI(false);
  setState('Ready', `${fmtTime(take.duration, false)} · ${take.channels.length} ch · ${fmtRate(take.sampleRate)}`);
  setBadge('armed');
  $('#timer').textContent = fmtTime(take.duration);
  toast(`Take saved · ${fmtTime(take.duration, false)} · ${fmtRate(take.sampleRate)}`);
}

/* ── take trim ────────────────────────────────────────────────────
   trimIn/trimOut are absolute seconds inside the take; the whole file
   stays in memory so handles can always be dragged back out again  */
function ensureTrim(t) {
  if (!t) return t;
  if (typeof t.trimIn !== 'number') t.trimIn = 0;
  if (typeof t.trimOut !== 'number') t.trimOut = t.duration;
  t.trimIn = clamp(t.trimIn, 0, Math.max(0, t.duration - 0.02));
  t.trimOut = clamp(t.trimOut, t.trimIn + 0.02, t.duration);
  return t;
}
function spanOf(t) {
  ensureTrim(t);
  /* Lite has no trim stage: takes always play, preview and export whole.
     The Pro in/out points stay on the take, so they come back with Pro. */
  if (isLite()) return { a: 0, b: t.duration, len: t.duration, trimmed: false };
  return {
    a: t.trimIn, b: t.trimOut, len: t.trimOut - t.trimIn,
    trimmed: t.trimIn > 0.0015 || t.trimOut < t.duration - 0.0015
  };
}
function syncTrimUI() {
  const bar = $('#trimBar');
  if (!bar) return;
  const t = currentTake;
  bar.hidden = !t || rec.active;
  if (!t) return;
  const sp = spanOf(t);
  $('#trimIn').textContent = 'IN ' + fmtTime(sp.a);
  $('#trimOut').textContent = 'OUT ' + fmtTime(sp.b);
  $('#trimLen').textContent = 'LEN ' + fmtTime(sp.len);
  bar.dataset.trimmed = sp.trimmed ? '1' : '0';
}
function setTrim(a, b, quiet) {
  if (isLite()) return;            /* no trim stage in Lite */
  const t = currentTake;
  if (!t) return;
  ensureTrim(t);
  const min = 0.02;
  if (a !== null && a !== undefined) t.trimIn = clamp(a, 0, t.duration - min);
  if (b !== null && b !== undefined) t.trimOut = clamp(b, t.trimIn + min, t.duration);
  if (t.trimOut < t.trimIn + min) t.trimOut = Math.min(t.duration, t.trimIn + min);
  if (play.src) stopAudition();
  syncTrimUI();
  drawScope();
  updateExportButtons();
  if (!quiet) renderTakes();
}
function stopAudition() {
  const s = play.src, g = play.gain;
  play.src = null; play.gain = null;
  fadeStop(s, g, 0.03);            /* fade out instead of a hard cut */
  play.take = null;
  const timer = $('#timer');
  if (timer) timer.textContent = fmtTime(0);
  setState('Ready', currentTake ? currentTake.name : 'awaiting input');
  renderTakes();
  drawScope();
}
function autoTrimTake() {
  if (isLite()) return;            /* no trim stage in Lite */
  const t = currentTake;
  if (!t) return;
  const th = dbToGain(-50);
  const ch = t.channels, n = ch[0].length;
  const loud = (i) => {
    for (let c = 0; c < ch.length; c++) if (Math.abs(ch[c][i]) > th) return true;
    return false;
  };
  let a = 0, b = n - 1;
  while (a < n && !loud(a)) a++;
  while (b > a && !loud(b)) b--;
  if (b <= a) { setTrim(0, t.duration); toast('Auto-trim · take is silent'); return; }
  const pad = Math.round(0.02 * t.sampleRate);
  setTrim(Math.max(0, (a - pad) / t.sampleRate), Math.min(t.duration, (b + pad) / t.sampleRate));
  const sp = spanOf(t);
  toast(`Auto-trim · ${fmtTime(sp.a, false)} → ${fmtTime(sp.b, false)} · ${fmtTime(sp.len)}`);
}

function nextTakeName() {
  const n = takes.length + 1;
  return 'Take ' + String(n).padStart(2, '0');
}

async function resampleTo(chans, srcRate, dstRate) {
  if (Math.round(srcRate) === Math.round(dstRate)) return chans;
  const len = Math.ceil(chans[0].length * dstRate / srcRate);
  const off = new OfflineAudioContext(chans.length, len, dstRate);
  const buf = off.createBuffer(chans.length, chans[0].length, srcRate);
  chans.forEach((d, i) => buf.copyToChannel(d, i));
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  const rendered = await off.startRendering();
  return Array.from({ length: rendered.numberOfChannels }, (_, i) => rendered.getChannelData(i).slice());
}

/* ── peak cache for drawing ───────────────────────────────────── */
function computePeaks(a, b, buckets = 4096) {
  const len = a.length;
  const out = new Float32Array(buckets * 2);
  if (!len) return out;
  /* bucket edges are interpolated, so a take shorter than the bucket count
     still fills the whole width instead of hugging the left edge */
  for (let i = 0; i < buckets; i++) {
    let mn = 1, mx = -1;
    const s = Math.floor((i * len) / buckets);
    const e = Math.max(s + 1, Math.floor(((i + 1) * len) / buckets));
    for (let j = s; j < e; j++) {
      let v = a[j];
      if (b) { const w = b[j]; if (Math.abs(w) > Math.abs(v)) v = w; }
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    out[i * 2] = mn === 1 ? 0 : mn;
    out[i * 2 + 1] = mx === -1 ? 0 : mx;
  }
  return out;
}

/* ── WAV writer (48 kHz, 16/24-bit PCM or 32-bit float) ─────────── */
function encodeWav(channels, sampleRate, bitDepth, dither) {
  const numCh = channels.length;
  const frames = channels[0].length;
  const bps = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
  const dataBytes = frames * numCh * bps;
  const ab = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(ab);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * bps, true);
  view.setUint16(32, numCh * bps, true);
  view.setUint16(34, bitDepth, true);
  str(36, 'data'); view.setUint32(40, dataBytes, true);

  const lsb = bitDepth === 32 ? 0 : 1 / Math.pow(2, bitDepth - 1);
  const useDither = dither && bitDepth !== 32;
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = channels[c][i];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      if (bitDepth === 32) { view.setFloat32(off, s, true); off += 4; continue; }
      if (useDither) s += (Math.random() - Math.random()) * lsb;   // TPDF
      let q = Math.max(-1, Math.min(1, s));
      if (bitDepth === 24) {
        const v = Math.round(q * 8388607);
        view.setUint8(off, v & 0xff);
        view.setUint8(off + 1, (v >> 8) & 0xff);
        view.setUint8(off + 2, (v >> 16) & 0xff);
        off += 3;
      } else {
        view.setInt16(off, Math.round(q * 32767), true);
        off += 2;
      }
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

/* ═══════════════════════════ 06 · UI ═══════════════════════════ */

const scope = { buf: new Float32Array(16384), w: 0, last: 0, fft: null, mode: 'live' };
const play = { src: null, gain: null, take: null, t0: 0, dur: 0 };
let currentTake = null;

/* ── click-free transport ──────────────────────────────────────
   A buffer source stops on an exact sample; with no envelope that
   step discontinuity is an audible pop on every play / stop. Each
   source gets its own gain node with a short fade in and out. */
function fadeSrc(src, dest, fadeIn = 0.015, at = 0) {
  const g = N.ctx.createGain();
  const t = (at && at > tNow()) ? at : tNow();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(1, t + Math.max(0.005, fadeIn));
  src.connect(g);
  g.connect(dest);
  return g;
}
/* ramp the fade gain down, then stop the source just after silence */
function fadeStop(src, g, fadeOut = 0.03) {
  if (!src) return;
  if (!g) { try { src.stop(); } catch (e) {} return; }
  const t = tNow();
  try {
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(0, t + fadeOut);
    src.stop(t + fadeOut + 0.01);
  } catch (e) {
    try { src.stop(); } catch (e2) {}
  }
  src.onended = () => {
    try { src.disconnect(); } catch (e) {}
    try { g.disconnect(); } catch (e) {}
  };
}

/* ── canvas plumbing ──────────────────────────────────────────── */
let layoutStamp = 0;
function fitCanvas(cv) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (cv._stamp !== layoutStamp || !cv._w) {
    const r = cv.getBoundingClientRect();
    cv._w = Math.max(1, Math.round(r.width));
    cv._h = Math.max(1, Math.round(r.height));
    cv._stamp = layoutStamp;
  }
  const w = cv._w, h = cv._h;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c, w, h, dpr };
}

function setBadge(txt) {
  const el = $('#scopeBadge');
  el.textContent = txt.toUpperCase();
  el.className = 'scope-badge mono' + (txt === 'live' ? ' live' : txt === 'armed' ? ' armed' : '');
}
function setState(s, info) {
  const a = $('#recState'), b = $('#recInfo');
  a.textContent = s;
  a.classList.toggle('rec', /record|count/i.test(s));
  if (info !== undefined) b.textContent = info;
}
function setRecordUI(on) {
  syncTrimUI();
  drawScope();
  const btn = $('#btnRecord');
  btn.classList.toggle('recording', !!on);
  btn.classList.remove('countin');
  $('#timer').classList.toggle('rec', !!on);
  $('#dotEngine').classList.toggle('rec', !!on);
  $('#btnPlayTake').disabled = !currentTake;
  $('#btnDiscard').disabled = !currentTake;
  updateExportButtons();
}
function updateChips() {
  const rate = N.ctx ? N.ctx.sampleRate : state.sampleRate;
  const sess = sessionRate();
  $('#chipRate').textContent = fmtRate(rate);
  $('#chipDepth').textContent = state.rec.depth + '-bit';
  const sub = $('#exportSub');
  if (sub) sub.textContent = `${fmtRate(sess)} · ${state.rec.depth}-bit`;
  const cap = $('#captureReadout');
  if (cap) cap.textContent = `${fmtRate(sess)} · ${state.rec.depth}-bit`;
  const seg = $('#modeSeg');
  if (seg) seg.title = `${MODES[state.mode].label} mode · ${fmtRate(sess)}`;
  if (N.ctx) {
    const lat = (N.ctx.outputLatency || N.ctx.baseLatency || 0) * 1000;
    $('#chipLatency').textContent = (lat > 0 ? lat.toFixed(1) : '0.0') + ' ms';
  }
  $('#fmtReadout').textContent = `WAV · ${sess} Hz · ${state.rec.depth}-bit · ${state.input.channels === 2 ? 'stereo' : 'mono'}`;
}
function setRuler(mode, dur) {
  const r = $('#ruler');
  const labels = mode === 'take' && dur ? [0, dur / 4, dur / 2, (dur * 3) / 4, dur] : [0, 0.09, 0.17, 0.26, 0.34];
  r.innerHTML = labels.map((t, i) => `<span>${i === labels.length - 1 && mode !== 'take' ? 'NOW' : t.toFixed(t < 10 ? 2 : 1) + 's'}</span>`).join('');
}

/* ── scope (live view / take waveform) ────────────────────────── */
function pushScope() {
  if (!N.ctx || !N.analyserOut) return;
  if (!scope.fft || scope.fft.length !== N.analyserOut.fftSize) scope.fft = new Float32Array(N.analyserOut.fftSize);
  N.analyserOut.getFloatTimeDomainData(scope.fft);
  const t = N.ctx.currentTime;
  if (!scope.last) scope.last = t;
  const k = clamp(Math.round((t - scope.last) * N.ctx.sampleRate), 1, scope.fft.length);
  scope.last = t;
  const n = scope.buf.length;
  for (let i = 0; i < k; i++) {
    scope.buf[scope.w] = scope.fft[scope.fft.length - k + i] || 0;
    scope.w = (scope.w + 1) % n;
  }
}

function drawScope() {
  const cv = $('#scope');
  if (!cv) return;
  const { c, w, h, dpr } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  const mid = h * 0.5;

  /* grid */
  c.strokeStyle = 'rgba(255,255,255,0.045)';
  c.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = (h / 4) * i; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
  for (let i = 1; i < 8; i++) { const x = (w / 8) * i; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }

  /* lite has no analyser: show the take (for trimming) or a static panel */
  if (isLite() && (rec.active || !(currentTake && currentTake.peaks))) {
    const secs = rec.active && N.ctx ? Math.max(0, N.ctx.currentTime - rec.t0) : 0;
    c.textAlign = 'center';
    c.font = '600 10px ui-monospace, monospace';
    if (rec.active) {
      c.fillStyle = 'rgba(255,77,95,0.92)';
      c.fillText('● REC ' + fmtTime(secs), w / 2, h / 2 + 3);
    } else {
      c.fillStyle = 'rgba(232,238,248,0.3)';
      c.fillText('LITE · CAPTURE ONLY', w / 2, h / 2 + 3);
    }
    c.textAlign = 'left';
    return;
  }

  /* the take view owns the scope whenever a take is selected; recording
     always falls back to the live trace */
  if (!rec.active && scope.mode === 'take' && currentTake && currentTake.peaks) {
    drawTakeView(c, w, h, currentTake, dpr);
    return;
  }

  /* live ring buffer */
  const n = scope.buf.length;
  const step = n / w;
  const grad = c.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(246,200,120,0.95)');
  grad.addColorStop(0.5, 'rgba(79,224,200,0.95)');
  grad.addColorStop(1, 'rgba(155,139,255,0.9)');
  c.strokeStyle = rec.active ? 'rgba(255,110,125,0.95)' : grad;
  c.lineWidth = 1.35;
  c.beginPath();
  for (let x = 0; x < w; x++) {
    let mn = 0, mx = 0;
    const s = Math.floor(x * step), e = Math.floor((x + 1) * step);
    for (let i = s; i < e; i++) {
      const v = scope.buf[(scope.w + i) % n] || 0;
      if (v < mn) mn = v; if (v > mx) mx = v;
    }
    const y1 = mid - mx * mid * 0.92, y2 = mid - mn * mid * 0.92;
    c.moveTo(x + 0.5, y1); c.lineTo(x + 0.5, Math.max(y1 + 0.8, y2));
  }
  c.stroke();
  if (rec.active) {
    const t = N.ctx.currentTime - rec.t0;
    c.fillStyle = 'rgba(255,77,95,0.9)';
    c.font = '600 9px ui-monospace, monospace';
    c.fillText('REC ' + fmtTime(Math.max(0, t)), 10, 16);
  }
}

/* the meters are laid out beside the scope, but on narrow layouts they can
   overlap it — measure the real gap instead of hard-coding one */
let gutterStamp = -1, scopeGutterPx = 8;
function measureScopeGutter() {
  const cv = $('#scope');
  const meters = cv && cv.parentElement ? cv.parentElement.querySelector('.meters') : null;
  if (!cv || !meters) return 8;
  const a = cv.getBoundingClientRect(), b = meters.getBoundingClientRect();
  if (!b.width) return 8;                    /* meters hidden → full width */
  const overlap = Math.max(0, Math.round(a.right - b.left));
  return clamp(overlap + 8, 8, Math.max(8, Math.round(a.width * 0.4)));
}
const scopeGutter = () => {
  if (gutterStamp !== layoutStamp) { gutterStamp = layoutStamp; scopeGutterPx = measureScopeGutter(); }
  return scopeGutterPx;
};
const scopeSpanPx = (t, width) => {
  const sp = spanOf(t);
  const wu = Math.max(80, width - scopeGutter());
  const dur = Math.max(0.001, t.duration);
  return { a: (sp.a / dur) * wu, b: (sp.b / dur) * wu, wu, sp };
};

/* the waveform body only changes when the take, the size or the trim does,
   so it is rendered once into an offscreen layer and blitted per frame */
let takeLayer = null;
function takeLayerFor(t, w, h, ax, bx, dpr) {
  const key = `${t.id}|${w}|${h}|${Math.round(ax)}|${Math.round(bx)}|${dpr}`;
  if (takeLayer && takeLayer.key === key) return takeLayer.canvas;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.max(1, Math.round(h * dpr));
  const c2 = cv.getContext('2d');
  c2.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPeaks(c2, w, h, t.peaks, 0, 1);
  /* dim everything outside the selection */
  c2.fillStyle = 'rgba(4,7,12,0.66)';
  c2.fillRect(0, 0, ax, h);
  c2.fillRect(bx, 0, Math.max(0, w - bx), h);
  c2.fillStyle = 'rgba(246,200,120,0.055)';
  c2.fillRect(ax, 0, Math.max(0, bx - ax), h);
  takeLayer = { key, canvas: cv };
  return cv;
}

/* full take + trim handles: drag either grip to set in / out */
function drawTakeView(c, w, h, t, dpr) {
  const { a: ax, b: bx, wu, sp } = scopeSpanPx(t, w);
  c.drawImage(takeLayerFor(t, wu, h, ax, bx, dpr), 0, 0, wu, h);

  if (isLite()) {
    /* lite: no trim handles, no in/out readout — just the take and the playhead */
    c.font = '600 9px ui-monospace, monospace';
    c.fillStyle = 'rgba(255,255,255,0.34)';
    c.textAlign = 'left';
    c.fillText('FULL TAKE', 10, 15);
    if (play.src && play.take === t) {
      const p = clamp((N.ctx.currentTime - play.t0) / Math.max(0.001, play.dur), 0, 1);
      drawPlayhead(c, w, h, p * wu, 0.95);
    }
    return;
  }

  /* handles */
  const grab = trimDrag ? trimDrag.edge : null;
  [['in', ax], ['out', bx]].forEach(([edge, x]) => {
    const hot = grab === edge || trimHover === edge;
    const col = hot ? '#fff3d6' : '#f6c878';
    c.fillStyle = col;
    c.fillRect(x - (hot ? 1.5 : 1), 0, hot ? 3 : 2, h);
    const gy = h / 2;
    c.beginPath(); c.arc(x, gy, hot ? 8 : 6.5, 0, TAU);
    c.fillStyle = 'rgba(9,13,20,0.95)'; c.fill();
    c.lineWidth = 2; c.strokeStyle = col; c.stroke();
    c.beginPath();
    c.moveTo(x - 2.6, gy - 2.4); c.lineTo(x - 0.4, gy); c.lineTo(x - 2.6, gy + 2.4);
    c.moveTo(x + 2.6, gy - 2.4); c.lineTo(x + 0.4, gy); c.lineTo(x + 2.6, gy + 2.4);
    c.strokeStyle = col; c.lineWidth = 1.1; c.stroke();
  });

  /* readout under the handles */
  c.font = '600 9px ui-monospace, monospace';
  c.fillStyle = 'rgba(246,200,120,0.92)';
  c.textAlign = 'left';
  const inTxt = fmtTime(sp.a), outTxt = fmtTime(sp.b);
  c.fillText(inTxt, Math.min(Math.max(4, ax + 8), wu - 52), h - 6);
  c.textAlign = 'right';
  c.fillText(outTxt, Math.max(Math.min(wu - 4, bx - 8), 52), h - 6);
  c.textAlign = 'left';
  c.fillStyle = 'rgba(255,255,255,0.34)';
  c.font = '600 9px ui-monospace, monospace';
  c.fillText(sp.trimmed ? 'TRIMMED' : 'WHOLE TAKE', 10, 15);
  c.textAlign = 'right';
  c.fillStyle = 'rgba(246,200,120,0.75)';
  c.fillText(fmtTime(sp.len) + ' kept', wu - 4, 15);

  /* playhead, mapped into the kept span */
  if (play.src && play.take === t) {
    const p = clamp((N.ctx.currentTime - play.t0) / Math.max(0.001, play.dur), 0, 1);
    drawPlayhead(c, w, h, ax + p * (bx - ax), 0.95);
  }
}

function drawPeaks(c, w, h, peaks, from, to) {
  const mid = h / 2, buckets = peaks.length / 2;
  const i0 = Math.floor(from * buckets), i1 = Math.floor(to * buckets);
  const count = Math.max(1, i1 - i0);
  const grad = c.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(246,200,120,0.9)');
  grad.addColorStop(0.5, 'rgba(79,224,200,0.85)');
  grad.addColorStop(1, 'rgba(155,139,255,0.85)');
  c.fillStyle = grad;
  for (let x = 0; x < w; x++) {
    const bi = i0 + Math.floor((x / w) * count);
    const mn = peaks[bi * 2] || 0, mx = peaks[bi * 2 + 1] || 0;
    const y1 = mid - mx * mid * 0.92, y2 = mid - mn * mid * 0.92;
    c.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
}
function drawPlayhead(c, w, h, x, alpha = 1) {
  c.save();
  c.globalAlpha = alpha;
  const grd = c.createLinearGradient(x - 40, 0, x, 0);
  grd.addColorStop(0, 'rgba(79,224,200,0)');
  grd.addColorStop(1, 'rgba(79,224,200,0.28)');
  c.fillStyle = grd; c.fillRect(Math.max(0, x - 40), 0, Math.min(40, x), h);
  c.fillStyle = 'rgba(79,224,200,0.95)';
  c.fillRect(x - 0.75, 0, 1.5, h);
  c.restore();
}

/* ── level meters ─────────────────────────────────────────────── */
const met = { inPeak: 0, outPeak: 0, holdIn: 0, holdOut: 0, tIn: 0, tOut: 0 };
function readPeak(analyser) {
  if (!analyser) return 0;
  const n = analyser.fftSize;
  if (!analyser._buf || analyser._buf.length !== n) analyser._buf = new Float32Array(n);
  analyser.getFloatTimeDomainData(analyser._buf);
  let p = 0;
  for (let i = 0; i < n; i++) { const v = Math.abs(analyser._buf[i]); if (v > p) p = v; }
  return p;
}
function drawMeter(cv, level, hold) {
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  const db = gainToDb(level);
  const n = clamp((db + 60) / 60, 0, 1);
  const grd = c.createLinearGradient(0, h, 0, 0);
  grd.addColorStop(0, '#4fe0c8');
  grd.addColorStop(0.62, '#a8e063');
  grd.addColorStop(0.85, '#f6c878');
  grd.addColorStop(1, '#ff4d5f');
  c.fillStyle = 'rgba(255,255,255,0.06)';
  c.fillRect(0, 0, w, h);
  c.fillStyle = grd;
  c.fillRect(0, h - n * h, w, n * h);
  const hp = clamp((gainToDb(hold) + 60) / 60, 0, 1);
  c.fillStyle = hold > 0.0001 ? 'rgba(255,255,255,0.85)' : 'transparent';
  c.fillRect(0, h - hp * h - 1, w, 1.5);
  if (level > 0.999) { c.fillStyle = 'rgba(255,77,95,0.9)'; c.fillRect(0, 0, w, 3); }
}
function updateMeters() {
  const pin = readPeak(N.analyserIn);
  const pout = readPeak(N.analyserOut);
  const t = nowMs();
  if (pin > met.inPeak) { met.inPeak = pin; met.tIn = t; }
  if (pout > met.outPeak) { met.outPeak = pout; met.tOut = t; }
  if (t - met.tIn > 1200) met.inPeak *= 0.94;
  if (t - met.tOut > 1200) met.outPeak *= 0.94;
  met.holdIn = Math.max(met.inPeak, met.holdIn * 0.995);
  met.holdOut = Math.max(met.outPeak, met.holdOut * 0.995);
  drawMeter($('#meterIn'), met.inPeak, met.holdIn);
  drawMeter($('#meterOut'), met.outPeak, met.holdOut);
}

/* ── EQ editor ────────────────────────────────────────────────── */
const EQ_DB = 18;
const FREQ_MIN = 20, FREQ_MAX = 20000;
const f2x = (f, w) => (Math.log(f / FREQ_MIN) / Math.log(FREQ_MAX / FREQ_MIN)) * w;
const x2f = (x, w) => clamp(Math.exp((x / w) * Math.log(FREQ_MAX / FREQ_MIN)) * FREQ_MIN, 20, 20000);
const db2y = (db, h) => h / 2 - (db / EQ_DB) * (h / 2 - 14);
const y2db = (y, h) => clamp(-((y - h / 2) / (h / 2 - 14)) * EQ_DB, -EQ_DB, EQ_DB);

var eqDirty = true, eqCache = null, eqHover = null, eqDrag = null, eqSpecBuf = null;
const EQ_CUT_Y = 0.815;

const eqNodeXY = (b, w, h) => {
  const spec = EQ_SPEC.find((s) => s.id === b.id);
  return isCutType(spec)
    ? { x: f2x(b.freq, w), y: h * EQ_CUT_Y, cut: true }
    : { x: f2x(b.freq, w), y: db2y(b.gain, h), cut: false };
};

function eqMag(freqs) {
  if (!eqMathCtx) { try { eqMathCtx = new OfflineAudioContext(1, 128, 48000); } catch (e) { eqMathCtx = null; } }
  const mags = new Float32Array(freqs.length).fill(1);
  if (!eqMathCtx || !state.eq.on) return mags;
  const m = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
  for (const b of state.eq.bands) {
    if (b.on === false) continue;
    const spec = EQ_SPEC.find((s) => s.id === b.id);
    const cut = isCutType(spec);
    const used = eqStageCount(b);
    for (let k = 0; k < used; k++) {
      const f = eqMathCtx.createBiquadFilter();
      f.type = spec.type;
      f.frequency.value = b.freq;
      f.Q.value = qToNode(spec, eqStageQ(b, spec, k));
      f.gain.value = cut ? 0 : b.gain;
      f.getFrequencyResponse(freqs, m, ph);
      for (let i = 0; i < mags.length; i++) mags[i] *= m[i];
    }
  }
  return mags;
}

function eqCurve(w, h) {
  const pts = 360;
  if (eqCache && !eqDirty && eqCache.w === w && eqCache.h === h) return eqCache;
  const freqs = new Float32Array(pts);
  for (let i = 0; i < pts; i++) freqs[i] = x2f((i / (pts - 1)) * w, w);
  const mags = eqMag(freqs);
  const ys = new Float32Array(pts);
  for (let i = 0; i < pts; i++) ys[i] = db2y(clamp(20 * Math.log10(Math.max(1e-6, mags[i])), -30, 30), h);
  eqCache = { w, h, pts, ys };
  eqDirty = false;
  return eqCache;
}

function eqRoundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

/* live analyser bed under the curve — Logic's Channel EQ has one too */
function drawEqSpectrum(c, w, h) {
  if (!N.analyserIn || !N.ctx) return;
  const bins = N.analyserIn.frequencyBinCount;
  if (!eqSpecBuf || eqSpecBuf.length !== bins) eqSpecBuf = new Uint8Array(bins);
  N.analyserIn.getByteFrequencyData(eqSpecBuf);
  const nyq = N.ctx.sampleRate / 2;
  c.beginPath();
  c.moveTo(0, h);
  for (let i = 1; i < bins; i++) {
    const f = (i / bins) * nyq;
    if (f < FREQ_MIN) continue;
    const x = f2x(Math.min(f, FREQ_MAX), w);
    const db = -66 + (eqSpecBuf[i] / 255) * 72;
    c.lineTo(x, db2y(clamp(db, -EQ_DB - 8, EQ_DB), h));
  }
  c.lineTo(w, h);
  c.closePath();
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(79,224,200,0.20)');
  g.addColorStop(0.55, 'rgba(79,224,200,0.07)');
  g.addColorStop(1, 'rgba(79,224,200,0.0)');
  c.fillStyle = g;
  c.fill();
}

function drawEq() {
  const cv = $('#eqCanvas');
  if (!cv) return;
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);

  /* analyser bed */
  drawEqSpectrum(c, w, h);

  /* grid */
  c.font = '9px ui-monospace, monospace';
  const freqsMarks = [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  c.textAlign = 'center';
  freqsMarks.forEach((f) => {
    const x = f2x(f, w);
    c.strokeStyle = f === 1000 ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.055)';
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.26)';
    c.fillText(f >= 1000 ? f / 1000 + 'k' : f, x, h - 4);
  });
  c.textAlign = 'right';
  [-12, -6, 0, 6, 12].forEach((db) => {
    const y = db2y(db, h);
    c.strokeStyle = db === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.24)';
    c.fillText((db > 0 ? '+' : '') + db, w - 4, y - 3);
  });

  /* response curve (cached until a parameter moves) */
  const cvp = eqCurve(w, h);
  c.beginPath();
  for (let i = 0; i < cvp.pts; i++) {
    const x = (i / (cvp.pts - 1)) * w;
    if (i === 0) c.moveTo(x, cvp.ys[i]); else c.lineTo(x, cvp.ys[i]);
  }
  const stroke = c.createLinearGradient(0, 0, w, 0);
  stroke.addColorStop(0, '#4fe0c8');
  stroke.addColorStop(0.5, '#f6c878');
  stroke.addColorStop(1, '#9b8bff');
  c.strokeStyle = state.eq.on ? stroke : 'rgba(255,255,255,0.28)';
  c.lineWidth = 1.9;
  c.shadowColor = 'rgba(246,200,120,0.5)';
  c.shadowBlur = 7;
  c.stroke();
  c.shadowBlur = 0;

  /* filled area */
  c.lineTo(w, h / 2); c.lineTo(0, h / 2); c.closePath();
  const fill = c.createLinearGradient(0, 0, 0, h);
  fill.addColorStop(0, 'rgba(246,200,120,0.10)');
  fill.addColorStop(1, 'rgba(79,224,200,0.015)');
  c.fillStyle = fill; c.fill();

  /* cut-filter corner guides */
  state.eq.bands.forEach((b) => {
    const spec = EQ_SPEC.find((s) => s.id === b.id);
    if (!isCutType(spec) || b.on === false) return;
    const x = f2x(b.freq, w);
    c.setLineDash([2, 4]);
    c.strokeStyle = 'rgba(155,139,255,0.32)';
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h * EQ_CUT_Y); c.stroke();
    c.setLineDash([]);
  });

  /* nodes */
  const focus = eqDrag ? eqDrag.band : eqHover;
  state.eq.bands.forEach((b) => {
    const spec = EQ_SPEC.find((s) => s.id === b.id);
    const p = eqNodeXY(b, w, h);
    const active = b.on !== false;
    const isFocus = b === focus;
    if (isFocus) {
      c.beginPath(); c.arc(p.x, p.y, 13, 0, TAU);
      c.fillStyle = p.cut ? 'rgba(155,139,255,0.16)' : 'rgba(246,200,120,0.16)';
      c.fill();
    }
    c.beginPath();
    c.arc(p.x, p.y, isFocus ? 7.5 : 6.5, 0, TAU);
    c.fillStyle = active ? 'rgba(9,13,20,0.94)' : 'rgba(20,24,32,0.6)';
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = active ? (p.cut ? '#9b8bff' : '#f6c878') : 'rgba(255,255,255,0.22)';
    c.stroke();
    c.beginPath();
    c.arc(p.x, p.y, 2.2, 0, TAU);
    c.fillStyle = active ? (p.cut ? '#9b8bff' : '#fff') : 'rgba(255,255,255,0.3)';
    c.fill();
  });

  /* hover / drag read-out */
  if (focus) {
    const spec = EQ_SPEC.find((s) => s.id === focus.id);
    const p = eqNodeXY(focus, w, h);
    const txt = isCutType(spec)
      ? `${spec.label} · ${fmtHz(focus.freq)} · ${focus.slope || 12} dB/oct · Q ${focus.q.toFixed(2)}`
      : `${spec.label} · ${fmtHz(focus.freq)} · ${focus.gain >= 0 ? '+' : ''}${focus.gain.toFixed(1)} dB · Q ${focus.q.toFixed(2)}`;
    c.font = '600 9.5px ui-monospace, monospace';
    const tw = c.measureText(txt).width + 16;
    const bx = clamp(p.x - tw / 2, 4, Math.max(4, w - tw - 4));
    const by = p.y > 34 ? p.y - 30 : p.y + 16;
    eqRoundRect(c, bx, by, tw, 19, 6);
    c.fillStyle = 'rgba(6,10,16,0.92)';
    c.fill();
    c.strokeStyle = isCutType(spec) ? 'rgba(155,139,255,0.5)' : 'rgba(246,200,120,0.5)';
    c.lineWidth = 1;
    c.stroke();
    c.fillStyle = '#fff';
    c.textAlign = 'left';
    c.fillText(txt, bx + 8, by + 13);
  }

  c.textAlign = 'left';
  c.fillStyle = 'rgba(255,255,255,0.3)';
  c.font = '600 9px ui-monospace, monospace';
  c.fillText(state.eq.on ? 'EQ ACTIVE' : 'EQ BYPASS', 10, 15);
  const cutOn = state.eq.bands.filter((b, i) => isCutType(EQ_SPEC[i]) && b.on !== false).length;
  c.textAlign = 'right';
  c.fillStyle = 'rgba(255,255,255,0.26)';
  c.fillText(cutOn ? `${cutOn} cut filter${cutOn > 1 ? 's' : ''}` : 'cuts off', w - 10, 15);
}

/* EQ pointer interaction — grab a node, or grab the curve anywhere and the
   nearest band comes with it (Logic-style: X = frequency, Y = gain / slope) */
var eqDragState = null;

function eqNearestBand(px, py, w, h) {
  let best = null, bd = 26;
  state.eq.bands.forEach((b) => {
    const p = eqNodeXY(b, w, h);
    const d = Math.hypot(px - p.x, py - p.y);
    if (d < bd) { bd = d; best = b; }
  });
  if (best) return { band: best, direct: true };
  let near = null, nd = Infinity;
  state.eq.bands.forEach((b) => {
    const d = Math.abs(f2x(b.freq, w) - px);
    if (d < nd) { nd = d; near = b; }
  });
  return near ? { band: near, direct: false } : null;
}

function bindEqCanvas() {
  const cv = $('#eqCanvas');
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }; };

  cv.addEventListener('pointerdown', (e) => {
    const p = pos(e);
    const hit = eqNearestBand(p.x, p.y, p.w, p.h);
    if (!hit) return;
    const b = hit.band;
    const spec = EQ_SPEC.find((s) => s.id === b.id);
    const cut = isCutType(spec);
    eqDrag = {
      band: b, spec, cut,
      mode: e.altKey ? 'q' : (cut ? 'slope' : 'gain'),
      y0: p.y, q0: b.q, slope0: b.slope || 12, gain0: b.gain
    };
    if (!cut || b.on === false) { /* grabbing a cut turns it on */ }
    b.on = true;
    cv.setPointerCapture(e.pointerId);
    cv.style.cursor = 'grabbing';
    syncEq(); drawEq(); refreshBandRows();
  });

  cv.addEventListener('pointermove', (e) => {
    const p = pos(e);
    if (!eqDrag) {
      const hit = eqNearestBand(p.x, p.y, p.w, p.h);
      const nb = hit ? hit.band : null;
      if (nb !== eqHover) { eqHover = nb; drawEq(); refreshBandRows(); }
      cv.style.cursor = hit ? (hit.direct ? 'grab' : 'grab') : 'crosshair';
      return;
    }
    const b = eqDrag.band;
    b.freq = x2f(clamp(p.x, 0, p.w), p.w);
    if (eqDrag.mode === 'q') {
      b.q = clamp(eqDrag.q0 * Math.exp((eqDrag.y0 - p.y) / 90), 0.3, 12);
    } else if (eqDrag.mode === 'slope') {
      const steps = Math.round((eqDrag.y0 - p.y) / 26);
      const idx = clamp(EQ_SLOPES.indexOf(eqDrag.slope0) + steps, 0, EQ_SLOPES.length - 1);
      b.slope = EQ_SLOPES[idx];
    } else {
      b.gain = y2db(p.y, p.h);
    }
    syncEq(); drawEq(); refreshBandRows();
  });

  const up = (e) => {
    if (!eqDrag) return;
    eqDrag = null;
    eqHover = null;
    cv.style.cursor = 'crosshair';
    drawEq(); refreshBandRows();
    try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => { if (!eqDrag && eqHover) { eqHover = null; drawEq(); refreshBandRows(); } });

  cv.addEventListener('wheel', (e) => {
    const p = pos(e);
    const hit = eqNearestBand(p.x, p.y, p.w, p.h);
    if (!hit) return;
    e.preventDefault();
    const b = hit.band;
    b.q = clamp(b.q * (e.deltaY > 0 ? 0.92 : 1.08), 0.3, 12);
    b.on = true;
    syncEq(); drawEq(); refreshBandRows();
  }, { passive: false });

  cv.addEventListener('dblclick', (e) => {
    const p = pos(e);
    const hit = eqNearestBand(p.x, p.y, p.w, p.h);
    if (!hit) return;
    const b = hit.band;
    const spec = EQ_SPEC.find((s) => s.id === b.id);
    b.freq = spec.freq; b.gain = 0; b.q = spec.q; b.slope = spec.slope || 12;
    b.on = spec.on !== false;
    syncEq(); drawEq(); refreshBandRows();
  });
}

const TYPE_LABEL = { highpass: 'Cut', lowpass: 'Cut', lowshelf: 'Shelf', highshelf: 'Shelf', peaking: 'Bell' };

function buildEqBands() {
  const host = $('#eqBands');
  host.innerHTML = '';
  EQ_SPEC.forEach((spec, i) => {
    const b = state.eq.bands[i];
    const cut = isCutType(spec);
    const row = document.createElement('div');
    row.className = 'band' + (cut ? ' cut' : '');
    row.dataset.id = b.id;
    row.innerHTML = `
      <button class="band-name" type="button" title="${cut ? 'Toggle this filter on / off' : 'Click to zero this band'}">${spec.label}<b>${TYPE_LABEL[spec.type] || ''}</b></button>
      <input type="range" min="${cut ? 0.4 : -18}" max="${cut ? 12 : 18}" step="0.1" aria-label="${spec.label}" title="${cut ? 'Resonance (Q)' : 'Gain (dB)'}">
      <span class="band-freq mono"></span>
      ${cut ? `<button class="band-slope mono" type="button" title="Filter slope — click to step 12 / 24 / 36 / 48 dB per octave">${b.slope || 12} dB</button>` : ''}`;
    const name = row.querySelector('.band-name');
    const slider = row.querySelector('input');
    const readout = row.querySelector('.band-freq');
    const slopeBtn = row.querySelector('.band-slope');

    slider.value = cut ? b.q : b.gain;
    slider.addEventListener('input', () => {
      if (cut) b.q = Number(slider.value); else b.gain = Number(slider.value);
      syncEq(); drawEq(); refreshBandRows();
    });
    name.addEventListener('click', () => {
      if (cut) { b.on = b.on === false; }
      else { b.gain = 0; slider.value = 0; }
      syncEq(); drawEq(); refreshBandRows();
    });
    if (slopeBtn) {
      slopeBtn.addEventListener('click', () => {
        const idx = EQ_SLOPES.indexOf(b.slope || 12);
        b.slope = EQ_SLOPES[(idx + 1) % EQ_SLOPES.length];
        b.on = true;
        syncEq(); drawEq(); refreshBandRows();
        toast(`${spec.label} slope · ${b.slope} dB/oct`);
      });
    }
    row._refs = { slider, readout, name, slopeBtn, isCut: cut, band: b, spec };
    host.appendChild(row);
  });
  refreshBandRows();
}

function refreshBandRows() {
  $$('#eqBands .band').forEach((row) => {
    const { slider, readout, name, slopeBtn, isCut, band, spec } = row._refs;
    row.classList.toggle('is-off', band.on === false);
    row.classList.toggle('is-drag', !!eqDrag && eqDrag.band === band);
    row.classList.toggle('is-hover', !eqDrag && eqHover === band);
    if (isCut) {
      name.title = `${band.on === false ? 'Off' : 'On'} — click to toggle`;
      row.title = `${spec.label} · ${fmtHz(band.freq)} · ${band.slope || 12} dB/oct · Q ${round(band.q, 2)}`;
      if (slopeBtn) slopeBtn.textContent = (band.slope || 12) + ' dB';
    } else {
      row.title = `${spec.label} · ${fmtHz(band.freq)} · ${band.gain >= 0 ? '+' : ''}${band.gain.toFixed(1)} dB · Q ${round(band.q, 2)}`;
    }
    readout.textContent = fmtHz(band.freq);
    const val = isCut ? band.q : band.gain;
    if (document.activeElement !== slider) slider.value = val;
  });
}

/* ── trim handle dragging on the scope ─────────────────────────── */
let trimDrag = null, trimHover = null;

function bindScopeTrim() {
  const cv = $('#scope');
  if (!cv) return;
  const pct = (e) => {
    const r = cv.getBoundingClientRect();
    return clamp((e.clientX - r.left) / Math.max(1, r.width - scopeGutter()), 0, 1);
  };
  const hitEdge = (e) => {
    if (isLite() || rec.active || !currentTake) return null;
    const r = cv.getBoundingClientRect();
    const px = e.clientX - r.left;
    const { a: ax, b: bx } = scopeSpanPx(currentTake, r.width);
    if (Math.abs(px - ax) <= 12) return 'in';
    if (Math.abs(px - bx) <= 12) return 'out';
    return null;
  };
  cv.addEventListener('pointerdown', (e) => {
    if (isLite()) return;                 /* lite scope is a readout, not an editor */
    const edge = hitEdge(e);
    if (!edge) return;
    e.preventDefault();
    trimDrag = { edge };
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    cv.style.cursor = 'ew-resize';
    if (play.src) stopAudition();
    drawScope();
  });
  cv.addEventListener('pointermove', (e) => {
    if (isLite()) {
      if (trimHover) trimHover = null;
      if (cv.style.cursor) cv.style.cursor = '';
      return;
    }
    if (trimDrag && currentTake) {
      const t = currentTake;
      const sec = pct(e) * t.duration;
      if (trimDrag.edge === 'in') setTrim(Math.min(sec, t.trimOut - 0.02), null);
      else setTrim(null, Math.max(sec, t.trimIn + 0.02));
      return;
    }
    const edge = hitEdge(e);
    if (edge !== trimHover) { trimHover = edge; drawScope(); }
    cv.style.cursor = edge ? 'ew-resize' : 'crosshair';
  });
  const end = (e) => {
    if (!trimDrag) return;
    trimDrag = null;
    trimHover = null;
    cv.style.cursor = 'crosshair';
    try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
    drawScope();
    renderTakes();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('pointerleave', () => { if (!trimDrag && trimHover) { trimHover = null; drawScope(); } });
}

/* ── compressor visuals ───────────────────────────────────────── */
function compCurveDb(x, thr, ratio, knee) {
  const over = x - thr, k = Math.max(0.0001, knee), inv = 1 / Math.max(1, ratio) - 1;
  let gr = 0;
  if (over >= k / 2) gr = inv * over;
  else if (over > -k / 2) { const q = over + k / 2; gr = inv * (q * q) / (2 * k); }
  return x + gr;
}
function drawCompCurve() {
  const cv = $('#compCurve');
  if (!cv) return;
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  const pad = 8;
  const X = (db) => pad + ((db + 60) / 60) * (w - pad * 2);
  const Y = (db) => h - pad - ((db + 60) / 60) * (h - pad * 2);

  c.strokeStyle = 'rgba(255,255,255,0.06)';
  for (let db = -50; db <= 0; db += 10) {
    c.beginPath(); c.moveTo(X(db), pad); c.lineTo(X(db), h - pad); c.stroke();
    c.beginPath(); c.moveTo(pad, Y(db)); c.lineTo(w - pad, Y(db)); c.stroke();
  }
  c.setLineDash([3, 4]);
  c.strokeStyle = 'rgba(255,255,255,0.16)';
  c.beginPath(); c.moveTo(X(-60), Y(-60)); c.lineTo(X(0), Y(0)); c.stroke();
  c.setLineDash([]);

  const p = state.comp;
  c.strokeStyle = state.comp.on ? 'rgba(246,200,120,0.95)' : 'rgba(255,255,255,0.2)';
  c.lineWidth = 2;
  c.beginPath();
  for (let i = 0; i <= 96; i++) {
    const db = -60 + (i / 96) * 60;
    const out = compCurveDb(db, p.threshold, p.ratio, p.knee);
    if (i === 0) c.moveTo(X(db), Y(clamp(out, -60, 0))); else c.lineTo(X(db), Y(clamp(out, -60, 0)));
  }
  c.stroke();

  /* live input dot */
  if (N.analyserIn) {
    const lvl = gainToDb(met.inPeak || 0.0001);
    const out = compCurveDb(clamp(lvl, -60, 0), p.threshold, p.ratio, p.knee);
    c.fillStyle = 'rgba(79,224,200,0.95)';
    c.beginPath(); c.arc(X(clamp(lvl, -60, 0)), Y(clamp(out, -60, 0)), 3, 0, TAU); c.fill();
  }
  c.fillStyle = 'rgba(255,255,255,0.28)';
  c.font = '600 8.5px ui-monospace, monospace';
  c.fillText('IN / OUT', pad + 2, pad + 9);
}
function drawGrMeter() {
  const cv = $('#grMeter');
  if (!cv) return;
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  c.fillStyle = 'rgba(255,255,255,0.045)';
  c.fillRect(0, 0, w, h);
  const gr = state.comp.on ? clamp(-meter.gr, 0, 24) : 0;
  const frac = gr / 24;
  const grd = c.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, '#ff4d5f');
  grd.addColorStop(0.5, '#f6c878');
  grd.addColorStop(1, '#4fe0c8');
  c.fillStyle = grd;
  c.fillRect(3, 3, w - 6, Math.max(0, frac * (h - 6)));
  c.fillStyle = 'rgba(255,255,255,0.35)';
  c.font = '7px ui-monospace, monospace';
  c.save();
  c.translate(w / 2 + 3, h - 4);
  c.rotate(-Math.PI / 2);
  c.fillText('GR', 0, 0);
  c.restore();
  $('#grValue').textContent = gr.toFixed(1);
}

/* ── drive visual ─────────────────────────────────────────────── */
function driveShape(x) {
  const pre = Math.pow(10, state.drive.drive / 20);
  const ch = state.drive.character / 100;
  const v = x * pre + state.drive.bias * 0.1;
  const t = Math.tanh(v);
  const cl = clamp(v, -1, 1);
  return t * (1 - ch) + cl * ch;
}
function drawDriveCurve() {
  const cv = $('#driveCurve');
  if (!cv) return;
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  c.strokeStyle = 'rgba(255,255,255,0.06)';
  for (let i = 1; i < 4; i++) {
    const y = (h / 4) * i;
    c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
    const x = (w / 4) * i;
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
  }
  c.setLineDash([3, 4]);
  c.strokeStyle = 'rgba(255,255,255,0.14)';
  c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
  c.setLineDash([]);
  c.beginPath();
  for (let i = 0; i <= 160; i++) {
    const x = (i / 160) * 2 - 1;
    const y = driveShape(x * 1.6);
    const px = ((x + 1) / 2) * w;
    const py = h / 2 - clamp(y, -1.4, 1.4) * (h / 2 - 6) / 1.4;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  const grd = c.createLinearGradient(0, 0, w, 0);
  grd.addColorStop(0, '#9b8bff');
  grd.addColorStop(1, '#ff8a6b');
  c.strokeStyle = state.drive.on ? grd : 'rgba(255,255,255,0.25)';
  c.lineWidth = 2;
  c.stroke();
  c.fillStyle = 'rgba(255,255,255,0.28)';
  c.font = '600 8.5px ui-monospace, monospace';
  c.fillText('TRANSFER', 6, 12);
}

/* ── reverb IR view ───────────────────────────────────────────── */
function drawIR() {
  const cv = $('#irView');
  if (!cv) return;
  const { c, w, h } = fitCanvas(cv);
  c.clearRect(0, 0, w, h);
  const buf = N.reverb && N.reverb.conv ? N.reverb.conv.buffer : null;
  if (!buf) {
    c.fillStyle = 'rgba(255,255,255,0.2)';
    c.font = '10px ui-monospace, monospace';
    c.fillText('generating impulse response…', 10, h / 2);
    return;
  }
  const data = buf.getChannelData(0);
  const shown = Math.min(data.length, Math.round(buf.sampleRate * 0.5));
  let peak = 1e-6;
  for (let i = 0; i < shown; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
  const norm = 0.94 / peak;
  const step = Math.max(1, Math.floor(shown / w));
  c.fillStyle = 'rgba(155,139,255,0.5)';
  const grad = c.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(246,200,120,0.75)');
  grad.addColorStop(0.4, 'rgba(155,139,255,0.55)');
  grad.addColorStop(1, 'rgba(79,224,200,0.25)');
  c.fillStyle = grad;
  for (let x = 0; x < w; x++) {
    let mn = 0, mx = 0;
    const s = x * step, e = Math.min(shown, s + step);
    for (let i = s; i < e; i++) { const v = data[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const y1 = h / 2 - Math.min(0.98, mx * norm) * (h / 2 - 2);
    const y2 = h / 2 - Math.max(-0.98, mn * norm) * (h / 2 - 2);
    c.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
  const tailX = w * (shown / data.length);
  const g2 = c.createLinearGradient(tailX, 0, w, 0);
  g2.addColorStop(0, 'rgba(255,255,255,0.06)');
  g2.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g2;
  c.fillRect(tailX, 0, w - tailX, h);
  c.fillStyle = 'rgba(255,255,255,0.32)';
  c.font = '600 8.5px ui-monospace, monospace';
  c.textAlign = 'right';
  c.fillText('IR · 0.5 s', w - 7, 12);
  c.textAlign = 'left';
}

/* ── takes list ───────────────────────────────────────────────── */
function renderTakes() {
  const host = $('#takes');
  if (!takes.length) {
    host.innerHTML = '<div class="empty">No takes yet — hit record.</div>';
  } else {
    host.innerHTML = '';
    takes.forEach((t, idx) => {
      const row = document.createElement('div');
      row.className = 'take' + (currentTake && currentTake.id === t.id ? ' playing' : '');
      row.innerHTML = `
        <div class="tname"><i></i><span>${t.name}</span></div>
        <div class="tlen" title="${spanOf(t).trimmed ? 'Trimmed from ' + fmtTime(t.duration, false) : 'Full take'}">${fmtTime(spanOf(t).len, false)}${spanOf(t).trimmed ? ' ✂' : ''}</div>
        <div class="tfmt">${fmtRate(t.sampleRate)} · ${state.rec.depth}-bit</div>
        <div class="tacts">
          <button data-act="play" title="Audition">▶</button>
          <button data-act="dl" class="dl" title="Download WAV">WAV</button>
          <button data-act="del" title="Delete">✕</button>
        </div>`;
      row.querySelector('[data-act="play"]').addEventListener('click', () => auditionTake(t));
      row.querySelector('[data-act="dl"]').addEventListener('click', () => downloadTake(t, idx));
      row.querySelector('[data-act="del"]').addEventListener('click', () => {
        const i = takes.indexOf(t);
        if (i >= 0) takes.splice(i, 1);
        if (play.take === t) stopAudition();
        if (currentTake === t) setCurrentTake(takes[0] || null);
        else { renderTakes(); setRecordUI(false); }
        if (!takes.length) $('#timer').textContent = fmtTime(0);
      });
      host.appendChild(row);
    });
  }
  $('#btnPlayTake').disabled = !currentTake;
  $('#btnDiscard').disabled = !currentTake;
  updateExportButtons();
}
function setCurrentTake(t) {
  currentTake = t;
  const nameEl = $('#takeName');
  if (nameEl) nameEl.textContent = t ? t.name : 'Take 01';
  syncTrimUI();
  if (t) {
    setRuler('take', t.duration);
    scope.mode = 'take';
  } else {
    setRuler('live');
    scope.mode = 'live';
  }
  setRecordUI(rec.active);
  renderTakes();
}
function auditionTake(t) {
  if (!N.ctx) { toast('Arm input first to audition takes'); return; }
  if (play.src) stopAudition();          /* fade the previous take out */
  const buf = N.ctx.createBuffer(t.channels.length, t.channels[0].length, t.sampleRate);
  t.channels.forEach((d, i) => buf.copyToChannel(d, i));
  const sp = spanOf(t);
  const src = N.ctx.createBufferSource();
  src.buffer = buf;
  /* start a couple of ms in the future so the fade-in and the first
     sample line up — start(0, ...) begins at "now", already truncated */
  const startAt = N.ctx.currentTime + 0.02;
  const g = fadeSrc(src, N.playGain, 0.02, startAt);
  src.start(startAt, sp.a, sp.len);
  play.src = src; play.gain = g; play.take = t; play.t0 = startAt; play.dur = sp.len;
  setCurrentTake(t);
  $('#timer').textContent = fmtTime(0);
  setState('Playing', t.name);
  src.onended = () => {
    try { src.disconnect(); } catch (e) {}
    try { g.disconnect(); } catch (e) {}
    if (play.src === src) {
      play.src = null; play.gain = null; play.take = null;
      const timer = $('#timer');
      if (timer) timer.textContent = fmtTime(0);
      setState('Ready', t.name + ' · auditioned');
      drawScope();
    }
    renderTakes();
  };
  renderTakes();
}

function fileBase() {
  const raw = (state.rec.filename || 'bhar-take').trim().replace(/[^\w\-]+/g, '-').replace(/-+/g, '-');
  return raw || 'bhar-take';
}
function trimChannels(t) {
  const sp = spanOf(t);
  const i0 = Math.round(sp.a * t.sampleRate);
  const i1 = Math.max(i0 + 1, Math.round(sp.b * t.sampleRate));
  return t.channels.map((d) => (i0 === 0 && i1 >= d.length ? d : d.subarray(i0, i1)));
}
function downloadTake(t, idx) {
  const num = String((idx === undefined ? takes.indexOf(t) : idx) + 1).padStart(2, '0');
  const blob = encodeWav(trimChannels(t), t.sampleRate, state.rec.depth, state.rec.dither);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${fileBase()}-${num}.wav`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Exported ${a.download} · ${(blob.size / 1048576).toFixed(2)} MB`);
}
function updateExportButtons() {
  const has = takes.length > 0;
  $('#btnExport').disabled = !has;
  $('#btnExportAll').disabled = takes.length < 2;
  $('#btnClearAll').disabled = !has;
  $('#chipDepth').textContent = state.rec.depth + '-bit';
}

/* ── interactive canvases: resize ─────────────────────────────── */
function redrawAll() {
  drawEq(); drawCompCurve(); drawDriveCurve(); drawIR();
}

/* ═══════════════════ knob definitions ═══════════════════ */
function buildKnobs() {
  const rows = {};
  $$('[data-knobs]').forEach((el) => { rows[el.dataset.knobs] = el; });

  const groups = {
    input: [
      { key: 'gain', label: 'Gain', min: -24, max: 24, step: 0.1, value: state.input.gain, format: F.db },
      { key: 'monitorDb', label: 'Monitor', min: -60, max: 6, step: 0.5, value: state.input.monitorDb, format: (v) => (v <= -59.5 ? 'mute' : F.db(v)) }
    ],
    transport: [
      { key: 'monitorDb', label: 'Mon', min: -60, max: 6, step: 0.5, value: state.input.monitorDb, mini: true, format: (v) => (v <= -59.5 ? '—' : Math.round(v) + '') }
    ],
    monitor: [
      { key: 'monitorDb', label: 'Mon', min: -60, max: 6, step: 0.5, value: state.input.monitorDb, mini: true,
        format: (v) => (v <= -59.5 ? '—' : Math.round(v) + ' dB') }
    ],
    track: [
      { key: 'volume', label: 'Track', min: -40, max: 6, step: 0.5, value: state.track.volume, mini: true, format: (v) => F.db(v) }
    ],
    metro: [
      { key: 'volume', label: 'Click', min: 0, max: 1, step: 0.01, value: state.metro.volume, format: F.pct1 }
    ],
    tone: [
      { key: 'volume', label: 'Level', min: -60, max: 0, step: 0.5, value: state.tone.volume, format: (v) => (v <= -59.5 ? 'mute' : fmtDb(v)) },
      { key: 'sub', label: 'Sub', min: 0, max: 1, step: 0.01, value: state.tone.sub, format: F.pct1 }
    ],
    comp: [
      { key: 'threshold', label: 'Thresh', min: -60, max: 0, step: 0.5, value: state.comp.threshold, format: F.db },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.1, value: state.comp.ratio, format: (v) => round(v, 1) + ':1' },
      { key: 'knee', label: 'Knee', min: 0, max: 30, step: 0.5, value: state.comp.knee, format: (v) => round(v, 1) + ' dB' },
      { key: 'attack', label: 'Attack', min: 0.1, max: 100, step: 0.1, curve: 'log', value: state.comp.attack, format: F.ms1 },
      { key: 'release', label: 'Release', min: 5, max: 1000, step: 1, curve: 'log', value: state.comp.release, format: (v) => Math.round(v) + ' ms' },
      { key: 'lookahead', label: 'Look', min: 0, max: 10, step: 0.1, value: state.comp.lookahead, format: F.ms1 },
      { key: 'makeup', label: 'Makeup', min: 0, max: 24, step: 0.1, value: state.comp.makeup, format: F.db },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, value: state.comp.mix, format: (v) => Math.round(v) + ' %' }
    ],
    drive: [
      { key: 'drive', label: 'Drive', min: 0, max: 40, step: 0.1, value: state.drive.drive, format: (v) => '+' + round(v, 1) + ' dB' },
      { key: 'character', label: 'Char', min: 0, max: 100, step: 1, value: state.drive.character, format: (v) => Math.round(v) + ' %' },
      { key: 'tone', label: 'Tone', min: -18, max: 18, step: 0.1, value: state.drive.tone, format: F.db },
      { key: 'bias', label: 'Bias', min: -20, max: 20, step: 0.1, value: state.drive.bias, format: (v) => round(v, 1) },
      { key: 'output', label: 'Output', min: -24, max: 6, step: 0.1, value: state.drive.output, format: F.db },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, value: state.drive.mix, format: (v) => Math.round(v) + ' %' }
    ],
    delay: [
      { key: 'timeMs', label: 'Time', min: 5, max: 2000, step: 1, curve: 'log', value: state.delay.timeMs, format: (v) => Math.round(v) + ' ms' },
      { key: 'feedback', label: 'Fdbk', min: 0, max: 0.92, step: 0.005, value: state.delay.feedback, format: (v) => Math.round(v * 100) + ' %' },
      { key: 'damping', label: 'Damp', min: 400, max: 16000, step: 10, curve: 'log', value: state.delay.damping, format: F.hz },
      { key: 'lowCut', label: 'Low cut', min: 20, max: 2000, step: 1, curve: 'log', value: state.delay.lowCut, format: F.hz },
      { key: 'highCut', label: 'Hi cut', min: 1000, max: 20000, step: 10, curve: 'log', value: state.delay.highCut, format: F.hz },
      { key: 'width', label: 'Width', min: 0, max: 1, step: 0.01, value: state.delay.width, format: F.pct1 },
      { key: 'wobble', label: 'Wobble', min: 0, max: 1, step: 0.01, value: state.delay.wobble, format: F.pct1 },
      { key: 'mix', label: 'Mix', min: 0, max: 0.9, step: 0.005, value: state.delay.mix, format: (v) => Math.round(v * 100) + ' %' }
    ],
    reverb: [
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.005, value: state.reverb.mix, format: (v) => Math.round(v * 100) + ' %' },
      { key: 'decay', label: 'Decay', min: 0.2, max: 10, step: 0.05, value: state.reverb.decay, format: F.s1 },
      { key: 'preDelay', label: 'Pre', min: 0, max: 200, step: 1, value: state.reverb.preDelay, format: F.ms },
      { key: 'size', label: 'Size', min: 0, max: 1, step: 0.01, value: state.reverb.size, format: F.pct1 },
      { key: 'diffusion', label: 'Diffuse', min: 0, max: 1, step: 0.01, value: state.reverb.diffusion, format: F.pct1 },
      { key: 'damping', label: 'Damp', min: 800, max: 16000, step: 10, curve: 'log', value: state.reverb.damping, format: F.hz },
      { key: 'lowCut', label: 'Low cut', min: 20, max: 1200, step: 1, curve: 'log', value: state.reverb.lowCut, format: F.hz },
      { key: 'highCut', label: 'Hi cut', min: 1000, max: 20000, step: 10, curve: 'log', value: state.reverb.highCut, format: F.hz },
      { key: 'width', label: 'Width', min: 0, max: 1, step: 0.01, value: state.reverb.width, format: F.pct1 },
      { key: 'trim', label: 'Trim', min: -12, max: 6, step: 0.1, value: state.reverb.trim, format: F.db }
    ]
  };

  Object.entries(groups).forEach(([group, specs]) => {
    const host = rows[group];
    if (!host) return;
    const container = (host.classList.contains('knob-row') || host.classList.contains('miniknob')) ? host : (() => {
      const d = document.createElement('div'); d.className = 'knob-row'; host.appendChild(d); return d;
    })();
    const stateKey = (group === 'transport' || group === 'monitor') ? 'input' : group;
    buildKnobRow(container, group, specs.map((k) => Object.assign({}, k, {
      defaultValue: state[stateKey][k.key],
      stateGroup: stateKey
    })));
  });
}

/* push the whole state into the knob widgets (silent) */
function syncKnobs() {
  Object.keys(KNOBS).forEach((group) => {
    Object.keys(KNOBS[group]).forEach((key) => {
      const k = KNOBS[group][key];
      const st = k.o.stateGroup || group;
      if (state[st] && key in state[st]) k.set(state[st][key], true);
    });
  });
}

/* ── reference-tone note pad ──────────────────────────────────── */
function buildToneNotes() {
  const host = $('#noteGrid');
  if (!host) return;
  const notes = (PRESETS.tone && PRESETS.tone.notes) || NOTE_NAMES;
  host.innerHTML = '';
  notes.forEach((n, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'notebtn' + (n.indexOf('#') >= 0 ? ' sharp' : '');
    b.textContent = n;
    b.setAttribute('aria-label', 'Reference pitch ' + n);
    if (i === state.tone.note) b.classList.add('active');
    b.addEventListener('click', () => {
      state.tone.note = i;
      if (!state.tone.on) {
        state.tone.on = true;
        const cb = $('#toneOn'); if (cb) cb.checked = true;
        ensureEngine().then(syncTone).catch(() => {});
        queueMicPolicy();
      }
      syncTone();
    });
    host.appendChild(b);
  });
  const ro = $('#toneReadout');
  if (ro) { ro.textContent = toneLabel(); ro.classList.toggle('off', !state.tone.on); }
}

/* ── preset plumbing ──────────────────────────────────────────── */
function fillSelect(sel, items, valueKey, labelKey, current) {
  sel.innerHTML = items.map((it) => `<option value="${it[valueKey]}">${it[labelKey]}</option>`).join('');
  if (current !== undefined && current !== null) sel.value = current;
}

function applyPreset(group, params, opts = {}) {
  const s = state[group];
  if (!s) return;
  Object.entries(params).forEach(([k, v]) => {
    if (k === 'bands') return;
    if (k in s) s[k] = v;
  });
  if (params.bands) {
    state.eq.bands.forEach((b) => {
      const arr = params.bands[b.id];
      if (!arr) return;
      const spec = EQ_SPEC.find((x) => x.id === b.id);
      const isCut = spec.type === 'highpass' || spec.type === 'lowpass';
      b.freq = arr[0];
      if (isCut) {
        b.q = arr[1];
        b.on = arr.length > 2 ? !!arr[2] : true;
        if (arr.length > 3) b.slope = arr[3];
      }
      else { b.gain = arr[1]; b.q = arr[2]; }
    });
    drawEq(); refreshBandRows();
  }
  if (KNOBS[group] && !opts.skipKnobs) {
    Object.keys(KNOBS[group]).forEach((k) => { if (k in s) KNOBS[group][k].set(s[k], true); });
  }
  syncControls();
  syncAll(false);
  if (group === 'reverb') scheduleIR();
  if (group === 'eq') { drawEq(); refreshBandRows(); }
}

function syncControls() {
  const on = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
  on('#monitorOn', state.input.monitorDb > -59.5);
  on('#inputMute', state.input.mute);
  on('#metroOn', state.metro.on);
  on('#toneOn', state.tone.on);
  on('#eqOn', state.eq.on);
  on('#compOn', state.comp.on);
  on('#driveOn', state.drive.on);
  on('#delayOn', state.delay.on);
  on('#reverbOn', state.reverb.on);
  on('#delaySync', state.delay.sync);
  on('#optDither', state.rec.dither);
  $('#selChannel').value = String(state.input.channels);
  $('#selSignature').value = state.metro.signature;
  $('#selSubdivision').value = String(state.metro.subdivision);
  $('#selCountIn').value = String(state.metro.countInBars);
  $('#selClickSound').value = state.metro.sound;
  $('#selDivision').value = state.delay.division;
  const oc = $('#selOctave'), ca = $('#selCalib');
  if (oc) oc.value = String(state.tone.octave);
  if (ca) ca.value = String(state.tone.calib);
  const dsel = $('#selDepth');
  if (dsel) {
    dsel.value = String(state.rec.depth);
    dsel.disabled = isLite();
    dsel.title = isLite() ? 'Lite writes 16-bit · switch to Pro for 24 / 32-bit' : 'Export bit depth';
  }
  showBpm();
  $('#selDevice').value = state.input.device;
  const divSel = $('#selDivision');
  if (divSel) divSel.style.opacity = state.delay.sync ? '1' : '0.45';
  if (KNOBS.delay && KNOBS.delay.timeMs) KNOBS.delay.timeMs.disable(state.delay.sync);
  const ci = $('#selCountIn');
  if (ci) {
    ci.disabled = !state.metro.on;
    ci.style.opacity = state.metro.on ? '1' : '0.42';
    ci.title = state.metro.on ? 'Bars of click before the take begins' : 'Enable the metronome to use a count-in';
  }
  const mb = $('#metroCleanBadge');
  if (mb) {
    mb.textContent = state.metro.on ? 'click → out only' : 'clean take';
    mb.classList.toggle('ok', true);
  }
  updateChips();
}

const SECTIONS = ['sec-recorder', 'sec-input', 'sec-metro', 'sec-comp', 'sec-tone', 'sec-eq', 'sec-drive', 'sec-delay', 'sec-reverb', 'sec-export'];

/* ── wiring ───────────────────────────────────────────────────── */
function wire() {
  /* input */
  $('#btnArm').addEventListener('click', async () => {
    try { await armInput(); toast('Input armed · monitoring'); }
    catch (e) { console.error('[BHAR] armInput', e && e.stack); toast('Could not open input: ' + (e.message || e), true); }
  });
  $('#btnRefreshDevices').addEventListener('click', () => armInput(true).then(listDevices).catch((e) => toast('Device error: ' + e.message, true)));
  $('#selDevice').addEventListener('change', (e) => {
    if (rec.active || rec.pending) {                       /* switching mid-take would splice two streams together */
      e.target.value = state.input.device;
      toast('Stop the take before changing the input device', true);
      return;
    }
    state.input.device = e.target.value;
    armInput(true).catch((err) => toast('Device error: ' + err.message, true));
  });
  $('#selChannel').addEventListener('change', (e) => {
    if (rec.active || rec.pending) {
      e.target.value = String(state.input.channels);
      toast('Stop the take before changing the channel count', true);
      return;
    }
    state.input.channels = Number(e.target.value) || 1;
    rec.chans = state.input.channels;
    $('#srcTag').textContent = 'mic · ' + (state.input.channels === 2 ? 'st' : 'mono');
    armInput(true).catch(() => {});
    updateChips();
  });
  $$('#modeSeg button').forEach((b) => {
    b.addEventListener('click', () => { requestMode(b.dataset.mode); });
  });
  bindScopeTrim();
  $('#btnTrimAuto').addEventListener('click', () => autoTrimTake());
  $('#btnTrimReset').addEventListener('click', () => {
    if (!currentTake) return;
    setTrim(0, currentTake.duration);
    toast('Trim reset');
  });
  $('#btnTrackLoad').addEventListener('click', () => $('#trackFile').click());
  $('#trackFile').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) loadTrackFile(f);
    e.target.value = '';
  });
  $('#btnTrackPlay').addEventListener('click', () => {
    if (!trackBuf) return;
    if (trackSrc) stopTrack(); else { trackAutoStarted = false; playTrack(0); }
  });
  $('#btnTrackClear').addEventListener('click', () => {
    stopTrack(); trackBuf = null; trackAutoStarted = false;
    queueMicPolicy();
    state.track.name = ''; state.track.kind = ''; state.track.dur = 0;
    syncTrack(); updateTrackTime();
    toast('Backing track cleared');
  });
  $('#trackLoop').addEventListener('change', (e) => {
    state.track.loop = e.target.checked;
    if (trackSrc) trackSrc.loop = state.track.loop;
    toast('Loop ' + (state.track.loop ? 'on' : 'off'));
  });

  $('#monitorOn').addEventListener('change', (e) => {
    setMonitor(e.target.checked, { quiet: false });
  });
  $$('#monSeg button').forEach((b) => {
    b.addEventListener('click', () => {
      const wasOff = !(state.input.monitorDb > -59.5);
      state.input.monitorSrc = b.dataset.src;
      syncMonitor();
      if (wasOff) setMonitor(true, { quiet: false });
      else toast('Monitoring · ' + monitorLabel());
    });
  });
  $('#inputMute').addEventListener('change', (e) => { state.input.mute = e.target.checked; syncInput(); });
  $('#selEcho').value = state.input.echo;
  $('#selEcho').addEventListener('change', (e) => {
    state.input.echo = e.target.value;
    syncMicUI();
    if (stream && !rec.active && !rec.pending) armInput(true).catch(() => {});
    const msg = state.input.echo === 'off' ? 'Raw mic · headphones recommended' :
      state.input.echo === 'on' ? 'Echo cancel on · speakers' : 'Echo cancel while the click or tone plays';
    toast(msg);
    queueMicPolicy();
  });

  /* record transport */
  $('#btnRecord').addEventListener('click', () => {
    if (rec.active) { stopRecording(); return; }
    if (rec.pending) { cancelRecording(); return; }
    startRecording();
  });
  $('#btnPlayTake').addEventListener('click', () => { if (currentTake) auditionTake(currentTake); });
  $('#btnDiscard').addEventListener('click', () => {
    if (!currentTake) return;
    const i = takes.indexOf(currentTake);
    if (play.take === currentTake) stopAudition();
    if (i >= 0) takes.splice(i, 1);
    setCurrentTake(takes[0] || null);
    setState('Ready', currentTake ? currentTake.name : 'awaiting input');
    if (!currentTake) $('#timer').textContent = fmtTime(0);
    toast('Take discarded');
  });

  /* module toggles */
  const toggles = [['#eqOn', 'eq'], ['#compOn', 'comp'], ['#driveOn', 'drive'], ['#delayOn', 'delay'], ['#reverbOn', 'reverb']];
  toggles.forEach(([sel, group]) => {
    $(sel).addEventListener('change', (e) => {
      state[group].on = e.target.checked;
      if (group === 'eq') { syncEq(); drawEq(); }
      else if (group === 'comp') { syncComp(); drawCompCurve(); }
      else if (group === 'drive') { syncDrive(); drawDriveCurve(); }
      else if (group === 'delay') syncDelay();
      else syncReverb();
    });
  });

  /* metronome */
  $('#metroOn').addEventListener('change', (e) => {
    state.metro.on = e.target.checked;
    if (state.metro.on) { ensureEngine().then(() => { if (state.metro.on) metro.start(); }).catch(() => {}); }
    else if (!rec.active && !rec.pending) metro.stop();
    syncControls();
    queueMicPolicy();
  });
  const bpmSet = (v) => {
    state.metro.bpm = clamp(Math.round(v), BPM_MIN, BPM_MAX);
    showBpm(true);
    if (state.delay.sync) syncDelay();
    /* no grid restart: the scheduler picks the new tempo up on the
       next click, phase intact — a restart used to gap + desync */
    metro.retimePending();
    if (KNOBS.delay) KNOBS.delay.timeMs.set(state.delay.timeMs, true);
  };
  const bpmEl = $('#bpmDisplay');
  const bpmIn = $('#bpmInput');
  if (bpmIn) {
    let skipCommit = false;
    const commit = () => {
      const v = parseFloat(String(bpmIn.value).replace(/[^\d.]/g, ''));
      if (isFinite(v) && v > 0) bpmSet(v);
      bpmIn.value = state.metro.bpm;   /* always show what was actually applied */
    };
    bpmIn.addEventListener('focus', () => { try { bpmIn.select(); } catch (e) {} });
    /* digits only — the tempo applies on Enter / blur, so Esc can revert it */
    bpmIn.addEventListener('keypress', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;      /* keep Ctrl+A / Ctrl+C working */
      if (e.key.length === 1 && !/[0-9]/.test(e.key)) e.preventDefault();
    });
    bpmIn.addEventListener('paste', (e) => {
      const t = (e.clipboardData || window.clipboardData).getData('text');
      if (!/^\s*\d{1,3}\s*$/.test(t)) e.preventDefault();
    });
    bpmIn.addEventListener('blur', () => { if (skipCommit) { skipCommit = false; return; } commit(); });
    bpmIn.addEventListener('keydown', (e) => {
      /* Enter commits and keeps the caret in the field so ↑/↓ still nudge it */
      if (e.key === 'Enter') { e.preventDefault(); commit(); try { bpmIn.select(); } catch (err) {} }
      else if (e.key === 'Escape') { e.preventDefault(); skipCommit = true; bpmIn.value = state.metro.bpm; bpmIn.blur(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        bpmSet(state.metro.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
        try { bpmIn.select(); } catch (err) {}
      }
    });
    bpmEl.addEventListener('click', () => { bpmIn.focus(); try { bpmIn.select(); } catch (err) {} });
    bpmEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      bpmSet(state.metro.bpm + (e.deltaY > 0 ? -1 : 1) * (e.shiftKey ? 1 : 3));
    }, { passive: false });
  }

  let taps = [];
  $('#btnTap').addEventListener('click', () => {
    const t = nowMs();
    taps = taps.filter((x) => t - x < 2600);
    taps.push(t);
    if (taps.length >= 2) {
      const gaps = taps.slice(1).map((x, i) => x - taps[i]);
      const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      bpmSet(60000 / avg);
    }
    $('#btnTap').style.background = 'rgba(246,200,120,0.25)';
    setTimeout(() => { $('#btnTap').style.background = ''; }, 90);
  });

  $('#selSignature').addEventListener('change', (e) => {
    state.metro.signature = e.target.value;
    syncControls();
    buildBeatDots(sig().n);   /* even before the engine is ready */
    metro.retimePending();
    if (state.delay.sync) syncDelay();
  });
  $('#selSubdivision').addEventListener('change', (e) => {
    state.metro.subdivision = Number(e.target.value) || 1;
    /* the scheduler reads the subdivision live — no restart needed */
  });
  $('#selCountIn').addEventListener('change', (e) => { state.metro.countInBars = Number(e.target.value) || 0; });
  $('#selClickSound').addEventListener('change', (e) => { state.metro.sound = e.target.value; });

  /* reference tone */
  $('#toneOn').addEventListener('change', (e) => {
    state.tone.on = e.target.checked;
    ensureEngine().then(syncTone).catch(() => {});
    syncTone();
    queueMicPolicy();
    if (state.tone.on) toast(`Reference tone · ${toneLabel()}`);
  });
  $('#selOctave').addEventListener('change', (e) => { state.tone.octave = Number(e.target.value) || 4; syncTone(); });
  $('#selCalib').addEventListener('change', (e) => { state.tone.calib = Number(e.target.value) || 440; syncTone(); });

  /* delay */
  $('#selDivision').addEventListener('change', (e) => { state.delay.division = e.target.value; syncDelay(); });
  $('#delaySync').addEventListener('change', (e) => {
    state.delay.sync = e.target.checked;
    if (KNOBS.delay && KNOBS.delay.timeMs) KNOBS.delay.timeMs.disable(state.delay.sync);
    $('#selDivision').style.opacity = state.delay.sync ? '1' : '0.45';
    syncDelay();
  });

  /* presets */
  $('#selEqPreset').addEventListener('change', (e) => {
    const p = PRESETS.eq.find((x) => x.id === e.target.value);
    if (p) applyPreset('eq', { on: true, bands: p.bands }, { skipKnobs: true });
    toast(p ? 'EQ · ' + p.name : 'EQ preset');
  });
  $('#selCompPreset').addEventListener('change', (e) => {
    const p = PRESETS.compressor.find((x) => x.id === e.target.value);
    if (p) applyPreset('comp', Object.assign({ on: p.id !== 'off' }, p.params));
    toast(p ? 'Compressor · ' + p.name : '');
  });
  $('#selDrivePreset').addEventListener('change', (e) => {
    const p = PRESETS.drive.find((x) => x.id === e.target.value);
    if (p) applyPreset('drive', Object.assign({ on: p.id !== 'off' }, p.params));
    toast(p ? 'Overdrive · ' + p.name : '');
  });
  $('#selDelayPreset').addEventListener('change', (e) => {
    const p = PRESETS.delay.find((x) => x.id === e.target.value);
    if (p) applyPreset('delay', Object.assign({ on: true }, p.params));
    toast(p ? 'Delay · ' + p.name : '');
  });
  $('#selReverbPreset').addEventListener('change', (e) => {
    const p = PRESETS.reverb.find((x) => x.id === e.target.value);
    if (p) applyPreset('reverb', Object.assign({ on: true }, p.params));
    toast(p ? 'Reverb · ' + p.name : '');
  });
  $('#btnEqReset').addEventListener('click', () => {
    EQ_SPEC.forEach((spec, i) => {
      const b = state.eq.bands[i];
      b.freq = spec.freq; b.gain = 0; b.q = spec.q; b.slope = spec.slope || 12; b.on = spec.on !== false;
    });
    syncEq(); drawEq(); refreshBandRows();
    toast('EQ reset to flat');
  });

  /* export */
  $('#selDepth').addEventListener('change', (e) => {
    if (isLite()) { e.target.value = '16'; return; }
    state.rec.depth = Number(e.target.value) || 24;
    updateChips(); updateExportButtons(); renderTakes(); syncControls();
  });
  $('#optDither').addEventListener('change', (e) => { state.rec.dither = e.target.checked; });
  $('#inpFilename').addEventListener('input', (e) => { state.rec.filename = e.target.value; });
  $('#btnExport').addEventListener('click', () => { if (currentTake) downloadTake(currentTake); });
  $('#btnExportAll').addEventListener('click', () => {
    takes.slice().reverse().forEach((t, i) => setTimeout(() => downloadTake(t, takes.length - 1 - i), i * 350));
  });
  $('#btnClearAll').addEventListener('click', () => {
    if (play.src) stopAudition();
    takes.length = 0;
    currentTake = null;
    play.take = null;
    renderTakes(); setCurrentTake(null); setRecordUI(false);
    $('#timer').textContent = fmtTime(0);
    toast('Session cleared');
  });

  /* modal + shortcuts */
  const modal = $('#modalShortcuts');
  $('#btnShortcuts').addEventListener('click', () => { modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false'); });
  $('#btnCloseModal').addEventListener('click', () => { modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); });
  modal.addEventListener('click', (e) => { if (e.target === modal) { modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); } });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (modeModalResolver) return;                  /* the Pro dialog owns the keyboard */
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'r') { e.preventDefault(); $('#btnRecord').click(); }
    else if (k === 'm') { e.preventDefault(); $('#metroOn').checked = !$('#metroOn').checked; $('#metroOn').dispatchEvent(new Event('change')); }
    else if (k === 't') { e.preventDefault(); $('#btnTap').click(); }
    else if (k === 'g') {
      e.preventDefault();
      state.tone.on = !state.tone.on;
      const cb = $('#toneOn'); if (cb) cb.checked = state.tone.on;
      ensureEngine().then(syncTone).catch(() => {});
      syncTone();
      queueMicPolicy();
    }
    else if (e.code === 'Space') { e.preventDefault(); if (currentTake) auditionTake(currentTake); }
    else if (k === 'escape') {
      if (play.src) stopAudition();
      if (trackSrc) stopTrack();
      if (rec.active) stopRecording();
      modal.classList.remove('open');
      if (modeModalResolver) modeModalResolver(false);
    } else if (k === '?' || (e.shiftKey && k === '/')) { modal.classList.toggle('open'); }
    else if (k === 'l') { e.preventDefault(); requestMode(isLite() ? 'pro' : 'lite'); }
    else if (/^[1-9]$/.test(k) || k === '0') {
      /* 1–9 walk the cards that are actually on screen, 0 lands on the last one */
      const list = SECTIONS.filter((id) => { const el = document.getElementById(id); return el && el.offsetParent !== null; });
      const idx = k === '0' ? list.length - 1 : Number(k) - 1;
      const el = document.getElementById(list[idx] || '');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  const relayout = () => { layoutStamp++; redrawAll(); };
  window.addEventListener('resize', relayout);
  window.addEventListener('orientationchange', relayout);
  if (window.ResizeObserver) {
    try { new ResizeObserver(() => { layoutStamp++; redrawAll(); }).observe(document.querySelector('.stage')); } catch (e) {}
  }
}

/* ── modeline / animation ─────────────────────────────────────── */
const dotOffAt = new Map();   /* dot element -> ctx time to switch off (no timers) */
function updateBeatVisuals() {
  if (!N.ctx) return;
  const t = N.ctx.currentTime;
  const dots = $$('#beatDots .beatdot');
  if (!dots.length) return;
  /* a click reaches the ears `outputLatency` after its audio-clock
     time — light the dots then, so eye and ear agree */
  const lat = N.ctx.outputLatency || N.ctx.baseLatency || 0;
  const due = t + lat;
  const q = metro.queue;
  while (metro.visCursor < q.length && q[metro.visCursor].t <= due) {
    const e = q[metro.visCursor++];
    const d = dots[e.beat % dots.length];
    if (d) {
      d.classList.add('on');
      dotOffAt.set(d, e.t + lat + Math.max(0.07, Math.min(0.18, secPerBeat() * 0.6)));
    }
  }
  if (metro.visCursor > 256) { q.splice(0, metro.visCursor); metro.visCursor = 0; }
  for (const [d, off] of dotOffAt) {
    if (t >= off) { d.classList.remove('on'); dotOffAt.delete(d); }
  }
}

const viz = { tComp: 0, tEq: 0, tTrack: 0, tGr: 0, tScope: 0 };
function updateCountIn() {
  const box = $('#countin');
  if (!box || !N.ctx) return;
  const perBar = sig().n;
  const total = (state.metro.countInBars | 0) * perBar;
  /* stay visible until the downbeat itself — the scheduler arms the
     capture 250 ms early, which used to hide the final "1" */
  const anchor = rec.pending ? rec.pending.at : rec.countAt;
  const show = !!anchor && state.metro.on && total > 0 && N.ctx.currentTime <= anchor + 0.02;
  box.classList.toggle('show', show);
  box.setAttribute('aria-hidden', show ? 'false' : 'true');
  if (!show) return;
  /* count beats on the live click grid: the number changes on the
     exact sample the click sounds, even if the tempo was nudged
     mid count-in (the pending start is re-anchored on change) */
  const beats = metro.running
    ? metro.beatsUntil(anchor)
    : Math.max(0, Math.ceil((anchor - N.ctx.currentTime) / secPerBeat() - 0.02));
  const waiting = beats > total;                /* parked on the next bar line */
  /* while parked the number stays pinned to the count-in length,
     instead of ticking 7-6-5 before the bar starts */
  const shown = waiting ? total : beats;
  const num = box.querySelector('b');
  const label = box.querySelector('span');
  if (num.textContent !== String(shown)) {
    num.textContent = shown;
    num.classList.remove('pop');
    void num.offsetWidth;         /* restart the pop animation */
    num.classList.add('pop');
  }
  label.textContent = waiting
    ? `count-in · waiting for bar · ${state.metro.signature}`
    : `count-in · ${state.metro.signature} · ${state.metro.bpm} BPM`;
}

let fpsAcc = 0, fpsCount = 0, lastFpsT = nowMs();
function frame() {
  requestAnimationFrame(frame);
  const now = nowMs();
  fpsAcc += now - lastFpsT; fpsCount++; lastFpsT = now;

  /* the scope only needs feeding while it is on screen */
  const scopeCv = $('#scope');
  let scopeOn = true;
  if (scopeCv) {
    const r = scopeCv.getBoundingClientRect();
    scopeOn = r.bottom > -80 && r.top < window.innerHeight + 80;
  }
  if (scopeOn) {
    if (isLite()) {
      /* no analyser, no meters — the scope only shows the take / rec timer,
         so ~9 fps is plenty */
      if (now - viz.tScope > 110) { viz.tScope = now; drawScope(); }
    } else {
      if (N.ctx) { pushScope(); updateMeters(); }
      drawScope();
    }
  }
  if (!isLite() && now - viz.tGr > 50) { viz.tGr = now; drawGrMeter(); }
  if (now - viz.tComp > 66) { drawCompCurve(); viz.tComp = now; }
  if (now - viz.tEq > 52) {
    viz.tEq = now;
    const eqCv = $('#eqCanvas');
    if (eqCv) {
      const r = eqCv.getBoundingClientRect();
      if (r.bottom > -80 && r.top < window.innerHeight + 80) drawEq();
    }
  }
  checkPendingStart();

  /* timer / transport readout */
  if (rec.active) {
    const t = Math.max(0, N.ctx.currentTime - rec.t0);
    $('#timer').textContent = fmtTime(t);
    setState('Recording', `capturing · ${fmtTime(t)}${state.metro.on ? ' · click audible' : ''}`);
  } else if (play.take && play.src) {
    const p = clamp(N.ctx.currentTime - play.t0, 0, play.dur);
    $('#timer').textContent = fmtTime(p);
  }

  updateBeatVisuals();
  updateCountIn();
  if (trackSrc && now - viz.tTrack > 100) { viz.tTrack = now; updateTrackTime(); }

  if (fpsCount >= 30) {
    const fps = Math.round(1000 / (fpsAcc / fpsCount));
    let stats = `engine idle · click record to arm ${fmtRate(sessionRate())} capture`;
    if (N.ctx) {
      const rate = (N.ctx.sampleRate / 1000).toFixed(N.ctx.sampleRate % 1000 ? 1 : 0);
      const lat = ((N.ctx.outputLatency || N.ctx.baseLatency || 0) * 1000).toFixed(1);
      stats = `engine live · ${rate} kHz · graph ${Math.round(lat)} ms · ${state.worklets ? 'worklet DSP' : 'native DSP'} · ${fps} fps`;
    }
    $('#footStats').textContent = stats;
    fpsAcc = 0; fpsCount = 0;
  }
}

/* developer handle — poke at the engine from the console if you like */
window.BHAR = {
  get state() { return state; },
  get nodes() { return N; },
  get takes() { return takes; },
  get rec() { return rec; },
  get meters() { return met; },
  get gr() { return meter.gr; },
  get mode() { return state.mode; },
  setMode,
  audit: auditClean,
  micPolicy: () => ({ mode: state.input.echo, clean: !!state.input.micClean, needed: cleanMicNeeded() }),
  ensure: ensureEngine,
  encodeWav, makeImpulse, PRESETS
};

/* ── boot ─────────────────────────────────────────────────────── */
async function init() {
  /* mode first — it decides the context rate, the graph and the visible cards */
  state.mode = readSavedMode() || (isLowEndDevice() ? 'lite' : 'pro');
  applyModeState(state.mode);

  const src = await loadPresets();

  /* selects from the JSON bank */
  const meta = PRESETS.metronome;
  fillSelect($('#selSignature'), meta.signatures.map((s) => ({ v: s, l: s })), 'v', 'l', state.metro.signature);
  fillSelect($('#selSubdivision'), (meta.subdivisions || []).map((s) => ({ v: s.value, l: s.label })), 'v', 'l', state.metro.subdivision);
  fillSelect($('#selEqPreset'), PRESETS.eq.map((p) => ({ v: p.id, l: p.name })), 'v', 'l', 'flat');
  fillSelect($('#selCompPreset'), PRESETS.compressor.map((p) => ({ v: p.id, l: p.name })), 'v', 'l', 'vocal-level');
  fillSelect($('#selDrivePreset'), PRESETS.drive.map((p) => ({ v: p.id, l: p.name })), 'v', 'l', 'warm-tape');
  fillSelect($('#selDelayPreset'), PRESETS.delay.map((p) => ({ v: p.id, l: p.name })), 'v', 'l', 'dotted-eighth');
  fillSelect($('#selReverbPreset'), PRESETS.reverb.map((p) => ({ v: p.id, l: p.name })), 'v', 'l', 'studio-plate');

  if (meta.defaults) {
    state.metro.bpm = meta.defaults.bpm;
    state.metro.signature = meta.defaults.signature;
    state.metro.subdivision = meta.defaults.subdivision;
    state.metro.volume = meta.defaults.volume;
    state.metro.countInBars = meta.defaults.countInBars;
  }

  /* coherent starting point that matches the visible preset names */
  const startEq = PRESETS.eq.find((x) => x.id === 'flat');
  const startComp = PRESETS.compressor.find((x) => x.id === 'vocal-level');
  const startDrive = PRESETS.drive.find((x) => x.id === 'off');
  const startDelay = PRESETS.delay.find((x) => x.id === 'dotted-eighth');
  const startRev = PRESETS.reverb.find((x) => x.id === 'studio-plate');
  if (!isLite()) {
    if (startEq) applyPreset('eq', { on: true, bands: startEq.bands }, { skipKnobs: true });
    if (startComp) applyPreset('comp', Object.assign({ on: true }, startComp.params));
    if (startDrive) applyPreset('drive', Object.assign({ on: false }, startDrive.params));
    if (startDelay) applyPreset('delay', Object.assign({ on: true }, startDelay.params));
    if (startRev) applyPreset('reverb', Object.assign({ on: true }, startRev.params));
  }

  /* reference tone: notes, octaves and tunings come from the JSON bank */
  const toneCfg = PRESETS.tone || {};
  if (toneCfg.defaults) {
    ['note', 'octave', 'calib', 'volume', 'sub'].forEach((k) => {
      if (toneCfg.defaults[k] !== undefined) state.tone[k] = toneCfg.defaults[k];
    });
  }
  fillSelect($('#selOctave'), (toneCfg.octaves || [1, 2, 3, 4, 5, 6]).map((o) => ({ v: o, l: 'Octave ' + o })), 'v', 'l', state.tone.octave);
  fillSelect($('#selCalib'), (toneCfg.tunings || [440]).map((f) => ({ v: f, l: 'A4 = ' + f + ' Hz' })), 'v', 'l', state.tone.calib);
  buildToneNotes();

  buildKnobs();
  buildEqBands();
  bindEqCanvas();        /* node dragging was never wired up before */
  buildBeatDots(sig().n);
  wire();
  syncControls();
  syncKnobs();
  setRuler('live');
  renderTakes();
  setState('Ready', 'awaiting input');
  setBadge('live');
  drawIR();
  redrawAll();
  frame();

  /* first gesture wakes the audio engine (browsers require it) */
  const wake = async () => {
    try {
      await ensureEngine();
      listDevices();
      redrawAll();
    } catch (e) { /* silent */ }
  };
  ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => { if (!N.ctx) wake(); }, { once: true }));

  console.log(`%c BHAR Studio Recorder %c preset bank: ${src} · ${PRESETS.reverb.length} reverbs · ${PRESETS.delay.length} delays%s`,
    'background:#f6c878;color:#1a1204;border-radius:4px;font-weight:700', 'color:#4fe0c8', '');
}

init().catch((err) => {
  console.error('[BHAR] init', err && err.stack);
  const t = document.getElementById('toast');
  if (t) { t.textContent = 'Could not start the recorder — ' + (err && err.message ? err.message : err); t.classList.add('show', 'err'); }
});
})();

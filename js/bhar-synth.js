const ENGINE_CODE = `// BHAR SYNTH — analog voice engine, performance edition.
// Sample-for-sample identical output to v1, but with the hot path rewritten so it
// performs zero allocations and hoists every transcendental it can out of the
// per-sample loop.  Runs as an AudioWorkletProcessor ("bhar-analog").
(() => {
  "use strict";

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  // Date.now() in a worklet is coarsened to a whole number of milliseconds.
  // Measure that resolution once so the load meter can convert tick counts
  // into milliseconds.
  let TICK_MS = 1;
  (function calibrateClock() {
    const first = Date.now();
    let now = first;
    let spins = 0;
    while (now === first && spins++ < 40000) now = Date.now();
    const step = now - first;
    if (step > 0 && step < 64) TICK_MS = step;
  })();
  const pow2 = (x) => Math.pow(2, x);
  const hz = (note) => 440 * pow2((note - 69) / 12);

  // envelope curve shaping (identical to v1)
  const shapePow = (x, amt) => Math.pow(x, pow2(amt * 2));

  // ---- band-limited waveform (polyBLEP corrected triangle/saw) -------------
  function waveform(pos, saw, angle, dt) {
    const w = saw
      ? Math.min(0.95, Math.max(1e-4, dt * (6e-6 + angle * 994e-6)))
      : Math.max(0.001, Math.min(0.999, 1 - angle));
    return pos < w ? (2 * pos) / w - 1 : 1 - (2 * (pos - w)) / (1 - w);
  }

  // polyBLEP residual for the pulse edge
  function blepResidual(p, w) {
    if (p < w) {
      const x = 1 - p / w;
      return -(x * x);
    }
    if (p > 1 - w) {
      const x = p - 1;
      return (x / w + 1) * (x / w + 1);
    }
    return 0;
  }

  // ---- state variable filter (g = tan(pi*fc/sr), k = 2 - res*0.188) --------
  function svfStep(st, x, g, k, mode) {
    const r = (st[0] + g * (x - st[1])) / (1 + g * (g + k));
    const n = st[1] + g * r;
    const hp = x - k * r - n;
    st[0] = 2 * r - st[0];
    st[1] = 2 * n - st[1];
    return mode === 0 ? n : mode === 1 ? hp : mode === 2 ? r : hp + n;
  }

  // ---- 4-pole ladder (s = one-pole coefficient, 0..1) ---------------------
  function ladderStep(st, x, s, res, hp, slope) {
    let v = Math.tanh(x - res * 0.43 * st[3]);
    let cur = v;
    for (let n = 0; n < 4; n++) {
      st[n] += s * (cur - st[n]);
      cur = hp ? cur - st[n] : st[n];
      if (n === slope - 1) v = cur;
    }
    return v;
  }

  // ---- envelope (release >= 0 means the voice is in its release stage) ----
  function envValue(rec, t, rel, held) {
    const e = rec.e;
    const sc = e.scale / 100;
    const atk = e.attack * sc;
    const dec = e.decay * sc;
    const hld = e.hold * sc;
    t -= e.delay * sc;
    if (rel >= 0 && !e.latch) return held * (1 - Math.pow(Math.min(1, rel / (e.release * sc + 0.001)), rec.rcExp));
    if (t < 0) return 0;
    if (e.loop) t %= atk + dec + hld + 0.001;
    if (t < atk) return Math.pow(t / atk, rec.acExp);
    t -= atk + hld;
    if (t < 0) return 1;
    if (t < dec) return 1 - (1 - e.sustain) * Math.pow(t / dec, rec.dcExp);
    return e.sustain;
  }

  // ---- LFO ---------------------------------------------------------------
  const LFO_TRI = 0, LFO_PULSE = 1, LFO_SAW = 2, LFO_RANDOM = 3;
  function lfoValue(e, t, absT, bpm, prev, shape) {
    const local = t - e.delay;
    if (local < 0) return 0;
    const rate = e.sync ? bpm / 60 / e.div : e.rate;
    const cycles = (e.reset ? local : absT) * rate + e.phase;
    const ph = cycles % 1;
    let v;
    if (shape === LFO_TRI) {
      const tri = 1 - 4 * Math.abs(ph - 0.5);
      v = e.var === 0 ? tri : (1 - e.var) * tri + e.var * Math.sin(ph * 6.28318);
    } else if (shape === LFO_PULSE) {
      v = ph < e.var ? 1 : -1;
    } else if (shape === LFO_SAW) {
      v = (2 * ph - 1) * (1 - 2 * e.var);
    } else {
      v = Math.sin(Math.floor(cycles) * 132.17) * (1 - e.var) + (Math.random() * 2 - 1) * e.var;
    }
    if (e.repeats && local * rate >= e.repeats) return 0;
    v =
      (e.uni ? (v + 1) / 2 : v) *
      Math.min(1, local / (e.fade + 1e-4)) *
      (e.repeats && e.out ? Math.min(1, (e.repeats / rate - local) / e.out) : 1);
    return prev + (v - prev) * (1 - e.smooth * 0.999);
  }

  // ---- modulation source / destination tables -----------------------------
  const SRC = {
    "LFO 1": 0, "LFO 2": 1, "LFO 3": 2, "LFO 4": 3,
    "Filter EG": 4, "Amp EG": 5, "Mod EG": 6, "Noise EG": 7,
    Velocity: 8, Gate: 9, "Key Pitch": 10, Random: 11, Constant: 12,
    "Mod Wheel": 13, "Pitch Wheel": 14, "Pad X": 15, "Pad Y": 16,
    Pressure: 17, Aftertouch: 18, Sustain: 19,
  };
  const NSRC = 20;
  const EXPR0 = 13; // expression values start here

  const DEST = {};
  (function buildDest() {
    let i = 0;
    for (let o = 0; o < 3; o++) for (const k of ["angle", "pw", "tune", "mix", "beat"]) DEST["osc." + o + "." + k] = i++;
    for (let c = 0; c < 6; c++) DEST["channels." + c + ".level"] = i++;
    DEST["sv.cut"] = i++;
    DEST["sv.res"] = i++;
    DEST["lad.cut"] = i++;
    DEST["lad.res"] = i++;
    DEST["pan"] = i++;
    DEST["spread"] = i++;
    DEST["level"] = i++;
    DEST["blend"] = i++;
    DEST["fm"] = i++;
    DEST["color"] = i++;
  })();
  const NDEST = Object.keys(DEST).length;
  const D_OSC = 0; // osc.<n>.{angle,pw,tune,mix,beat} => D_OSC + n*5 + field
  const D_ANGLE = 0, D_PW = 1, D_TUNE = 2, D_MIX = 3, D_BEAT = 4;
  const D_CHAN = 15;
  const D_SV_CUT = 21, D_SV_RES = 22, D_LAD_CUT = 23, D_LAD_RES = 24;
  const D_PAN = 25, D_SPREAD = 26, D_LEVEL = 27, D_BLEND = 28, D_FM = 29, D_COLOR = 30;

  const MODE_LP = 0, MODE_HP = 1, MODE_BP = 2, MODE_NOTCH = 3;
  const modeCode = (m) => (m === "LP" ? MODE_LP : m === "HP" ? MODE_HP : m === "BP" ? MODE_BP : MODE_NOTCH);

  // Compile a part into flat, monomorphic records. Cached per state object, so
  // it costs nothing while a knob is being dragged.
  const compiled = new WeakMap();
  function compile(part) {
    let c = compiled.get(part);
    if (c) return c;
    const osc = part.osc.map((o) => ({
      saw: o.shape === "Saw",
      sync: o.sync | 0,
      reset: !!o.reset,
      oct: o.oct, tune: o.tune, beat: o.beat, track: o.track,
      angle: o.angle, pw: o.pw, mix: o.mix,
      pitchLfo: o.pitchLfo, pitchEg: o.pitchEg, waveLfo: o.waveLfo,
    }));
    const ch = part.channels.map((x) => ({ level: x.level, sv: !!x.sv, lad: !!x.lad }));
    const lfo = part.lfo.map((l) => ({
      shape:
        l.shape === "Tri / Sine" ? LFO_TRI : l.shape === "Pulse" ? LFO_PULSE : l.shape === "Saw / Ramp" ? LFO_SAW : LFO_RANDOM,
      raw: l,
    }));
    const routes = [];
    let n = 0;
    for (const r of part.routes || []) {
      const s = SRC[r.source];
      const ctl = SRC[r.controller];
      const d = DEST[r.dest];
      if (s === undefined || ctl === undefined || d === undefined) continue;
      const tr = r.transform === "Squared" ? 1 : r.transform === "Cubed" ? 2 : r.transform === "Limit Low" ? 3 : r.transform === "Limit High" ? 4 : 0;
      routes.push(s, ctl, d, r.amount, tr);
      n++;
    }
    const env = part.env.map((e) => ({
      e,
      acExp: pow2(e.ac * 2),
      dcExp: pow2(e.dc * 2),
      rcExp: pow2(e.rc * 2),
    }));
    c = {
      part,
      osc,
      ch,
      lfo,
      env,
      routeCount: n,
      routes: Float64Array.from(routes),
      svMode: modeCode(part.sv.mode),
      ladMode: part.lad.mode === "HP" ? 1 : 0,
      noiseRedFirst: part.noise.startsWith("Red"),
      noiseWhiteLast: part.noise.endsWith("White"),
      ringA: part.ring === "1\\u00D72" ? 0 : 1,
      ringB: part.ring === "1\\u00D72" ? 1 : 2,
      fmSrc: part.fmRoute === "3\\u21921" ? 2 : 0,
      fmDst: part.fmRoute === "1\\u21923" ? 2 : part.fmRoute === "3\\u21921" ? 0 : 1,
      glideRate: part.curve === "Constant Rate",
      glideExp: part.curve === "Exponential",
      svSpace: part.sv.space,
      series: !!part.series,
      svSeries: !!part.sv.series,
      ladSlope: part.lad.slope | 0,
    };
    compiled.set(part, c);
    return c;
  }

  class Voice {
    constructor(lane, note, vel, id, time, part, previous, spreadPos, count) {
      this.i = lane;
      this.n = note;
      this.v = vel;
      this.id = id;
      this.t = time;
      this.previous = previous;
      this.u = spreadPos;
      this.count = count;
      this.sqrtCount = Math.sqrt(count);
      this.rel = -1;
      this.amp = 0;
      this.rand = Math.random() * 2 - 1;
      this.ph = new Float64Array(3);
      this.raw = new Float64Array(3);
      this.inc = new Float64Array(3);
      this.wrap = [false, false, false];
      this.mix = new Float64Array(3);
      this.oAngle = new Float64Array(3);
      this.oPw = new Float64Array(3);
      this.oDt = new Float64Array(3);
      this.oEdge = new Float64Array(3);
      this.levels = new Float64Array(6);
      this.ls = new Float64Array(4);
      this.es = new Float64Array(3);
      this.held = new Float64Array(3);
      this.src = new Float64Array(NSRC);
      this.dst = new Float64Array(NDEST);
      this.gain = 0;
      this.red = 0;
      this.white = 0;
      this.noiseEnv = 0;
      this.noiseHeld = 0;
      this.fs0 = new Float64Array(2);
      this.fs1 = new Float64Array(2);
      this.fs2 = new Float64Array(4);
      this.fmult = 1;
      this.sres = 0;
      this.lres = 0;
      this.blend = 0;
      this.fm = 0;
      this.color = 0;
      this.pan = 0;
      this.left = 0.7071;
      this.right = 0.7071;
      this.svG0 = 0;
      this.svG1 = 0;
      this.ladS = 0;
      this.cutSV = 3600;
      this.cutSV2 = 3600;
      this.cutLad = 1800;
      this.svK = 2;
      this.ladRes = 0;
      this.arCut = false;
      this.fmOn = false;
      this.n2 = new Float64Array(3);
      this.beatDst = new Float64Array(3);
      for (let u = 0; u < 3; u++) { this.n2[u] = NaN; this.beatDst[u] = NaN; }
      this.kFmult = NaN;
      this.kSvCut = NaN;
      this.kLadCut = NaN;
      this.p = null;
      this.c = null;
      this.dead = false;
      this.glideTime = 0;
      if (part) {
        this.p = part;
        this.c = compile(part);
        for (let u = 0; u < 3; u++) this.ph[u] = this.c.osc[u].reset ? 0 : Math.random();
      }
    }

    // Re-point at a new state snapshot without disturbing oscillator phase.
    attach(part) {
      this.p = part;
      this.c = compile(part);
      for (let u = 0; u < 3; u++) { this.n2[u] = NaN; this.beatDst[u] = NaN; }
      this.kFmult = NaN;
      this.kSvCut = NaN;
      this.kLadCut = NaN;
    }

    release(t) {
      if (this.rel >= 0) return;
      this.rel = t;
      this.held[0] = this.es[0];
      this.held[1] = this.es[1];
      this.held[2] = this.es[2];
      this.noiseHeld = this.noiseEnv;
    }

    // Runs every 16 samples: envelopes, LFOs, the mod matrix, and all
    // coefficients that stay constant across the block.
    prepare(part, now, exp, bpm, stepDest, stepValue) {
      const c = this.c || compile(part);
      const osc = c.osc;
      const sr = sampleRate;
      const since = now - this.t;
      const relT = this.rel < 0 ? -1 : now - this.rel;
      const es = this.es;
      const env = c.env;

      for (let f = 0; f < 3; f++) {
        const rec = env[f];
        const d = rec.e;
        const rate = d.sync ? bpm / 60 / (d.div || 1) : 1;
        es[f] = envValue(rec, since * rate, relT < 0 ? relT : relT * rate, this.held[f]) * (relT < 0 ? 1 - d.vel * (1 - this.v) : 1);
      }
      const relEnv = env[1].e;
      const relScale = relEnv.sync ? bpm / 60 / (relEnv.div || 1) : 1;
      if (relT > Math.max(0.03, (relEnv.release * relEnv.scale) / 100 / relScale) && !relEnv.latch) this.dead = true;

      // sources: per-voice first, then the shared expression block
      const src = this.src;
      for (let f = 0; f < 4; f++) {
        this.ls[f] = lfoValue(part.lfo[f], since, now, bpm, this.ls[f], c.lfo[f].shape);
        src[f] = this.ls[f];
      }
      const noiseEnv =
        relT < 0
          ? Math.min(1, since / (part.noiseAttack + 0.001)) *
            (part.noiseSustain ? 1 : Math.exp(-Math.max(0, since - part.noiseAttack) / (part.noiseRelease + 0.001)))
          : this.noiseHeld * Math.max(0, 1 - relT / (part.noiseRelease + 0.001));
      this.noiseEnv = noiseEnv;
      src[4] = es[0];
      src[5] = es[1];
      src[6] = es[2];
      src[7] = noiseEnv;
      src[8] = this.v;
      src[9] = relT < 0 ? 1 : 0;
      src[10] = (this.n - 60) / 60;
      src[11] = this.rand;
      src[12] = 1;
      for (let k = 0; k < 7; k++) src[EXPR0 + k] = exp[k];

      // modulation matrix -> flat destination buffer
      const dst = this.dst;
      for (let k = 0; k < NDEST; k++) dst[k] = 0;
      const routes = c.routes;
      for (let k = 0, rl = c.routeCount; k < rl; k++) {
        const o = k * 5;
        let val = src[routes[o] | 0];
        const tr = routes[o + 4];
        if (tr === 1) val = val * val;
        else if (tr === 2) val = val * val * val;
        else if (tr === 3) val = val < 0 ? 0 : val;
        else if (tr === 4) val = val > 0 ? 0 : val;
        dst[routes[o + 2] | 0] += val * src[routes[o + 1] | 0] * routes[o + 3];
      }
      if (stepDest >= 0) dst[stepDest] += stepValue;

      const mix = this.mix;
      const levels = this.levels;
      for (let u = 0; u < 3; u++) mix[u] = clamp(osc[u].mix + dst[D_OSC + u * 5 + D_MIX], 0, 1);
      for (let u = 0; u < 6; u++) levels[u] = clamp(c.ch[u].level + dst[D_CHAN + u], 0, 1);
      this.fm = clamp(part.fm + dst[D_FM], 0, 1) * 0.95;
      this.color = clamp(part.color + dst[D_COLOR], 0, 1);
      this.blend = clamp(part.blend + dst[D_BLEND], 0, 1);
      this.sres = clamp(part.sv.res + dst[D_SV_RES] * 10, 0, 10);
      this.lres = clamp(part.lad.res + dst[D_LAD_RES] * 10, 0, 10);

      // glide
      const fromNote = this.previous === null || this.previous === undefined ? this.n : this.previous;
      const dist = this.n - fromNote;
      const glide = part.glide * (c.glideRate ? Math.abs(dist) / 12 : 1);
      let g = glide ? Math.min(1, (now - (this.glideTime || this.t)) / glide) : 1;
      if (part.gated && relT >= 0) g = glide ? Math.min(1, (this.rel - this.t) / glide) : 1;
      if (c.glideExp) g = 1 - Math.pow(1 - g, 3);
      let note = fromNote + dist * g;
      if (part.gliss) note = Math.round(note);

      const pitch = note + src[SRC["Pitch Wheel"]] * 2 + (part.variance * this.rand + part.detune * this.u) / 100;
      for (let u = 0; u < 3; u++) {
        const o = osc[u];
        const n2 =
          60 +
          (pitch - 60) * o.track / 100 +
          o.oct * 12 +
          o.tune +
          o.pitchLfo * this.ls[0] +
          o.pitchEg * es[2] +
          dst[D_OSC + u * 5 + D_TUNE] * 7;
        const beatDst = dst[D_OSC + u * 5 + D_BEAT];
        if (n2 !== this.n2[u] || beatDst !== this.beatDst[u]) {
          this.n2[u] = n2;
          this.beatDst[u] = beatDst;
          this.inc[u] = Math.max(1, hz(n2) + o.beat + beatDst * 7) / sr;
        }
      }

      // Per-block oscillator constants.  angle, pw and the band-limiting edge
      // only change between prepare() calls, and when the FM amount is zero the
      // instantaneous phase increment is exactly inc[u], so all of it can be
      // hoisted out of the sample loop without altering a single bit.
      const fmOn = this.fm !== 0;
      const waveLfoAmt = this.ls[2];
      for (let u = 0; u < 3; u++) {
        const o = osc[u];
        this.oAngle[u] = clamp(o.angle + o.waveLfo * waveLfoAmt + dst[D_OSC + u * 5 + D_ANGLE], 0, 1);
        this.oPw[u] = clamp(o.pw + o.waveLfo * waveLfoAmt + dst[D_OSC + u * 5 + D_PW], 0, 1);
        const dt = this.inc[u];
        this.oDt[u] = dt;
        const angle = this.oAngle[u];
        this.oEdge[u] = o.saw
          ? Math.min(0.95, Math.max(1e-4, dt * sr * (6e-6 + angle * 994e-6)))
          : Math.max(0.001, Math.min(0.999, 1 - angle));
      }
      this.fmOn = fmOn;

      this.fmult = pow2(((note - 60) * part.keytrack) / 1200 + es[0] * part.egDepth * 5 + this.ls[1] * part.cutLfo * 4);
      this.amp = (Math.max(0, es[1]) * this.v * clamp(part.level + dst[D_LEVEL], 0, 1)) / this.sqrtCount * 0.23;
      this.pan = clamp(part.pan + this.rand * clamp(part.spread + dst[D_SPREAD], 0, 1) + dst[D_PAN], -1, 1);
      this.left = Math.sqrt((1 - this.pan) * 0.5);
      this.right = Math.sqrt((1 + this.pan) * 0.5);

      // filter coefficients: hoisted out of the sample loop when the cutoff is
      // not being modulated at audio rate (the overwhelmingly common case)
      this.arCut = part.cutOsc !== 0;
      this.svK = 2 - this.sres * 0.188;
      this.ladRes = this.lres * 0.43;
      if (!this.arCut) this.updateCutoffs(sr);
    }

    updateCutoffs(sr) {
      const p = this.p;
      const dst = this.dst;
      const fmult = this.fmult;
      const kSv = dst[D_SV_CUT];
      const kLad = dst[D_LAD_CUT];
      if (fmult === this.kFmult && kSv === this.kSvCut && kLad === this.kLadCut) return;
      this.kFmult = fmult;
      this.kSvCut = kSv;
      this.kLadCut = kLad;
      const cutSV = Math.max(20, p.sv.cut * fmult * pow2(dst[D_SV_CUT] * 4));
      const cutLad = Math.max(20, p.lad.cut * fmult * pow2(dst[D_LAD_CUT] * 4));
      this.cutSV = cutSV;
      this.cutSV2 = cutSV * pow2(this.c.svSpace / 50);
      this.cutLad = cutLad;
      this.svG0 = Math.tan((Math.PI * Math.min(cutSV, sr * 0.44)) / sr);
      this.svG1 = Math.tan((Math.PI * Math.min(this.cutSV2, sr * 0.44)) / sr);
      this.ladS = 1 - Math.exp((-6.28318 * Math.min(cutLad, sr * 0.44)) / sr);
    }

    render(part, aux) {
      const sr = sampleRate;
      const c = this.c;
      const osc = c.osc;
      const ch = c.ch;
      const dst = this.dst;
      const inc = this.inc;
      const ph = this.ph;
      const raw = this.raw;
      const mix = this.mix;
      const levels = this.levels;
      const oAngle = this.oAngle;
      const oPw = this.oPw;
      const oDt = this.oDt;
      const oEdge = this.oEdge;
      const fmOn = this.fmOn;
      const fmAmt = this.fm;
      const fmSrc = c.fmSrc;
      const fmDst = c.fmDst;
      const wrap = this.wrap;
      let svSum = 0;
      let ladSum = 0;

      if (!fmOn) {
        // fast path: no audio-rate FM, every increment is a block constant
        for (let u = 0; u < 3; u++) {
          const w = oDt[u];
          const edge = oEdge[u];
          let k = ph[u] + (w < 0.48 ? w : 0.48);
          wrap[u] = k >= 1;
          if (c.osc[u].sync && wrap[c.osc[u].sync - 1]) k = 0;
          if (k >= 1) k -= 1;
          ph[u] = k;
          const carrier = raw[u] = k < edge ? (2 * k) / edge - 1 : 1 - (2 * (k - edge)) / (1 - edge);
          const pw = oPw[u];
          let pulse;
          if (pw === 0) pulse = 1;
          else if (pw === 1) pulse = -1;
          else {
            let a = k - pw + 1;
            if (a >= 1) a -= 1;
            let r1, r2;
            if (k < w) { const q = 1 - k / w; r1 = -(q * q); }
            else if (k > 1 - w) { const q = (k - 1) / w + 1; r1 = q * q; }
            else r1 = 0;
            if (a < w) { const q = 1 - a / w; r2 = -(q * q); }
            else if (a > 1 - w) { const q = (a - 1) / w + 1; r2 = q * q; }
            else r2 = 0;
            pulse = (k >= pw ? 1 : -1) - r1 + r2;
          }
          const out = (carrier + (pulse - carrier) * mix[u]) * levels[u];
          const cn = ch[u];
          if (cn.sv) svSum += out;
          if (cn.lad) ladSum += out;
        }
      } else {
        for (let u = 0; u < 3; u++) {
          const dt = inc[u];
          let w = dt;
          if (u === fmDst) w = dt * (1 + raw[fmSrc] * fmAmt);
          let k = ph[u] + (w < 0.48 ? w : 0.48);
          wrap[u] = k >= 1;
          if (c.osc[u].sync && wrap[c.osc[u].sync - 1]) k = 0;
          if (k >= 1) k -= 1;
          ph[u] = k;
          const angle = clamp(osc[u].angle + osc[u].waveLfo * this.ls[2] + dst[D_OSC + u * 5 + D_ANGLE], 0, 1);
          const edge = osc[u].saw
            ? Math.min(0.95, Math.max(1e-4, w * sr * (6e-6 + angle * 994e-6)))
            : Math.max(0.001, Math.min(0.999, 1 - angle));
          const carrier = raw[u] = k < edge ? (2 * k) / edge - 1 : 1 - (2 * (k - edge)) / (1 - edge);
          const pw = clamp(osc[u].pw + osc[u].waveLfo * this.ls[2] + dst[D_OSC + u * 5 + D_PW], 0, 1);
          let pulse;
          if (pw === 0) pulse = 1;
          else if (pw === 1) pulse = -1;
          else pulse = (k >= pw ? 1 : -1) - blepResidual(k, w) + blepResidual((k - pw + 1) % 1, w);
          const out = (carrier + (pulse - carrier) * mix[u]) * levels[u];
          const cn = ch[u];
          if (cn.sv) svSum += out;
          if (cn.lad) ladSum += out;
        }
      }

      // noise: red (one-pole) plus differentiated white
      const nz = Math.random() * 2 - 1;
      this.red = 0.996 * this.red + 0.004 * nz;
      const red = this.red * 12;
      const diff = (nz - this.white) * 0.7;
      this.white = nz;
      const color = this.color;
      const noise = (c.noiseRedFirst ? red : nz) * (1 - color) + (c.noiseWhiteLast ? nz : diff) * color;

      for (let u = 3; u < 6; u++) {
        const chan = ch[u];
        let s;
        if (u === 3) s = (c.ringA === 0 ? raw[0] * raw[1] : raw[1] * raw[2]) * levels[3];
        else if (u === 4) s = noise * this.noiseEnv * levels[4];
        else s = aux * levels[5];
        if (chan.sv) svSum += s;
        if (chan.lad) ladSum += s;
      }

      let cutSV = this.cutSV;
      let cutSV2 = this.cutSV2;
      let cutLad = this.cutLad;
      let g0 = this.svG0;
      let g1 = this.svG1;
      let ladS = this.ladS;
      if (this.arCut) {
        const mult = this.fmult * pow2(raw[0] * part.cutOsc);
        cutSV = Math.max(20, part.sv.cut * mult * pow2(dst[D_SV_CUT] * 4));
        cutLad = Math.max(20, part.lad.cut * mult * pow2(dst[D_LAD_CUT] * 4));
        cutSV2 = cutSV * pow2(c.svSpace / 50);
        g0 = Math.tan((Math.PI * Math.min(cutSV, sr * 0.44)) / sr);
        g1 = Math.tan((Math.PI * Math.min(cutSV2, sr * 0.44)) / sr);
        ladS = 1 - Math.exp((-6.28318 * Math.min(cutLad, sr * 0.44)) / sr);
      }

      const svMode = c.svMode;
      const a = svfStep(this.fs0, svSum, g0, this.svK, svMode);
      let sv = svfStep(this.fs1, c.svSeries ? a : svSum, g1, this.svK, svMode);
      if (!c.svSeries) sv = (a + sv) * 0.5;
      const lad = ladderStep(this.fs2, ladSum + (c.series ? sv : 0), ladS, this.lres, c.ladMode === 1, c.ladSlope);

      this.gain += (this.amp - this.gain) * 0.024;
      return (sv * (1 - this.blend) + lad * this.blend) * this.gain;
    }
  }

  class AnalogProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.voices = [];
      this.keys = [new Map(), new Map(), new Map()];
      this.last = [undefined, undefined, undefined];
      this.exp = new Float64Array(7);
      this.q = [];
      this.maxV = 16;
      this.automation = null;
      this.needPrepare = false;
      this.now = 0;
      this.frames = 0;
      this.load = 0;
      this.gov = 0;
      this.tickSum = 0;
      this.budgetSum = 0;
      this.port.onmessage = ({ data }) => {
        const type = data.type;
        if (type === "state") {
          this.s = data.state;
          this.parts = data.state.parts;
          this.compiled = this.parts.map(compile);
          this.needPrepare = true;
          return;
        }
        if (type === "expr") {
          const idx = SRC[data.key];
          const v = data.value;
          if (idx !== undefined && idx >= EXPR0) this.exp[idx - EXPR0] = v;
          if (data.key === "Sustain" && !v) {
            for (const vc of this.voices) if (vc.pending) vc.release(currentTime);
          }
          return;
        }
        if (type === "budget") {
          this.maxV = data.voices;
          if (data.block) this.block = data.block;
          return;
        }
        if (type === "panic") {
          this.q.length = 0;
          this.automation = null;
          this.exp[SRC.Sustain - EXPR0] = 0;
          for (const key of this.keys) key.clear();
          this.tails = [];
          for (const v of this.voices) this.tails.push({ i: v.i, l: v.lastL || 0, r: v.lastR || 0, k: 64 });
          this.voices = [];
          return;
        }
        // note / step events: keep the queue in time order with an insertion
        const at = data.at || 0;
        let i = this.q.length;
        while (i > 0 && (this.q[i - 1].at || 0) > at) i--;
        this.q.splice(i, 0, data);
      };
    }

    trigger(ev, now) {
      if (ev.type === "step") {
        (this.automation || (this.automation = []))[ev.i] = ev;
        return;
      }
      const lane = ev.i;
      const note = ev.n;
      const vel = ev.v;
      const id = ev.id;
      const part = this.parts[lane];
      const keys = this.keys[lane];
      const live = this.voices.filter((v) => v.i === lane && v.rel < 0);
      const prevNote = this.last[lane];

      if (part.mode === "Mono") {
        if (ev.type === "on") keys.set(id, ev);
        else keys.delete(id);
        const held = Array.from(keys.values());
        if (!held.length) {
          for (const v of live) this.off(v, now);
          return;
        }
        const picked =
          part.priority === "Last"
            ? held[held.length - 1]
            : held.reduce((a, b) => (part.priority === "High" ? (a.n > b.n ? a : b) : a.n < b.n ? a : b));
        ev = picked;
        if (live[0] && live[0].id === picked.id) return;
        if (live.length && part.legato) {
          const v = live[0];
          v.previous = v.n;
          v.n = picked.n;
          v.id = picked.id;
          v.v = picked.v;
          v.glideTime = now;
          this.last[lane] = picked.n;
          return;
        }
        for (const v of live) v.release(now);
      } else if (ev.type === "off") {
        for (const v of live) if (v.id === id) this.off(v, now);
        return;
      }

      const voicesWanted = part.mode === "Unison" ? Math.min(part.limit, part.unison) : 1;
      for (let m = 0; m < voicesWanted; m++) {
        const mine = this.voices.filter((v) => v.i === lane && v.rel < 0);
        if (mine.length >= part.limit || this.voices.length >= this.maxV) {
          const pool = mine.length >= part.limit ? mine : this.voices;
          let victim = null;
          for (let k = 0; k < pool.length; k++) if (pool[k].rel >= 0) { victim = pool[k]; break; }
          if (!victim && part.steal !== "No Stealing") {
            let best = Infinity;
            for (let k = 0; k < pool.length; k++) {
              const v = pool[k];
              const score = part.steal === "Quietest Note" ? v.amp : part.steal === "Newest Note" ? -(v.t) : v.t;
              if (best === Infinity || score < best) { best = score; victim = v; }
            }
          }
          if (!victim) break;
          const at = this.voices.indexOf(victim);
          if (at >= 0) this.voices.splice(at, 1);
          (this.tails || (this.tails = [])).push({ i: lane, l: victim.lastL || 0, r: victim.lastR || 0, k: 64 });
        }
        const pos = voicesWanted === 1 ? 0 : (m / (voicesWanted - 1)) * 2 - 1;
        const voice = new Voice(lane, note, vel, id, now, part, part.glideLegato && !live.length ? null : prevNote, pos, voicesWanted);
        this.voices.push(voice);
      }
      this.last[lane] = note;
    }

    off(voice, now) {
      if (this.exp[SRC.Sustain - EXPR0]) voice.pending = true;
      else voice.release(now);
    }

    process(inputs, outputs) {
      if (!this.parts) return true;
      const t0 = Date.now();
      const out = outputs;
      const frames = out[0][0].length;
      const exp = this.exp;

      for (let i = 0; i < frames; i++) {
        const t = currentTime + i / sampleRate;
        let dirty = false;
        const q = this.q;
        while (q.length && (q[0].at || 0) <= t) {
          this.trigger(q.shift(), t);
          dirty = true;
        }
        if (i % 16 === 0 || dirty || this.needPrepare) {
          this.needPrepare = false;
          const voices = this.voices;
          for (let k = voices.length - 1; k >= 0; k--) {
            const v = voices[k];
            const part = this.parts[v.i];
            if (v.p !== part) v.attach(part);
            const step = this.automation && this.automation[v.i];
            v.prepare(part, t, exp, this.s.bpm, step ? DEST[step.dest] ?? -1 : -1, step ? step.value : 0);
            if (v.dead) voices.splice(k, 1);
          }
        }
        const voices = this.voices;
        for (let k = 0; k < voices.length; k++) {
          const v = voices[k];
          const r = v.render(this.parts[v.i], 0);
          v.lastL = r * v.left;
          v.lastR = r * v.right;
          out[v.i][0][i] += v.lastL;
          out[v.i][1][i] += v.lastR;
        }
        const tails = this.tails;
        if (tails && tails.length) {
          for (let k = tails.length - 1; k >= 0; k--) {
            const tl = tails[k];
            out[tl.i][0][i] += (tl.l * tl.k) / 64;
            out[tl.i][1][i] += (tl.r * tl.k) / 64;
            if (--tl.k <= 0) tails.splice(k, 1);
          }
        }
      }

      this.frames++;
      if (this.frames % 24 === 0) this.port.postMessage(this.voices.length);
      // DSP load meter. AudioWorkletGlobalScope has no performance.now(), and
      // Date.now() only ticks in whole milliseconds, so count how many clock
      // ticks elapse while the render quantum is being computed. Averaged over
      // 32 quanta that is an unbiased estimate of the time actually spent, which
      // lets the UI throttle polyphony before the device starts glitching.
      this.tickSum += Date.now() - t0;
      this.budgetSum += (frames / sampleRate) * 1000;
      if (++this.gov >= 32) {
        const load = this.budgetSum > 0 ? (this.tickSum * TICK_MS) / this.budgetSum : 0;
        this.gov = 0;
        this.tickSum = 0;
        this.budgetSum = 0;
        this.load = this.load * 0.5 + Math.min(4, load) * 0.5;
        this.port.postMessage({ load: +this.load.toFixed(3), voices: this.voices.length, max: this.maxV });
      }
      return true;
    }
  }

  registerProcessor("bhar-analog", AnalogProcessor);
})();
`;
const FX_CODE = `// BHAR SYNTH — texture worklet (bit-crusher + shimmer pitch shifter).
// Same maths as before, but with the per-sample closure and repeated constant
// work hoisted out so the loop only touches typed arrays.
(() => {
  "use strict";
  const RING = 16384;
  const MASK = RING - 1;
  const CH0_RATE = 2; // octave up
  const CH1_RATE = 1.498307; // perfect fifth up

  class Texture extends AudioWorkletProcessor {
    constructor(options) {
      super();
      const opts = (options && options.processorOptions) || {};
      this.mode = opts.mode;
      this.amount = opts.amount === undefined ? 0.5 : opts.amount;
      this.rings = [new Float32Array(RING), new Float32Array(RING)];
      this.pos = 0;
      this.phase = [0, 0.31];
      this.hold = [0, 0];
      this.window = Math.min(7000, sampleRate * 0.09);
      this.step = [(CH0_RATE - 1) / this.window, (CH1_RATE - 1) / this.window];
      this.updateAmount();
      this.port.onmessage = ({ data }) => {
        if (data && data.amount !== undefined) {
          this.amount = data.amount;
          this.updateAmount();
        }
      };
    }

    updateAmount() {
      this.holdEvery = 1 + Math.round(this.amount * 29);
      this.quant = Math.pow(2, 12 - Math.round(this.amount * 9));
    }

    process(inputs, outputs) {
      const out = outputs[0];
      if (!out || !out.length) return true;
      const frames = out[0].length;
      const input = inputs[0];
      const inL = input && input[0];
      const inR = (input && input.length > 1 && input[1]) || inL;

      if (this.mode === "crush") {
        const every = this.holdEvery;
        const q = this.quant;
        const hold = this.hold;
        const chans = out.length;
        for (let s = 0; s < frames; s++, this.pos++) {
          if (this.pos % every === 0) {
            for (let h = 0; h < chans; h++) {
              const src = (input && input[h]) || inL;
              hold[h] = Math.round((src ? src[s] || 0 : 0) * q) / q;
            }
          }
          for (let h = 0; h < chans; h++) out[h][s] = hold[h];
        }
        return true;
      }

      const ring = this.rings;
      const mask = MASK;
      const win = this.window;
      const step = this.step;
      const phase = this.phase;
      const chans = out.length;
      const buf0 = ring[0];
      const buf1 = ring.length > 1 ? ring[1] : ring[0];
      for (let s = 0; s < frames; s++, this.pos++) {
        const w = this.pos & mask;
        const l = inL ? inL[s] || 0 : 0;
        const r = inR ? (inR[s] === undefined || inR[s] === null ? l : inR[s]) : l;
        const mono = (l + r) * 0.5;
        buf0[w] = mono;
        buf1[w] = mono;
        for (let t = 0; t < chans; t++) {
          const ph = (phase[t] + step[t]) % 1;
          phase[t] = ph;
          const ph2 = (ph + 0.5) % 1;
          const buf = t === 0 ? buf0 : buf1;
          let g = this.pos - 16 - (1 - ph) * win;
          let i = Math.floor(g);
          let f = g - i;
          const a1 = buf[i & mask] * (1 - f) + buf[(i + 1) & mask] * f;
          g = this.pos - 16 - (1 - ph2) * win;
          i = Math.floor(g);
          f = g - i;
          const a2 = buf[i & mask] * (1 - f) + buf[(i + 1) & mask] * f;
          const blend = 0.5 - 0.5 * Math.cos(2 * Math.PI * ph);
          out[t][s] = a1 * blend + a2 * (1 - blend);
        }
      }
      return true;
    }
  }

  registerProcessor("bhar-texture", Texture);
})();
`;
const REC_CODE = "class Recorder extends AudioWorkletProcessor{constructor(){super();this.active=false;this.buf=new Float32Array(8192);this.n=0;this.port.onmessage=({data})=>{if(data?.at!=null){this.active=true;this.at=data.at;}if(data==='stop'){this.active=false;this.flush();this.port.postMessage('done')}}}flush(){if(!this.n)return;let b=this.n===this.buf.length?this.buf:this.buf.slice(0,this.n);this.port.postMessage(b,[b.buffer]);this.buf=new Float32Array(8192);this.n=0}process(inputs,outputs){if(this.active){let [l,r]=inputs[0]||[],frames=outputs[0][0].length;for(let i=0;i<frames;i++){if(currentTime+i/sampleRate<this.at)continue;this.buf[this.n++]=l?.[i]||0;this.buf[this.n++]=r?.[i]??l?.[i]??0;if(this.n===this.buf.length)this.flush()}}return true}}\nregisterProcessor('bhar-recorder',Recorder);\n";

// node_modules/gsap/gsap-core.js
function _assertThisInitialized(self) {
  if (self === void 0) {
    throw new ReferenceError("this hasn't been initialised - super() hasn't been called");
  }
  return self;
}
function _inheritsLoose(subClass, superClass) {
  subClass.prototype = Object.create(superClass.prototype);
  subClass.prototype.constructor = subClass;
  subClass.__proto__ = superClass;
}
/*!
 * GSAP 3.15.1
 * https://gsap.com
 *
 * @license Copyright 2008-2026, GreenSock. All rights reserved.
 * Subject to the terms at https://gsap.com/standard-license
 * @author: Jack Doyle, jack@greensock.com
*/
var _config = {
  autoSleep: 120,
  force3D: "auto",
  nullTargetWarn: 1,
  units: {
    lineHeight: ""
  }
};
var _defaults = {
  duration: 0.5,
  overwrite: false,
  delay: 0
};
var _suppressOverwrites;
var _reverting;
var _context;
var _bigNum = 1e8;
var _tinyNum = 1 / _bigNum;
var _2PI = Math.PI * 2;
var _HALF_PI = _2PI / 4;
var _gsID = 0;
var _sqrt = Math.sqrt;
var _cos = Math.cos;
var _sin = Math.sin;
var _isString = function _isString2(value) {
  return typeof value === "string";
};
var _isFunction = function _isFunction2(value) {
  return typeof value === "function";
};
var _isNumber = function _isNumber2(value) {
  return typeof value === "number";
};
var _isUndefined = function _isUndefined2(value) {
  return typeof value === "undefined";
};
var _isObject = function _isObject2(value) {
  return typeof value === "object";
};
var _isNotFalse = function _isNotFalse2(value) {
  return value !== false;
};
var _windowExists = function _windowExists2() {
  return typeof window !== "undefined";
};
var _isFuncOrString = function _isFuncOrString2(value) {
  return _isFunction(value) || _isString(value);
};
var _isTypedArray = typeof ArrayBuffer === "function" && ArrayBuffer.isView || function() {
};
var _isArray = Array.isArray;
var _randomExp = /random\([^)]+\)/g;
var _commaDelimExp = /,\s*/g;
var _strictNumExp = /(?:-?\.?\d|\.)+/gi;
var _numExp = /[-+=.]*\d+[.e\-+]*\d*[e\-+]*\d*/g;
var _numWithUnitExp = /[-+=.]*\d+[.e-]*\d*[a-z%]*/g;
var _complexStringNumExp = /[-+=.]*\d+\.?\d*(?:e-|e\+)?\d*/gi;
var _relExp = /[+-]=-?[.\d]+/;
var _delimitedValueExp = /[^,'"\[\]\s]+/gi;
var _unitExp = /^[+\-=e\s\d]*\d+[.\d]*([a-z]*|%)\s*$/i;
var _globalTimeline;
var _win;
var _coreInitted;
var _doc;
var _globals = {};
var _installScope = {};
var _coreReady;
var _install = function _install2(scope) {
  return (_installScope = _merge(scope, _globals)) && gsap;
};
var _missingPlugin = function _missingPlugin2(property, value) {
  return console.warn("Invalid property", property, "set to", value, "Missing plugin? gsap.registerPlugin()");
};
var _warn = function _warn2(message, suppress) {
  return !suppress && console.warn(message);
};
var _addGlobal = function _addGlobal2(name, obj) {
  return name && (_globals[name] = obj) && _installScope && (_installScope[name] = obj) || _globals;
};
var _emptyFunc = function _emptyFunc2() {
  return 0;
};
var _startAtRevertConfig = {
  suppressEvents: true,
  isStart: true,
  kill: false
};
var _revertConfigNoKill = {
  suppressEvents: true,
  kill: false
};
var _revertConfig = {
  suppressEvents: true
};
var _reservedProps = {};
var _lazyTweens = [];
var _lazyLookup = {};
var _lastRenderedFrame;
var _plugins = {};
var _effects = {};
var _nextGCFrame = 30;
var _harnessPlugins = [];
var _callbackNames = "";
var _harness = function _harness2(targets) {
  var target = targets[0], harnessPlugin, i;
  _isObject(target) || _isFunction(target) || (targets = [targets]);
  if (!(harnessPlugin = (target._gsap || {}).harness)) {
    i = _harnessPlugins.length;
    while (i-- && !_harnessPlugins[i].targetTest(target)) {
    }
    harnessPlugin = _harnessPlugins[i];
  }
  i = targets.length;
  while (i--) {
    targets[i] && (targets[i]._gsap || (targets[i]._gsap = new GSCache(targets[i], harnessPlugin))) || targets.splice(i, 1);
  }
  return targets;
};
var _getCache = function _getCache2(target) {
  return target._gsap || _harness(toArray(target))[0]._gsap;
};
var _getProperty = function _getProperty2(target, property, v) {
  return (v = target[property]) && _isFunction(v) ? target[property]() : _isUndefined(v) && target.getAttribute && target.getAttribute(property) || v;
};
var _forEachName = function _forEachName2(names, func) {
  return (names = names.split(",")).forEach(func) || names;
};
var _round = function _round2(value) {
  return Math.round(value * 1e5) / 1e5 || 0;
};
var _roundPrecise = function _roundPrecise2(value) {
  return Math.round(value * 1e7) / 1e7 || 0;
};
var _parseRelative = function _parseRelative2(start, value) {
  var operator = value.charAt(0), end = parseFloat(value.substr(2));
  start = parseFloat(start);
  return operator === "+" ? start + end : operator === "-" ? start - end : operator === "*" ? start * end : start / end;
};
var _arrayContainsAny = function _arrayContainsAny2(toSearch, toFind) {
  var l = toFind.length, i = 0;
  for (; toSearch.indexOf(toFind[i]) < 0 && ++i < l; ) {
  }
  return i < l;
};
var _lazyRender = function _lazyRender2() {
  var l = _lazyTweens.length, a = _lazyTweens.slice(0), i, tween;
  _lazyLookup = {};
  _lazyTweens.length = 0;
  for (i = 0; i < l; i++) {
    tween = a[i];
    tween && tween._lazy && (tween.render(tween._lazy[0], tween._lazy[1], true)._lazy = 0);
  }
};
var _isRevertWorthy = function _isRevertWorthy2(animation) {
  return !!(animation._initted || animation._startAt || animation.add);
};
var _lazySafeRender = function _lazySafeRender2(animation, time, suppressEvents, force) {
  _lazyTweens.length && !_reverting && _lazyRender();
  animation.render(time, suppressEvents, force || !!(_reverting && time < 0 && _isRevertWorthy(animation)));
  _lazyTweens.length && !_reverting && _lazyRender();
};
var _numericIfPossible = function _numericIfPossible2(value) {
  var n = parseFloat(value);
  return (n || n === 0) && (value + "").match(_delimitedValueExp).length < 2 ? n : _isString(value) ? value.trim() : value;
};
var _passThrough = function _passThrough2(p) {
  return p;
};
var _setDefaults = function _setDefaults2(obj, defaults2) {
  for (var p in defaults2) {
    p in obj || (obj[p] = defaults2[p]);
  }
  return obj;
};
var _setKeyframeDefaults = function _setKeyframeDefaults2(excludeDuration) {
  return function(obj, defaults2) {
    for (var p in defaults2) {
      p in obj || p === "duration" && excludeDuration || p === "ease" || (obj[p] = defaults2[p]);
    }
  };
};
var _merge = function _merge2(base, toMerge) {
  for (var p in toMerge) {
    base[p] = toMerge[p];
  }
  return base;
};
var _mergeDeep = function _mergeDeep2(base, toMerge) {
  for (var p in toMerge) {
    p !== "__proto__" && p !== "constructor" && p !== "prototype" && (base[p] = _isObject(toMerge[p]) ? _mergeDeep2(base[p] || (base[p] = {}), toMerge[p]) : toMerge[p]);
  }
  return base;
};
var _copyExcluding = function _copyExcluding2(obj, excluding) {
  var copy = {}, p;
  for (p in obj) {
    p in excluding || (copy[p] = obj[p]);
  }
  return copy;
};
var _inheritDefaults = function _inheritDefaults2(vars) {
  var parent = vars.parent || _globalTimeline, func = vars.keyframes ? _setKeyframeDefaults(_isArray(vars.keyframes)) : _setDefaults;
  if (_isNotFalse(vars.inherit)) {
    while (parent) {
      func(vars, parent.vars.defaults);
      parent = parent.parent || parent._dp;
    }
  }
  return vars;
};
var _arraysMatch = function _arraysMatch2(a1, a2) {
  var i = a1.length, match = i === a2.length;
  while (match && i-- && a1[i] === a2[i]) {
  }
  return i < 0;
};
var _addLinkedListItem = function _addLinkedListItem2(parent, child, firstProp, lastProp, sortBy) {
  if (firstProp === void 0) {
    firstProp = "_first";
  }
  if (lastProp === void 0) {
    lastProp = "_last";
  }
  var prev = parent[lastProp], t;
  if (sortBy) {
    t = child[sortBy];
    while (prev && prev[sortBy] > t) {
      prev = prev._prev;
    }
  }
  if (prev) {
    child._next = prev._next;
    prev._next = child;
  } else {
    child._next = parent[firstProp];
    parent[firstProp] = child;
  }
  if (child._next) {
    child._next._prev = child;
  } else {
    parent[lastProp] = child;
  }
  child._prev = prev;
  child.parent = child._dp = parent;
  return child;
};
var _removeLinkedListItem = function _removeLinkedListItem2(parent, child, firstProp, lastProp) {
  if (firstProp === void 0) {
    firstProp = "_first";
  }
  if (lastProp === void 0) {
    lastProp = "_last";
  }
  var prev = child._prev, next = child._next;
  if (prev) {
    prev._next = next;
  } else if (parent[firstProp] === child) {
    parent[firstProp] = next;
  }
  if (next) {
    next._prev = prev;
  } else if (parent[lastProp] === child) {
    parent[lastProp] = prev;
  }
  child._next = child._prev = child.parent = null;
};
var _removeFromParent = function _removeFromParent2(child, onlyIfParentHasAutoRemove) {
  child.parent && (!onlyIfParentHasAutoRemove || child.parent.autoRemoveChildren) && child.parent.remove && child.parent.remove(child);
  child._act = 0;
};
var _uncache = function _uncache2(animation, child) {
  if (animation && (!child || child._end > animation._dur || child._start < 0)) {
    var a = animation;
    while (a) {
      a._dirty = 1;
      a = a.parent;
    }
  }
  return animation;
};
var _recacheAncestors = function _recacheAncestors2(animation) {
  var parent = animation.parent;
  while (parent && parent.parent) {
    parent._dirty = 1;
    parent.totalDuration();
    parent = parent.parent;
  }
  return animation;
};
var _rewindStartAt = function _rewindStartAt2(tween, totalTime, suppressEvents, force) {
  return tween._startAt && (_reverting ? tween._startAt.revert(_revertConfigNoKill) : tween.vars.immediateRender && !tween.vars.autoRevert || tween._startAt.render(totalTime, true, force));
};
var _hasNoPausedAncestors = function _hasNoPausedAncestors2(animation) {
  return !animation || animation._ts && _hasNoPausedAncestors2(animation.parent);
};
var _elapsedCycleDuration = function _elapsedCycleDuration2(animation) {
  return animation._repeat ? _animationCycle(animation._tTime, animation = animation.duration() + animation._rDelay) * animation : 0;
};
var _animationCycle = function _animationCycle2(tTime, cycleDuration) {
  var whole = Math.floor(tTime = _roundPrecise(tTime / cycleDuration));
  return tTime && whole === tTime ? whole - 1 : whole;
};
var _parentToChildTotalTime = function _parentToChildTotalTime2(parentTime, child) {
  return (parentTime - child._start) * child._ts + (child._ts >= 0 ? 0 : child._dirty ? child.totalDuration() : child._tDur);
};
var _setEnd = function _setEnd2(animation) {
  return animation._end = _roundPrecise(animation._start + (animation._tDur / Math.abs(animation._ts || animation._rts || _tinyNum) || 0));
};
var _alignPlayhead = function _alignPlayhead2(animation, totalTime) {
  var parent = animation._dp;
  if (parent && parent.smoothChildTiming && animation._ts) {
    animation._start = _roundPrecise(parent._time - (animation._ts > 0 ? totalTime / animation._ts : ((animation._dirty ? animation.totalDuration() : animation._tDur) - totalTime) / -animation._ts));
    _setEnd(animation);
    parent._dirty || _uncache(parent, animation);
  }
  return animation;
};
var _postAddChecks = function _postAddChecks2(timeline2, child) {
  var t;
  if (child._time || !child._dur && child._initted || child._start < timeline2._time && (child._dur || !child.add)) {
    t = _parentToChildTotalTime(timeline2.rawTime(), child);
    if (!child._dur || _clamp(0, child.totalDuration(), t) - child._tTime > _tinyNum) {
      child.render(t, true);
    }
  }
  if (_uncache(timeline2, child)._dp && timeline2._initted && timeline2._time >= timeline2._dur && timeline2._ts) {
    if (timeline2._dur < timeline2.duration()) {
      t = timeline2;
      while (t._dp) {
        t.rawTime() >= 0 && t.totalTime(t._tTime);
        t = t._dp;
      }
    }
    timeline2._zTime = -_tinyNum;
  }
};
var _addToTimeline = function _addToTimeline2(timeline2, child, position, skipChecks) {
  child.parent && _removeFromParent(child);
  child._start = _roundPrecise((_isNumber(position) ? position : !position && _isFromOrFromStart(child) && (!timeline2._last || timeline2._last._start >= timeline2._time) ? timeline2._last ? timeline2._last._start : timeline2._time : position || timeline2 !== _globalTimeline ? _parsePosition(timeline2, position, child) : timeline2._time) + child._delay);
  child._end = _roundPrecise(child._start + (child.totalDuration() / Math.abs(child.timeScale()) || 0));
  _addLinkedListItem(timeline2, child, "_first", "_last", timeline2._sort ? "_start" : 0);
  _isFromOrFromStart(child) || (timeline2._recent = child);
  skipChecks || _postAddChecks(timeline2, child);
  timeline2._ts < 0 && _alignPlayhead(timeline2, timeline2._tTime);
  return timeline2;
};
var _scrollTrigger = function _scrollTrigger2(animation, trigger) {
  return (_globals.ScrollTrigger || _missingPlugin("scrollTrigger", trigger)) && _globals.ScrollTrigger.create(trigger, animation);
};
var _attemptInitTween = function _attemptInitTween2(tween, time, force, suppressEvents, tTime) {
  _initTween(tween, time, tTime);
  if (!tween._initted) {
    return 1;
  }
  if (!force && tween._pt && !_reverting && (tween._dur && tween.vars.lazy !== false || !tween._dur && tween.vars.lazy) && _lastRenderedFrame !== _ticker.frame) {
    _lazyTweens.push(tween);
    tween._lazy = [tTime, suppressEvents];
    return 1;
  }
};
var _parentPlayheadIsBeforeStart = function _parentPlayheadIsBeforeStart2(_ref) {
  var parent = _ref.parent;
  return parent && parent._ts && parent._initted && !parent._lock && (parent.rawTime() < 0 || _parentPlayheadIsBeforeStart2(parent));
};
var _isFromOrFromStart = function _isFromOrFromStart2(_ref2) {
  var data2 = _ref2.data;
  return data2 === "isFromStart" || data2 === "isStart";
};
var _renderZeroDurationTween = function _renderZeroDurationTween2(tween, totalTime, suppressEvents, force) {
  var prevRatio = tween.ratio, ratio = totalTime < 0 || !totalTime && (!tween._start && _parentPlayheadIsBeforeStart(tween) && !(!tween._initted && _isFromOrFromStart(tween)) || (tween._ts < 0 || tween._dp._ts < 0) && !_isFromOrFromStart(tween)) ? 0 : 1, repeatDelay = tween._rDelay, tTime = 0, pt, iteration, prevIteration;
  if (repeatDelay && tween._repeat) {
    tTime = _clamp(0, tween._tDur, totalTime);
    iteration = _animationCycle(tTime, repeatDelay);
    tween._yoyo && iteration & 1 && (ratio = 1 - ratio);
    if (iteration !== _animationCycle(tween._tTime, repeatDelay)) {
      prevRatio = 1 - ratio;
      tween.vars.repeatRefresh && tween._initted && tween.invalidate();
    }
  }
  if (ratio !== prevRatio || _reverting || force || tween._zTime === _tinyNum || !totalTime && tween._zTime) {
    if (!tween._initted && _attemptInitTween(tween, totalTime, force, suppressEvents, tTime)) {
      return;
    }
    prevIteration = tween._zTime;
    tween._zTime = totalTime || (suppressEvents ? _tinyNum : 0);
    suppressEvents || (suppressEvents = totalTime && !prevIteration);
    tween.ratio = ratio;
    tween._from && (ratio = 1 - ratio);
    tween._time = 0;
    tween._tTime = tTime;
    pt = tween._pt;
    while (pt) {
      pt.r(ratio, pt.d);
      pt = pt._next;
    }
    totalTime < 0 && _rewindStartAt(tween, totalTime, suppressEvents, true);
    tween._onUpdate && !suppressEvents && _callback(tween, "onUpdate");
    tTime && tween._repeat && !suppressEvents && tween.parent && _callback(tween, "onRepeat");
    if ((totalTime >= tween._tDur || totalTime < 0) && tween.ratio === ratio) {
      ratio && _removeFromParent(tween, 1);
      if (!suppressEvents && !_reverting) {
        _callback(tween, ratio ? "onComplete" : "onReverseComplete", true);
        tween._prom && tween._prom();
      }
    }
  } else if (!tween._zTime) {
    tween._zTime = totalTime;
  }
};
var _findNextPauseTween = function _findNextPauseTween2(animation, prevTime, time) {
  var child;
  if (time > prevTime) {
    child = animation._first;
    while (child && child._start <= time) {
      if (child.data === "isPause" && child._start > prevTime) {
        return child;
      }
      child = child._next;
    }
  } else {
    child = animation._last;
    while (child && child._start >= time) {
      if (child.data === "isPause" && child._start < prevTime) {
        return child;
      }
      child = child._prev;
    }
  }
};
var _setDuration = function _setDuration2(animation, duration, skipUncache, leavePlayhead) {
  var repeat = animation._repeat, dur = _roundPrecise(duration) || 0, totalProgress = animation._tTime / animation._tDur;
  totalProgress && !leavePlayhead && (animation._time *= dur / animation._dur);
  animation._dur = dur;
  animation._tDur = !repeat ? dur : repeat < 0 ? 1e10 : _roundPrecise(dur * (repeat + 1) + animation._rDelay * repeat);
  totalProgress > 0 && !leavePlayhead && _alignPlayhead(animation, animation._tTime = animation._tDur * totalProgress);
  animation.parent && _setEnd(animation);
  skipUncache || _uncache(animation.parent, animation);
  return animation;
};
var _onUpdateTotalDuration = function _onUpdateTotalDuration2(animation) {
  return animation instanceof Timeline ? _uncache(animation) : _setDuration(animation, animation._dur);
};
var _zeroPosition = {
  _start: 0,
  endTime: _emptyFunc,
  totalDuration: _emptyFunc
};
var _parsePosition = function _parsePosition2(animation, position, percentAnimation) {
  var labels2 = animation.labels, recent = animation._recent || _zeroPosition, clippedDuration = animation.duration() >= _bigNum ? recent.endTime(false) : animation._dur, i, offset, isPercent;
  if (_isString(position) && (isNaN(position) || position in labels2)) {
    offset = position.charAt(0);
    isPercent = position.substr(-1) === "%";
    i = position.indexOf("=");
    if (offset === "<" || offset === ">") {
      i >= 0 && (position = position.replace(/=/, ""));
      return (offset === "<" ? recent._start : recent.endTime(recent._repeat >= 0)) + (parseFloat(position.substr(1)) || 0) * (isPercent ? (i < 0 ? recent : percentAnimation).totalDuration() / 100 : 1);
    }
    if (i < 0) {
      position in labels2 || (labels2[position] = clippedDuration);
      return labels2[position];
    }
    offset = parseFloat(position.charAt(i - 1) + position.substr(i + 1));
    if (isPercent && percentAnimation) {
      offset = offset / 100 * (_isArray(percentAnimation) ? percentAnimation[0] : percentAnimation).totalDuration();
    }
    return i > 1 ? _parsePosition2(animation, position.substr(0, i - 1), percentAnimation) + offset : clippedDuration + offset;
  }
  return position == null ? clippedDuration : +position;
};
var _createTweenType = function _createTweenType2(type, params, timeline2) {
  var isLegacy = _isNumber(params[1]), varsIndex = (isLegacy ? 2 : 1) + (type < 2 ? 0 : 1), vars = params[varsIndex], irVars, parent;
  isLegacy && (vars.duration = params[1]);
  vars.parent = timeline2;
  if (type) {
    irVars = vars;
    parent = timeline2;
    while (parent && !("immediateRender" in irVars)) {
      irVars = parent.vars.defaults || {};
      parent = _isNotFalse(parent.vars.inherit) && parent.parent;
    }
    vars.immediateRender = _isNotFalse(irVars.immediateRender);
    type < 2 ? vars.runBackwards = 1 : vars.startAt = params[varsIndex - 1];
  }
  return new Tween(params[0], vars, params[varsIndex + 1]);
};
var _conditionalReturn = function _conditionalReturn2(value, func) {
  return value || value === 0 ? func(value) : func;
};
var _clamp = function _clamp2(min, max, value) {
  return value < min ? min : value > max ? max : value;
};
var getUnit = function getUnit2(value, v) {
  return !_isString(value) || !(v = _unitExp.exec(value)) ? "" : v[1];
};
var clamp = function clamp2(min, max, value) {
  return _conditionalReturn(value, function(v) {
    return _clamp(min, max, v);
  });
};
var _slice = [].slice;
var _isArrayLike = function _isArrayLike2(value, nonEmpty) {
  return value && _isObject(value) && "length" in value && (!nonEmpty && !value.length || value.length - 1 in value && _isObject(value[0])) && !value.nodeType && value !== _win;
};
var _flatten = function _flatten2(ar, leaveStrings, accumulator) {
  if (accumulator === void 0) {
    accumulator = [];
  }
  return ar.forEach(function(value) {
    var _accumulator;
    return _isString(value) && !leaveStrings || _isArrayLike(value, 1) ? (_accumulator = accumulator).push.apply(_accumulator, toArray(value)) : accumulator.push(value);
  }) || accumulator;
};
var toArray = function toArray2(value, scope, leaveStrings) {
  return _context && !scope && _context.selector ? _context.selector(value) : _isString(value) && !leaveStrings && (_coreInitted || !_wake()) ? _slice.call((scope || _doc).querySelectorAll(value), 0) : _isArray(value) ? _flatten(value, leaveStrings) : _isArrayLike(value) ? _slice.call(value, 0) : value ? [value] : [];
};
var selector = function selector2(value) {
  value = toArray(value)[0] || _warn("Invalid scope") || {};
  return function(v) {
    var el2 = value.current || value.nativeElement || value;
    return toArray(v, el2.querySelectorAll ? el2 : el2 === value ? _warn("Invalid scope") || _doc.createElement("div") : value);
  };
};
var shuffle = function shuffle2(a) {
  return a.sort(function() {
    return 0.5 - Math.random();
  });
};
var distribute = function distribute2(v) {
  if (_isFunction(v)) {
    return v;
  }
  var vars = _isObject(v) ? v : {
    each: v
  }, ease = _parseEase(vars.ease), from = vars.from || 0, base = parseFloat(vars.base) || 0, cache = {}, isDecimal = from > 0 && from < 1, ratios = isNaN(from) || isDecimal, axis = vars.axis, ratioX = from, ratioY = from;
  if (_isString(from)) {
    ratioX = ratioY = {
      center: 0.5,
      edges: 0.5,
      end: 1
    }[from] || 0;
  } else if (!isDecimal && ratios) {
    ratioX = from[0];
    ratioY = from[1];
  }
  return function(i, target, a) {
    var l = (a || vars).length, distances = cache[l], originX, originY, x, y, d, j, max, min, wrapAt;
    if (!distances) {
      wrapAt = vars.grid === "auto" ? 0 : (vars.grid || [1, _bigNum])[1];
      if (!wrapAt) {
        max = -_bigNum;
        while (max < (max = a[wrapAt++].getBoundingClientRect().left) && wrapAt < l) {
        }
        wrapAt < l && wrapAt--;
      }
      distances = cache[l] = [];
      originX = ratios ? Math.min(wrapAt, l) * ratioX - 0.5 : from % wrapAt;
      originY = wrapAt === _bigNum ? 0 : ratios ? l * ratioY / wrapAt - 0.5 : from / wrapAt | 0;
      max = 0;
      min = _bigNum;
      for (j = 0; j < l; j++) {
        x = j % wrapAt - originX;
        y = originY - (j / wrapAt | 0);
        distances[j] = d = !axis ? _sqrt(x * x + y * y) : Math.abs(axis === "y" ? y : x);
        d > max && (max = d);
        d < min && (min = d);
      }
      from === "random" && shuffle(distances);
      distances.max = max - min;
      distances.min = min;
      distances.v = l = (parseFloat(vars.amount) || parseFloat(vars.each) * (wrapAt > l ? l - 1 : !axis ? Math.max(wrapAt, l / wrapAt) : axis === "y" ? l / wrapAt : wrapAt) || 0) * (from === "edges" ? -1 : 1);
      distances.b = l < 0 ? base - l : base;
      distances.u = getUnit(vars.amount || vars.each) || 0;
      ease = ease && l < 0 ? _invertEase(ease) : ease;
    }
    l = (distances[i] - distances.min) / distances.max || 0;
    return _roundPrecise(distances.b + (ease ? ease(l) : l) * distances.v) + distances.u;
  };
};
var _roundModifier = function _roundModifier2(v) {
  var p = Math.pow(10, ((v + "").split(".")[1] || "").length);
  return function(raw) {
    var n = _roundPrecise(Math.round(parseFloat(raw) / v) * v * p);
    return (n - n % 1) / p + (_isNumber(raw) ? 0 : getUnit(raw));
  };
};
var snap = function snap2(snapTo, value) {
  var isArray = _isArray(snapTo), radius, is2D;
  if (!isArray && _isObject(snapTo)) {
    radius = isArray = snapTo.radius || _bigNum;
    if (snapTo.values) {
      snapTo = toArray(snapTo.values);
      if (is2D = !_isNumber(snapTo[0])) {
        radius *= radius;
      }
    } else {
      snapTo = _roundModifier(snapTo.increment);
    }
  }
  return _conditionalReturn(value, !isArray ? _roundModifier(snapTo) : _isFunction(snapTo) ? function(raw) {
    is2D = snapTo(raw);
    return Math.abs(is2D - raw) <= radius ? is2D : raw;
  } : function(raw) {
    var x = parseFloat(is2D ? raw.x : raw), y = parseFloat(is2D ? raw.y : 0), min = _bigNum, closest = 0, i = snapTo.length, dx, dy;
    while (i--) {
      if (is2D) {
        dx = snapTo[i].x - x;
        dy = snapTo[i].y - y;
        dx = dx * dx + dy * dy;
      } else {
        dx = Math.abs(snapTo[i] - x);
      }
      if (dx < min) {
        min = dx;
        closest = i;
      }
    }
    closest = !radius || min <= radius ? snapTo[closest] : raw;
    return is2D || closest === raw || _isNumber(raw) ? closest : closest + getUnit(raw);
  });
};
var random = function random2(min, max, roundingIncrement, returnFunction) {
  return _conditionalReturn(_isArray(min) ? !max : roundingIncrement === true ? !!(roundingIncrement = 0) : !returnFunction, function() {
    return _isArray(min) ? min[~~(Math.random() * min.length)] : (roundingIncrement = roundingIncrement || 1e-5) && (returnFunction = roundingIncrement < 1 ? Math.pow(10, (roundingIncrement + "").length - 2) : 1) && Math.floor(Math.round((min - roundingIncrement / 2 + Math.random() * (max - min + roundingIncrement * 0.99)) / roundingIncrement) * roundingIncrement * returnFunction) / returnFunction;
  });
};
var pipe = function pipe2() {
  for (var _len = arguments.length, functions = new Array(_len), _key = 0; _key < _len; _key++) {
    functions[_key] = arguments[_key];
  }
  return function(value) {
    return functions.reduce(function(v, f) {
      return f(v);
    }, value);
  };
};
var unitize = function unitize2(func, unit) {
  return function(value) {
    return func(parseFloat(value)) + (unit || getUnit(value));
  };
};
var normalize = function normalize2(min, max, value) {
  return mapRange(min, max, 0, 1, value);
};
var _wrapArray = function _wrapArray2(a, wrapper, value) {
  return _conditionalReturn(value, function(index) {
    return a[~~wrapper(index)];
  });
};
var wrap = function wrap2(min, max, value) {
  var range = max - min;
  return _isArray(min) ? _wrapArray(min, wrap2(0, min.length), max) : _conditionalReturn(value, function(value2) {
    return (range + (value2 - min) % range) % range + min;
  });
};
var wrapYoyo = function wrapYoyo2(min, max, value) {
  var range = max - min, total = range * 2;
  return _isArray(min) ? _wrapArray(min, wrapYoyo2(0, min.length - 1), max) : _conditionalReturn(value, function(value2) {
    value2 = (total + (value2 - min) % total) % total || 0;
    return min + (value2 > range ? total - value2 : value2);
  });
};
var _replaceRandom = function _replaceRandom2(s2) {
  return s2.replace(_randomExp, function(match) {
    var arIndex = match.indexOf("[") + 1, values = match.substring(arIndex || 7, arIndex ? match.indexOf("]") : match.length - 1).split(_commaDelimExp);
    return random(arIndex ? values : +values[0], arIndex ? 0 : +values[1], +values[2] || 1e-5);
  });
};
var mapRange = function mapRange2(inMin, inMax, outMin, outMax, value) {
  var inRange = inMax - inMin, outRange = outMax - outMin;
  return _conditionalReturn(value, function(value2) {
    return outMin + ((value2 - inMin) / inRange * outRange || 0);
  });
};
var interpolate = function interpolate2(start, end, progress, mutate) {
  var func = isNaN(start + end) ? 0 : function(p2) {
    return (1 - p2) * start + p2 * end;
  };
  if (!func) {
    var isString = _isString(start), master = {}, p, i, interpolators, l, il;
    progress === true && (mutate = 1) && (progress = null);
    if (isString) {
      start = {
        p: start
      };
      end = {
        p: end
      };
    } else if (_isArray(start) && !_isArray(end)) {
      interpolators = [];
      l = start.length;
      il = l - 2;
      for (i = 1; i < l; i++) {
        interpolators.push(interpolate2(start[i - 1], start[i]));
      }
      l--;
      func = function func2(p2) {
        p2 *= l;
        var i2 = Math.min(il, ~~p2);
        return interpolators[i2](p2 - i2);
      };
      progress = end;
    } else if (!mutate) {
      start = _merge(_isArray(start) ? [] : {}, start);
    }
    if (!interpolators) {
      for (p in end) {
        _addPropTween.call(master, start, p, "get", end[p]);
      }
      func = function func2(p2) {
        return _renderPropTweens(p2, master) || (isString ? start.p : start);
      };
    }
  }
  return _conditionalReturn(progress, func);
};
var _getLabelInDirection = function _getLabelInDirection2(timeline2, fromTime, backward) {
  var labels2 = timeline2.labels, min = _bigNum, p, distance, label;
  for (p in labels2) {
    distance = labels2[p] - fromTime;
    if (distance < 0 === !!backward && distance && min > (distance = Math.abs(distance))) {
      label = p;
      min = distance;
    }
  }
  return label;
};
var _callback = function _callback2(animation, type, executeLazyFirst) {
  var v = animation.vars, callback = v[type], prevContext = _context, context3 = animation._ctx, params, scope, result;
  if (!callback) {
    return;
  }
  params = v[type + "Params"];
  scope = v.callbackScope || animation;
  executeLazyFirst && _lazyTweens.length && _lazyRender();
  context3 && (_context = context3);
  result = params ? callback.apply(scope, params) : callback.call(scope);
  _context = prevContext;
  return result;
};
var _interrupt = function _interrupt2(animation) {
  _removeFromParent(animation);
  animation.scrollTrigger && animation.scrollTrigger.kill(!!_reverting);
  animation.progress() < 1 && _callback(animation, "onInterrupt");
  return animation;
};
var _quickTween;
var _registerPluginQueue = [];
var _createPlugin = function _createPlugin2(config3) {
  if (!config3) return;
  config3 = !config3.name && config3["default"] || config3;
  if (_windowExists() || config3.headless) {
    var name = config3.name, isFunc = _isFunction(config3), Plugin = name && !isFunc && config3.init ? function() {
      this._props = [];
    } : config3, instanceDefaults = {
      init: _emptyFunc,
      render: _renderPropTweens,
      add: _addPropTween,
      kill: _killPropTweensOf,
      modifier: _addPluginModifier,
      rawVars: 0
    }, statics = {
      targetTest: 0,
      get: 0,
      getSetter: _getSetter,
      aliases: {},
      register: 0
    };
    _wake();
    if (config3 !== Plugin) {
      if (_plugins[name]) {
        return;
      }
      _setDefaults(Plugin, _setDefaults(_copyExcluding(config3, instanceDefaults), statics));
      _merge(Plugin.prototype, _merge(instanceDefaults, _copyExcluding(config3, statics)));
      _plugins[Plugin.prop = name] = Plugin;
      if (config3.targetTest) {
        _harnessPlugins.push(Plugin);
        _reservedProps[name] = 1;
      }
      name = (name === "css" ? "CSS" : name.charAt(0).toUpperCase() + name.substr(1)) + "Plugin";
    }
    _addGlobal(name, Plugin);
    config3.register && config3.register(gsap, Plugin, PropTween);
  } else {
    _registerPluginQueue.push(config3);
  }
};
var _255 = 255;
var _colorLookup = {
  aqua: [0, _255, _255],
  lime: [0, _255, 0],
  silver: [192, 192, 192],
  black: [0, 0, 0],
  maroon: [128, 0, 0],
  teal: [0, 128, 128],
  blue: [0, 0, _255],
  navy: [0, 0, 128],
  white: [_255, _255, _255],
  olive: [128, 128, 0],
  yellow: [_255, _255, 0],
  orange: [_255, 165, 0],
  gray: [128, 128, 128],
  purple: [128, 0, 128],
  green: [0, 128, 0],
  red: [_255, 0, 0],
  pink: [_255, 192, 203],
  cyan: [0, _255, _255],
  transparent: [_255, _255, _255, 0]
};
var _hue = function _hue2(h, m1, m2) {
  h += h < 0 ? 1 : h > 1 ? -1 : 0;
  return (h * 6 < 1 ? m1 + (m2 - m1) * h * 6 : h < 0.5 ? m2 : h * 3 < 2 ? m1 + (m2 - m1) * (2 / 3 - h) * 6 : m1) * _255 + 0.5 | 0;
};
var splitColor = function splitColor2(v, toHSL, forceAlpha) {
  var a = !v ? _colorLookup.black : _isNumber(v) ? [v >> 16, v >> 8 & _255, v & _255] : 0, r, g, b, h, s2, l, max, min, d, wasHSL;
  if (!a) {
    if (v.substr(-1) === ",") {
      v = v.substr(0, v.length - 1);
    }
    if (_colorLookup[v]) {
      a = _colorLookup[v];
    } else if (v.charAt(0) === "#") {
      if (v.length < 6) {
        r = v.charAt(1);
        g = v.charAt(2);
        b = v.charAt(3);
        v = "#" + r + r + g + g + b + b + (v.length === 5 ? v.charAt(4) + v.charAt(4) : "");
      }
      if (v.length === 9) {
        a = parseInt(v.substr(1, 6), 16);
        return [a >> 16, a >> 8 & _255, a & _255, parseInt(v.substr(7), 16) / 255];
      }
      v = parseInt(v.substr(1), 16);
      a = [v >> 16, v >> 8 & _255, v & _255];
    } else if (v.substr(0, 3) === "hsl") {
      a = wasHSL = v.match(_strictNumExp);
      if (!toHSL) {
        h = +a[0] % 360 / 360;
        s2 = +a[1] / 100;
        l = +a[2] / 100;
        g = l <= 0.5 ? l * (s2 + 1) : l + s2 - l * s2;
        r = l * 2 - g;
        a.length > 3 && (a[3] *= 1);
        a[0] = _hue(h + 1 / 3, r, g);
        a[1] = _hue(h, r, g);
        a[2] = _hue(h - 1 / 3, r, g);
      } else if (~v.indexOf("=")) {
        a = v.match(_numExp);
        forceAlpha && a.length < 4 && (a[3] = 1);
        return a;
      }
    } else {
      a = v.match(_strictNumExp) || _colorLookup.transparent;
    }
    a = a.map(Number);
  }
  if (toHSL && !wasHSL) {
    r = a[0] / _255;
    g = a[1] / _255;
    b = a[2] / _255;
    max = Math.max(r, g, b);
    min = Math.min(r, g, b);
    l = (max + min) / 2;
    if (max === min) {
      h = s2 = 0;
    } else {
      d = max - min;
      s2 = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    a[0] = ~~(h + 0.5);
    a[1] = ~~(s2 * 100 + 0.5);
    a[2] = ~~(l * 100 + 0.5);
  }
  forceAlpha && a.length < 4 && (a[3] = 1);
  return a;
};
var _colorOrderData = function _colorOrderData2(v) {
  var values = [], c = [], i = -1;
  v.split(_colorExp).forEach(function(v2) {
    var a = v2.match(_numWithUnitExp) || [];
    values.push.apply(values, a);
    c.push(i += a.length + 1);
  });
  values.c = c;
  return values;
};
var _formatColors = function _formatColors2(s2, toHSL, orderMatchData) {
  var result = "", colors = (s2 + result).match(_colorExp), type = toHSL ? "hsla(" : "rgba(", i = 0, c, shell, d, l;
  if (!colors) {
    return s2;
  }
  colors = colors.map(function(color) {
    return (color = splitColor(color, toHSL, 1)) && type + (toHSL ? color[0] + "," + color[1] + "%," + color[2] + "%," + color[3] : color.join(",")) + ")";
  });
  if (orderMatchData) {
    d = _colorOrderData(s2);
    c = orderMatchData.c;
    if (c.join(result) !== d.c.join(result)) {
      shell = s2.replace(_colorExp, "1").split(_numWithUnitExp);
      l = shell.length - 1;
      for (; i < l; i++) {
        result += shell[i] + (~c.indexOf(i) ? colors.shift() || type + "0,0,0,0)" : (d.length ? d : colors.length ? colors : orderMatchData).shift());
      }
    }
  }
  if (!shell) {
    shell = s2.split(_colorExp);
    l = shell.length - 1;
    for (; i < l; i++) {
      result += shell[i] + colors[i];
    }
  }
  return result + shell[l];
};
var _colorExp = (function() {
  var s2 = "(?:\\b(?:(?:rgb|rgba|hsl|hsla)\\(.+?\\))|\\B#(?:[0-9a-f]{3,4}){1,2}\\b", p;
  for (p in _colorLookup) {
    s2 += "|" + p + "\\b";
  }
  return new RegExp(s2 + ")", "gi");
})();
var _hslExp = /hsl[a]?\(/;
var _colorStringFilter = function _colorStringFilter2(a) {
  var combined = a.join(" "), toHSL;
  _colorExp.lastIndex = 0;
  if (_colorExp.test(combined)) {
    toHSL = _hslExp.test(combined);
    a[1] = _formatColors(a[1], toHSL);
    a[0] = _formatColors(a[0], toHSL, _colorOrderData(a[1]));
    return true;
  }
};
var _tickerActive;
var _ticker = (function() {
  var _getTime = Date.now, _lagThreshold = 500, _adjustedLag = 33, _startTime = _getTime(), _lastUpdate = _startTime, _gap = 1e3 / 240, _nextTime = _gap, _listeners2 = [], _id, _req, _raf, _self, _delta, _i, _tick = function _tick2(v) {
    var elapsed = _getTime() - _lastUpdate, manual = v === true, overlap, dispatch, time, frame2;
    (elapsed > _lagThreshold || elapsed < 0) && (_startTime += elapsed - _adjustedLag);
    _lastUpdate += elapsed;
    time = _lastUpdate - _startTime;
    overlap = time - _nextTime;
    if (overlap > 0 || manual) {
      frame2 = ++_self.frame;
      _delta = time - _self.time * 1e3;
      _self.time = time = time / 1e3;
      _nextTime += overlap + (overlap >= _gap ? 0 : _gap - overlap);
      dispatch = 1;
    }
    manual || (_id = _req(_tick2));
    if (dispatch) {
      for (_i = 0; _i < _listeners2.length; _i++) {
        _listeners2[_i](time, _delta, frame2, v);
      }
    }
  };
  _self = {
    time: 0,
    frame: 0,
    tick: function tick() {
      _tick(true);
    },
    deltaRatio: function deltaRatio(fps) {
      return _delta / (1e3 / (fps || 60));
    },
    wake: function wake() {
      if (_coreReady) {
        if (!_coreInitted && _windowExists()) {
          _win = _coreInitted = window;
          _doc = _win.document || {};
          _globals.gsap = gsap;
          (_win.gsapVersions || (_win.gsapVersions = [])).push(gsap.version);
          _install(_installScope || _win.GreenSockGlobals || !_win.gsap && _win || {});
          _registerPluginQueue.forEach(_createPlugin);
        }
        _raf = typeof requestAnimationFrame !== "undefined" && requestAnimationFrame;
        _id && _self.sleep();
        _req = _raf || function(f) {
          return setTimeout(f, _nextTime - _self.time * 1e3 + 1 | 0);
        };
        _tickerActive = 1;
        _tick(2);
      }
    },
    sleep: function sleep() {
      (_raf ? cancelAnimationFrame : clearTimeout)(_id);
      _tickerActive = 0;
      _req = _emptyFunc;
    },
    lagSmoothing: function lagSmoothing(threshold, adjustedLag) {
      _lagThreshold = threshold || Infinity;
      _adjustedLag = Math.min(adjustedLag || 33, _lagThreshold);
    },
    fps: function fps(_fps) {
      _gap = 1e3 / (_fps || 240);
      _nextTime = _self.time * 1e3 + _gap;
    },
    add: function add(callback, once, prioritize) {
      var func = once ? function(t, d, f, v) {
        callback(t, d, f, v);
        _self.remove(func);
      } : callback;
      _self.remove(callback);
      _listeners2[prioritize ? "unshift" : "push"](func);
      _wake();
      return func;
    },
    remove: function remove(callback, i) {
      ~(i = _listeners2.indexOf(callback)) && _listeners2.splice(i, 1) && _i >= i && _i--;
    },
    _listeners: _listeners2
  };
  return _self;
})();
var _wake = function _wake2() {
  return !_tickerActive && _ticker.wake();
};
var _easeMap = {};
var _customEaseExp = /^[\d.\-M][\d.\-,\s]/;
var _quotesExp = /["']/g;
var _parseObjectInString = function _parseObjectInString2(value) {
  var obj = {}, split = value.substr(1, value.length - 3).split(":"), key = split[0], i = 1, l = split.length, index, val, parsedVal;
  for (; i < l; i++) {
    val = split[i];
    index = i !== l - 1 ? val.lastIndexOf(",") : val.length;
    parsedVal = val.substr(0, index);
    obj[key] = isNaN(parsedVal) ? parsedVal.replace(_quotesExp, "").trim() : +parsedVal;
    key = val.substr(index + 1).trim();
  }
  return obj;
};
var _valueInParentheses = function _valueInParentheses2(value) {
  var open2 = value.indexOf("(") + 1, close = value.indexOf(")"), nested = value.indexOf("(", open2);
  return value.substring(open2, ~nested && nested < close ? value.indexOf(")", close + 1) : close);
};
var _configEaseFromString = function _configEaseFromString2(name) {
  var split = (name + "").split("("), ease = _easeMap[split[0]];
  return ease && split.length > 1 && ease.config ? ease.config.apply(null, ~name.indexOf("{") ? [_parseObjectInString(split[1])] : _valueInParentheses(name).split(",").map(_numericIfPossible)) : _easeMap._CE && _customEaseExp.test(name) ? _easeMap._CE("", name) : ease;
};
var _invertEase = function _invertEase2(ease) {
  return function(p) {
    return 1 - ease(1 - p);
  };
};
var _parseEase = function _parseEase2(ease, defaultEase) {
  return !ease ? defaultEase : (_isFunction(ease) ? ease : _easeMap[ease] || _configEaseFromString(ease)) || defaultEase;
};
var _insertEase = function _insertEase2(names, easeIn, easeOut, easeInOut) {
  if (easeOut === void 0) {
    easeOut = function easeOut2(p) {
      return 1 - easeIn(1 - p);
    };
  }
  if (easeInOut === void 0) {
    easeInOut = function easeInOut2(p) {
      return p < 0.5 ? easeIn(p * 2) / 2 : 1 - easeIn((1 - p) * 2) / 2;
    };
  }
  var ease = {
    easeIn,
    easeOut,
    easeInOut
  }, lowercaseName;
  _forEachName(names, function(name) {
    _easeMap[name] = _globals[name] = ease;
    _easeMap[lowercaseName = name.toLowerCase()] = easeOut;
    for (var p in ease) {
      _easeMap[lowercaseName + (p === "easeIn" ? ".in" : p === "easeOut" ? ".out" : ".inOut")] = _easeMap[name + "." + p] = ease[p];
    }
  });
  return ease;
};
var _easeInOutFromOut = function _easeInOutFromOut2(easeOut) {
  return function(p) {
    return p < 0.5 ? (1 - easeOut(1 - p * 2)) / 2 : 0.5 + easeOut((p - 0.5) * 2) / 2;
  };
};
var _configElastic = function _configElastic2(type, amplitude, period) {
  var p1 = amplitude >= 1 ? amplitude : 1, p2 = (period || (type ? 0.3 : 0.45)) / (amplitude < 1 ? amplitude : 1), p3 = p2 / _2PI * (Math.asin(1 / p1) || 0), easeOut = function easeOut2(p) {
    return p === 1 ? 1 : p1 * Math.pow(2, -10 * p) * _sin((p - p3) * p2) + 1;
  }, ease = type === "out" ? easeOut : type === "in" ? function(p) {
    return 1 - easeOut(1 - p);
  } : _easeInOutFromOut(easeOut);
  p2 = _2PI / p2;
  ease.config = function(amplitude2, period2) {
    return _configElastic2(type, amplitude2, period2);
  };
  return ease;
};
var _configBack = function _configBack2(type, overshoot) {
  if (overshoot === void 0) {
    overshoot = 1.70158;
  }
  var easeOut = function easeOut2(p) {
    return p ? --p * p * ((overshoot + 1) * p + overshoot) + 1 : 0;
  }, ease = type === "out" ? easeOut : type === "in" ? function(p) {
    return 1 - easeOut(1 - p);
  } : _easeInOutFromOut(easeOut);
  ease.config = function(overshoot2) {
    return _configBack2(type, overshoot2);
  };
  return ease;
};
_forEachName("Linear,Quad,Cubic,Quart,Quint,Strong", function(name, i) {
  var power = i < 5 ? i + 1 : i;
  _insertEase(name + ",Power" + (power - 1), i ? function(p) {
    return Math.pow(p, power);
  } : function(p) {
    return p;
  }, function(p) {
    return 1 - Math.pow(1 - p, power);
  }, function(p) {
    return p < 0.5 ? Math.pow(p * 2, power) / 2 : 1 - Math.pow((1 - p) * 2, power) / 2;
  });
});
_easeMap.Linear.easeNone = _easeMap.none = _easeMap.Linear.easeIn;
_insertEase("Elastic", _configElastic("in"), _configElastic("out"), _configElastic());
(function(n, c) {
  var n1 = 1 / c, n2 = 2 * n1, n3 = 2.5 * n1, easeOut = function easeOut2(p) {
    return p < n1 ? n * p * p : p < n2 ? n * Math.pow(p - 1.5 / c, 2) + 0.75 : p < n3 ? n * (p -= 2.25 / c) * p + 0.9375 : n * Math.pow(p - 2.625 / c, 2) + 0.984375;
  };
  _insertEase("Bounce", function(p) {
    return 1 - easeOut(1 - p);
  }, easeOut);
})(7.5625, 2.75);
_insertEase("Expo", function(p) {
  return Math.pow(2, 10 * (p - 1)) * p + p * p * p * p * p * p * (1 - p);
});
_insertEase("Circ", function(p) {
  return -(_sqrt(1 - p * p) - 1);
});
_insertEase("Sine", function(p) {
  return p === 1 ? 1 : -_cos(p * _HALF_PI) + 1;
});
_insertEase("Back", _configBack("in"), _configBack("out"), _configBack());
_easeMap.SteppedEase = _easeMap.steps = _globals.SteppedEase = {
  config: function config(steps, immediateStart) {
    if (steps === void 0) {
      steps = 1;
    }
    var p1 = 1 / steps, p2 = steps + (immediateStart ? 0 : 1), p3 = immediateStart ? 1 : 0, max = 1 - _tinyNum;
    return function(p) {
      return ((p2 * _clamp(0, max, p) | 0) + p3) * p1;
    };
  }
};
_defaults.ease = _easeMap["quad.out"];
_forEachName("onComplete,onUpdate,onStart,onRepeat,onReverseComplete,onInterrupt", function(name) {
  return _callbackNames += name + "," + name + "Params,";
});
var GSCache = function GSCache2(target, harness) {
  this.id = _gsID++;
  target._gsap = this;
  this.target = target;
  this.harness = harness;
  this.get = harness ? harness.get : _getProperty;
  this.set = harness ? harness.getSetter : _getSetter;
};
var Animation = /* @__PURE__ */ (function() {
  function Animation2(vars) {
    this.vars = vars;
    this._delay = +vars.delay || 0;
    if (this._repeat = vars.repeat === Infinity ? -2 : vars.repeat || 0) {
      this._rDelay = vars.repeatDelay || 0;
      this._yoyo = !!vars.yoyo || !!vars.yoyoEase;
    }
    this._ts = 1;
    _setDuration(this, +vars.duration, 1, 1);
    this.data = vars.data;
    if (_context) {
      this._ctx = _context;
      _context.data.push(this);
    }
    _tickerActive || _ticker.wake();
  }
  var _proto = Animation2.prototype;
  _proto.delay = function delay(value) {
    if (value || value === 0) {
      this.parent && this.parent.smoothChildTiming && this.startTime(this._start + value - this._delay);
      this._delay = value;
      return this;
    }
    return this._delay;
  };
  _proto.duration = function duration(value) {
    return arguments.length ? this.totalDuration(this._repeat > 0 ? value + (value + this._rDelay) * this._repeat : value) : this.totalDuration() && this._dur;
  };
  _proto.totalDuration = function totalDuration(value) {
    if (!arguments.length) {
      return this._tDur;
    }
    this._dirty = 0;
    return _setDuration(this, this._repeat < 0 ? value : (value - this._repeat * this._rDelay) / (this._repeat + 1));
  };
  _proto.totalTime = function totalTime(_totalTime, suppressEvents) {
    _wake();
    if (!arguments.length) {
      return this._tTime;
    }
    var parent = this._dp;
    if (parent && parent.smoothChildTiming && this._ts) {
      _alignPlayhead(this, _totalTime);
      !parent._dp || parent.parent || _postAddChecks(parent, this);
      while (parent && parent.parent) {
        if (parent.parent._time !== parent._start + (parent._ts >= 0 ? parent._tTime / parent._ts : (parent.totalDuration() - parent._tTime) / -parent._ts)) {
          parent.totalTime(parent._tTime, true);
        }
        parent = parent.parent;
      }
      if (!this.parent && this._dp.autoRemoveChildren && (this._ts > 0 && _totalTime < this._tDur || this._ts < 0 && _totalTime > 0 || !this._tDur && !_totalTime)) {
        _addToTimeline(this._dp, this, this._start - this._delay);
      }
    }
    if (this._tTime !== _totalTime || !this._dur && !suppressEvents || this._initted && Math.abs(this._zTime) === _tinyNum || !this._initted && this._dur && _totalTime || !_totalTime && !this._initted && (this.add || this._ptLookup)) {
      this._ts || (this._pTime = _totalTime);
      _lazySafeRender(this, _totalTime, suppressEvents);
    }
    return this;
  };
  _proto.time = function time(value, suppressEvents) {
    return arguments.length ? this.totalTime(Math.min(this.totalDuration(), value + _elapsedCycleDuration(this)) % (this._dur + this._rDelay) || (value ? this._dur : 0), suppressEvents) : this._time;
  };
  _proto.totalProgress = function totalProgress(value, suppressEvents) {
    return arguments.length ? this.totalTime(this.totalDuration() * value, suppressEvents) : this.totalDuration() ? Math.min(1, this._tTime / this._tDur) : this.rawTime() >= 0 && this._initted ? 1 : 0;
  };
  _proto.progress = function progress(value, suppressEvents) {
    return arguments.length ? this.totalTime(this.duration() * (this._yoyo && !(this.iteration() & 1) ? 1 - value : value) + _elapsedCycleDuration(this), suppressEvents) : this.duration() ? Math.min(1, this._time / this._dur) : this.rawTime() > 0 ? 1 : 0;
  };
  _proto.iteration = function iteration(value, suppressEvents) {
    var cycleDuration = this.duration() + this._rDelay;
    return arguments.length ? this.totalTime(this._time + (value - 1) * cycleDuration, suppressEvents) : this._repeat ? _animationCycle(this._tTime, cycleDuration) + 1 : 1;
  };
  _proto.timeScale = function timeScale(value, suppressEvents) {
    if (!arguments.length) {
      return this._rts === -_tinyNum ? 0 : this._rts;
    }
    if (this._rts === value) {
      return this;
    }
    var tTime = this.parent && this._ts ? _parentToChildTotalTime(this.parent._time, this) : this._tTime, wasReversed = this._rts < 0;
    this._rts = +value || 0;
    this._ts = this._ps || value === -_tinyNum ? 0 : this._rts;
    var tDur = this.totalDuration();
    if (wasReversed !== this._rts < 0 || tTime > 0 && tTime < tDur) this.totalTime(_clamp(-Math.abs(this._delay), tDur, tTime), suppressEvents !== false);
    _setEnd(this);
    return _recacheAncestors(this);
  };
  _proto.paused = function paused(value) {
    if (!arguments.length) {
      return this._ps;
    }
    if (this._ps !== value) {
      this._ps = value;
      if (value) {
        this._pTime = this._tTime || Math.max(-this._delay, this.rawTime());
        this._ts = this._act = 0;
      } else {
        _wake();
        this._ts = this._rts;
        var tTime = this.parent && !this.parent.smoothChildTiming ? this.rawTime() : this._tTime || this._pTime, suppress = this.progress() === 1 && Math.abs(this._zTime) !== _tinyNum, child;
        if (suppress) {
          this._tTime -= _tinyNum;
          child = this._first;
          while (child) {
            if (!child._dur && child._zTime < 0 && child._ts && child._start <= tTime + _tinyNum) {
              suppress = false;
              break;
            }
            child = child._next;
          }
        }
        this.totalTime(tTime, suppress);
      }
    }
    return this;
  };
  _proto.startTime = function startTime(value) {
    if (arguments.length) {
      this._start = _roundPrecise(value);
      var parent = this.parent || this._dp;
      parent && (parent._sort || !this.parent) && _addToTimeline(parent, this, this._start - this._delay);
      return this;
    }
    return this._start;
  };
  _proto.endTime = function endTime(includeRepeats) {
    return this._start + (_isNotFalse(includeRepeats) ? this.totalDuration() : this.duration()) / Math.abs(this._ts || 1);
  };
  _proto.rawTime = function rawTime(wrapRepeats) {
    var parent = this.parent || this._dp;
    return !parent ? this._tTime : wrapRepeats && (!this._ts || this._repeat && this._time && this.totalProgress() < 1) ? this._tTime % (this._dur + this._rDelay) : !this._ts ? this._tTime : _parentToChildTotalTime(parent.rawTime(wrapRepeats), this);
  };
  _proto.revert = function revert(config3) {
    if (config3 === void 0) {
      config3 = _revertConfig;
    }
    var prevIsReverting = _reverting;
    _reverting = config3;
    if (_isRevertWorthy(this)) {
      this.timeline && this.timeline.revert(config3);
      this.totalTime(-0.01, config3.suppressEvents);
    }
    this.data !== "nested" && config3.kill !== false && this.kill();
    _reverting = prevIsReverting;
    return this;
  };
  _proto.globalTime = function globalTime(rawTime) {
    var animation = this, time = arguments.length ? rawTime : animation.rawTime();
    while (animation) {
      time = animation._start + time / (Math.abs(animation._ts) || 1);
      animation = animation._dp;
    }
    return !this.parent && this._sat ? this._sat.globalTime(rawTime) : time;
  };
  _proto.repeat = function repeat(value) {
    if (arguments.length) {
      this._repeat = value === Infinity ? -2 : value;
      return _onUpdateTotalDuration(this);
    }
    return this._repeat === -2 ? Infinity : this._repeat;
  };
  _proto.repeatDelay = function repeatDelay(value) {
    if (arguments.length) {
      var time = this._time;
      this._rDelay = value;
      _onUpdateTotalDuration(this);
      return time ? this.time(time) : this;
    }
    return this._rDelay;
  };
  _proto.yoyo = function yoyo(value) {
    if (arguments.length) {
      this._yoyo = value;
      return this;
    }
    return this._yoyo;
  };
  _proto.seek = function seek(position, suppressEvents) {
    return this.totalTime(_parsePosition(this, position), _isNotFalse(suppressEvents));
  };
  _proto.restart = function restart(includeDelay, suppressEvents) {
    this.play().totalTime(includeDelay ? -this._delay : 0, _isNotFalse(suppressEvents));
    this._dur || (this._zTime = -_tinyNum);
    return this;
  };
  _proto.play = function play2(from, suppressEvents) {
    from != null && this.seek(from, suppressEvents);
    return this.reversed(false).paused(false);
  };
  _proto.reverse = function reverse(from, suppressEvents) {
    from != null && this.seek(from || this.totalDuration(), suppressEvents);
    return this.reversed(true).paused(false);
  };
  _proto.pause = function pause(atTime, suppressEvents) {
    atTime != null && this.seek(atTime, suppressEvents);
    return this.paused(true);
  };
  _proto.resume = function resume() {
    return this.paused(false);
  };
  _proto.reversed = function reversed(value) {
    if (arguments.length) {
      !!value !== this.reversed() && this.timeScale(-this._rts || (value ? -_tinyNum : 0));
      return this;
    }
    return this._rts < 0;
  };
  _proto.invalidate = function invalidate() {
    this._initted = this._act = 0;
    this._zTime = -_tinyNum;
    return this;
  };
  _proto.isActive = function isActive() {
    var parent = this.parent || this._dp, start = this._start, rawTime;
    return !!(!parent || this._ts && this._initted && parent.isActive() && (rawTime = parent.rawTime(true)) >= start && rawTime < this.endTime(true) - _tinyNum);
  };
  _proto.eventCallback = function eventCallback(type, callback, params) {
    var vars = this.vars;
    if (arguments.length > 1) {
      if (!callback) {
        delete vars[type];
      } else {
        vars[type] = callback;
        params && (vars[type + "Params"] = params);
        type === "onUpdate" && (this._onUpdate = callback);
      }
      return this;
    }
    return vars[type];
  };
  _proto.then = function then(onFulfilled) {
    var self = this, prevProm = self._prom;
    return new Promise(function(resolve) {
      var f = _isFunction(onFulfilled) ? onFulfilled : _passThrough, _resolve = function _resolve2() {
        var _then = self.then;
        self.then = null;
        prevProm && prevProm();
        _isFunction(f) && (f = f(self)) && (f.then || f === self) && (self.then = _then);
        resolve(f);
        self.then = _then;
      };
      if (self._initted && self.totalProgress() === 1 && self._ts >= 0 || !self._tTime && self._ts < 0) {
        _resolve();
      } else {
        self._prom = _resolve;
      }
    });
  };
  _proto.kill = function kill() {
    _interrupt(this);
  };
  return Animation2;
})();
_setDefaults(Animation.prototype, {
  _time: 0,
  _start: 0,
  _end: 0,
  _tTime: 0,
  _tDur: 0,
  _dirty: 0,
  _repeat: 0,
  _yoyo: false,
  parent: null,
  _initted: false,
  _rDelay: 0,
  _ts: 1,
  _dp: 0,
  ratio: 0,
  _zTime: -_tinyNum,
  _prom: 0,
  _ps: false,
  _rts: 1
});
var Timeline = /* @__PURE__ */ (function(_Animation) {
  _inheritsLoose(Timeline2, _Animation);
  function Timeline2(vars, position) {
    var _this;
    if (vars === void 0) {
      vars = {};
    }
    _this = _Animation.call(this, vars) || this;
    _this.labels = {};
    _this.smoothChildTiming = !!vars.smoothChildTiming;
    _this.autoRemoveChildren = !!vars.autoRemoveChildren;
    _this._sort = _isNotFalse(vars.sortChildren);
    _globalTimeline && _addToTimeline(vars.parent || _globalTimeline, _assertThisInitialized(_this), position);
    vars.reversed && _this.reverse();
    vars.paused && _this.paused(true);
    vars.scrollTrigger && _scrollTrigger(_assertThisInitialized(_this), vars.scrollTrigger);
    return _this;
  }
  var _proto2 = Timeline2.prototype;
  _proto2.to = function to(targets, vars, position) {
    _createTweenType(0, arguments, this);
    return this;
  };
  _proto2.from = function from(targets, vars, position) {
    _createTweenType(1, arguments, this);
    return this;
  };
  _proto2.fromTo = function fromTo(targets, fromVars, toVars, position) {
    _createTweenType(2, arguments, this);
    return this;
  };
  _proto2.set = function set2(targets, vars, position) {
    vars.duration = 0;
    vars.parent = this;
    _inheritDefaults(vars).repeatDelay || (vars.repeat = 0);
    vars.immediateRender = !!vars.immediateRender;
    new Tween(targets, vars, _parsePosition(this, position), 1);
    return this;
  };
  _proto2.call = function call(callback, params, position) {
    return _addToTimeline(this, Tween.delayedCall(0, callback, params), position);
  };
  _proto2.staggerTo = function staggerTo(targets, duration, vars, stagger, position, onCompleteAll, onCompleteAllParams) {
    vars.duration = duration;
    vars.stagger = vars.stagger || stagger;
    vars.onComplete = onCompleteAll;
    vars.onCompleteParams = onCompleteAllParams;
    vars.parent = this;
    new Tween(targets, vars, _parsePosition(this, position));
    return this;
  };
  _proto2.staggerFrom = function staggerFrom(targets, duration, vars, stagger, position, onCompleteAll, onCompleteAllParams) {
    vars.runBackwards = 1;
    _inheritDefaults(vars).immediateRender = _isNotFalse(vars.immediateRender);
    return this.staggerTo(targets, duration, vars, stagger, position, onCompleteAll, onCompleteAllParams);
  };
  _proto2.staggerFromTo = function staggerFromTo(targets, duration, fromVars, toVars, stagger, position, onCompleteAll, onCompleteAllParams) {
    toVars.startAt = fromVars;
    _inheritDefaults(toVars).immediateRender = _isNotFalse(toVars.immediateRender);
    return this.staggerTo(targets, duration, toVars, stagger, position, onCompleteAll, onCompleteAllParams);
  };
  _proto2.render = function render4(totalTime, suppressEvents, force) {
    var prevTime = this._time, tDur = this._dirty ? this.totalDuration() : this._tDur, dur = this._dur, tTime = totalTime <= 0 ? 0 : _roundPrecise(totalTime), crossingStart = this._zTime < 0 !== totalTime < 0 && (this._initted || !dur), time, child, next, iteration, cycleDuration, prevPaused, pauseTween, timeScale, prevStart, prevIteration, yoyo, isYoyo;
    this !== _globalTimeline && tTime > tDur && totalTime >= 0 && (tTime = tDur);
    if (tTime !== this._tTime || force || crossingStart) {
      if (prevTime !== this._time && dur) {
        tTime += this._time - prevTime;
        totalTime += this._time - prevTime;
      }
      time = tTime;
      prevStart = this._start;
      timeScale = this._ts;
      prevPaused = !timeScale;
      if (crossingStart) {
        dur || (prevTime = this._zTime);
        (totalTime || !suppressEvents) && (this._zTime = totalTime);
      }
      if (this._repeat) {
        yoyo = this._yoyo;
        cycleDuration = dur + this._rDelay;
        if (this._repeat < -1 && totalTime < 0) {
          return this.totalTime(cycleDuration * 100 + totalTime, suppressEvents, force);
        }
        time = _roundPrecise(tTime % cycleDuration);
        if (tTime === tDur) {
          iteration = this._repeat;
          time = dur;
        } else {
          prevIteration = _roundPrecise(tTime / cycleDuration);
          iteration = ~~prevIteration;
          if (iteration && iteration === prevIteration) {
            time = dur;
            iteration--;
          }
          time > dur && (time = dur);
        }
        prevIteration = _animationCycle(this._tTime, cycleDuration);
        !prevTime && this._tTime && prevIteration !== iteration && this._tTime - prevIteration * cycleDuration - this._dur <= 0 && (prevIteration = iteration);
        if (yoyo && iteration & 1) {
          time = dur - time;
          isYoyo = 1;
        }
        if (iteration !== prevIteration && !this._lock) {
          var rewinding = yoyo && prevIteration & 1, doesWrap = rewinding === (yoyo && iteration & 1);
          iteration < prevIteration && (rewinding = !rewinding);
          prevTime = rewinding ? 0 : tTime % dur ? dur : tTime;
          this._lock = 1;
          this.render(prevTime || (isYoyo ? 0 : _roundPrecise(iteration * cycleDuration)), suppressEvents, !dur)._lock = 0;
          this._tTime = tTime;
          !suppressEvents && this.parent && _callback(this, "onRepeat");
          if (this.vars.repeatRefresh && !isYoyo) {
            this.invalidate()._lock = 1;
            prevIteration = iteration;
          }
          if (prevTime && prevTime !== this._time || prevPaused !== !this._ts || this.vars.onRepeat && !this.parent && !this._act) {
            return this;
          }
          dur = this._dur;
          tDur = this._tDur;
          if (doesWrap) {
            this._lock = 2;
            prevTime = rewinding ? dur : -1e-4;
            this.render(prevTime, true);
            this.vars.repeatRefresh && !isYoyo && this.invalidate();
          }
          this._lock = 0;
          if (!this._ts && !prevPaused) {
            return this;
          }
        }
      }
      if (this._hasPause && !this._forcing && this._lock < 2) {
        pauseTween = _findNextPauseTween(this, _roundPrecise(prevTime), _roundPrecise(time));
        if (pauseTween) {
          tTime -= time - (time = pauseTween._start);
        }
      }
      this._tTime = tTime;
      this._time = time;
      this._act = !!timeScale;
      if (!this._initted) {
        this._onUpdate = this.vars.onUpdate;
        this._initted = 1;
        this._zTime = totalTime;
        prevTime = 0;
      }
      if (!prevTime && tTime && dur && !suppressEvents && !prevIteration) {
        _callback(this, "onStart");
        if (this._tTime !== tTime) {
          return this;
        }
      }
      if (time >= prevTime && totalTime >= 0) {
        child = this._first;
        while (child) {
          next = child._next;
          if ((child._act || time >= child._start) && child._ts && pauseTween !== child) {
            if (child.parent !== this) {
              return this.render(totalTime, suppressEvents, force);
            }
            child.render(child._ts > 0 ? (time - child._start) * child._ts : (child._dirty ? child.totalDuration() : child._tDur) + (time - child._start) * child._ts, suppressEvents, force);
            if (time !== this._time || !this._ts && !prevPaused) {
              pauseTween = 0;
              next && (tTime += this._zTime = -_tinyNum);
              break;
            }
          }
          child = next;
        }
      } else {
        child = this._last;
        var adjustedTime = totalTime < 0 ? totalTime : time;
        while (child) {
          next = child._prev;
          if ((child._act || adjustedTime <= child._end) && child._ts && pauseTween !== child) {
            if (child.parent !== this) {
              return this.render(totalTime, suppressEvents, force);
            }
            child.render(child._ts > 0 ? (adjustedTime - child._start) * child._ts : (child._dirty ? child.totalDuration() : child._tDur) + (adjustedTime - child._start) * child._ts, suppressEvents, force || _reverting && _isRevertWorthy(child));
            if (time !== this._time || !this._ts && !prevPaused) {
              pauseTween = 0;
              next && (tTime += this._zTime = adjustedTime ? -_tinyNum : _tinyNum);
              break;
            }
          }
          child = next;
        }
      }
      if (pauseTween && !suppressEvents) {
        this.pause();
        pauseTween.render(time >= prevTime ? 0 : -_tinyNum)._zTime = time >= prevTime ? 1 : -1;
        if (this._ts) {
          this._start = prevStart;
          _setEnd(this);
          return this.render(totalTime, suppressEvents, force);
        }
      }
      this._onUpdate && !suppressEvents && _callback(this, "onUpdate", true);
      if (tTime === tDur && this._tTime >= this.totalDuration() || !tTime && prevTime) {
        if (prevStart === this._start || Math.abs(timeScale) !== Math.abs(this._ts)) {
          if (!this._lock) {
            (totalTime || !dur) && (tTime === tDur && this._ts > 0 || !tTime && this._ts < 0) && _removeFromParent(this, 1);
            if (!suppressEvents && !(totalTime < 0 && !prevTime) && (tTime || prevTime || !tDur)) {
              _callback(this, tTime === tDur && totalTime >= 0 ? "onComplete" : "onReverseComplete", true);
              this._prom && !(tTime < tDur && this.timeScale() > 0) && this._prom();
            }
          }
        }
      }
    }
    return this;
  };
  _proto2.add = function add(child, position) {
    var _this2 = this;
    _isNumber(position) || (position = _parsePosition(this, position, child));
    if (!(child instanceof Animation)) {
      if (_isArray(child)) {
        child.forEach(function(obj) {
          return _this2.add(obj, position);
        });
        return this;
      }
      if (_isString(child)) {
        return this.addLabel(child, position);
      }
      if (_isFunction(child)) {
        child = Tween.delayedCall(0, child);
      } else {
        return this;
      }
    }
    return this !== child ? _addToTimeline(this, child, position) : this;
  };
  _proto2.getChildren = function getChildren(nested, tweens, timelines, ignoreBeforeTime) {
    if (nested === void 0) {
      nested = true;
    }
    if (tweens === void 0) {
      tweens = true;
    }
    if (timelines === void 0) {
      timelines = true;
    }
    if (ignoreBeforeTime === void 0) {
      ignoreBeforeTime = -_bigNum;
    }
    var a = [], child = this._first;
    while (child) {
      if (child._start >= ignoreBeforeTime) {
        if (child instanceof Tween) {
          tweens && a.push(child);
        } else {
          timelines && a.push(child);
          nested && a.push.apply(a, child.getChildren(true, tweens, timelines));
        }
      }
      child = child._next;
    }
    return a;
  };
  _proto2.getById = function getById2(id) {
    var animations = this.getChildren(1, 1, 1), i = animations.length;
    while (i--) {
      if (animations[i].vars.id === id) {
        return animations[i];
      }
    }
  };
  _proto2.remove = function remove(child) {
    if (_isString(child)) {
      return this.removeLabel(child);
    }
    if (_isFunction(child)) {
      return this.killTweensOf(child);
    }
    child.parent === this && _removeLinkedListItem(this, child);
    if (child === this._recent) {
      this._recent = this._last;
    }
    return _uncache(this);
  };
  _proto2.totalTime = function totalTime(_totalTime2, suppressEvents) {
    if (!arguments.length) {
      return this._tTime;
    }
    this._forcing = 1;
    if (!this._dp && this._ts) {
      this._start = _roundPrecise(_ticker.time - (this._ts > 0 ? _totalTime2 / this._ts : (this.totalDuration() - _totalTime2) / -this._ts));
    }
    _Animation.prototype.totalTime.call(this, _totalTime2, suppressEvents);
    this._forcing = 0;
    return this;
  };
  _proto2.addLabel = function addLabel(label, position) {
    this.labels[label] = _parsePosition(this, position);
    return this;
  };
  _proto2.removeLabel = function removeLabel(label) {
    delete this.labels[label];
    return this;
  };
  _proto2.addPause = function addPause(position, callback, params) {
    var t = Tween.delayedCall(0, callback || _emptyFunc, params);
    t.data = "isPause";
    this._hasPause = 1;
    return _addToTimeline(this, t, _parsePosition(this, position));
  };
  _proto2.removePause = function removePause(position) {
    var child = this._first;
    position = _parsePosition(this, position);
    while (child) {
      if (child._start === position && child.data === "isPause") {
        _removeFromParent(child);
      }
      child = child._next;
    }
  };
  _proto2.killTweensOf = function killTweensOf(targets, props, onlyActive) {
    var tweens = this.getTweensOf(targets, onlyActive), i = tweens.length;
    while (i--) {
      _overwritingTween !== tweens[i] && tweens[i].kill(targets, props);
    }
    return this;
  };
  _proto2.getTweensOf = function getTweensOf2(targets, onlyActive) {
    var a = [], parsedTargets = toArray(targets), child = this._first, isGlobalTime = _isNumber(onlyActive), children;
    while (child) {
      if (child instanceof Tween) {
        if (_arrayContainsAny(child._targets, parsedTargets) && (isGlobalTime ? (!_overwritingTween || child._initted && child._ts) && child.globalTime(0) <= onlyActive && child.globalTime(child.totalDuration()) > onlyActive : !onlyActive || child.isActive())) {
          a.push(child);
        }
      } else if ((children = child.getTweensOf(parsedTargets, onlyActive)).length) {
        a.push.apply(a, children);
      }
      child = child._next;
    }
    return a;
  };
  _proto2.tweenTo = function tweenTo(position, vars) {
    vars = vars || {};
    var tl = this, endTime = _parsePosition(tl, position), _vars = vars, startAt = _vars.startAt, _onStart = _vars.onStart, onStartParams = _vars.onStartParams, immediateRender = _vars.immediateRender, initted, tween = Tween.to(tl, _setDefaults({
      ease: vars.ease || "none",
      lazy: false,
      immediateRender: false,
      time: endTime,
      overwrite: "auto",
      duration: vars.duration || Math.abs((endTime - (startAt && "time" in startAt ? startAt.time : tl._time)) / tl.timeScale()) || _tinyNum,
      onStart: function onStart() {
        tl.pause();
        if (!initted) {
          var duration = vars.duration || Math.abs((endTime - (startAt && "time" in startAt ? startAt.time : tl._time)) / tl.timeScale());
          tween._dur !== duration && _setDuration(tween, duration, 0, 1).render(tween._time, true, true);
          initted = 1;
        }
        _onStart && _onStart.apply(tween, onStartParams || []);
      }
    }, vars));
    return immediateRender ? tween.render(0) : tween;
  };
  _proto2.tweenFromTo = function tweenFromTo(fromPosition, toPosition, vars) {
    return this.tweenTo(toPosition, _setDefaults({
      startAt: {
        time: _parsePosition(this, fromPosition)
      }
    }, vars));
  };
  _proto2.recent = function recent() {
    return this._recent;
  };
  _proto2.nextLabel = function nextLabel(afterTime) {
    if (afterTime === void 0) {
      afterTime = this._time;
    }
    return _getLabelInDirection(this, _parsePosition(this, afterTime));
  };
  _proto2.previousLabel = function previousLabel(beforeTime) {
    if (beforeTime === void 0) {
      beforeTime = this._time;
    }
    return _getLabelInDirection(this, _parsePosition(this, beforeTime), 1);
  };
  _proto2.currentLabel = function currentLabel(value) {
    return arguments.length ? this.seek(value, true) : this.previousLabel(this._time + _tinyNum);
  };
  _proto2.shiftChildren = function shiftChildren(amount, adjustLabels, ignoreBeforeTime) {
    if (ignoreBeforeTime === void 0) {
      ignoreBeforeTime = 0;
    }
    var child = this._first, labels2 = this.labels, p;
    amount = _roundPrecise(amount);
    while (child) {
      if (child._start >= ignoreBeforeTime) {
        child._start += amount;
        child._end += amount;
      }
      child = child._next;
    }
    if (adjustLabels) {
      for (p in labels2) {
        if (labels2[p] >= ignoreBeforeTime) {
          labels2[p] += amount;
        }
      }
    }
    return _uncache(this);
  };
  _proto2.invalidate = function invalidate(soft) {
    var child = this._first;
    this._lock = 0;
    while (child) {
      child.invalidate(soft);
      child = child._next;
    }
    return _Animation.prototype.invalidate.call(this, soft);
  };
  _proto2.clear = function clear(includeLabels) {
    if (includeLabels === void 0) {
      includeLabels = true;
    }
    var child = this._first, next;
    while (child) {
      next = child._next;
      this.remove(child);
      child = next;
    }
    this._dp && (this._time = this._tTime = this._pTime = 0);
    includeLabels && (this.labels = {});
    return _uncache(this);
  };
  _proto2.totalDuration = function totalDuration(value) {
    var max = 0, self = this, child = self._last, prevStart = _bigNum, prev, start, parent;
    if (arguments.length) {
      return self.timeScale((self._repeat < 0 ? self.duration() : self.totalDuration()) / (self.reversed() ? -value : value));
    }
    if (self._dirty) {
      parent = self.parent;
      while (child) {
        prev = child._prev;
        child._dirty && child.totalDuration();
        start = child._start;
        if (start > prevStart && self._sort && child._ts && !self._lock) {
          self._lock = 1;
          _addToTimeline(self, child, start - child._delay, 1)._lock = 0;
        } else {
          prevStart = start;
        }
        if (start < 0 && child._ts) {
          max -= start;
          if (!parent && !self._dp || parent && parent.smoothChildTiming) {
            self._start += _roundPrecise(start / self._ts);
            self._time -= start;
            self._tTime -= start;
          }
          self.shiftChildren(-start, false, -Infinity);
          prevStart = 0;
        }
        child._end > max && child._ts && (max = child._end);
        child = prev;
      }
      _setDuration(self, self === _globalTimeline && self._time > max ? self._time : max, 1, 1);
      self._dirty = 0;
    }
    return self._tDur;
  };
  Timeline2.updateRoot = function updateRoot(time) {
    if (_globalTimeline._ts) {
      _lazySafeRender(_globalTimeline, _parentToChildTotalTime(time, _globalTimeline));
      _lastRenderedFrame = _ticker.frame;
    }
    if (_ticker.frame >= _nextGCFrame) {
      _nextGCFrame += _config.autoSleep || 120;
      var child = _globalTimeline._first;
      if (!child || !child._ts) {
        if (_config.autoSleep && _ticker._listeners.length < 2) {
          while (child && !child._ts) {
            child = child._next;
          }
          child || _ticker.sleep();
        }
      }
    }
  };
  return Timeline2;
})(Animation);
_setDefaults(Timeline.prototype, {
  _lock: 0,
  _hasPause: 0,
  _forcing: 0
});
var _addComplexStringPropTween = function _addComplexStringPropTween2(target, prop, start, end, setter, stringFilter, funcParam) {
  var pt = new PropTween(this._pt, target, prop, 0, 1, _renderComplexString, null, setter), index = 0, matchIndex = 0, result, startNums, color, endNum, chunk, startNum, hasRandom, a;
  pt.b = start;
  pt.e = end;
  start += "";
  end += "";
  if (hasRandom = ~end.indexOf("random(")) {
    end = _replaceRandom(end);
  }
  if (stringFilter) {
    a = [start, end];
    stringFilter(a, target, prop);
    start = a[0];
    end = a[1];
  }
  startNums = start.match(_complexStringNumExp) || [];
  while (result = _complexStringNumExp.exec(end)) {
    endNum = result[0];
    chunk = end.substring(index, result.index);
    if (color) {
      color = (color + 1) % 5;
    } else if (chunk.substr(-5) === "rgba(") {
      color = 1;
    }
    if (endNum !== startNums[matchIndex++]) {
      startNum = parseFloat(startNums[matchIndex - 1]) || 0;
      pt._pt = {
        _next: pt._pt,
        p: chunk || matchIndex === 1 ? chunk : ",",
        //note: SVG spec allows omission of comma/space when a negative sign is wedged between two numbers, like 2.5-5.3 instead of 2.5,-5.3 but when tweening, the negative value may switch to positive, so we insert the comma just in case.
        s: startNum,
        c: endNum.charAt(1) === "=" ? _parseRelative(startNum, endNum) - startNum : parseFloat(endNum) - startNum,
        m: color && color < 4 ? Math.round : 0
      };
      index = _complexStringNumExp.lastIndex;
    }
  }
  pt.c = index < end.length ? end.substring(index, end.length) : "";
  pt.fp = funcParam;
  if (_relExp.test(end) || hasRandom) {
    pt.e = 0;
  }
  this._pt = pt;
  return pt;
};
var _addPropTween = function _addPropTween2(target, prop, start, end, index, targets, modifier, stringFilter, funcParam, optional) {
  _isFunction(end) && (end = end(index || 0, target, targets));
  var currentValue = target[prop], parsedStart = start !== "get" ? start : !_isFunction(currentValue) ? currentValue : funcParam ? target[prop.indexOf("set") || !_isFunction(target["get" + prop.substr(3)]) ? prop : "get" + prop.substr(3)](funcParam) : target[prop](), setter = !_isFunction(currentValue) ? _setterPlain : funcParam ? _setterFuncWithParam : _setterFunc, pt;
  if (_isString(end)) {
    if (~end.indexOf("random(")) {
      end = _replaceRandom(end);
    }
    if (end.charAt(1) === "=") {
      pt = _parseRelative(parsedStart, end) + (getUnit(parsedStart) || 0);
      if (pt || pt === 0) {
        end = pt;
      }
    }
  }
  if (!optional || parsedStart !== end || _forceAllPropTweens) {
    if (!isNaN(parsedStart * end) && end !== "") {
      pt = new PropTween(this._pt, target, prop, +parsedStart || 0, end - (parsedStart || 0), typeof currentValue === "boolean" ? _renderBoolean : _renderPlain, 0, setter);
      funcParam && (pt.fp = funcParam);
      modifier && pt.modifier(modifier, this, target);
      return this._pt = pt;
    }
    !currentValue && !(prop in target) && _missingPlugin(prop, end);
    return _addComplexStringPropTween.call(this, target, prop, parsedStart, end, setter, stringFilter || _config.stringFilter, funcParam);
  }
};
var _processVars = function _processVars2(vars, index, target, targets, tween) {
  _isFunction(vars) && (vars = _parseFuncOrString(vars, tween, index, target, targets));
  if (!_isObject(vars) || vars.style && vars.nodeType || _isArray(vars) || _isTypedArray(vars)) {
    return _isString(vars) ? _parseFuncOrString(vars, tween, index, target, targets) : vars;
  }
  var copy = {}, p;
  for (p in vars) {
    copy[p] = _parseFuncOrString(vars[p], tween, index, target, targets);
  }
  return copy;
};
var _checkPlugin = function _checkPlugin2(property, vars, tween, index, target, targets) {
  var plugin, pt, ptLookup, i;
  if (_plugins[property] && (plugin = new _plugins[property]()).init(target, plugin.rawVars ? vars[property] : _processVars(vars[property], index, target, targets, tween), tween, index, targets) !== false) {
    tween._pt = pt = new PropTween(tween._pt, target, property, 0, 1, plugin.render, plugin, 0, plugin.priority);
    if (tween !== _quickTween) {
      ptLookup = tween._ptLookup[tween._targets.indexOf(target)];
      i = plugin._props.length;
      while (i--) {
        ptLookup[plugin._props[i]] = pt;
      }
    }
  }
  return plugin;
};
var _overwritingTween;
var _forceAllPropTweens;
var _initTween = function _initTween2(tween, time, tTime) {
  var vars = tween.vars, ease = vars.ease, startAt = vars.startAt, immediateRender = vars.immediateRender, lazy = vars.lazy, onUpdate = vars.onUpdate, runBackwards = vars.runBackwards, yoyoEase = vars.yoyoEase, keyframes = vars.keyframes, autoRevert = vars.autoRevert, dur = tween._dur, prevStartAt = tween._startAt, targets = tween._targets, parent = tween.parent, fullTargets = parent && parent.data === "nested" ? parent.vars.targets : targets, autoOverwrite = tween._overwrite === "auto" && !_suppressOverwrites, tl = tween.timeline, reverseEase = vars.easeReverse || yoyoEase, cleanVars, i, p, pt, target, hasPriority, gsData, harness, plugin, ptLookup, index, harnessVars, overwritten;
  tl && (!keyframes || !ease) && (ease = "none");
  tween._ease = _parseEase(ease, _defaults.ease);
  tween._rEase = reverseEase && (_parseEase(reverseEase) || tween._ease);
  tween._from = !tl && !!vars.runBackwards;
  if (tween._from) tween.ratio = 1;
  if (!tl || keyframes && !vars.stagger) {
    harness = targets[0] ? _getCache(targets[0]).harness : 0;
    harnessVars = harness && vars[harness.prop];
    cleanVars = _copyExcluding(vars, _reservedProps);
    if (prevStartAt) {
      prevStartAt._zTime < 0 && prevStartAt.progress(1);
      time < 0 && runBackwards && immediateRender && !autoRevert ? prevStartAt.render(-1, true) : prevStartAt.revert(runBackwards && dur ? _revertConfigNoKill : _startAtRevertConfig);
      prevStartAt._lazy = 0;
    }
    if (startAt) {
      _removeFromParent(tween._startAt = Tween.set(targets, _setDefaults({
        data: "isStart",
        overwrite: false,
        parent,
        immediateRender: true,
        lazy: !prevStartAt && _isNotFalse(lazy),
        startAt: null,
        delay: 0,
        onUpdate: onUpdate && function() {
          return _callback(tween, "onUpdate");
        },
        stagger: 0
      }, startAt)));
      tween._startAt._dp = 0;
      tween._startAt._sat = tween;
      time < 0 && (_reverting || !immediateRender && !autoRevert) && tween._startAt.revert(_revertConfigNoKill);
      if (immediateRender) {
        if (dur && time <= 0 && tTime <= 0) {
          time && (tween._zTime = time);
          return;
        }
      }
    } else if (runBackwards && dur) {
      if (!prevStartAt) {
        time && (immediateRender = false);
        p = _setDefaults({
          overwrite: false,
          data: "isFromStart",
          //we tag the tween with as "isFromStart" so that if [inside a plugin] we need to only do something at the very END of a tween, we have a way of identifying this tween as merely the one that's setting the beginning values for a "from()" tween. For example, clearProps in CSSPlugin should only get applied at the very END of a tween and without this tag, from(...{height:100, clearProps:"height", delay:1}) would wipe the height at the beginning of the tween and after 1 second, it'd kick back in.
          lazy: immediateRender && !prevStartAt && _isNotFalse(lazy),
          immediateRender,
          //zero-duration tweens render immediately by default, but if we're not specifically instructed to render this tween immediately, we should skip this and merely _init() to record the starting values (rendering them immediately would push them to completion which is wasteful in that case - we'd have to render(-1) immediately after)
          stagger: 0,
          parent
          //ensures that nested tweens that had a stagger are handled properly, like gsap.from(".class", {y: gsap.utils.wrap([-100,100]), stagger: 0.5})
        }, cleanVars);
        harnessVars && (p[harness.prop] = harnessVars);
        _removeFromParent(tween._startAt = Tween.set(targets, p));
        tween._startAt._dp = 0;
        tween._startAt._sat = tween;
        time < 0 && (_reverting ? tween._startAt.revert(_revertConfigNoKill) : tween._startAt.render(-1, true));
        tween._zTime = time;
        if (!immediateRender) {
          _initTween2(tween._startAt, _tinyNum, _tinyNum);
        } else if (!time) {
          return;
        }
      }
    }
    tween._pt = tween._ptCache = 0;
    lazy = dur && _isNotFalse(lazy) || lazy && !dur;
    for (i = 0; i < targets.length; i++) {
      target = targets[i];
      gsData = target._gsap || _harness(targets)[i]._gsap;
      tween._ptLookup[i] = ptLookup = {};
      _lazyLookup[gsData.id] && _lazyTweens.length && _lazyRender();
      index = fullTargets === targets ? i : fullTargets.indexOf(target);
      if (harness && (plugin = new harness()).init(target, harnessVars || cleanVars, tween, index, fullTargets) !== false) {
        tween._pt = pt = new PropTween(tween._pt, target, plugin.name, 0, 1, plugin.render, plugin, 0, plugin.priority);
        plugin._props.forEach(function(name) {
          ptLookup[name] = pt;
        });
        plugin.priority && (hasPriority = 1);
      }
      if (!harness || harnessVars) {
        for (p in cleanVars) {
          if (_plugins[p] && (plugin = _checkPlugin(p, cleanVars, tween, index, target, fullTargets))) {
            plugin.priority && (hasPriority = 1);
          } else {
            ptLookup[p] = pt = _addPropTween.call(tween, target, p, "get", cleanVars[p], index, fullTargets, 0, vars.stringFilter);
          }
        }
      }
      tween._op && tween._op[i] && tween.kill(target, tween._op[i]);
      if (autoOverwrite && tween._pt) {
        _overwritingTween = tween;
        _globalTimeline.killTweensOf(target, ptLookup, tween.globalTime(time));
        overwritten = !tween.parent;
        _overwritingTween = 0;
      }
      tween._pt && lazy && (_lazyLookup[gsData.id] = 1);
    }
    hasPriority && _sortPropTweensByPriority(tween);
    tween._onInit && tween._onInit(tween);
  }
  tween._onUpdate = onUpdate;
  tween._initted = (!tween._op || tween._pt) && !overwritten;
  keyframes && time <= 0 && tl.render(_bigNum, true, true);
};
var _updatePropTweens = function _updatePropTweens2(tween, property, value, start, startIsRelative, ratio, time, skipRecursion) {
  var ptCache = (tween._pt && tween._ptCache || (tween._ptCache = {}))[property], pt, rootPT, lookup, i;
  if (!ptCache) {
    ptCache = tween._ptCache[property] = [];
    lookup = tween._ptLookup;
    i = tween._targets.length;
    while (i--) {
      pt = lookup[i][property];
      if (pt && pt.d && pt.d._pt) {
        pt = pt.d._pt;
        while (pt && pt.p !== property && pt.fp !== property) {
          pt = pt._next;
        }
      }
      if (!pt) {
        _forceAllPropTweens = 1;
        tween.vars[property] = "+=0";
        _initTween(tween, time);
        _forceAllPropTweens = 0;
        return skipRecursion ? _warn(property + " not eligible for reset. Try splitting into individual properties") : 1;
      }
      ptCache.push(pt);
    }
  }
  i = ptCache.length;
  while (i--) {
    rootPT = ptCache[i];
    pt = rootPT._pt || rootPT;
    pt.s = (start || start === 0) && !startIsRelative ? start : pt.s + (start || 0) + ratio * pt.c;
    pt.c = value - pt.s;
    rootPT.e && (rootPT.e = _round(value) + getUnit(rootPT.e));
    rootPT.b && (rootPT.b = pt.s + getUnit(rootPT.b));
  }
};
var _addAliasesToVars = function _addAliasesToVars2(targets, vars) {
  var harness = targets[0] ? _getCache(targets[0]).harness : 0, propertyAliases = harness && harness.aliases, copy, p, i, aliases;
  if (!propertyAliases) {
    return vars;
  }
  copy = _merge({}, vars);
  for (p in propertyAliases) {
    if (p in copy) {
      aliases = propertyAliases[p].split(",");
      i = aliases.length;
      while (i--) {
        copy[aliases[i]] = copy[p];
      }
    }
  }
  return copy;
};
var _parseKeyframe = function _parseKeyframe2(prop, obj, allProps, easeEach) {
  var ease = obj.ease || easeEach || "power1.inOut", p, a;
  if (_isArray(obj)) {
    a = allProps[prop] || (allProps[prop] = []);
    obj.forEach(function(value, i) {
      return a.push({
        t: i / (obj.length - 1) * 100,
        v: value,
        e: ease
      });
    });
  } else {
    for (p in obj) {
      a = allProps[p] || (allProps[p] = []);
      p === "ease" || a.push({
        t: parseFloat(prop),
        v: obj[p],
        e: ease
      });
    }
  }
};
var _parseFuncOrString = function _parseFuncOrString2(value, tween, i, target, targets) {
  return _isFunction(value) ? value.call(tween, i, target, targets) : _isString(value) && ~value.indexOf("random(") ? _replaceRandom(value) : value;
};
var _staggerTweenProps = _callbackNames + "repeat,repeatDelay,yoyo,repeatRefresh,yoyoEase,easeReverse,autoRevert";
var _staggerPropsToSkip = {};
_forEachName(_staggerTweenProps + ",id,stagger,delay,duration,paused,scrollTrigger", function(name) {
  return _staggerPropsToSkip[name] = 1;
});
_staggerTweenProps = _staggerTweenProps.split(",");
var Tween = /* @__PURE__ */ (function(_Animation2) {
  _inheritsLoose(Tween2, _Animation2);
  function Tween2(targets, vars, position, skipInherit) {
    var _this3;
    if (typeof vars === "number") {
      position.duration = vars;
      vars = position;
      position = null;
    }
    _this3 = _Animation2.call(this, skipInherit ? vars : _inheritDefaults(vars)) || this;
    var _this3$vars = _this3.vars, duration = _this3$vars.duration, delay = _this3$vars.delay, immediateRender = _this3$vars.immediateRender, stagger = _this3$vars.stagger, overwrite = _this3$vars.overwrite, keyframes = _this3$vars.keyframes, defaults2 = _this3$vars.defaults, scrollTrigger = _this3$vars.scrollTrigger, parent = vars.parent || _globalTimeline, parsedTargets = (_isArray(targets) || _isTypedArray(targets) ? _isNumber(targets[0]) : "length" in vars) ? [targets] : toArray(targets), tl, i, copy, l, p, curTarget, staggerFunc, staggerVarsToMerge;
    _this3._targets = parsedTargets.length ? _harness(parsedTargets) : _warn("GSAP target " + targets + " not found. https://gsap.com", !_config.nullTargetWarn) || [];
    _this3._ptLookup = [];
    _this3._overwrite = overwrite;
    if (keyframes || stagger || _isFuncOrString(duration) || _isFuncOrString(delay)) {
      vars = _this3.vars;
      var easeReverse = vars.easeReverse || vars.yoyoEase;
      tl = _this3.timeline = new Timeline({
        data: "nested",
        defaults: defaults2 || {},
        targets: parent && parent.data === "nested" ? parent.vars.targets : parsedTargets
      });
      tl.kill();
      tl.parent = tl._dp = _assertThisInitialized(_this3);
      tl._start = 0;
      if (stagger || _isFuncOrString(duration) || _isFuncOrString(delay)) {
        l = parsedTargets.length;
        staggerFunc = stagger && distribute(stagger);
        if (_isObject(stagger)) {
          for (p in stagger) {
            if (~_staggerTweenProps.indexOf(p)) {
              staggerVarsToMerge || (staggerVarsToMerge = {});
              staggerVarsToMerge[p] = stagger[p];
            }
          }
        }
        for (i = 0; i < l; i++) {
          copy = _copyExcluding(vars, _staggerPropsToSkip);
          copy.stagger = 0;
          easeReverse && (copy.easeReverse = easeReverse);
          staggerVarsToMerge && _merge(copy, staggerVarsToMerge);
          curTarget = parsedTargets[i];
          copy.duration = +_parseFuncOrString(duration, _assertThisInitialized(_this3), i, curTarget, parsedTargets);
          copy.delay = (+_parseFuncOrString(delay, _assertThisInitialized(_this3), i, curTarget, parsedTargets) || 0) - _this3._delay;
          if (!stagger && l === 1 && copy.delay) {
            _this3._delay = delay = copy.delay;
            _this3._start += delay;
            copy.delay = 0;
          }
          tl.to(curTarget, copy, staggerFunc ? staggerFunc(i, curTarget, parsedTargets) : 0);
          tl._ease = _easeMap.none;
        }
        tl.duration() ? duration = delay = 0 : _this3.timeline = 0;
      } else if (keyframes) {
        _inheritDefaults(_setDefaults(tl.vars.defaults, {
          ease: "none"
        }));
        tl._ease = _parseEase(keyframes.ease || vars.ease || "none");
        var time = 0, a, kf, v;
        if (_isArray(keyframes)) {
          keyframes.forEach(function(frame2) {
            return tl.to(parsedTargets, frame2, ">");
          });
          tl.duration();
        } else {
          copy = {};
          for (p in keyframes) {
            p === "ease" || p === "easeEach" || _parseKeyframe(p, keyframes[p], copy, keyframes.easeEach);
          }
          for (p in copy) {
            a = copy[p].sort(function(a2, b) {
              return a2.t - b.t;
            });
            time = 0;
            for (i = 0; i < a.length; i++) {
              kf = a[i];
              v = {
                ease: kf.e,
                duration: (kf.t - (i ? a[i - 1].t : 0)) / 100 * duration
              };
              v[p] = kf.v;
              tl.to(parsedTargets, v, time);
              time += v.duration;
            }
          }
          tl.duration() < duration && tl.to({}, {
            duration: duration - tl.duration()
          });
        }
      }
      duration || _this3.duration(duration = tl.duration());
    } else {
      _this3.timeline = 0;
    }
    if (overwrite === true && !_suppressOverwrites) {
      _overwritingTween = _assertThisInitialized(_this3);
      _globalTimeline.killTweensOf(parsedTargets);
      _overwritingTween = 0;
    }
    _addToTimeline(parent, _assertThisInitialized(_this3), position);
    vars.reversed && _this3.reverse();
    vars.paused && _this3.paused(true);
    if (immediateRender || !duration && !keyframes && _this3._start === _roundPrecise(parent._time) && _isNotFalse(immediateRender) && _hasNoPausedAncestors(_assertThisInitialized(_this3)) && parent.data !== "nested") {
      _this3._tTime = -_tinyNum;
      _this3.render(Math.max(0, -delay) || 0);
    }
    scrollTrigger && _scrollTrigger(_assertThisInitialized(_this3), scrollTrigger);
    return _this3;
  }
  var _proto3 = Tween2.prototype;
  _proto3.render = function render4(totalTime, suppressEvents, force) {
    var prevTime = this._time, tDur = this._tDur, dur = this._dur, isNegative = totalTime < 0, tTime = totalTime > tDur - _tinyNum && !isNegative ? tDur : totalTime < _tinyNum ? 0 : totalTime, time, pt, iteration, cycleDuration, prevIteration, isYoyo, ratio, timeline2;
    if (!dur) {
      _renderZeroDurationTween(this, totalTime, suppressEvents, force);
    } else if (tTime !== this._tTime || !totalTime || force || !this._initted && this._tTime || this._startAt && this._zTime < 0 !== isNegative || this._lazy) {
      time = tTime;
      timeline2 = this.timeline;
      if (this._repeat) {
        cycleDuration = dur + this._rDelay;
        if (this._repeat < -1 && isNegative) {
          return this.totalTime(cycleDuration * 100 + totalTime, suppressEvents, force);
        }
        time = _roundPrecise(tTime % cycleDuration);
        if (tTime === tDur) {
          iteration = this._repeat;
          time = dur;
        } else {
          prevIteration = _roundPrecise(tTime / cycleDuration);
          iteration = ~~prevIteration;
          if (iteration && iteration === prevIteration) {
            time = dur;
            iteration--;
          } else if (time > dur) {
            time = dur;
          }
        }
        isYoyo = this._yoyo && iteration & 1;
        if (isYoyo) time = dur - time;
        prevIteration = _animationCycle(this._tTime, cycleDuration);
        if (time === prevTime && !force && this._initted && iteration === prevIteration) {
          this._tTime = tTime;
          return this;
        }
        if (iteration !== prevIteration) {
          if (this.vars.repeatRefresh && !isYoyo && !this._lock && time !== cycleDuration && this._initted) {
            this._lock = force = 1;
            this.render(_roundPrecise(cycleDuration * iteration), true).invalidate()._lock = 0;
          }
        }
      }
      if (!this._initted) {
        if (_attemptInitTween(this, isNegative ? totalTime : time, force, suppressEvents, tTime)) {
          this._tTime = 0;
          return this;
        }
        if (prevTime !== this._time && !(force && this.vars.repeatRefresh && iteration !== prevIteration)) {
          return this;
        }
        if (dur !== this._dur) {
          return this.render(totalTime, suppressEvents, force);
        }
      }
      if (this._rEase) {
        var inv = time < prevTime;
        if (inv !== this._inv) {
          var segDur = inv ? prevTime : dur - prevTime;
          this._inv = inv;
          if (this._from) this.ratio = 1 - this.ratio;
          this._invRatio = this.ratio;
          this._invTime = prevTime;
          this._invRecip = segDur ? (inv ? -1 : 1) / segDur : 0;
          this._invScale = inv ? -this.ratio : 1 - this.ratio;
          this._invEase = inv ? this._rEase : this._ease;
        }
        this.ratio = ratio = this._invRatio + this._invScale * this._invEase((time - this._invTime) * this._invRecip);
      } else {
        this.ratio = ratio = this._ease(time / dur);
      }
      if (this._from) this.ratio = ratio = 1 - ratio;
      this._tTime = tTime;
      this._time = time;
      if (!this._act && this._ts) {
        this._act = 1;
        this._lazy = 0;
      }
      if (!prevTime && tTime && !suppressEvents && !prevIteration) {
        _callback(this, "onStart");
        if (this._tTime !== tTime) {
          return this;
        }
      }
      pt = this._pt;
      while (pt) {
        pt.r(ratio, pt.d);
        pt = pt._next;
      }
      timeline2 && timeline2.render(totalTime < 0 ? totalTime : timeline2._dur * timeline2._ease(time / this._dur), suppressEvents, force) || this._startAt && (this._zTime = totalTime);
      if (this._onUpdate && !suppressEvents) {
        isNegative && _rewindStartAt(this, totalTime, suppressEvents, force);
        _callback(this, "onUpdate");
      }
      this._repeat && iteration !== prevIteration && this.vars.onRepeat && !suppressEvents && this.parent && _callback(this, "onRepeat");
      if ((tTime === this._tDur || !tTime) && this._tTime === tTime) {
        isNegative && !this._onUpdate && _rewindStartAt(this, totalTime, true, true);
        (totalTime || !dur) && (tTime === this._tDur && this._ts > 0 || !tTime && this._ts < 0) && _removeFromParent(this, 1);
        if (!suppressEvents && !(isNegative && !prevTime) && (tTime || prevTime || isYoyo)) {
          _callback(this, tTime === tDur ? "onComplete" : "onReverseComplete", true);
          this._prom && !(tTime < tDur && this.timeScale() > 0) && this._prom();
        }
      }
    }
    return this;
  };
  _proto3.targets = function targets() {
    return this._targets;
  };
  _proto3.invalidate = function invalidate(soft) {
    (!soft || !this.vars.runBackwards) && (this._startAt = 0);
    this._pt = this._op = this._onUpdate = this._lazy = this.ratio = 0;
    this._ptLookup = [];
    this.timeline && this.timeline.invalidate(soft);
    return _Animation2.prototype.invalidate.call(this, soft);
  };
  _proto3.resetTo = function resetTo(property, value, start, startIsRelative, skipRecursion) {
    _tickerActive || _ticker.wake();
    this._ts || this.play();
    var time = Math.min(this._dur, (this._dp._time - this._start) * this._ts), ratio;
    this._initted || _initTween(this, time);
    ratio = this._ease(time / this._dur);
    if (_updatePropTweens(this, property, value, start, startIsRelative, ratio, time, skipRecursion)) {
      return this.resetTo(property, value, start, startIsRelative, 1);
    }
    _alignPlayhead(this, 0);
    this.parent || _addLinkedListItem(this._dp, this, "_first", "_last", this._dp._sort ? "_start" : 0);
    return this.render(0);
  };
  _proto3.kill = function kill(targets, vars) {
    if (vars === void 0) {
      vars = "all";
    }
    if (!targets && (!vars || vars === "all")) {
      this._lazy = this._pt = 0;
      this.parent ? _interrupt(this) : this.scrollTrigger && this.scrollTrigger.kill(!!_reverting);
      return this;
    }
    if (this.timeline) {
      var tDur = this.timeline.totalDuration();
      this.timeline.killTweensOf(targets, vars, _overwritingTween && _overwritingTween.vars.overwrite !== true)._first || _interrupt(this);
      this.parent && tDur !== this.timeline.totalDuration() && _setDuration(this, this._dur * this.timeline._tDur / tDur, 0, 1);
      return this;
    }
    var parsedTargets = this._targets, killingTargets = targets ? toArray(targets) : parsedTargets, propTweenLookup = this._ptLookup, firstPT = this._pt, overwrittenProps, curLookup, curOverwriteProps, props, p, pt, i;
    if ((!vars || vars === "all") && _arraysMatch(parsedTargets, killingTargets)) {
      vars === "all" && (this._pt = 0);
      return _interrupt(this);
    }
    overwrittenProps = this._op = this._op || [];
    if (vars !== "all") {
      if (_isString(vars)) {
        p = {};
        _forEachName(vars, function(name) {
          return p[name] = 1;
        });
        vars = p;
      }
      vars = _addAliasesToVars(parsedTargets, vars);
    }
    i = parsedTargets.length;
    while (i--) {
      if (~killingTargets.indexOf(parsedTargets[i])) {
        curLookup = propTweenLookup[i];
        if (vars === "all") {
          overwrittenProps[i] = vars;
          props = curLookup;
          curOverwriteProps = {};
        } else {
          curOverwriteProps = overwrittenProps[i] = overwrittenProps[i] || {};
          props = vars;
        }
        for (p in props) {
          pt = curLookup && curLookup[p];
          if (pt) {
            if (!("kill" in pt.d) || pt.d.kill(p) === true) {
              _removeLinkedListItem(this, pt, "_pt");
            }
            delete curLookup[p];
          }
          if (curOverwriteProps !== "all") {
            curOverwriteProps[p] = 1;
          }
        }
      }
    }
    this._initted && !this._pt && firstPT && _interrupt(this);
    return this;
  };
  Tween2.to = function to(targets, vars) {
    return new Tween2(targets, vars, arguments[2]);
  };
  Tween2.from = function from(targets, vars) {
    return _createTweenType(1, arguments);
  };
  Tween2.delayedCall = function delayedCall(delay, callback, params, scope) {
    return new Tween2(callback, 0, {
      immediateRender: false,
      lazy: false,
      overwrite: false,
      delay,
      onComplete: callback,
      onReverseComplete: callback,
      onCompleteParams: params,
      onReverseCompleteParams: params,
      callbackScope: scope
    });
  };
  Tween2.fromTo = function fromTo(targets, fromVars, toVars) {
    return _createTweenType(2, arguments);
  };
  Tween2.set = function set2(targets, vars) {
    vars.duration = 0;
    vars.repeatDelay || (vars.repeat = 0);
    return new Tween2(targets, vars);
  };
  Tween2.killTweensOf = function killTweensOf(targets, props, onlyActive) {
    return _globalTimeline.killTweensOf(targets, props, onlyActive);
  };
  return Tween2;
})(Animation);
_setDefaults(Tween.prototype, {
  _targets: [],
  _lazy: 0,
  _startAt: 0,
  _op: 0,
  _onInit: 0
});
_forEachName("staggerTo,staggerFrom,staggerFromTo", function(name) {
  Tween[name] = function() {
    var tl = new Timeline(), params = _slice.call(arguments, 0);
    params.splice(name === "staggerFromTo" ? 5 : 4, 0, 0);
    return tl[name].apply(tl, params);
  };
});
var _setterPlain = function _setterPlain2(target, property, value) {
  return target[property] = value;
};
var _setterFunc = function _setterFunc2(target, property, value) {
  return target[property](value);
};
var _setterFuncWithParam = function _setterFuncWithParam2(target, property, value, data2) {
  return target[property](data2.fp, value);
};
var _setterAttribute = function _setterAttribute2(target, property, value) {
  return target.setAttribute(property, value);
};
var _getSetter = function _getSetter2(target, property) {
  return _isFunction(target[property]) ? _setterFunc : _isUndefined(target[property]) && target.setAttribute ? _setterAttribute : _setterPlain;
};
var _renderPlain = function _renderPlain2(ratio, data2) {
  return data2.set(data2.t, data2.p, Math.round((data2.s + data2.c * ratio) * 1e6) / 1e6, data2);
};
var _renderBoolean = function _renderBoolean2(ratio, data2) {
  return data2.set(data2.t, data2.p, !!(data2.s + data2.c * ratio), data2);
};
var _renderComplexString = function _renderComplexString2(ratio, data2) {
  var pt = data2._pt, s2 = "";
  if (!ratio && data2.b) {
    s2 = data2.b;
  } else if (ratio === 1 && data2.e) {
    s2 = data2.e;
  } else {
    while (pt) {
      s2 = pt.p + (pt.m ? pt.m(pt.s + pt.c * ratio) : Math.round((pt.s + pt.c * ratio) * 1e4) / 1e4) + s2;
      pt = pt._next;
    }
    s2 += data2.c;
  }
  data2.set(data2.t, data2.p, s2, data2);
};
var _renderPropTweens = function _renderPropTweens2(ratio, data2) {
  var pt = data2._pt;
  while (pt) {
    pt.r(ratio, pt.d);
    pt = pt._next;
  }
};
var _addPluginModifier = function _addPluginModifier2(modifier, tween, target, property) {
  var pt = this._pt, next;
  while (pt) {
    next = pt._next;
    pt.p === property && pt.modifier(modifier, tween, target);
    pt = next;
  }
};
var _killPropTweensOf = function _killPropTweensOf2(property) {
  var pt = this._pt, hasNonDependentRemaining, next;
  while (pt) {
    next = pt._next;
    if (pt.p === property && !pt.op || pt.op === property) {
      _removeLinkedListItem(this, pt, "_pt");
    } else if (!pt.dep) {
      hasNonDependentRemaining = 1;
    }
    pt = next;
  }
  return !hasNonDependentRemaining;
};
var _setterWithModifier = function _setterWithModifier2(target, property, value, data2) {
  data2.mSet(target, property, data2.m.call(data2.tween, value, data2.mt), data2);
};
var _sortPropTweensByPriority = function _sortPropTweensByPriority2(parent) {
  var pt = parent._pt, next, pt2, first, last;
  while (pt) {
    next = pt._next;
    pt2 = first;
    while (pt2 && pt2.pr > pt.pr) {
      pt2 = pt2._next;
    }
    if (pt._prev = pt2 ? pt2._prev : last) {
      pt._prev._next = pt;
    } else {
      first = pt;
    }
    if (pt._next = pt2) {
      pt2._prev = pt;
    } else {
      last = pt;
    }
    pt = next;
  }
  parent._pt = first;
};
var PropTween = /* @__PURE__ */ (function() {
  function PropTween2(next, target, prop, start, change, renderer, data2, setter, priority) {
    this.t = target;
    this.s = start;
    this.c = change;
    this.p = prop;
    this.r = renderer || _renderPlain;
    this.d = data2 || this;
    this.set = setter || _setterPlain;
    this.pr = priority || 0;
    this._next = next;
    if (next) {
      next._prev = this;
    }
  }
  var _proto4 = PropTween2.prototype;
  _proto4.modifier = function modifier(func, tween, target) {
    this.mSet = this.mSet || this.set;
    this.set = _setterWithModifier;
    this.m = func;
    this.mt = target;
    this.tween = tween;
  };
  return PropTween2;
})();
_forEachName(_callbackNames + "parent,duration,ease,delay,overwrite,runBackwards,startAt,yoyo,immediateRender,repeat,repeatDelay,data,paused,reversed,lazy,callbackScope,stringFilter,id,yoyoEase,stagger,inherit,repeatRefresh,keyframes,autoRevert,scrollTrigger,easeReverse", function(name) {
  return _reservedProps[name] = 1;
});
_globals.TweenMax = _globals.TweenLite = Tween;
_globals.TimelineLite = _globals.TimelineMax = Timeline;
_globalTimeline = new Timeline({
  sortChildren: false,
  defaults: _defaults,
  autoRemoveChildren: true,
  id: "root",
  smoothChildTiming: true
});
_config.stringFilter = _colorStringFilter;
var _media = [];
var _listeners = {};
var _emptyArray = [];
var _lastMediaTime = 0;
var _contextID = 0;
var _dispatch = function _dispatch2(type) {
  return (_listeners[type] || _emptyArray).map(function(f) {
    return f();
  });
};
var _onMediaChange = function _onMediaChange2() {
  var time = Date.now(), matches = [];
  if (time - _lastMediaTime > 2) {
    _dispatch("matchMediaInit");
    _media.forEach(function(c) {
      var queries = c.queries, conditions = c.conditions, match, p, anyMatch, toggled;
      for (p in queries) {
        match = _win.matchMedia(queries[p]).matches;
        match && (anyMatch = 1);
        if (match !== conditions[p]) {
          conditions[p] = match;
          toggled = 1;
        }
      }
      if (toggled) {
        c.revert();
        anyMatch && matches.push(c);
      }
    });
    _dispatch("matchMediaRevert");
    matches.forEach(function(c) {
      return c.onMatch(c, function(func) {
        return c.add(null, func);
      });
    });
    _lastMediaTime = time;
    _dispatch("matchMedia");
  }
};
var Context = /* @__PURE__ */ (function() {
  function Context2(func, scope) {
    this.selector = scope && selector(scope);
    this.data = [];
    this._r = [];
    this.isReverted = false;
    this.id = _contextID++;
    func && this.add(func);
  }
  var _proto5 = Context2.prototype;
  _proto5.add = function add(name, func, scope) {
    if (_isFunction(name)) {
      scope = func;
      func = name;
      name = _isFunction;
    }
    var self = this, f = function f2() {
      var prev = _context, prevSelector = self.selector, result;
      prev && prev !== self && prev.data.push(self);
      scope && (self.selector = selector(scope));
      _context = self;
      result = func.apply(self, arguments);
      _isFunction(result) && self._r.push(result);
      _context = prev;
      self.selector = prevSelector;
      self.isReverted = false;
      return result;
    };
    self.last = f;
    return name === _isFunction ? f(self, function(func2) {
      return self.add(null, func2);
    }) : name ? self[name] = f : f;
  };
  _proto5.ignore = function ignore(func) {
    var prev = _context;
    _context = null;
    func(this);
    _context = prev;
  };
  _proto5.getTweens = function getTweens() {
    var a = [];
    this.data.forEach(function(e) {
      return e instanceof Context2 ? a.push.apply(a, e.getTweens()) : e instanceof Tween && !(e.parent && e.parent.data === "nested") && a.push(e);
    });
    return a;
  };
  _proto5.clear = function clear() {
    this._r.length = this.data.length = 0;
  };
  _proto5.kill = function kill(revert, matchMedia3) {
    var _this4 = this;
    if (revert) {
      (function() {
        var tweens = _this4.getTweens(), i2 = _this4.data.length, t;
        while (i2--) {
          t = _this4.data[i2];
          if (t.data === "isFlip") {
            t.revert();
            t.getChildren(true, true, false).forEach(function(tween) {
              return tweens.splice(tweens.indexOf(tween), 1);
            });
          }
        }
        tweens.map(function(t2) {
          return {
            g: t2._dur || t2._delay || t2._sat && !t2._sat.vars.immediateRender ? t2.globalTime(0) : -Infinity,
            t: t2
          };
        }).sort(function(a, b) {
          return b.g - a.g || -Infinity;
        }).forEach(function(o) {
          return o.t.revert(revert);
        });
        i2 = _this4.data.length;
        while (i2--) {
          t = _this4.data[i2];
          if (t instanceof Timeline) {
            if (t.data !== "nested") {
              t.scrollTrigger && t.scrollTrigger.revert();
              t.kill();
            }
          } else {
            !(t instanceof Tween) && t.revert && t.revert(revert);
          }
        }
        _this4._r.forEach(function(f) {
          return f(revert, _this4);
        });
        _this4.isReverted = true;
      })();
    } else {
      this.data.forEach(function(e) {
        return e.kill && e.kill();
      });
    }
    this.clear();
    if (matchMedia3) {
      var i = _media.length;
      while (i--) {
        _media[i].id === this.id && _media.splice(i, 1);
      }
      this._mqs && this._mqs.forEach(function(mq) {
        return mq.removeListener ? mq.removeListener(_onMediaChange) : mq.removeEventListener("change", _onMediaChange);
      });
      this._mqs = null;
    }
  };
  _proto5.revert = function revert(config3) {
    this.kill(config3 || {});
  };
  return Context2;
})();
var MatchMedia = /* @__PURE__ */ (function() {
  function MatchMedia2(scope) {
    this.contexts = [];
    this.scope = scope;
    _context && _context.data.push(this);
  }
  var _proto6 = MatchMedia2.prototype;
  _proto6.add = function add(conditions, func, scope) {
    _isObject(conditions) || (conditions = {
      matches: conditions
    });
    var context3 = new Context(0, scope || this.scope), cond = context3.conditions = {}, mq, p, active;
    _context && !context3.selector && (context3.selector = _context.selector);
    this.contexts.push(context3);
    func = context3.add("onMatch", func);
    context3.queries = conditions;
    for (p in conditions) {
      if (p === "all") {
        active = 1;
      } else {
        mq = _win.matchMedia(conditions[p]);
        if (mq) {
          _media.indexOf(context3) < 0 && _media.push(context3);
          (cond[p] = mq.matches) && (active = 1);
          mq.addListener ? mq.addListener(_onMediaChange) : mq.addEventListener("change", _onMediaChange);
          (context3._mqs || (context3._mqs = [])).push(mq);
        }
      }
    }
    active && func(context3, function(f) {
      return context3.add(null, f);
    });
    return this;
  };
  _proto6.revert = function revert(config3) {
    this.kill(config3 || {});
  };
  _proto6.kill = function kill(revert) {
    this.contexts.forEach(function(c) {
      return c.kill(revert, true);
    });
  };
  return MatchMedia2;
})();
var _gsap = {
  registerPlugin: function registerPlugin() {
    for (var _len2 = arguments.length, args = new Array(_len2), _key2 = 0; _key2 < _len2; _key2++) {
      args[_key2] = arguments[_key2];
    }
    args.forEach(function(config3) {
      return _createPlugin(config3);
    });
  },
  timeline: function timeline(vars) {
    return new Timeline(vars);
  },
  getTweensOf: function getTweensOf(targets, onlyActive) {
    return _globalTimeline.getTweensOf(targets, onlyActive);
  },
  getProperty: function getProperty(target, property, unit, uncache) {
    _isString(target) && (target = toArray(target)[0]);
    var getter = _getCache(target || {}).get, format = unit ? _passThrough : _numericIfPossible;
    unit === "native" && (unit = "");
    return !target ? target : !property ? function(property2, unit2, uncache2) {
      return format((_plugins[property2] && _plugins[property2].get || getter)(target, property2, unit2, uncache2));
    } : format((_plugins[property] && _plugins[property].get || getter)(target, property, unit, uncache));
  },
  quickSetter: function quickSetter(target, property, unit) {
    target = toArray(target);
    if (target.length > 1) {
      var setters = target.map(function(t) {
        return gsap.quickSetter(t, property, unit);
      }), l = setters.length;
      return function(value) {
        var i = l;
        while (i--) {
          setters[i](value);
        }
      };
    }
    target = target[0] || {};
    var Plugin = _plugins[property], cache = _getCache(target), p = cache.harness && (cache.harness.aliases || {})[property] || property, setter = Plugin ? function(value) {
      var p2 = new Plugin();
      _quickTween._pt = 0;
      p2.init(target, unit ? value + unit : value, _quickTween, 0, [target]);
      p2.render(1, p2);
      _quickTween._pt && _renderPropTweens(1, _quickTween);
    } : cache.set(target, p);
    return Plugin ? setter : function(value) {
      return setter(target, p, unit ? value + unit : value, cache, 1);
    };
  },
  quickTo: function quickTo(target, property, vars) {
    var _setDefaults22;
    var tween = gsap.to(target, _setDefaults((_setDefaults22 = {}, _setDefaults22[property] = "+=0.1", _setDefaults22.paused = true, _setDefaults22.stagger = 0, _setDefaults22), vars || {})), func = function func2(value, start, startIsRelative) {
      return tween.resetTo(property, value, start, startIsRelative);
    };
    func.tween = tween;
    return func;
  },
  isTweening: function isTweening(targets) {
    return _globalTimeline.getTweensOf(targets, true).length > 0;
  },
  defaults: function defaults(value) {
    value && value.ease && (value.ease = _parseEase(value.ease, _defaults.ease));
    return _mergeDeep(_defaults, value || {});
  },
  config: function config2(value) {
    return _mergeDeep(_config, value || {});
  },
  registerEffect: function registerEffect(_ref3) {
    var name = _ref3.name, effect2 = _ref3.effect, plugins = _ref3.plugins, defaults2 = _ref3.defaults, extendTimeline = _ref3.extendTimeline;
    (plugins || "").split(",").forEach(function(pluginName) {
      return pluginName && !_plugins[pluginName] && !_globals[pluginName] && _warn(name + " effect requires " + pluginName + " plugin.");
    });
    _effects[name] = function(targets, vars, tl) {
      return effect2(toArray(targets), _setDefaults(vars || {}, defaults2), tl);
    };
    if (extendTimeline) {
      Timeline.prototype[name] = function(targets, vars, position) {
        return this.add(_effects[name](targets, _isObject(vars) ? vars : (position = vars) && {}, this), position);
      };
    }
  },
  registerEase: function registerEase(name, ease) {
    _easeMap[name] = _parseEase(ease);
  },
  parseEase: function parseEase(ease, defaultEase) {
    return arguments.length ? _parseEase(ease, defaultEase) : _easeMap;
  },
  getById: function getById(id) {
    return _globalTimeline.getById(id);
  },
  exportRoot: function exportRoot(vars, includeDelayedCalls) {
    if (vars === void 0) {
      vars = {};
    }
    var tl = new Timeline(vars), child, next;
    tl.smoothChildTiming = _isNotFalse(vars.smoothChildTiming);
    _globalTimeline.remove(tl);
    tl._dp = 0;
    tl._time = tl._tTime = _globalTimeline._time;
    child = _globalTimeline._first;
    while (child) {
      next = child._next;
      if (includeDelayedCalls || !(!child._dur && child instanceof Tween && child.vars.onComplete === child._targets[0])) {
        _addToTimeline(tl, child, child._start - child._delay);
      }
      child = next;
    }
    _addToTimeline(_globalTimeline, tl, 0);
    return tl;
  },
  context: function context(func, scope) {
    return func ? new Context(func, scope) : _context;
  },
  matchMedia: function matchMedia2(scope) {
    return new MatchMedia(scope);
  },
  matchMediaRefresh: function matchMediaRefresh() {
    return _media.forEach(function(c) {
      var cond = c.conditions, found, p;
      for (p in cond) {
        if (cond[p]) {
          cond[p] = false;
          found = 1;
        }
      }
      found && c.revert();
    }) || _onMediaChange();
  },
  addEventListener: function addEventListener(type, callback) {
    var a = _listeners[type] || (_listeners[type] = []);
    ~a.indexOf(callback) || a.push(callback);
  },
  removeEventListener: function removeEventListener(type, callback) {
    var a = _listeners[type], i = a && a.indexOf(callback);
    i >= 0 && a.splice(i, 1);
  },
  utils: {
    wrap,
    wrapYoyo,
    distribute,
    random,
    snap,
    normalize,
    getUnit,
    clamp,
    splitColor,
    toArray,
    selector,
    mapRange,
    pipe,
    unitize,
    interpolate,
    shuffle
  },
  install: _install,
  effects: _effects,
  ticker: _ticker,
  updateRoot: Timeline.updateRoot,
  plugins: _plugins,
  globalTimeline: _globalTimeline,
  core: {
    PropTween,
    globals: _addGlobal,
    Tween,
    Timeline,
    Animation,
    getCache: _getCache,
    _removeLinkedListItem,
    reverting: function reverting() {
      return _reverting;
    },
    context: function context2(toAdd) {
      if (toAdd && _context) {
        _context.data.push(toAdd);
        toAdd._ctx = _context;
      }
      return _context;
    },
    suppressOverwrites: function suppressOverwrites(value) {
      return _suppressOverwrites = value;
    }
  }
};
_forEachName("to,from,fromTo,delayedCall,set,killTweensOf", function(name) {
  return _gsap[name] = Tween[name];
});
_ticker.add(Timeline.updateRoot);
_quickTween = _gsap.to({}, {
  duration: 0
});
var _getPluginPropTween = function _getPluginPropTween2(plugin, prop) {
  var pt = plugin._pt;
  while (pt && pt.p !== prop && pt.op !== prop && pt.fp !== prop) {
    pt = pt._next;
  }
  return pt;
};
var _addModifiers = function _addModifiers2(tween, modifiers) {
  var targets = tween._targets, p, i, pt;
  for (p in modifiers) {
    i = targets.length;
    while (i--) {
      pt = tween._ptLookup[i][p];
      if (pt && (pt = pt.d)) {
        if (pt._pt) {
          pt = _getPluginPropTween(pt, p);
        }
        pt && pt.modifier && pt.modifier(modifiers[p], tween, targets[i], p);
      }
    }
  }
};
var _buildModifierPlugin = function _buildModifierPlugin2(name, modifier) {
  return {
    name,
    headless: 1,
    rawVars: 1,
    //don't pre-process function-based values or "random()" strings.
    init: function init5(target, vars, tween) {
      tween._onInit = function(tween2) {
        var temp, p;
        if (_isString(vars)) {
          temp = {};
          _forEachName(vars, function(name2) {
            return temp[name2] = 1;
          });
          vars = temp;
        }
        if (modifier) {
          temp = {};
          for (p in vars) {
            temp[p] = modifier(vars[p]);
          }
          vars = temp;
        }
        _addModifiers(tween2, vars);
      };
    }
  };
};
var gsap = _gsap.registerPlugin({
  name: "attr",
  init: function init(target, vars, tween, index, targets) {
    var p, pt, v;
    this.tween = tween;
    for (p in vars) {
      v = target.getAttribute(p) || "";
      pt = this.add(target, "setAttribute", (v || 0) + "", vars[p], index, targets, 0, 0, p);
      pt.op = p;
      pt.b = v;
      this._props.push(p);
    }
  },
  render: function render(ratio, data2) {
    var pt = data2._pt;
    while (pt) {
      _reverting ? pt.set(pt.t, pt.p, pt.b, pt) : pt.r(ratio, pt.d);
      pt = pt._next;
    }
  }
}, {
  name: "endArray",
  headless: 1,
  init: function init2(target, value) {
    var i = value.length;
    while (i--) {
      this.add(target, i, target[i] || 0, value[i], 0, 0, 0, 0, 0, 1);
    }
  }
}, _buildModifierPlugin("roundProps", _roundModifier), _buildModifierPlugin("modifiers"), _buildModifierPlugin("snap", snap)) || _gsap;
Tween.version = Timeline.version = gsap.version = "3.15.1";
_coreReady = 1;
_windowExists() && _wake();
var Power0 = _easeMap.Power0;
var Power1 = _easeMap.Power1;
var Power2 = _easeMap.Power2;
var Power3 = _easeMap.Power3;
var Power4 = _easeMap.Power4;
var Linear = _easeMap.Linear;
var Quad = _easeMap.Quad;
var Cubic = _easeMap.Cubic;
var Quart = _easeMap.Quart;
var Quint = _easeMap.Quint;
var Strong = _easeMap.Strong;
var Elastic = _easeMap.Elastic;
var Back = _easeMap.Back;
var SteppedEase = _easeMap.SteppedEase;
var Bounce = _easeMap.Bounce;
var Sine = _easeMap.Sine;
var Expo = _easeMap.Expo;
var Circ = _easeMap.Circ;

// node_modules/gsap/CSSPlugin.js
/*!
 * CSSPlugin 3.15.1
 * https://gsap.com
 *
 * Copyright 2008-2026, GreenSock. All rights reserved.
 * Subject to the terms at https://gsap.com/standard-license
 * @author: Jack Doyle, jack@greensock.com
*/
var _win2;
var _doc2;
var _docElement;
var _pluginInitted;
var _tempDiv;
var _tempDivStyler;
var _recentSetterPlugin;
var _reverting2;
var _windowExists3 = function _windowExists4() {
  return typeof window !== "undefined";
};
var _transformProps = {};
var _RAD2DEG = 180 / Math.PI;
var _DEG2RAD = Math.PI / 180;
var _atan2 = Math.atan2;
var _bigNum2 = 1e8;
var _capsExp = /([A-Z])/g;
var _horizontalExp = /(left|right|width|margin|padding|x)/i;
var _complexExp = /[\s,\(]\S/;
var _propertyAliases = {
  autoAlpha: "opacity,visibility",
  scale: "scaleX,scaleY",
  alpha: "opacity"
};
var _renderCSSProp = function _renderCSSProp2(ratio, data2) {
  return data2.set(data2.t, data2.p, Math.round((data2.s + data2.c * ratio) * 1e4) / 1e4 + data2.u, data2);
};
var _renderPropWithEnd = function _renderPropWithEnd2(ratio, data2) {
  return data2.set(data2.t, data2.p, ratio === 1 ? data2.e : Math.round((data2.s + data2.c * ratio) * 1e4) / 1e4 + data2.u, data2);
};
var _renderCSSPropWithBeginning = function _renderCSSPropWithBeginning2(ratio, data2) {
  return data2.set(data2.t, data2.p, ratio ? Math.round((data2.s + data2.c * ratio) * 1e4) / 1e4 + data2.u : data2.b, data2);
};
var _renderCSSPropWithBeginningAndEnd = function _renderCSSPropWithBeginningAndEnd2(ratio, data2) {
  return data2.set(data2.t, data2.p, ratio === 1 ? data2.e : ratio ? Math.round((data2.s + data2.c * ratio) * 1e4) / 1e4 + data2.u : data2.b, data2);
};
var _renderRoundedCSSProp = function _renderRoundedCSSProp2(ratio, data2) {
  var value = data2.s + data2.c * ratio;
  data2.set(data2.t, data2.p, ~~(value + (value < 0 ? -0.5 : 0.5)) + data2.u, data2);
};
var _renderNonTweeningValue = function _renderNonTweeningValue2(ratio, data2) {
  return data2.set(data2.t, data2.p, ratio ? data2.e : data2.b, data2);
};
var _renderNonTweeningValueOnlyAtEnd = function _renderNonTweeningValueOnlyAtEnd2(ratio, data2) {
  return data2.set(data2.t, data2.p, ratio !== 1 ? data2.b : data2.e, data2);
};
var _setterCSSStyle = function _setterCSSStyle2(target, property, value) {
  return target.style[property] = value;
};
var _setterCSSProp = function _setterCSSProp2(target, property, value) {
  return target.style.setProperty(property, value);
};
var _setterTransform = function _setterTransform2(target, property, value) {
  return target._gsap[property] = value;
};
var _setterScale = function _setterScale2(target, property, value) {
  return target._gsap.scaleX = target._gsap.scaleY = value;
};
var _setterScaleWithRender = function _setterScaleWithRender2(target, property, value, data2, ratio) {
  var cache = target._gsap;
  cache.scaleX = cache.scaleY = value;
  cache.renderTransform(ratio, cache);
};
var _setterTransformWithRender = function _setterTransformWithRender2(target, property, value, data2, ratio) {
  var cache = target._gsap;
  cache[property] = value;
  cache.renderTransform(ratio, cache);
};
var _transformProp = "transform";
var _transformOriginProp = _transformProp + "Origin";
var _saveStyle = function _saveStyle2(property, isNotCSS) {
  var _this = this;
  var target = this.target, style = target.style, cache = target._gsap;
  if (property in _transformProps && style) {
    this.tfm = this.tfm || {};
    if (property !== "transform") {
      property = _propertyAliases[property] || property;
      ~property.indexOf(",") ? property.split(",").forEach(function(a) {
        return _this.tfm[a] = _get(target, a);
      }) : this.tfm[property] = cache.x ? cache[property] : _get(target, property);
      property === _transformOriginProp && (this.tfm.zOrigin = cache.zOrigin);
    } else {
      return _propertyAliases.transform.split(",").forEach(function(p) {
        return _saveStyle2.call(_this, p, isNotCSS);
      });
    }
    if (this.props.indexOf(_transformProp) >= 0) {
      return;
    }
    if (cache.svg) {
      this.svgo = target.getAttribute("data-svg-origin");
      this.props.push(_transformOriginProp, isNotCSS, "");
    }
    property = _transformProp;
  }
  (style || isNotCSS) && this.props.push(property, isNotCSS, style[property]);
};
var _removeIndependentTransforms = function _removeIndependentTransforms2(style) {
  if (style.translate) {
    style.removeProperty("translate");
    style.removeProperty("scale");
    style.removeProperty("rotate");
  }
};
var _revertStyle = function _revertStyle2() {
  var props = this.props, target = this.target, style = target.style, cache = target._gsap, i, p;
  for (i = 0; i < props.length; i += 3) {
    if (!props[i + 1]) {
      props[i + 2] ? style[props[i]] = props[i + 2] : style.removeProperty(props[i].substr(0, 2) === "--" ? props[i] : props[i].replace(_capsExp, "-$1").toLowerCase());
    } else if (props[i + 1] === 2) {
      target[props[i]](props[i + 2]);
    } else {
      target[props[i]] = props[i + 2];
    }
  }
  if (this.tfm) {
    for (p in this.tfm) {
      cache[p] = this.tfm[p];
    }
    if (cache.svg) {
      cache.renderTransform();
      target.setAttribute("data-svg-origin", this.svgo || "");
    }
    i = _reverting2();
    if ((!i || !i.isStart) && !style[_transformProp]) {
      _removeIndependentTransforms(style);
      if (cache.zOrigin && style[_transformOriginProp]) {
        style[_transformOriginProp] += " " + cache.zOrigin + "px";
        cache.zOrigin = 0;
        cache.renderTransform();
      }
      cache.uncache = 1;
    }
  }
};
var _getStyleSaver = function _getStyleSaver2(target, properties) {
  var saver = {
    target,
    props: [],
    revert: _revertStyle,
    save: _saveStyle
  };
  target._gsap || gsap.core.getCache(target);
  properties && target.style && target.nodeType && properties.split(",").forEach(function(p) {
    return saver.save(p);
  });
  return saver;
};
var _supports3D;
var _createElement = function _createElement2(type, ns) {
  var e = _doc2.createElementNS ? _doc2.createElementNS((ns || "http://www.w3.org/1999/xhtml").replace(/^https/, "http"), type) : _doc2.createElement(type);
  return e && e.style ? e : _doc2.createElement(type);
};
var _getComputedProperty = function _getComputedProperty2(target, property, skipPrefixFallback) {
  var cs = getComputedStyle(target);
  return cs[property] || cs.getPropertyValue(property.replace(_capsExp, "-$1").toLowerCase()) || cs.getPropertyValue(property) || !skipPrefixFallback && _getComputedProperty2(target, _checkPropPrefix(property) || property, 1) || "";
};
var _prefixes = "O,Moz,ms,Ms,Webkit".split(",");
var _checkPropPrefix = function _checkPropPrefix2(property, element, preferPrefix) {
  var e = element || _tempDiv, s2 = e.style, i = 5;
  if (property in s2 && !preferPrefix) {
    return property;
  }
  property = property.charAt(0).toUpperCase() + property.substr(1);
  while (i-- && !(_prefixes[i] + property in s2)) {
  }
  return i < 0 ? null : (i === 3 ? "ms" : i >= 0 ? _prefixes[i] : "") + property;
};
var _initCore = function _initCore2() {
  if (_windowExists3() && window.document) {
    _win2 = window;
    _doc2 = _win2.document;
    _docElement = _doc2.documentElement;
    _tempDiv = _createElement("div") || {
      style: {}
    };
    _tempDivStyler = _createElement("div");
    _transformProp = _checkPropPrefix(_transformProp);
    _transformOriginProp = _transformProp + "Origin";
    _tempDiv.style.cssText = "border-width:0;line-height:0;position:absolute;padding:0";
    _supports3D = !!_checkPropPrefix("perspective");
    _reverting2 = gsap.core.reverting;
    _pluginInitted = 1;
  }
};
var _getReparentedCloneBBox = function _getReparentedCloneBBox2(target) {
  var owner = target.ownerSVGElement, svg = _createElement("svg", owner && owner.getAttribute("xmlns") || "http://www.w3.org/2000/svg"), clone2 = target.cloneNode(true), bbox;
  clone2.style.display = "block";
  svg.appendChild(clone2);
  _docElement.appendChild(svg);
  try {
    bbox = clone2.getBBox();
  } catch (e) {
  }
  svg.removeChild(clone2);
  _docElement.removeChild(svg);
  return bbox;
};
var _getAttributeFallbacks = function _getAttributeFallbacks2(target, attributesArray) {
  var i = attributesArray.length;
  while (i--) {
    if (target.hasAttribute(attributesArray[i])) {
      return target.getAttribute(attributesArray[i]);
    }
  }
};
var _getBBox = function _getBBox2(target) {
  var bounds2, cloned;
  try {
    bounds2 = target.getBBox();
  } catch (error) {
    bounds2 = _getReparentedCloneBBox(target);
    cloned = 1;
  }
  bounds2 && (bounds2.width || bounds2.height) || cloned || (bounds2 = _getReparentedCloneBBox(target));
  return bounds2 && !bounds2.width && !bounds2.x && !bounds2.y ? {
    x: +_getAttributeFallbacks(target, ["x", "cx", "x1"]) || 0,
    y: +_getAttributeFallbacks(target, ["y", "cy", "y1"]) || 0,
    width: 0,
    height: 0
  } : bounds2;
};
var _isSVG = function _isSVG2(e) {
  return !!(e.getCTM && (!e.parentNode || e.ownerSVGElement) && _getBBox(e));
};
var _removeProperty = function _removeProperty2(target, property) {
  if (property) {
    var style = target.style, first2Chars;
    if (property in _transformProps && property !== _transformOriginProp) {
      property = _transformProp;
    }
    if (style.removeProperty) {
      first2Chars = property.substr(0, 2);
      if (first2Chars === "ms" || property.substr(0, 6) === "webkit") {
        property = "-" + property;
      }
      style.removeProperty(first2Chars === "--" ? property : property.replace(_capsExp, "-$1").toLowerCase());
    } else {
      style.removeAttribute(property);
    }
  }
};
var _addNonTweeningPT = function _addNonTweeningPT2(plugin, target, property, beginning, end, onlySetAtEnd) {
  var pt = new PropTween(plugin._pt, target, property, 0, 1, onlySetAtEnd ? _renderNonTweeningValueOnlyAtEnd : _renderNonTweeningValue);
  plugin._pt = pt;
  pt.b = beginning;
  pt.e = end;
  plugin._props.push(property);
  return pt;
};
var _nonConvertibleUnits = {
  deg: 1,
  rad: 1,
  turn: 1
};
var _nonStandardLayouts = {
  grid: 1,
  flex: 1
};
var _convertToUnit = function _convertToUnit2(target, property, value, unit) {
  var curValue = parseFloat(value) || 0, curUnit = (value + "").trim().substr((curValue + "").length) || "px", style = _tempDiv.style, horizontal = _horizontalExp.test(property), isRootSVG = target.tagName.toLowerCase() === "svg", measureProperty = (isRootSVG ? "client" : "offset") + (horizontal ? "Width" : "Height"), amount = 100, toPixels = unit === "px", toPercent = unit === "%", px, parent, cache, isSVG;
  if (unit === curUnit || !curValue || _nonConvertibleUnits[unit] || _nonConvertibleUnits[curUnit]) {
    return curValue;
  }
  curUnit !== "px" && !toPixels && (curValue = _convertToUnit2(target, property, value, "px"));
  isSVG = target.getCTM && _isSVG(target);
  if ((toPercent || curUnit === "%") && (_transformProps[property] || ~property.indexOf("adius"))) {
    px = isSVG ? target.getBBox()[horizontal ? "width" : "height"] : target[measureProperty];
    return _round(toPercent ? curValue / px * amount : curValue / 100 * px);
  }
  style[horizontal ? "width" : "height"] = amount + (toPixels ? curUnit : unit);
  parent = unit !== "rem" && ~property.indexOf("adius") || unit === "em" && target.appendChild && !isRootSVG ? target : target.parentNode;
  if (isSVG) {
    parent = (target.ownerSVGElement || {}).parentNode;
  }
  if (!parent || parent === _doc2 || !parent.appendChild) {
    parent = _doc2.body;
  }
  cache = parent._gsap;
  if (cache && toPercent && cache.width && horizontal && cache.time === _ticker.time && !cache.uncache) {
    return _round(curValue / cache.width * amount);
  } else {
    if (toPercent && (property === "height" || property === "width")) {
      var v = target.style[property];
      target.style[property] = amount + unit;
      px = target[measureProperty];
      v ? target.style[property] = v : _removeProperty(target, property);
    } else {
      (toPercent || curUnit === "%") && !_nonStandardLayouts[_getComputedProperty(parent, "display")] && (style.position = _getComputedProperty(target, "position"));
      parent === target && (style.position = "static");
      parent.appendChild(_tempDiv);
      px = _tempDiv[measureProperty];
      parent.removeChild(_tempDiv);
      style.position = "absolute";
    }
    if (horizontal && toPercent) {
      cache = _getCache(parent);
      cache.time = _ticker.time;
      cache.width = parent[measureProperty];
    }
  }
  return _round(toPixels ? px * curValue / amount : px && curValue ? amount / px * curValue : 0);
};
var _get = function _get2(target, property, unit, uncache) {
  var value;
  _pluginInitted || _initCore();
  if (property in _propertyAliases && property !== "transform") {
    property = _propertyAliases[property];
    if (~property.indexOf(",")) {
      property = property.split(",")[0];
    }
  }
  if (_transformProps[property] && property !== "transform") {
    value = _parseTransform(target, uncache);
    value = property !== "transformOrigin" ? value[property] : value.svg ? value.origin : _firstTwoOnly(_getComputedProperty(target, _transformOriginProp)) + " " + value.zOrigin + "px";
  } else {
    value = target.style[property];
    if (!value || value === "auto" || uncache || ~(value + "").indexOf("calc(")) {
      value = _specialProps[property] && _specialProps[property](target, property, unit) || _getComputedProperty(target, property) || _getProperty(target, property) || (property === "opacity" ? 1 : 0);
    }
  }
  return unit && !~(value + "").trim().indexOf(" ") ? _convertToUnit(target, property, value, unit) + unit : value;
};
var _tweenComplexCSSString = function _tweenComplexCSSString2(target, prop, start, end) {
  if (!start || start === "none") {
    var p = _checkPropPrefix(prop, target, 1), s2 = p && _getComputedProperty(target, p, 1);
    if (s2 && s2 !== start) {
      prop = p;
      start = s2;
    } else if (prop === "borderColor") {
      start = _getComputedProperty(target, "borderTopColor");
    }
  }
  var pt = new PropTween(this._pt, target.style, prop, 0, 1, _renderComplexString), index = 0, matchIndex = 0, a, result, startValues, startNum, color, startValue, endValue, endNum, chunk, endUnit, startUnit, endValues;
  pt.b = start;
  pt.e = end;
  start += "";
  end += "";
  if (end.substring(0, 6) === "var(--") {
    end = _getComputedProperty(target, end.substring(4, end.indexOf(")")));
  }
  if (end === "auto") {
    startValue = target.style[prop];
    target.style[prop] = end;
    end = _getComputedProperty(target, prop) || end;
    startValue ? target.style[prop] = startValue : _removeProperty(target, prop);
  }
  a = [start, end];
  _colorStringFilter(a);
  start = a[0];
  end = a[1];
  startValues = start.match(_numWithUnitExp) || [];
  endValues = end.match(_numWithUnitExp) || [];
  if (endValues.length) {
    while (result = _numWithUnitExp.exec(end)) {
      endValue = result[0];
      chunk = end.substring(index, result.index);
      if (color) {
        color = (color + 1) % 5;
      } else if (chunk.substr(-5) === "rgba(" || chunk.substr(-5) === "hsla(") {
        color = 1;
      }
      if (endValue !== (startValue = startValues[matchIndex++] || "")) {
        startNum = parseFloat(startValue) || 0;
        startUnit = startValue.substr((startNum + "").length);
        endValue.charAt(1) === "=" && (endValue = _parseRelative(startNum, endValue) + startUnit);
        endNum = parseFloat(endValue);
        endUnit = endValue.substr((endNum + "").length);
        index = _numWithUnitExp.lastIndex - endUnit.length;
        if (!endUnit) {
          endUnit = endUnit || _config.units[prop] || startUnit;
          if (index === end.length) {
            end += endUnit;
            pt.e += endUnit;
          }
        }
        if (startUnit !== endUnit) {
          startNum = _convertToUnit(target, prop, startValue, endUnit) || 0;
        }
        pt._pt = {
          _next: pt._pt,
          p: chunk || matchIndex === 1 ? chunk : ",",
          //note: SVG spec allows omission of comma/space when a negative sign is wedged between two numbers, like 2.5-5.3 instead of 2.5,-5.3 but when tweening, the negative value may switch to positive, so we insert the comma just in case.
          s: startNum,
          c: endNum - startNum,
          m: color && color < 4 || prop === "zIndex" ? Math.round : 0
        };
      }
    }
    pt.c = index < end.length ? end.substring(index, end.length) : "";
  } else {
    pt.r = prop === "display" && end === "none" ? _renderNonTweeningValueOnlyAtEnd : _renderNonTweeningValue;
  }
  _relExp.test(end) && (pt.e = 0);
  this._pt = pt;
  return pt;
};
var _keywordToPercent = {
  top: "0%",
  bottom: "100%",
  left: "0%",
  right: "100%",
  center: "50%"
};
var _convertKeywordsToPercentages = function _convertKeywordsToPercentages2(value) {
  var split = value.split(" "), x = split[0], y = split[1] || "50%";
  if (x === "top" || x === "bottom" || y === "left" || y === "right") {
    value = x;
    x = y;
    y = value;
  }
  split[0] = _keywordToPercent[x] || x;
  split[1] = _keywordToPercent[y] || y;
  return split.join(" ");
};
var _renderClearProps = function _renderClearProps2(ratio, data2) {
  if (data2.tween && data2.tween._time === data2.tween._dur) {
    var target = data2.t, style = target.style, props = data2.u, cache = target._gsap, prop, clearTransforms, i;
    if (props === "all" || props === true) {
      style.cssText = "";
      clearTransforms = 1;
    } else {
      props = props.split(",");
      i = props.length;
      while (--i > -1) {
        prop = props[i];
        if (_transformProps[prop]) {
          clearTransforms = 1;
          prop = prop === "transformOrigin" ? _transformOriginProp : _transformProp;
        }
        _removeProperty(target, prop);
      }
    }
    if (clearTransforms) {
      _removeProperty(target, _transformProp);
      if (cache) {
        cache.svg && target.removeAttribute("transform");
        style.scale = style.rotate = style.translate = "none";
        _parseTransform(target, 1);
        cache.uncache = 1;
        _removeIndependentTransforms(style);
      }
    }
  }
};
var _specialProps = {
  clearProps: function clearProps(plugin, target, property, endValue, tween) {
    if (tween.data !== "isFromStart") {
      var pt = plugin._pt = new PropTween(plugin._pt, target, property, 0, 0, _renderClearProps);
      pt.u = endValue;
      pt.pr = -10;
      pt.tween = tween;
      plugin._props.push(property);
      return 1;
    }
  }
  /* className feature (about 0.4kb gzipped).
  , className(plugin, target, property, endValue, tween) {
  	let _renderClassName = (ratio, data) => {
  			data.css.render(ratio, data.css);
  			if (!ratio || ratio === 1) {
  				let inline = data.rmv,
  					target = data.t,
  					p;
  				target.setAttribute("class", ratio ? data.e : data.b);
  				for (p in inline) {
  					_removeProperty(target, p);
  				}
  			}
  		},
  		_getAllStyles = (target) => {
  			let styles = {},
  				computed = getComputedStyle(target),
  				p;
  			for (p in computed) {
  				if (isNaN(p) && p !== "cssText" && p !== "length") {
  					styles[p] = computed[p];
  				}
  			}
  			_setDefaults(styles, _parseTransform(target, 1));
  			return styles;
  		},
  		startClassList = target.getAttribute("class"),
  		style = target.style,
  		cssText = style.cssText,
  		cache = target._gsap,
  		classPT = cache.classPT,
  		inlineToRemoveAtEnd = {},
  		data = {t:target, plugin:plugin, rmv:inlineToRemoveAtEnd, b:startClassList, e:(endValue.charAt(1) !== "=") ? endValue : startClassList.replace(new RegExp("(?:\\s|^)" + endValue.substr(2) + "(?![\\w-])"), "") + ((endValue.charAt(0) === "+") ? " " + endValue.substr(2) : "")},
  		changingVars = {},
  		startVars = _getAllStyles(target),
  		transformRelated = /(transform|perspective)/i,
  		endVars, p;
  	if (classPT) {
  		classPT.r(1, classPT.d);
  		_removeLinkedListItem(classPT.d.plugin, classPT, "_pt");
  	}
  	target.setAttribute("class", data.e);
  	endVars = _getAllStyles(target, true);
  	target.setAttribute("class", startClassList);
  	for (p in endVars) {
  		if (endVars[p] !== startVars[p] && !transformRelated.test(p)) {
  			changingVars[p] = endVars[p];
  			if (!style[p] && style[p] !== "0") {
  				inlineToRemoveAtEnd[p] = 1;
  			}
  		}
  	}
  	cache.classPT = plugin._pt = new PropTween(plugin._pt, target, "className", 0, 0, _renderClassName, data, 0, -11);
  	if (style.cssText !== cssText) { //only apply if things change. Otherwise, in cases like a background-image that's pulled dynamically, it could cause a refresh. See https://gsap.com/forums/topic/20368-possible-gsap-bug-switching-classnames-in-chrome/.
  		style.cssText = cssText; //we recorded cssText before we swapped classes and ran _getAllStyles() because in cases when a className tween is overwritten, we remove all the related tweening properties from that class change (otherwise class-specific stuff can't override properties we've directly set on the target's style object due to specificity).
  	}
  	_parseTransform(target, true); //to clear the caching of transforms
  	data.css = new gsap.plugins.css();
  	data.css.init(target, changingVars, tween);
  	plugin._props.push(...data.css._props);
  	return 1;
  }
  */
};
var _identity2DMatrix = [1, 0, 0, 1, 0, 0];
var _rotationalProperties = {};
var _isNullTransform = function _isNullTransform2(value) {
  return value === "matrix(1, 0, 0, 1, 0, 0)" || value === "none" || !value;
};
var _getComputedTransformMatrixAsArray = function _getComputedTransformMatrixAsArray2(target) {
  var matrixString = _getComputedProperty(target, _transformProp);
  return _isNullTransform(matrixString) ? _identity2DMatrix : matrixString.substr(7).match(_numExp).map(_round);
};
var _getMatrix = function _getMatrix2(target, force2D) {
  var cache = target._gsap || _getCache(target), style = target.style, matrix = _getComputedTransformMatrixAsArray(target), parent, nextSibling, temp, addedToDOM;
  if (cache.svg && target.getAttribute("transform")) {
    temp = target.transform.baseVal.consolidate().matrix;
    matrix = [temp.a, temp.b, temp.c, temp.d, temp.e, temp.f];
    return matrix.join(",") === "1,0,0,1,0,0" ? _identity2DMatrix : matrix;
  } else if (matrix === _identity2DMatrix && !target.offsetParent && target !== _docElement && !cache.svg) {
    temp = style.display;
    style.display = "block";
    parent = target.parentNode;
    if (!parent || !target.offsetParent && !target.getBoundingClientRect().width) {
      addedToDOM = 1;
      nextSibling = target.nextElementSibling;
      _docElement.appendChild(target);
    }
    matrix = _getComputedTransformMatrixAsArray(target);
    temp ? style.display = temp : _removeProperty(target, "display");
    if (addedToDOM) {
      nextSibling ? parent.insertBefore(target, nextSibling) : parent ? parent.appendChild(target) : _docElement.removeChild(target);
    }
  }
  return force2D && matrix.length > 6 ? [matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]] : matrix;
};
var _applySVGOrigin = function _applySVGOrigin2(target, origin, originIsAbsolute, smooth, matrixArray, pluginToAddPropTweensTo) {
  var cache = target._gsap, matrix = matrixArray || _getMatrix(target, true), xOriginOld = cache.xOrigin || 0, yOriginOld = cache.yOrigin || 0, xOffsetOld = cache.xOffset || 0, yOffsetOld = cache.yOffset || 0, a = matrix[0], b = matrix[1], c = matrix[2], d = matrix[3], tx = matrix[4], ty = matrix[5], originSplit = origin.split(" "), xOrigin = parseFloat(originSplit[0]) || 0, yOrigin = parseFloat(originSplit[1]) || 0, bounds2, determinant, x, y;
  if (!originIsAbsolute) {
    bounds2 = _getBBox(target);
    xOrigin = bounds2.x + (~originSplit[0].indexOf("%") ? xOrigin / 100 * bounds2.width : xOrigin);
    yOrigin = bounds2.y + (~(originSplit[1] || originSplit[0]).indexOf("%") ? yOrigin / 100 * bounds2.height : yOrigin);
  } else if (matrix !== _identity2DMatrix && (determinant = a * d - b * c)) {
    x = xOrigin * (d / determinant) + yOrigin * (-c / determinant) + (c * ty - d * tx) / determinant;
    y = xOrigin * (-b / determinant) + yOrigin * (a / determinant) - (a * ty - b * tx) / determinant;
    xOrigin = x;
    yOrigin = y;
  }
  if (smooth || smooth !== false && cache.smooth) {
    tx = xOrigin - xOriginOld;
    ty = yOrigin - yOriginOld;
    cache.xOffset = xOffsetOld + (tx * a + ty * c) - tx;
    cache.yOffset = yOffsetOld + (tx * b + ty * d) - ty;
  } else {
    cache.xOffset = cache.yOffset = 0;
  }
  cache.xOrigin = xOrigin;
  cache.yOrigin = yOrigin;
  cache.smooth = !!smooth;
  cache.origin = origin;
  cache.originIsAbsolute = !!originIsAbsolute;
  target.style[_transformOriginProp] = "0px 0px";
  if (pluginToAddPropTweensTo) {
    _addNonTweeningPT(pluginToAddPropTweensTo, cache, "xOrigin", xOriginOld, xOrigin);
    _addNonTweeningPT(pluginToAddPropTweensTo, cache, "yOrigin", yOriginOld, yOrigin);
    _addNonTweeningPT(pluginToAddPropTweensTo, cache, "xOffset", xOffsetOld, cache.xOffset);
    _addNonTweeningPT(pluginToAddPropTweensTo, cache, "yOffset", yOffsetOld, cache.yOffset);
  }
  target.setAttribute("data-svg-origin", xOrigin + " " + yOrigin);
};
var _parseTransform = function _parseTransform2(target, uncache) {
  var cache = target._gsap || new GSCache(target);
  if ("x" in cache && !uncache && !cache.uncache) {
    return cache;
  }
  var style = target.style, invertedScaleX = cache.scaleX < 0, px = "px", deg = "deg", cs = getComputedStyle(target), origin = _getComputedProperty(target, _transformOriginProp) || "0", x, y, z, scaleX, scaleY, rotation, rotationX, rotationY, skewX, skewY, perspective, xOrigin, yOrigin, matrix, angle, cos, sin, a, b, c, d, a12, a22, t1, t2, t3, a13, a23, a33, a42, a43, a32;
  x = y = z = rotation = rotationX = rotationY = skewX = skewY = perspective = 0;
  scaleX = scaleY = 1;
  cache.svg = !!(target.getCTM && _isSVG(target));
  if (cs.translate) {
    if (cs.translate !== "none" || cs.scale !== "none" || cs.rotate !== "none") {
      style[_transformProp] = (cs.translate !== "none" ? "translate3d(" + (cs.translate + " 0 0").split(" ").slice(0, 3).join(", ") + ") " : "") + (cs.rotate !== "none" ? "rotate(" + cs.rotate + ") " : "") + (cs.scale !== "none" ? "scale(" + cs.scale.split(" ").join(",") + ") " : "") + (cs[_transformProp] !== "none" ? cs[_transformProp] : "");
    }
    style.scale = style.rotate = style.translate = "none";
  }
  matrix = _getMatrix(target, cache.svg);
  if (cache.svg) {
    if (cache.uncache) {
      t2 = target.getBBox();
      origin = cache.xOrigin - t2.x + "px " + (cache.yOrigin - t2.y) + "px";
      t1 = "";
    } else {
      t1 = !uncache && target.getAttribute("data-svg-origin");
    }
    _applySVGOrigin(target, t1 || origin, !!t1 || cache.originIsAbsolute, cache.smooth !== false, matrix);
  }
  xOrigin = cache.xOrigin || 0;
  yOrigin = cache.yOrigin || 0;
  if (matrix !== _identity2DMatrix) {
    a = matrix[0];
    b = matrix[1];
    c = matrix[2];
    d = matrix[3];
    x = a12 = matrix[4];
    y = a22 = matrix[5];
    if (matrix.length === 6) {
      scaleX = Math.sqrt(a * a + b * b);
      scaleY = Math.sqrt(d * d + c * c);
      rotation = a || b ? _atan2(b, a) * _RAD2DEG : 0;
      skewX = c || d ? _atan2(c, d) * _RAD2DEG + rotation : 0;
      skewX && (scaleY *= Math.abs(Math.cos(skewX * _DEG2RAD)));
      if (cache.svg) {
        x -= xOrigin - (xOrigin * a + yOrigin * c);
        y -= yOrigin - (xOrigin * b + yOrigin * d);
      }
    } else {
      a32 = matrix[6];
      a42 = matrix[7];
      a13 = matrix[8];
      a23 = matrix[9];
      a33 = matrix[10];
      a43 = matrix[11];
      x = matrix[12];
      y = matrix[13];
      z = matrix[14];
      angle = _atan2(a32, a33);
      rotationX = angle * _RAD2DEG;
      if (angle) {
        cos = Math.cos(-angle);
        sin = Math.sin(-angle);
        t1 = a12 * cos + a13 * sin;
        t2 = a22 * cos + a23 * sin;
        t3 = a32 * cos + a33 * sin;
        a13 = a12 * -sin + a13 * cos;
        a23 = a22 * -sin + a23 * cos;
        a33 = a32 * -sin + a33 * cos;
        a43 = a42 * -sin + a43 * cos;
        a12 = t1;
        a22 = t2;
        a32 = t3;
      }
      angle = _atan2(-c, a33);
      rotationY = angle * _RAD2DEG;
      if (angle) {
        cos = Math.cos(-angle);
        sin = Math.sin(-angle);
        t1 = a * cos - a13 * sin;
        t2 = b * cos - a23 * sin;
        t3 = c * cos - a33 * sin;
        a43 = d * sin + a43 * cos;
        a = t1;
        b = t2;
        c = t3;
      }
      angle = _atan2(b, a);
      rotation = angle * _RAD2DEG;
      if (angle) {
        cos = Math.cos(angle);
        sin = Math.sin(angle);
        t1 = a * cos + b * sin;
        t2 = a12 * cos + a22 * sin;
        b = b * cos - a * sin;
        a22 = a22 * cos - a12 * sin;
        a = t1;
        a12 = t2;
      }
      if (rotationX && Math.abs(rotationX) + Math.abs(rotation) > 359.9) {
        rotationX = rotation = 0;
        rotationY = 180 - rotationY;
      }
      scaleX = _round(Math.sqrt(a * a + b * b + c * c));
      scaleY = _round(Math.sqrt(a22 * a22 + a32 * a32));
      angle = _atan2(a12, a22);
      skewX = Math.abs(angle) > 2e-4 ? angle * _RAD2DEG : 0;
      perspective = a43 ? 1 / (a43 < 0 ? -a43 : a43) : 0;
    }
    if (cache.svg) {
      t1 = target.getAttribute("transform");
      cache.forceCSS = target.setAttribute("transform", "") || !_isNullTransform(_getComputedProperty(target, _transformProp));
      t1 && target.setAttribute("transform", t1);
    }
  }
  if (Math.abs(skewX) > 90 && Math.abs(skewX) < 270) {
    if (invertedScaleX) {
      scaleX *= -1;
      skewX += rotation <= 0 ? 180 : -180;
      rotation += rotation <= 0 ? 180 : -180;
    } else {
      scaleY *= -1;
      skewX += skewX <= 0 ? 180 : -180;
    }
  }
  uncache = uncache || cache.uncache;
  cache.x = x - ((cache.xPercent = x && (!uncache && cache.xPercent || (Math.round(target.offsetWidth / 2) === Math.round(-x) ? -50 : 0))) ? target.offsetWidth * cache.xPercent / 100 : 0) + px;
  cache.y = y - ((cache.yPercent = y && (!uncache && cache.yPercent || (Math.round(target.offsetHeight / 2) === Math.round(-y) ? -50 : 0))) ? target.offsetHeight * cache.yPercent / 100 : 0) + px;
  cache.z = z + px;
  cache.scaleX = _round(scaleX);
  cache.scaleY = _round(scaleY);
  cache.rotation = _round(rotation) + deg;
  cache.rotationX = _round(rotationX) + deg;
  cache.rotationY = _round(rotationY) + deg;
  cache.skewX = skewX + deg;
  cache.skewY = skewY + deg;
  cache.transformPerspective = perspective + px;
  if (cache.zOrigin = parseFloat(origin.split(" ")[2]) || !uncache && cache.zOrigin || 0) {
    style[_transformOriginProp] = _firstTwoOnly(origin);
  }
  cache.xOffset = cache.yOffset = 0;
  cache.force3D = _config.force3D;
  cache.renderTransform = cache.svg ? _renderSVGTransforms : _supports3D ? _renderCSSTransforms : _renderNon3DTransforms;
  cache.uncache = 0;
  return cache;
};
var _firstTwoOnly = function _firstTwoOnly2(value) {
  return (value = value.split(" "))[0] + " " + value[1];
};
var _addPxTranslate = function _addPxTranslate2(target, start, value) {
  var unit = getUnit(start);
  return _round(parseFloat(start) + parseFloat(_convertToUnit(target, "x", value + "px", unit))) + unit;
};
var _renderNon3DTransforms = function _renderNon3DTransforms2(ratio, cache) {
  cache.z = "0px";
  cache.rotationY = cache.rotationX = "0deg";
  cache.force3D = 0;
  _renderCSSTransforms(ratio, cache);
};
var _zeroDeg = "0deg";
var _zeroPx = "0px";
var _endParenthesis = ") ";
var _renderCSSTransforms = function _renderCSSTransforms2(ratio, cache) {
  var _ref = cache || this, xPercent = _ref.xPercent, yPercent = _ref.yPercent, x = _ref.x, y = _ref.y, z = _ref.z, rotation = _ref.rotation, rotationY = _ref.rotationY, rotationX = _ref.rotationX, skewX = _ref.skewX, skewY = _ref.skewY, scaleX = _ref.scaleX, scaleY = _ref.scaleY, transformPerspective = _ref.transformPerspective, force3D = _ref.force3D, target = _ref.target, zOrigin = _ref.zOrigin, transforms = "", use3D = force3D === "auto" && ratio && ratio !== 1 || force3D === true;
  if (zOrigin && (rotationX !== _zeroDeg || rotationY !== _zeroDeg)) {
    var angle = parseFloat(rotationY) * _DEG2RAD, a13 = Math.sin(angle), a33 = Math.cos(angle), cos;
    angle = parseFloat(rotationX) * _DEG2RAD;
    cos = Math.cos(angle);
    x = _addPxTranslate(target, x, a13 * cos * -zOrigin);
    y = _addPxTranslate(target, y, -Math.sin(angle) * -zOrigin);
    z = _addPxTranslate(target, z, a33 * cos * -zOrigin + zOrigin);
  }
  if (transformPerspective !== _zeroPx) {
    transforms += "perspective(" + transformPerspective + _endParenthesis;
  }
  if (xPercent || yPercent) {
    transforms += "translate(" + xPercent + "%, " + yPercent + "%) ";
  }
  if (use3D || x !== _zeroPx || y !== _zeroPx || z !== _zeroPx) {
    transforms += z !== _zeroPx || use3D ? "translate3d(" + x + ", " + y + ", " + z + ") " : "translate(" + x + ", " + y + _endParenthesis;
  }
  if (rotation !== _zeroDeg) {
    transforms += "rotate(" + rotation + _endParenthesis;
  }
  if (rotationY !== _zeroDeg) {
    transforms += "rotateY(" + rotationY + _endParenthesis;
  }
  if (rotationX !== _zeroDeg) {
    transforms += "rotateX(" + rotationX + _endParenthesis;
  }
  if (skewX !== _zeroDeg || skewY !== _zeroDeg) {
    transforms += "skew(" + skewX + ", " + skewY + _endParenthesis;
  }
  if (scaleX !== 1 || scaleY !== 1) {
    transforms += "scale(" + scaleX + ", " + scaleY + _endParenthesis;
  }
  target.style[_transformProp] = transforms || "translate(0, 0)";
};
var _renderSVGTransforms = function _renderSVGTransforms2(ratio, cache) {
  var _ref2 = cache || this, xPercent = _ref2.xPercent, yPercent = _ref2.yPercent, x = _ref2.x, y = _ref2.y, rotation = _ref2.rotation, skewX = _ref2.skewX, skewY = _ref2.skewY, scaleX = _ref2.scaleX, scaleY = _ref2.scaleY, target = _ref2.target, xOrigin = _ref2.xOrigin, yOrigin = _ref2.yOrigin, xOffset = _ref2.xOffset, yOffset = _ref2.yOffset, forceCSS = _ref2.forceCSS, tx = parseFloat(x), ty = parseFloat(y), a11, a21, a12, a22, temp;
  rotation = parseFloat(rotation);
  skewX = parseFloat(skewX);
  skewY = parseFloat(skewY);
  if (skewY) {
    skewY = parseFloat(skewY);
    skewX += skewY;
    rotation += skewY;
  }
  if (rotation || skewX) {
    rotation *= _DEG2RAD;
    skewX *= _DEG2RAD;
    a11 = Math.cos(rotation) * scaleX;
    a21 = Math.sin(rotation) * scaleX;
    a12 = Math.sin(rotation - skewX) * -scaleY;
    a22 = Math.cos(rotation - skewX) * scaleY;
    if (skewX) {
      skewY *= _DEG2RAD;
      temp = Math.tan(skewX - skewY);
      temp = Math.sqrt(1 + temp * temp);
      a12 *= temp;
      a22 *= temp;
      if (skewY) {
        temp = Math.tan(skewY);
        temp = Math.sqrt(1 + temp * temp);
        a11 *= temp;
        a21 *= temp;
      }
    }
    a11 = _round(a11);
    a21 = _round(a21);
    a12 = _round(a12);
    a22 = _round(a22);
  } else {
    a11 = scaleX;
    a22 = scaleY;
    a21 = a12 = 0;
  }
  if (tx && !~(x + "").indexOf("px") || ty && !~(y + "").indexOf("px")) {
    tx = _convertToUnit(target, "x", x, "px");
    ty = _convertToUnit(target, "y", y, "px");
  }
  if (xOrigin || yOrigin || xOffset || yOffset) {
    tx = _round(tx + xOrigin - (xOrigin * a11 + yOrigin * a12) + xOffset);
    ty = _round(ty + yOrigin - (xOrigin * a21 + yOrigin * a22) + yOffset);
  }
  if (xPercent || yPercent) {
    temp = target.getBBox();
    tx = _round(tx + xPercent / 100 * temp.width);
    ty = _round(ty + yPercent / 100 * temp.height);
  }
  temp = "matrix(" + a11 + "," + a21 + "," + a12 + "," + a22 + "," + tx + "," + ty + ")";
  target.setAttribute("transform", temp);
  forceCSS && (target.style[_transformProp] = temp);
};
var _addRotationalPropTween = function _addRotationalPropTween2(plugin, target, property, startNum, endValue) {
  var cap = 360, isString = _isString(endValue), endNum = parseFloat(endValue) * (isString && ~endValue.indexOf("rad") ? _RAD2DEG : 1), change = endNum - startNum, finalValue = startNum + change + "deg", direction, pt;
  if (isString) {
    direction = endValue.split("_")[1];
    if (direction === "short") {
      change %= cap;
      if (change !== change % (cap / 2)) {
        change += change < 0 ? cap : -cap;
      }
    }
    if (direction === "cw" && change < 0) {
      change = (change + cap * _bigNum2) % cap - ~~(change / cap) * cap;
    } else if (direction === "ccw" && change > 0) {
      change = (change - cap * _bigNum2) % cap - ~~(change / cap) * cap;
    }
  }
  plugin._pt = pt = new PropTween(plugin._pt, target, property, startNum, change, _renderPropWithEnd);
  pt.e = finalValue;
  pt.u = "deg";
  plugin._props.push(property);
  return pt;
};
var _assign = function _assign2(target, source) {
  for (var p in source) {
    target[p] = source[p];
  }
  return target;
};
var _addRawTransformPTs = function _addRawTransformPTs2(plugin, transforms, target) {
  var startCache = _assign({}, target._gsap), exclude = "perspective,force3D,transformOrigin,svgOrigin", style = target.style, endCache, p, startValue, endValue, startNum, endNum, startUnit, endUnit;
  if (startCache.svg) {
    startValue = target.getAttribute("transform");
    target.setAttribute("transform", "");
    style[_transformProp] = transforms;
    endCache = _parseTransform(target, 1);
    _removeProperty(target, _transformProp);
    target.setAttribute("transform", startValue);
  } else {
    startValue = getComputedStyle(target)[_transformProp];
    style[_transformProp] = transforms;
    endCache = _parseTransform(target, 1);
    style[_transformProp] = startValue;
  }
  for (p in _transformProps) {
    startValue = startCache[p];
    endValue = endCache[p];
    if (startValue !== endValue && exclude.indexOf(p) < 0) {
      startUnit = getUnit(startValue);
      endUnit = getUnit(endValue);
      startNum = startUnit !== endUnit ? _convertToUnit(target, p, startValue, endUnit) : parseFloat(startValue);
      endNum = parseFloat(endValue);
      plugin._pt = new PropTween(plugin._pt, endCache, p, startNum, endNum - startNum, _renderCSSProp);
      plugin._pt.u = endUnit || 0;
      plugin._props.push(p);
    }
  }
  _assign(endCache, startCache);
};
_forEachName("padding,margin,Width,Radius", function(name, index) {
  var t = "Top", r = "Right", b = "Bottom", l = "Left", props = (index < 3 ? [t, r, b, l] : [t + l, t + r, b + r, b + l]).map(function(side) {
    return index < 2 ? name + side : "border" + side + name;
  });
  _specialProps[index > 1 ? "border" + name : name] = function(plugin, target, property, endValue, tween) {
    var a, vars;
    if (arguments.length < 4) {
      a = props.map(function(prop) {
        return _get(plugin, prop, property);
      });
      vars = a.join(" ");
      return vars.split(a[0]).length === 5 ? a[0] : vars;
    }
    a = (endValue + "").split(" ");
    vars = {};
    props.forEach(function(prop, i) {
      return vars[prop] = a[i] = a[i] || a[(i - 1) / 2 | 0];
    });
    plugin.init(target, vars, tween);
  };
});
var CSSPlugin = {
  name: "css",
  register: _initCore,
  targetTest: function targetTest(target) {
    return target.style && target.nodeType;
  },
  init: function init3(target, vars, tween, index, targets) {
    var props = this._props, style = target.style, startAt = tween.vars.startAt, startValue, endValue, endNum, startNum, type, specialProp, p, startUnit, endUnit, relative, isTransformRelated, transformPropTween, cache, smooth, hasPriority, inlineProps, finalTransformValue;
    _pluginInitted || _initCore();
    this.styles = this.styles || _getStyleSaver(target);
    inlineProps = this.styles.props;
    this.tween = tween;
    for (p in vars) {
      if (p === "autoRound") {
        continue;
      }
      endValue = vars[p];
      if (_plugins[p] && _checkPlugin(p, vars, tween, index, target, targets)) {
        continue;
      }
      type = typeof endValue;
      specialProp = _specialProps[p];
      if (type === "function") {
        endValue = endValue.call(tween, index, target, targets);
        type = typeof endValue;
      }
      if (type === "string" && ~endValue.indexOf("random(")) {
        endValue = _replaceRandom(endValue);
      }
      if (specialProp) {
        specialProp(this, target, p, endValue, tween) && (hasPriority = 1);
      } else if (p.substr(0, 2) === "--") {
        startValue = (getComputedStyle(target).getPropertyValue(p) + "").trim();
        endValue += "";
        _colorExp.lastIndex = 0;
        if (!_colorExp.test(startValue)) {
          startUnit = getUnit(startValue);
          endUnit = getUnit(endValue);
          endUnit ? startUnit !== endUnit && (startValue = _convertToUnit(target, p, startValue, endUnit) + endUnit) : startUnit && (endValue += startUnit);
        }
        this.add(style, "setProperty", startValue, endValue, index, targets, 0, 0, p);
        props.push(p);
        inlineProps.push(p, 0, style[p]);
      } else if (type !== "undefined") {
        if (startAt && p in startAt) {
          startValue = typeof startAt[p] === "function" ? startAt[p].call(tween, index, target, targets) : startAt[p];
          _isString(startValue) && ~startValue.indexOf("random(") && (startValue = _replaceRandom(startValue));
          getUnit(startValue + "") || startValue === "auto" || (startValue += _config.units[p] || getUnit(_get(target, p)) || "");
          (startValue + "").charAt(1) === "=" && (startValue = _get(target, p));
        } else {
          startValue = _get(target, p);
        }
        startNum = parseFloat(startValue);
        relative = type === "string" && endValue.charAt(1) === "=" && endValue.substr(0, 2);
        relative && (endValue = endValue.substr(2));
        endNum = parseFloat(endValue);
        if (p in _propertyAliases) {
          if (p === "autoAlpha") {
            if (startNum === 1 && _get(target, "visibility") === "hidden" && endNum) {
              startNum = 0;
            }
            inlineProps.push("visibility", 0, style.visibility);
            _addNonTweeningPT(this, style, "visibility", startNum ? "inherit" : "hidden", endNum ? "inherit" : "hidden", !endNum);
          }
          if (p !== "scale" && p !== "transform") {
            p = _propertyAliases[p];
            ~p.indexOf(",") && (p = p.split(",")[0]);
          }
        }
        isTransformRelated = p in _transformProps;
        if (isTransformRelated) {
          this.styles.save(p);
          finalTransformValue = endValue;
          if (type === "string" && endValue.substring(0, 6) === "var(--") {
            endValue = _getComputedProperty(target, endValue.substring(4, endValue.indexOf(")")));
            if (endValue.substring(0, 5) === "calc(") {
              var origPerspective = target.style.perspective;
              target.style.perspective = endValue;
              endValue = _getComputedProperty(target, "perspective");
              origPerspective ? target.style.perspective = origPerspective : _removeProperty(target, "perspective");
            }
            endNum = parseFloat(endValue);
          }
          if (!transformPropTween) {
            cache = target._gsap;
            cache.renderTransform && !vars.parseTransform || _parseTransform(target, vars.parseTransform);
            smooth = vars.smoothOrigin !== false && cache.smooth;
            transformPropTween = this._pt = new PropTween(this._pt, style, _transformProp, 0, 1, cache.renderTransform, cache, 0, -1);
            transformPropTween.dep = 1;
          }
          if (p === "scale") {
            this._pt = new PropTween(this._pt, cache, "scaleY", cache.scaleY, (relative ? _parseRelative(cache.scaleY, relative + endNum) : endNum) - cache.scaleY || 0, _renderCSSProp);
            this._pt.u = 0;
            props.push("scaleY", p);
            p += "X";
          } else if (p === "transformOrigin") {
            inlineProps.push(_transformOriginProp, 0, style[_transformOriginProp]);
            endValue = _convertKeywordsToPercentages(endValue);
            if (cache.svg) {
              _applySVGOrigin(target, endValue, 0, smooth, 0, this);
            } else {
              endUnit = parseFloat(endValue.split(" ")[2]) || 0;
              endUnit !== cache.zOrigin && _addNonTweeningPT(this, cache, "zOrigin", cache.zOrigin, endUnit);
              _addNonTweeningPT(this, style, p, _firstTwoOnly(startValue), _firstTwoOnly(endValue));
            }
            continue;
          } else if (p === "svgOrigin") {
            _applySVGOrigin(target, endValue, 1, smooth, 0, this);
            continue;
          } else if (p in _rotationalProperties) {
            _addRotationalPropTween(this, cache, p, startNum, relative ? _parseRelative(startNum, relative + endValue) : endValue);
            continue;
          } else if (p === "smoothOrigin") {
            _addNonTweeningPT(this, cache, "smooth", cache.smooth, endValue);
            continue;
          } else if (p === "force3D") {
            cache[p] = endValue;
            continue;
          } else if (p === "transform") {
            _addRawTransformPTs(this, endValue, target);
            continue;
          }
        } else if (!(p in style)) {
          p = _checkPropPrefix(p) || p;
        }
        if (isTransformRelated || (endNum || endNum === 0) && (startNum || startNum === 0) && !_complexExp.test(endValue) && p in style) {
          startUnit = (startValue + "").substr((startNum + "").length);
          endNum || (endNum = 0);
          endUnit = getUnit(endValue) || (p in _config.units ? _config.units[p] : startUnit);
          startUnit !== endUnit && (startNum = _convertToUnit(target, p, startValue, endUnit));
          this._pt = new PropTween(this._pt, isTransformRelated ? cache : style, p, startNum, (relative ? _parseRelative(startNum, relative + endNum) : endNum) - startNum, !isTransformRelated && (endUnit === "px" || p === "zIndex") && vars.autoRound !== false ? _renderRoundedCSSProp : _renderCSSProp);
          this._pt.u = endUnit || 0;
          if (isTransformRelated && finalTransformValue !== endValue) {
            this._pt.b = startValue;
            this._pt.e = finalTransformValue;
            this._pt.r = _renderCSSPropWithBeginningAndEnd;
          } else if (startUnit !== endUnit && endUnit !== "%") {
            this._pt.b = startValue;
            this._pt.r = _renderCSSPropWithBeginning;
          }
        } else if (!(p in style)) {
          if (p in target) {
            this.add(target, p, startValue || target[p], relative ? relative + endValue : endValue, index, targets);
          } else if (p !== "parseTransform") {
            _missingPlugin(p, endValue);
            continue;
          }
        } else {
          _tweenComplexCSSString.call(this, target, p, startValue, relative ? relative + endValue : endValue);
        }
        isTransformRelated || (p in style ? inlineProps.push(p, 0, style[p]) : typeof target[p] === "function" ? inlineProps.push(p, 2, target[p]()) : inlineProps.push(p, 1, startValue || target[p]));
        props.push(p);
      }
    }
    hasPriority && _sortPropTweensByPriority(this);
  },
  render: function render2(ratio, data2) {
    if (data2.tween._time || !_reverting2()) {
      var pt = data2._pt;
      while (pt) {
        pt.r(ratio, pt.d);
        pt = pt._next;
      }
    } else {
      data2.styles.revert();
    }
  },
  get: _get,
  aliases: _propertyAliases,
  getSetter: function getSetter(target, property, plugin) {
    var p = _propertyAliases[property];
    p && p.indexOf(",") < 0 && (property = p);
    return property in _transformProps && property !== _transformOriginProp && (target._gsap.x || _get(target, "x")) ? plugin && _recentSetterPlugin === plugin ? property === "scale" ? _setterScale : _setterTransform : (_recentSetterPlugin = plugin || {}) && (property === "scale" ? _setterScaleWithRender : _setterTransformWithRender) : target.style && !_isUndefined(target.style[property]) ? _setterCSSStyle : ~property.indexOf("-") ? _setterCSSProp : _getSetter(target, property);
  },
  core: {
    _removeProperty,
    _getMatrix
  }
};
gsap.utils.checkPrefix = _checkPropPrefix;
gsap.core.getStyleSaver = _getStyleSaver;
(function(positionAndScale, rotation, others, aliases) {
  var all2 = _forEachName(positionAndScale + "," + rotation + "," + others, function(name) {
    _transformProps[name] = 1;
  });
  _forEachName(rotation, function(name) {
    _config.units[name] = "deg";
    _rotationalProperties[name] = 1;
  });
  _propertyAliases[all2[13]] = positionAndScale + "," + rotation;
  _forEachName(aliases, function(name) {
    var split = name.split(":");
    _propertyAliases[split[1]] = all2[split[0]];
  });
})("x,y,z,scale,scaleX,scaleY,xPercent,yPercent", "rotation,rotationX,rotationY,skewX,skewY", "transform,transformOrigin,svgOrigin,force3D,smoothOrigin,transformPerspective", "0:translateX,1:translateY,2:translateZ,8:rotate,8:rotationZ,8:rotateZ,9:rotateX,10:rotateY");
_forEachName("x,y,z,top,right,bottom,left,width,height,fontSize,padding,margin,perspective", function(name) {
  _config.units[name] = "px";
});
gsap.registerPlugin(CSSPlugin);

// node_modules/gsap/index.js
var gsapWithCSS = gsap.registerPlugin(CSSPlugin) || gsap;
var TweenMaxWithCSS = gsapWithCSS.core.Tween;

// manual.js
var chapters = [
  ["Quick start", "\u0BB5\u0BBF\u0BB0\u0BC8\u0BB5\u0BC1\u0BA4\u0BCD \u0BA4\u0BCA\u0B9F\u0B95\u0BCD\u0B95\u0BAE\u0BCD", [
    ["Play the 61-key manual by mouse or touch; your first note starts audio. Use Z\u2013M for the lower computer-keyboard row, Q\u2013U for the upper row, and the keys between those letters for accidentals. Octave \u2212/+ shifts the notes you play. Escape or All Notes Off stops stuck notes.", "61 \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BCD \u0B95\u0BCA\u0BA3\u0BCD\u0B9F \u0B87\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BC8\u0B9A\u0BCD \u0B9A\u0BC1\u0B9F\u0BCD\u0B9F\u0BBF \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0BA4\u0BCA\u0B9F\u0BC1\u0BA4\u0BB2\u0BCD \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0BAE\u0BC1\u0BA4\u0BB2\u0BCD \u0B9A\u0BC1\u0BB0\u0BA4\u0BCD\u0BA4\u0BC1\u0B9F\u0BA9\u0BCD \u0B92\u0BB2\u0BBF \u0BA4\u0BCA\u0B9F\u0B99\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. \u0B95\u0BA3\u0BBF\u0BA9\u0BBF\u0BAF\u0BBF\u0BB2\u0BCD \u0B95\u0BC0\u0BB4\u0BCD \u0BB5\u0BB0\u0BBF\u0B9A\u0BC8\u0B95\u0BCD\u0B95\u0BC1 Z\u2013M, \u0BAE\u0BC7\u0BB2\u0BCD \u0BB5\u0BB0\u0BBF\u0B9A\u0BC8\u0B95\u0BCD\u0B95\u0BC1 Q\u2013U \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BC8\u0BAA\u0BCD \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD; \u0B87\u0B9F\u0BC8\u0BAF\u0BBF\u0BB2\u0BC1\u0BB3\u0BCD\u0BB3 \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BCD \u0B85\u0BB0\u0BC8\u0B9A\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BC1\u0B95\u0BCD\u0B95\u0BBE\u0BA9\u0BB5\u0BC8. Octave \u2212/+ \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0B9A\u0BC1\u0BB0\u0BC1\u0BA4\u0BBF\u0BAF\u0BC8 \u0B8E\u0B9F\u0BCD\u0B9F\u0BC1\u0B9A\u0BCD \u0B9A\u0BC1\u0BB0\u0BAE\u0BCD \u0B85\u0BB3\u0BB5\u0BBF\u0BB2\u0BCD \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BB2\u0BBE\u0BAE\u0BCD. \u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BBF\u0BAF \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BC8 \u0BA8\u0BBF\u0BB1\u0BC1\u0BA4\u0BCD\u0BA4 Escape \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 All Notes Off \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD."],
    ["Drag knobs vertically. Hold Shift while dragging for fine adjustments, double-click to reset, or focus a knob and use the arrow keys. MORE opens the full module settings in the center display.", "\u0B95\u0BC1\u0BAE\u0BBF\u0BB4\u0BCD\u0B95\u0BB3\u0BC8 \u0BAE\u0BC7\u0BB2\u0BC7 \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0B95\u0BC0\u0BB4\u0BC7 \u0B87\u0BB4\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0BA8\u0BC1\u0BA3\u0BC1\u0B95\u0BCD\u0B95\u0BAE\u0BBE\u0B95 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1 Shift \u0BB5\u0BBF\u0B9A\u0BC8\u0BAF\u0BC8\u0BAA\u0BCD \u0BAA\u0BBF\u0B9F\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0BAE\u0BC0\u0B9F\u0BCD\u0B9F\u0BAE\u0BC8\u0B95\u0BCD\u0B95 \u0B87\u0BB0\u0BC1\u0BAE\u0BC1\u0BB1\u0BC8 \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B95\u0BC1\u0BAE\u0BBF\u0BB4\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1 \u0B85\u0BAE\u0BCD\u0BAA\u0BC1 \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BB2\u0BBE\u0BAE\u0BCD. MORE \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BCD \u0BAE\u0BC8\u0BAF\u0BA4\u0BCD \u0BA4\u0BBF\u0BB0\u0BC8\u0BAF\u0BBF\u0BB2\u0BCD \u0BB5\u0BBF\u0BB0\u0BBF\u0BB5\u0BBE\u0BA9 \u0B85\u0BAE\u0BC8\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BC8\u0BA4\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD."],
    ["FULL SCREEN in the keyboard header opens a stage view: large keys together with the performance controls, preset switching, master volume and All Off. Use the arrows or drag the mini keyboard to move across the 61 keys, and \u2212/+ to change how many keys are shown. EXIT or Escape returns to the full instrument. The preset list also holds 25 EDM presets grouped as Rave Leads, Rich Pads and EDM Plucks; the MOD wheel and the XY pad are mapped in every one of them.", "\u0B87\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BBF\u0BA9\u0BCD \u0BAE\u0BC7\u0BB2\u0BC1\u0BB3\u0BCD\u0BB3 FULL SCREEN \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BCD \u0BAE\u0BC1\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF\u0BB0\u0BC8 \u0BAE\u0BC7\u0B9F\u0BC8\u0B95\u0BCD \u0B95\u0BBE\u0B9F\u0BCD\u0B9A\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD: \u0BAA\u0BC6\u0BB0\u0BBF\u0BAF \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BCD, \u0B9A\u0BC6\u0BAF\u0BB2\u0BCD\u0BA4\u0BBF\u0BB1\u0BA9\u0BCD \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0BBE\u0B9F\u0BC1\u0B95\u0BB3\u0BCD, \u0B92\u0BB2\u0BBF\u0BAF\u0BAE\u0BC8\u0BAA\u0BCD\u0BAA\u0BC1\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BB5\u0BC1, \u0BAE\u0BC1\u0BA4\u0BA9\u0BCD\u0BAE\u0BC8 \u0B92\u0BB2\u0BBF\u0BAF\u0BB3\u0BB5\u0BC1, All Off \u0B86\u0B95\u0BBF\u0BAF\u0BB5\u0BC8 \u0B85\u0BA4\u0BBF\u0BB2\u0BCD \u0B87\u0BB0\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. 61 \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BBF\u0B9F\u0BC8\u0BAF\u0BC7 \u0BA8\u0B95\u0BB0 \u0B85\u0BAE\u0BCD\u0BAA\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BB1\u0BBF\u0B95\u0BB3\u0BC8 \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0B9A\u0BBF\u0BB1\u0BBF\u0BAF \u0B87\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BC8 \u0B87\u0BB4\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0B95\u0BBE\u0B9F\u0BCD\u0B9F\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BAE\u0BCD \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BBF\u0BA9\u0BCD \u0B8E\u0BA3\u0BCD\u0BA3\u0BBF\u0B95\u0BCD\u0B95\u0BC8\u0BAF\u0BC8 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1 \u2212/+ \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAE\u0BC1\u0BB4\u0BC1\u0B95\u0BCD \u0B95\u0BB0\u0BC1\u0BB5\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BA4\u0BCD \u0BA4\u0BBF\u0BB0\u0BC1\u0BAE\u0BCD\u0BAA EXIT \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 Escape \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. Rave Leads, Rich Pads, EDM Plucks \u0B8E\u0BA9\u0B95\u0BCD \u0B95\u0BC1\u0BB4\u0BC1\u0BB5\u0BBE\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BCD\u0B9F 25 EDM \u0B92\u0BB2\u0BBF\u0BAF\u0BAE\u0BC8\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BC1\u0BAE\u0BCD \u0BAA\u0B9F\u0BCD\u0B9F\u0BBF\u0BAF\u0BB2\u0BBF\u0BB2\u0BCD \u0B89\u0BB3\u0BCD\u0BB3\u0BA9; \u0B85\u0BB5\u0BC8 \u0B92\u0BB5\u0BCD\u0BB5\u0BCA\u0BA9\u0BCD\u0BB1\u0BBF\u0BB2\u0BC1\u0BAE\u0BCD MOD \u0B9A\u0B95\u0BCD\u0B95\u0BB0\u0BAE\u0BC1\u0BAE\u0BCD XY \u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0B87\u0BA3\u0BC8\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BCD\u0B9F\u0BC1\u0BB3\u0BCD\u0BB3\u0BA9."]
  ]],
  ["Parts & sound design", "\u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BB3\u0BC1\u0BAE\u0BCD \u0B92\u0BB2\u0BBF \u0BB5\u0B9F\u0BBF\u0BB5\u0BAE\u0BC8\u0BAA\u0BCD\u0BAA\u0BC1\u0BAE\u0BCD", [
    ["SYNTH 1\u20133 changes the part you edit; Shift-click selects multiple parts. KB 1\u20133 enables each part for playing. Shift-click a KB button to edit its key range, MIDI channel, Poly/Mono/Unison mode, glide and voice stealing. Overlapping ranges layer sounds; disjoint ranges split the keyboard. The three parts share 16 voices. In the performance deck, turn Glide On and adjust Time to slide between notes. Settings opens the glide curve, legato-only, gated and semitone-step options.", "SYNTH 1\u20133 \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BA4\u0BBF\u0BB0\u0BC1\u0BA4\u0BCD\u0BA4 \u0BB5\u0BC7\u0BA3\u0BCD\u0B9F\u0BBF\u0BAF \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD; Shift \u0B89\u0B9F\u0BA9\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BBF\u0BA9\u0BBE\u0BB2\u0BCD \u0BAA\u0BB2 \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BB3\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD. KB 1\u20133 \u0B92\u0BB5\u0BCD\u0BB5\u0BCA\u0BB0\u0BC1 \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0BAF\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95 \u0B87\u0BAF\u0BB2\u0BC1\u0BAE\u0BBE\u0BB1\u0BC1 \u0B9A\u0BC6\u0BAF\u0BCD\u0B95\u0BBF\u0BB1\u0BA4\u0BC1. KB \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BC8 Shift \u0B89\u0B9F\u0BA9\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BBF \u0BB5\u0BBF\u0B9A\u0BC8 \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BC1, MIDI \u0B9A\u0BC7\u0BA9\u0BB2\u0BCD, Poly/Mono/Unison \u0BAE\u0BC1\u0BB1\u0BC8, \u0B9A\u0BC1\u0BB0\u0BC1\u0BA4\u0BBF \u0BB5\u0BB4\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BCD \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD \u0B95\u0BC1\u0BB0\u0BB2\u0BCD \u0BAE\u0BB1\u0BC1\u0B92\u0BA4\u0BC1\u0B95\u0BCD\u0B95\u0BC0\u0B9F\u0BCD\u0B9F\u0BC8 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BB2\u0BBE\u0BAE\u0BCD. \u0B92\u0BA9\u0BCD\u0BB1\u0BBF\u0BA9\u0BCD \u0BAE\u0BC7\u0BB2\u0BCD \u0B92\u0BA9\u0BCD\u0BB1\u0BC1 \u0BB5\u0BB0\u0BC1\u0BAE\u0BCD \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BCD \u0B92\u0BB2\u0BBF\u0B95\u0BB3\u0BC8 \u0B85\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9; \u0BA4\u0BA9\u0BBF\u0BA4\u0BCD\u0BA4\u0BA9\u0BBF \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BCD \u0BB5\u0BBF\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BC8\u0BAA\u0BCD \u0BAA\u0BBF\u0BB0\u0BBF\u0B95\u0BCD\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9. \u0BAE\u0BC2\u0BA9\u0BCD\u0BB1\u0BC1 \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BB3\u0BC1\u0BAE\u0BCD 16 \u0B95\u0BC1\u0BB0\u0BB2\u0BCD\u0B95\u0BB3\u0BC8\u0BAA\u0BCD \u0BAA\u0B95\u0BBF\u0BB0\u0BCD\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9. \u0BB5\u0BBE\u0B9A\u0BBF\u0BAA\u0BCD\u0BAA\u0BC1\u0BAA\u0BCD \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0BAF\u0BBF\u0BB2\u0BCD Glide On \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF Time \u0B85\u0BB3\u0BB5\u0BC8 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BBF\u0BA9\u0BBE\u0BB2\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BC1\u0B95\u0BCD\u0B95\u0BC1 \u0B87\u0B9F\u0BC8\u0BAF\u0BBF\u0BB2\u0BCD \u0BB5\u0BB4\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BCD \u0B95\u0BBF\u0B9F\u0BC8\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. Settings \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BB5\u0BB4\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BCD \u0BB5\u0BB3\u0BC8\u0BB5\u0BC1, \u0BB2\u0BC6\u0B95\u0BBE\u0B9F\u0BCD\u0B9F\u0BCB, \u0B95\u0BC7\u0B9F\u0BCD \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD \u0B85\u0BB0\u0BC8\u0B9A\u0BCD\u0B9A\u0BC1\u0BB0\u0BAA\u0BCD \u0BAA\u0B9F\u0BBF\u0B95\u0BB3\u0BC8 \u0B85\u0BAE\u0BC8\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD."],
    ["Start with OSC 1. Add OSC 2 with a little beat detuning, or blend in pulse with MIX. The mixer\u2019s S and L buttons send each source to the state-variable and ladder filters. Lower cutoff for a darker tone; use resonance to emphasize its edge. Amp EG controls how a note starts and fades. VCA controls part level; Spread distributes voices across stereo.", "OSC 1 \u0B87\u0BB2\u0BBF\u0BB0\u0BC1\u0BA8\u0BCD\u0BA4\u0BC1 \u0BA4\u0BCA\u0B9F\u0B99\u0BCD\u0B95\u0BC1\u0B99\u0BCD\u0B95\u0BB3\u0BCD. \u0B9A\u0BBF\u0BB1\u0BBF\u0BAF \u0B85\u0BA4\u0BBF\u0BB0\u0BCD\u0BB5\u0BC6\u0BA3\u0BCD \u0BB5\u0BC7\u0BB1\u0BC1\u0BAA\u0BBE\u0B9F\u0BCD\u0B9F\u0BC1\u0B9F\u0BA9\u0BCD OSC 2 \u0B90\u0B9A\u0BCD \u0B9A\u0BC7\u0BB0\u0BCD\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 MIX \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BAA\u0BB2\u0BCD\u0BB8\u0BCD \u0B85\u0BB2\u0BC8\u0BAF\u0BC8\u0B95\u0BCD \u0B95\u0BB2\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD. \u0BAE\u0BBF\u0B95\u0BCD\u0B9A\u0BB0\u0BBF\u0BA9\u0BCD S \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD L \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BCD\u0B95\u0BB3\u0BCD \u0B92\u0BB5\u0BCD\u0BB5\u0BCA\u0BB0\u0BC1 \u0BAE\u0BC2\u0BB2\u0BA4\u0BCD\u0BA4\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD SVF \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD Ladder \u0BB5\u0B9F\u0BBF\u0B95\u0B9F\u0BCD\u0B9F\u0BBF\u0B95\u0BB3\u0BC1\u0B95\u0BCD\u0B95\u0BC1 \u0B85\u0BA9\u0BC1\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9. \u0BAE\u0BC6\u0BA9\u0BCD\u0BAE\u0BC8\u0BAF\u0BBE\u0BA9 \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0B95\u0BCD \u0B95\u0B9F\u0BCD-\u0B86\u0B83\u0BAA\u0BCD \u0B85\u0BA4\u0BBF\u0BB0\u0BCD\u0BB5\u0BC6\u0BA3\u0BCD\u0BA3\u0BC8\u0B95\u0BCD \u0B95\u0BC1\u0BB1\u0BC8\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0B85\u0BA4\u0BA9\u0BCD \u0B85\u0BB0\u0BC1\u0B95\u0BBF\u0BB2\u0BC1\u0BB3\u0BCD\u0BB3 \u0B85\u0BA4\u0BBF\u0BB0\u0BCD\u0BB5\u0BC6\u0BA3\u0BCD\u0BA3\u0BC8 \u0BB5\u0BB2\u0BBF\u0BAF\u0BC1\u0BB1\u0BC1\u0BA4\u0BCD\u0BA4 Resonance \u0B90\u0BAA\u0BCD \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. Amp EG \u0B9A\u0BC1\u0BB0\u0BA4\u0BCD\u0BA4\u0BBF\u0BA9\u0BCD \u0BA4\u0BCA\u0B9F\u0B95\u0BCD\u0B95\u0BA4\u0BCD\u0BA4\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0BAE\u0BB1\u0BC8\u0BB5\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1\u0B95\u0BBF\u0BB1\u0BA4\u0BC1. VCA \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0BAF\u0BBF\u0BA9\u0BCD \u0B92\u0BB2\u0BBF\u0BAF\u0BB3\u0BB5\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD Spread \u0B87\u0B9F\u0BA4\u0BC1\u2013\u0BB5\u0BB2\u0BA4\u0BC1 \u0BAA\u0BB0\u0BB5\u0BB2\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9."]
  ]],
  ["Modulation & effects", "\u0BAA\u0BA3\u0BCD\u0BAA\u0BC7\u0BB1\u0BCD\u0BB1\u0BAE\u0BC1\u0BAE\u0BCD \u0B92\u0BB2\u0BBF \u0BB5\u0BBF\u0BB3\u0BC8\u0BB5\u0BC1\u0B95\u0BB3\u0BC1\u0BAE\u0BCD", [
    ["Click DEST on an LFO or envelope, or select an Expression Assign source. Then click a highlighted sound knob. In Mod Matrix, adjust the signed amount and choose a controller or transform. Example: LFO 1 \u2192 ladder cutoff, Controller = Constant, Amount = 0.15. Escape cancels assignment and stops active notes.", "LFO \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0B8E\u0BA9\u0BCD\u0BB5\u0BB2\u0BAA\u0BCD\u0BAA\u0BBF\u0BB2\u0BCD DEST \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD, \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 Expression Assign \u0BAE\u0BC2\u0BB2\u0BA4\u0BCD\u0BA4\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAA\u0BBF\u0BA9\u0BCD\u0BA9\u0BB0\u0BCD \u0B92\u0BB3\u0BBF\u0BB0\u0BC1\u0BAE\u0BCD \u0B92\u0BB2\u0BBF\u0B95\u0BCD \u0B95\u0BC1\u0BAE\u0BBF\u0BB4\u0BC8\u0B9A\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. Mod Matrix \u0B87\u0BB2\u0BCD \u0BA8\u0BC7\u0BB0\u0BCD\u0BAE\u0BB1\u0BC8 \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0B8E\u0BA4\u0BBF\u0BB0\u0BCD\u0BAE\u0BB1\u0BC8 \u0B85\u0BB3\u0BB5\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD, \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1 \u0BAE\u0BC1\u0BB1\u0BC8\u0BAF\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB2\u0BBE\u0BAE\u0BCD. \u0B89\u0BA4\u0BBE\u0BB0\u0BA3\u0BAE\u0BCD: LFO 1 \u2192 Ladder cutoff, Controller = Constant, Amount = 0.15. Escape \u0B92\u0BA4\u0BC1\u0B95\u0BCD\u0B95\u0BC0\u0B9F\u0BCD\u0B9F\u0BC8 \u0BB0\u0BA4\u0BCD\u0BA4\u0BC1 \u0B9A\u0BC6\u0BAF\u0BCD\u0BA4\u0BC1 \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0BA8\u0BBF\u0BB1\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1\u0BAE\u0BCD."],
    ["Use VCA / Effects / Output \u2192 MORE to pick a per-part insert. CTRL 1 and CTRL 2 shape the selected effect. Send 1/2 feed the master processors; choose Off to bypass a processor. Keep output low when experimenting with resonance, feedback or AUX.", "VCA / Effects / Output \u2192 MORE \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0B85\u0BA8\u0BCD\u0BA4\u0BAA\u0BCD \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BCD\u0B95\u0BBE\u0BA9 \u0BB5\u0BBF\u0BB3\u0BC8\u0BB5\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. CTRL 1, CTRL 2 \u0B95\u0BC1\u0BAE\u0BBF\u0BB4\u0BCD\u0B95\u0BB3\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4 \u0BB5\u0BBF\u0BB3\u0BC8\u0BB5\u0BC8 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD. Send 1/2 \u0BAE\u0BC1\u0BA4\u0BA9\u0BCD\u0BAE\u0BC8 \u0BB5\u0BBF\u0BB3\u0BC8\u0BB5\u0BBF\u0B95\u0BB3\u0BC1\u0B95\u0BCD\u0B95\u0BC1 \u0B92\u0BB2\u0BBF\u0BAF\u0BC8 \u0B85\u0BA9\u0BC1\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9. \u0B92\u0BB0\u0BC1 \u0BB5\u0BBF\u0BB3\u0BC8\u0BB5\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BB5\u0BBF\u0BB0\u0BCD\u0B95\u0BCD\u0B95 Off \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. Resonance, \u0BAA\u0BBF\u0BA9\u0BCD\u0BA9\u0BC2\u0B9F\u0BCD\u0B9F\u0BAE\u0BCD \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 AUX \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1\u0BAE\u0BCD\u0BAA\u0BCB\u0BA4\u0BC1 \u0BB5\u0BC6\u0BB3\u0BBF\u0BAF\u0BC0\u0B9F\u0BCD\u0B9F\u0BC1 \u0B92\u0BB2\u0BBF\u0BAF\u0BB3\u0BB5\u0BC8\u0B95\u0BCD \u0B95\u0BC1\u0BB1\u0BC8\u0BA4\u0BCD\u0BA4\u0BC1 \u0BB5\u0BC8\u0BA4\u0BCD\u0BA4\u0BBF\u0BB0\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD."]
  ]],
  ["Clock, arp & sequencer", "\u0BA4\u0BBE\u0BB3\u0BAE\u0BCD, \u0B86\u0BB0\u0BCD\u0BAA\u0BCD\u0BAA\u0BC6\u0B9C\u0BBF\u0BAF\u0BCB, \u0B9A\u0BC0\u0B95\u0BCD\u0BB5\u0BC6\u0BA9\u0BCD\u0B9A\u0BB0\u0BCD", [
    ["Type a tempo into the metronome BPM field (10\u2013280) or use Master Clock/Tap. These adjust the same tempo for the metronome, arp, and sequencer. Select a time signature, then turn Click On. The first beat is pitched higher. In eighth-note meters the click marks each eighth note; the meter does not change the sequencer\u2019s step length.", "\u0BAE\u0BC6\u0B9F\u0BCD\u0BB0\u0BCB\u0BA9\u0BCB\u0BAE\u0BBF\u0BA9\u0BCD BPM \u0BAA\u0BC1\u0BB2\u0BA4\u0BCD\u0BA4\u0BBF\u0BB2\u0BCD 10\u2013280 \u0BB5\u0BB0\u0BC8 \u0B89\u0BB3\u0BCD\u0BB3\u0BBF\u0B9F\u0BB5\u0BC1\u0BAE\u0BCD; \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 Master Clock/Tap \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAE\u0BC6\u0B9F\u0BCD\u0BB0\u0BCB\u0BA9\u0BCB\u0BAE\u0BCD, \u0B86\u0BB0\u0BCD\u0BAA\u0BCD\u0BAA\u0BC6\u0B9C\u0BBF\u0BAF\u0BCB \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD \u0B9A\u0BC0\u0B95\u0BCD\u0BB5\u0BC6\u0BA9\u0BCD\u0B9A\u0BB0\u0BCD \u0B92\u0BB0\u0BC7 \u0BB5\u0BC7\u0B95\u0BA4\u0BCD\u0BA4\u0BC8\u0BAA\u0BCD \u0BAA\u0B95\u0BBF\u0BB0\u0BCD\u0B95\u0BBF\u0BA9\u0BCD\u0BB1\u0BA9. \u0BA4\u0BBE\u0BB3 \u0B85\u0BB3\u0BB5\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC6\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BC1 Click On \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAE\u0BC1\u0BA4\u0BB2\u0BCD \u0BA4\u0BC1\u0B9F\u0BBF\u0BAA\u0BCD\u0BAA\u0BC1 \u0B89\u0BAF\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4 \u0B9A\u0BC1\u0BB0\u0BA4\u0BCD\u0BA4\u0BBF\u0BB2\u0BCD \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. \u0B8E\u0B9F\u0BCD\u0B9F\u0BBE\u0BAE\u0BCD \u0B9A\u0BC1\u0BB0\u0B95\u0BCD \u0B95\u0BA3\u0B95\u0BCD\u0B95\u0BC1\u0BB3\u0BCD\u0BB3 \u0BA4\u0BBE\u0BB3\u0B99\u0BCD\u0B95\u0BB3\u0BBF\u0BB2\u0BCD \u0B92\u0BB5\u0BCD\u0BB5\u0BCA\u0BB0\u0BC1 \u0B8E\u0B9F\u0BCD\u0B9F\u0BBE\u0BAE\u0BCD \u0B9A\u0BC1\u0BB0\u0BA4\u0BCD\u0BA4\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0B95\u0BBF\u0BB3\u0BBF\u0B95\u0BCD \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD; \u0BA4\u0BBE\u0BB3 \u0B85\u0BB3\u0BB5\u0BC1 \u0B9A\u0BC0\u0B95\u0BCD\u0BB5\u0BC6\u0BA9\u0BCD\u0B9A\u0BB0\u0BCD \u0BAA\u0B9F\u0BBF\u0BAF\u0BBF\u0BA9\u0BCD \u0BA8\u0BC0\u0BB3\u0BA4\u0BCD\u0BA4\u0BC8 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BBE\u0BA4\u0BC1."],
    ["Enable ARP and hold notes. Open Arpeggiator MORE for octave range, direction, order and gate. For the sequencer, pick one of four 16-step pages and click the grid to add or remove pitches. Select a step to edit velocity, gate, tie, rest, ratchet and modulation; NOTES accepts space-separated MIDI note numbers. PLAY starts transport. Note Trigger can run a sequence from held keys.", "ARP \u0B90 \u0B87\u0BAF\u0B95\u0BCD\u0B95\u0BBF \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BC8\u0BAA\u0BCD \u0BAA\u0BBF\u0B9F\u0BBF\u0BA4\u0BCD\u0BA4\u0BBF\u0BB0\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B8E\u0B9F\u0BCD\u0B9F\u0BC1\u0B9A\u0BCD \u0B9A\u0BC1\u0BB0 \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BC1, \u0BA4\u0BBF\u0B9A\u0BC8, \u0BB5\u0BB0\u0BBF\u0B9A\u0BC8, \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0BA8\u0BC7\u0BB0\u0BAE\u0BCD \u0B86\u0B95\u0BBF\u0BAF\u0BB5\u0BB1\u0BCD\u0BB1\u0BC1\u0B95\u0BCD\u0B95\u0BC1 Arpeggiator MORE \u0B90\u0BA4\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B9A\u0BC0\u0B95\u0BCD\u0BB5\u0BC6\u0BA9\u0BCD\u0B9A\u0BB0\u0BBF\u0BB2\u0BCD \u0BA8\u0BBE\u0BA9\u0BCD\u0B95\u0BC1 16-\u0BAA\u0B9F\u0BBF\u0BAA\u0BCD \u0BAA\u0B95\u0BCD\u0B95\u0B99\u0BCD\u0B95\u0BB3\u0BBF\u0BB2\u0BCD \u0B92\u0BA9\u0BCD\u0BB1\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC1, \u0B95\u0B9F\u0BCD\u0B9F\u0BA4\u0BCD\u0BA4\u0BBF\u0BB2\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BC8\u0B9A\u0BCD \u0B9A\u0BC7\u0BB0\u0BCD\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0BA8\u0BC0\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAA\u0B9F\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BC7\u0BB0\u0BCD\u0BA8\u0BCD\u0BA4\u0BC1 \u0BB5\u0BB2\u0BBF\u0BAE\u0BC8, \u0B95\u0BC7\u0B9F\u0BCD, \u0B87\u0BA3\u0BC8\u0BAA\u0BCD\u0BAA\u0BC1, \u0B93\u0BAF\u0BCD\u0BB5\u0BC1, \u0BAE\u0BB1\u0BC1\u0BA4\u0BC2\u0BA3\u0BCD\u0B9F\u0BB2\u0BCD \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD \u0BAA\u0BA3\u0BCD\u0BAA\u0BC7\u0BB1\u0BCD\u0BB1\u0BA4\u0BCD\u0BA4\u0BC8\u0BA4\u0BCD \u0BA4\u0BBF\u0BB0\u0BC1\u0BA4\u0BCD\u0BA4\u0BB2\u0BBE\u0BAE\u0BCD. NOTES \u0BAA\u0BC1\u0BB2\u0BA4\u0BCD\u0BA4\u0BBF\u0BB2\u0BCD MIDI \u0B9A\u0BC1\u0BB0 \u0B8E\u0BA3\u0BCD\u0B95\u0BB3\u0BC8 \u0B87\u0B9F\u0BC8\u0BB5\u0BC6\u0BB3\u0BBF\u0BAF\u0BC1\u0B9F\u0BA9\u0BCD \u0B89\u0BB3\u0BCD\u0BB3\u0BBF\u0B9F\u0BB2\u0BBE\u0BAE\u0BCD. PLAY \u0B87\u0BAF\u0B95\u0BCD\u0B95\u0BA4\u0BCD\u0BA4\u0BC8\u0BA4\u0BCD \u0BA4\u0BCA\u0B9F\u0B99\u0BCD\u0B95\u0BC1\u0BAE\u0BCD; Note Trigger \u0BAA\u0BBF\u0B9F\u0BBF\u0BA4\u0BCD\u0BA4 \u0BB5\u0BBF\u0B9A\u0BC8\u0B95\u0BB3\u0BBF\u0BB2\u0BBF\u0BB0\u0BC1\u0BA8\u0BCD\u0BA4\u0BC1 \u0BA4\u0BCA\u0B9F\u0BB0\u0BC8 \u0B87\u0BAF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD."]
  ]],
  ["Patches & recording", "\u0BAA\u0BC7\u0B9F\u0BCD\u0B9A\u0BCD\u0B95\u0BB3\u0BC1\u0BAE\u0BCD \u0BAA\u0BA4\u0BBF\u0BB5\u0BC1\u0BAE\u0BCD", [
    ["Initialize Patch loads a clean single-oscillator sound. Save Patch stores a named entry in this browser; saving the same user name replaces that entry. Compare switches between the working sound and the comparison buffer. Snapshot stores a timestamped copy. Shift-click a slot in banks A\u2013H to save it, then click normally to recall it. Export JSON to back up or move your sounds.", "Initialize Patch \u0B92\u0BB0\u0BC1 \u0B86\u0BB8\u0BBF\u0BB2\u0BC7\u0B9F\u0BCD\u0B9F\u0BB0\u0BC1\u0B9F\u0BA9\u0BCD \u0B85\u0B9F\u0BBF\u0BAA\u0BCD\u0BAA\u0B9F\u0BC8 \u0B92\u0BB2\u0BBF\u0BAF\u0BC8 \u0B8F\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD. Save Patch \u0BAA\u0BC6\u0BAF\u0BB0\u0BBF\u0B9F\u0BCD\u0B9F \u0BAA\u0BC7\u0B9F\u0BCD\u0B9A\u0BC8 \u0B87\u0BA8\u0BCD\u0BA4 \u0B89\u0BB2\u0BBE\u0BB5\u0BBF\u0BAF\u0BBF\u0BB2\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD; \u0B85\u0BA4\u0BC7 \u0BAA\u0BAF\u0BA9\u0BB0\u0BCD \u0BAA\u0BC6\u0BAF\u0BB0\u0BBF\u0BB2\u0BCD \u0BAE\u0BC0\u0BA3\u0BCD\u0B9F\u0BC1\u0BAE\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0BA4\u0BCD\u0BA4\u0BBE\u0BB2\u0BCD \u0BAE\u0BC1\u0BA8\u0BCD\u0BA4\u0BC8\u0BAF \u0BAA\u0BA4\u0BBF\u0BB5\u0BC1 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BAE\u0BCD. Compare \u0BA4\u0BB1\u0BCD\u0BAA\u0BCB\u0BA4\u0BC8\u0BAF \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0B92\u0BAA\u0BCD\u0BAA\u0BC0\u0B9F\u0BCD\u0B9F\u0BC1 \u0BA8\u0B95\u0BB2\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0B87\u0B9F\u0BC8\u0BAF\u0BBF\u0BB2\u0BCD \u0BAE\u0BBE\u0BB1\u0BC1\u0BAE\u0BCD. Snapshot \u0BA8\u0BC7\u0BB0\u0BAE\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF\u0BB0\u0BC8\u0BAF\u0BC1\u0BB3\u0BCD\u0BB3 \u0BA8\u0B95\u0BB2\u0BC8\u0B9A\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. A\u2013H \u0BB5\u0B99\u0BCD\u0B95\u0BBF\u0B95\u0BB3\u0BBF\u0BB2\u0BCD \u0B87\u0B9F\u0BA4\u0BCD\u0BA4\u0BC8 Shift \u0B89\u0B9F\u0BA9\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BBF\u0B9A\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0BAE\u0BC0\u0B9F\u0BCD\u0B9F\u0BC6\u0B9F\u0BC1\u0B95\u0BCD\u0B95 \u0B9A\u0BBE\u0BA4\u0BBE\u0BB0\u0BA3\u0BAE\u0BBE\u0B95\u0B9A\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B92\u0BB2\u0BBF\u0B95\u0BB3\u0BC8\u0BAA\u0BCD \u0BAA\u0BBE\u0BA4\u0BC1\u0B95\u0BBE\u0B95\u0BCD\u0B95 \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0BAE\u0BBE\u0BB1\u0BCD\u0BB1 JSON \u0B86\u0B95 \u0B8F\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BA4\u0BBF \u0B9A\u0BC6\u0BAF\u0BCD\u0BAF\u0BB5\u0BC1\u0BAE\u0BCD."],
    ["Click Record WAV, wait for the four-beat count-in, then play. Click Stop Recording to listen to the take, then Save WAV or Discard. The stereo master output is written as 48 kHz, 16-bit PCM WAV. The monitoring click is excluded. If your browser blocks downloads, permit them for this site.", "Record WAV \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF \u0BA8\u0BBE\u0BA9\u0BCD\u0B95\u0BC1 \u0BA4\u0BC1\u0B9F\u0BBF\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BCD \u0BAE\u0BC1\u0B9F\u0BBF\u0BA8\u0BCD\u0BA4 \u0BAA\u0BBF\u0BA9\u0BCD \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. Stop Recording \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF\u0BAA\u0BCD \u0BAA\u0BA4\u0BBF\u0BB5\u0BC8\u0B95\u0BCD \u0B95\u0BC7\u0B9F\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0BAA\u0BBF\u0BB1\u0B95\u0BC1 Save WAV \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 Discard \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BA8\u0BC0\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0BAE\u0BC1\u0BA4\u0BA9\u0BCD\u0BAE\u0BC8 \u0BB8\u0BCD\u0B9F\u0BC0\u0BB0\u0BBF\u0BAF\u0BCB \u0BB5\u0BC6\u0BB3\u0BBF\u0BAF\u0BC0\u0B9F\u0BC1 48 kHz, 16-bit PCM WAV \u0B86\u0B95\u0B9A\u0BCD \u0B9A\u0BC7\u0BAE\u0BBF\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BAE\u0BCD. \u0BAE\u0BC6\u0B9F\u0BCD\u0BB0\u0BCB\u0BA9\u0BCB\u0BAE\u0BCD \u0B92\u0BB2\u0BBF \u0BAA\u0BA4\u0BBF\u0BB5\u0BBF\u0BB2\u0BCD \u0B9A\u0BC7\u0BB0\u0BBE\u0BA4\u0BC1. \u0B89\u0BB2\u0BBE\u0BB5\u0BBF \u0BAA\u0BA4\u0BBF\u0BB5\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BA4\u0BCD\u0BA4\u0BC8\u0BA4\u0BCD \u0BA4\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BBE\u0BB2\u0BCD, \u0B87\u0BA8\u0BCD\u0BA4\u0BA4\u0BCD \u0BA4\u0BB3\u0BA4\u0BCD\u0BA4\u0BBF\u0BB1\u0BCD\u0B95\u0BC1\u0BAA\u0BCD \u0BAA\u0BA4\u0BBF\u0BB5\u0BBF\u0BB1\u0B95\u0BCD\u0B95 \u0B85\u0BA9\u0BC1\u0BAE\u0BA4\u0BBF \u0BB5\u0BB4\u0B99\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD."]
  ]],
  ["USB MIDI & troubleshooting", "USB MIDI \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD \u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BB2\u0BCD \u0BA4\u0BC0\u0BB0\u0BCD\u0BB5\u0BC1", [
    ["Connect your Arturia MiniLab by USB, open in Chrome or Edge, click USB MIDI and grant permission. USB MIDI accepts notes on any channel and plays the enabled parts within their key ranges. Shift-click USB MIDI to arm CC Learn, move an on-screen knob, then move the hardware control. Pitch bend, modulation, aftertouch and sustain are accepted when sent by the controller.", "Arturia MiniLab \u0B90 USB \u0BB5\u0BB4\u0BBF\u0BAF\u0BBE\u0B95 \u0B87\u0BA3\u0BC8\u0BA4\u0BCD\u0BA4\u0BC1 Chrome \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 Edge \u0B87\u0BB2\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. USB MIDI \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BC8 \u0B85\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF \u0B85\u0BA9\u0BC1\u0BAE\u0BA4\u0BBF \u0BB5\u0BB4\u0B99\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. USB MIDI \u0B8E\u0BA8\u0BCD\u0BA4 \u0B9A\u0BC7\u0BA9\u0BB2\u0BBF\u0BA9\u0BCD \u0B9A\u0BC1\u0BB0\u0BA4\u0BCD\u0BA4\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0B8F\u0BB1\u0BCD\u0B95\u0BC1\u0BAE\u0BCD; \u0B87\u0BAF\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BCD\u0B9F \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BB3\u0BBF\u0BB2\u0BCD \u0B85\u0BB5\u0BB1\u0BCD\u0BB1\u0BBF\u0BA9\u0BCD \u0BB5\u0BBF\u0B9A\u0BC8 \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BB3\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BCD \u0B92\u0BB2\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. CC Learn \u0B95\u0BCD\u0B95\u0BC1 USB MIDI \u0B90 Shift \u0B89\u0B9F\u0BA9\u0BCD \u0B9A\u0BCA\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BBF, \u0BA4\u0BBF\u0BB0\u0BC8\u0B95\u0BCD \u0B95\u0BC1\u0BAE\u0BBF\u0BB4\u0BC8 \u0BA8\u0B95\u0BB0\u0BCD\u0BA4\u0BCD\u0BA4\u0BBF\u0BAF \u0BAA\u0BBF\u0BA9\u0BCD \u0B9A\u0BBE\u0BA4\u0BA9\u0B95\u0BCD \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0BBE\u0B9F\u0BCD\u0B9F\u0BC8 \u0BA8\u0B95\u0BB0\u0BCD\u0BA4\u0BCD\u0BA4\u0BB5\u0BC1\u0BAE\u0BCD. \u0B9A\u0BBE\u0BA4\u0BA9\u0BAE\u0BCD \u0B85\u0BA9\u0BC1\u0BAA\u0BCD\u0BAA\u0BBF\u0BA9\u0BBE\u0BB2\u0BCD pitch bend, modulation, aftertouch \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD sustain \u0B9A\u0BC6\u0BAF\u0BCD\u0BA4\u0BBF\u0B95\u0BB3\u0BCD \u0B8F\u0BB1\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BAE\u0BCD."],
    ["No sound? Play a key to start audio, check Output and VCA, enable a KB part, and play inside its key range. If MIDI is blocked in the embedded preview, open the preview in its own tab. For local use, keep the four files together and serve them over localhost or HTTPS; do not open the HTML directly from disk.", "\u0B92\u0BB2\u0BBF \u0B87\u0BB2\u0BCD\u0BB2\u0BC8\u0BAF\u0BBE? \u0B92\u0BB2\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BCA\u0B9F\u0B99\u0BCD\u0B95 \u0B92\u0BB0\u0BC1 \u0BB5\u0BBF\u0B9A\u0BC8\u0BAF\u0BC8 \u0BB5\u0BBE\u0B9A\u0BBF\u0BA4\u0BCD\u0BA4\u0BC1, Output \u0BAE\u0BB1\u0BCD\u0BB1\u0BC1\u0BAE\u0BCD VCA \u0B85\u0BB3\u0BB5\u0BC1\u0B95\u0BB3\u0BC8\u0B9A\u0BCD \u0B9A\u0BB0\u0BBF\u0BAA\u0BBE\u0BB0\u0BCD\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B92\u0BB0\u0BC1 KB \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0BAF\u0BC8 \u0B87\u0BAF\u0B95\u0BCD\u0B95\u0BBF \u0B85\u0BA4\u0BA9\u0BCD \u0BB5\u0BBF\u0B9A\u0BC8 \u0BB5\u0BB0\u0BAE\u0BCD\u0BAA\u0BBF\u0BB1\u0BCD\u0B95\u0BC1\u0BB3\u0BCD \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B89\u0B9F\u0BCD\u0BAA\u0BCA\u0BA4\u0BBF\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BCD\u0B9F \u0BAE\u0BC1\u0BA9\u0BCD\u0BA9\u0BCB\u0B9F\u0BCD\u0B9F\u0BA4\u0BCD\u0BA4\u0BBF\u0BB2\u0BCD MIDI \u0BA4\u0B9F\u0BC1\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BCD\u0B9F\u0BBE\u0BB2\u0BCD \u0BA4\u0BA9\u0BBF\u0BA4\u0BCD \u0BA4\u0BBE\u0BB5\u0BB2\u0BBF\u0BB2\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. \u0B89\u0BB3\u0BCD\u0BB3\u0BC2\u0BB0\u0BBF\u0BB2\u0BCD \u0BAA\u0BAF\u0BA9\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4 \u0BA8\u0BBE\u0BA9\u0BCD\u0B95\u0BC1 \u0B95\u0BCB\u0BAA\u0BCD\u0BAA\u0BC1\u0B95\u0BB3\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD \u0B92\u0BA9\u0BCD\u0BB1\u0BBE\u0B95 \u0BB5\u0BC8\u0BA4\u0BCD\u0BA4\u0BC1 localhost \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 HTTPS \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0BB5\u0BB4\u0B99\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; HTML \u0B95\u0BCB\u0BAA\u0BCD\u0BAA\u0BC8 \u0BB5\u0B9F\u0BCD\u0B9F\u0BBF\u0BB2\u0BBF\u0BB0\u0BC1\u0BA8\u0BCD\u0BA4\u0BC1 \u0BA8\u0BC7\u0BB0\u0B9F\u0BBF\u0BAF\u0BBE\u0B95\u0BA4\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95 \u0BB5\u0BC7\u0BA3\u0BCD\u0B9F\u0BBE\u0BAE\u0BCD."],
    ["On an Android phone or tablet, plug the controller in with a USB OTG adapter and open the synth in Chrome over HTTPS. Tap USB MIDI, or the MIDI button in the full-screen keyboard, and allow access once; after that the controller reconnects by itself, also when it is unplugged and plugged in again. The MIDI button lights up while a controller is connected, notes you play are marked on the mini keyboard, and the screen stays awake. Tap the screen once before playing so the browser is allowed to start the sound.", "Android \u0B95\u0BC8\u0BAA\u0BC7\u0B9A\u0BBF \u0B85\u0BB2\u0BCD\u0BB2\u0BA4\u0BC1 \u0B9F\u0BC7\u0BAA\u0BCD\u0BB2\u0BC6\u0B9F\u0BCD\u0B9F\u0BBF\u0BB2\u0BCD, USB OTG \u0B87\u0BA3\u0BC8\u0BAA\u0BCD\u0BAA\u0BBF \u0BAE\u0BC2\u0BB2\u0BAE\u0BCD \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF\u0BAF\u0BC8 \u0B87\u0BA3\u0BC8\u0BA4\u0BCD\u0BA4\u0BC1, Chrome \u0B89\u0BB2\u0BBE\u0BB5\u0BBF\u0BAF\u0BBF\u0BB2\u0BCD HTTPS \u0BB5\u0BB4\u0BBF\u0BAF\u0BBE\u0B95 \u0B87\u0BA8\u0BCD\u0BA4\u0B95\u0BCD \u0B95\u0BB0\u0BC1\u0BB5\u0BBF\u0BAF\u0BC8\u0BA4\u0BCD \u0BA4\u0BBF\u0BB1\u0B95\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD. USB MIDI \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BC8\u0BAF\u0BCB \u0BAE\u0BC1\u0BB4\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF\u0BB0\u0BC8 \u0B87\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BBF\u0BB2\u0BC1\u0BB3\u0BCD\u0BB3 MIDI \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BC8\u0BAF\u0BCB \u0BA4\u0B9F\u0BCD\u0B9F\u0BBF, \u0B92\u0BB0\u0BC1\u0BAE\u0BC1\u0BB1\u0BC8 \u0B85\u0BA9\u0BC1\u0BAE\u0BA4\u0BBF \u0BB5\u0BB4\u0B99\u0BCD\u0B95\u0BB5\u0BC1\u0BAE\u0BCD; \u0B85\u0BA4\u0BA9\u0BCD \u0BAA\u0BBF\u0BB1\u0B95\u0BC1 \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF \u0BA4\u0BBE\u0BA9\u0BBE\u0B95\u0BB5\u0BC7 \u0B87\u0BA3\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD, \u0B95\u0BB4\u0BB1\u0BCD\u0BB1\u0BBF \u0BAE\u0BC0\u0BA3\u0BCD\u0B9F\u0BC1\u0BAE\u0BCD \u0B9A\u0BC6\u0BB0\u0BC1\u0B95\u0BBF\u0BA9\u0BBE\u0BB2\u0BC1\u0BAE\u0BCD \u0B87\u0BA3\u0BC8\u0BAF\u0BC1\u0BAE\u0BCD. \u0B95\u0B9F\u0BCD\u0B9F\u0BC1\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BA4\u0BCD\u0BA4\u0BBF \u0B87\u0BA3\u0BC8\u0BA8\u0BCD\u0BA4\u0BBF\u0BB0\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD\u0BAA\u0BCB\u0BA4\u0BC1 MIDI \u0BAA\u0BCA\u0BA4\u0BCD\u0BA4\u0BBE\u0BA9\u0BCD \u0B92\u0BB3\u0BBF\u0BB0\u0BC1\u0BAE\u0BCD, \u0BA8\u0BC0\u0B99\u0BCD\u0B95\u0BB3\u0BCD \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0B9A\u0BC1\u0BB0\u0B99\u0BCD\u0B95\u0BB3\u0BCD \u0B9A\u0BBF\u0BB1\u0BBF\u0BAF \u0B87\u0B9A\u0BC8\u0BAA\u0BCD\u0BAA\u0BB2\u0B95\u0BC8\u0BAF\u0BBF\u0BB2\u0BCD \u0B95\u0BC1\u0BB1\u0BBF\u0B95\u0BCD\u0B95\u0BAA\u0BCD\u0BAA\u0B9F\u0BC1\u0BAE\u0BCD, \u0BA4\u0BBF\u0BB0\u0BC8 \u0B85\u0BA3\u0BC8\u0BAF\u0BBE\u0BAE\u0BB2\u0BCD \u0B87\u0BB0\u0BC1\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD. \u0B92\u0BB2\u0BBF \u0BA4\u0BCA\u0B9F\u0B99\u0BCD\u0B95 \u0B89\u0BB2\u0BBE\u0BB5\u0BBF \u0B85\u0BA9\u0BC1\u0BAE\u0BA4\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0BB5\u0B95\u0BC8\u0BAF\u0BBF\u0BB2\u0BCD, \u0BB5\u0BBE\u0B9A\u0BBF\u0B95\u0BCD\u0B95\u0BC1\u0BAE\u0BCD \u0BAE\u0BC1\u0BA9\u0BCD \u0BA4\u0BBF\u0BB0\u0BC8\u0BAF\u0BC8 \u0B92\u0BB0\u0BC1\u0BAE\u0BC1\u0BB1\u0BC8 \u0BA4\u0B9F\u0BCD\u0B9F\u0BB5\u0BC1\u0BAE\u0BCD."]
  ]]
];

// perf.js — device capability tiers and the adaptive audio budget.
// Nothing here changes the sound of the instrument: it only decides how many
// voices are allowed in flight and how much decorative painting is done, so a
// 2019 budget phone and a MacBook both get a glitch-free, full-quality engine.
var PERF = (function () {
  var query = new URLSearchParams(location.search);
  var known = (t) => t === "low" || t === "mid" || t === "high";
  var forced = (query.get("tier") || "").toLowerCase();
  if (!known(forced)) forced = "";
  try {
    if (forced) localStorage.setItem("bhar-one-tier", forced);
    else forced = localStorage.getItem("bhar-one-tier") || "";
  } catch (e) {}
  if (!known(forced)) forced = "";
  var cores = navigator.hardwareConcurrency || 2;
  var memory = navigator.deviceMemory || 2;
  var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  // 8 ms of floating point + transcendental work: a decent stand-in for per-sample DSP throughput
  var rate = 0;
  try {
    var t0 = performance.now(), ops = 0, x = 0.5;
    while (performance.now() - t0 < 8) {
      for (var i = 0; i < 2000; i++) x = x * 1.0000001 + Math.sin(x) * 1e-6;
      ops += 2000;
    }
    rate = ops / Math.max(1, performance.now() - t0);
  } catch (e) {
    rate = 0;
  }
  var tier = forced;
  if (!tier) {
    if (rate >= 26000 && cores >= 6 && !(mobile && memory <= 3)) tier = "high";
    else if (rate >= 9000 && cores >= 4) tier = "mid";
    else tier = "low";
  }
  var profiles = {
    high: { voices: 16, frameMs: 0, dpr: 2, latency: "interactive" },
    mid: { voices: 12, frameMs: 16, dpr: 1.6, latency: "interactive" },
    low: { voices: 8, frameMs: 33, dpr: 1.25, latency: "balanced" }
  };
  var profile = profiles[tier];
  var eco = tier === "low";
  return {
    tier: tier, eco: eco, rate: Math.round(rate), cores: cores, memory: memory,
    maxVoices: 16, cap: profile.voices, frameMs: profile.frameMs,
    dpr: profile.dpr, latency: profile.latency,
    load: 0, voices: 0, allowed: profile.voices
  };
})();
if (PERF.eco) document.documentElement.classList.add("eco");

// The worklet reports how much of each render quantum it actually used. That is
// ground truth, so the voice budget follows it instead of trusting the guess above.
var engineReadout = null;
var governorTick = 0;
var governorLock = 0;
var governorGood = 0;
function engineText() {
  return (PERF.eco ? "ECO" : "STUDIO") + " \xB7 " + PERF.voices + "/" + PERF.allowed + " VOICES \xB7 " + Math.round(PERF.load * 100) + "% DSP";
}
function showEngine() {
  if (!engineReadout) engineReadout = document.getElementById("engine");
  if (engineReadout) engineReadout.textContent = engineText();
}
function governor(info) {
  PERF.load = PERF.load * 0.55 + info.load * 0.45;
  PERF.voices = info.voices;
  PERF.allowed = info.max;
  if (++governorTick % 3 === 0) showEngine();
  var now = performance.now();
  if (now < governorLock) return;
  if (PERF.load > 1 && PERF.cap > 4) {
    PERF.cap = Math.max(4, PERF.cap - 2);
    governorLock = now + 900;
    governorGood = 0;
    audio.msg({ type: "budget", voices: PERF.cap });
  } else if (PERF.load > 0.75 && PERF.cap > 4) {
    PERF.cap -= 1;
    governorLock = now + 1600;
    governorGood = 0;
    audio.msg({ type: "budget", voices: PERF.cap });
  } else if (PERF.load < 0.45 && PERF.cap < PERF.maxVoices) {
    if (++governorGood >= 4) {
      PERF.cap += 1;
      governorGood = 0;
      governorLock = now + 800;
      audio.msg({ type: "budget", voices: PERF.cap });
    }
  } else if (PERF.load >= 0.45) governorGood = 0;
  showEngine();
}
function setEngineMode(eco) {
  var next = eco ? "low" : "high";
  try {
    localStorage.setItem("bhar-one-tier", next);
  } catch (e) {}
  var keep = location.search.replace(/[?&]tier=[a-z]+/gi, "").replace(/^[?&]/, "");
  location.search = "?" + (keep ? keep + "&" : "") + "tier=" + next;
}
function wireEngineReadout() {
  engineReadout = document.getElementById("engine");
  if (!engineReadout) return;
  engineReadout.textContent = engineText();
  engineReadout.addEventListener("click", function () {
    setEngineMode(!PERF.eco);
  });
}


// ui-controls.js
var $ = (s2) => document.querySelector(s2);
var get = (o, p) => p.split(".").reduce((v, k) => v?.[k], o);
function set(o, p, v) {
  let k = p.split("."), end = k.pop();
  k.reduce((a, b) => a[b], o)[end] = v;
}
function el(tag, cl = "", text = "") {
  let n = document.createElement(tag);
  n.className = cl;
  n.textContent = text;
  return n;
}
function button(text, fn, on = false) {
  let b = el("button", on ? "on" : "", text);
  b.type = "button";
  b.onclick = fn;
  return b;
}
function knob(label, read, write, min, max, step2 = 1, format = (x) => String(+x.toFixed(2)), assign2 = null) {
  let b = button("", () => {
  });
  b.className = "knob";
  b.title = label + " \xB7 drag vertically, Shift for fine adjustment, double click to reset";
  b.setAttribute("aria-label", label);
  let d = el("span", "dial"), r = el("span", "read");
  d.append(el("i"));
  b.append(d, el("span", "label", label), r);
  let start, y, moved, def2 = read(), pointer;
  const update = () => {
    let v = read(), p = Math.max(0, Math.min(1, (v - min) / (max - min)));
    d.style.setProperty("--rot", `${p * 270 - 135}deg`);
    d.style.setProperty("--angle", `${p * 270}deg`);
    r.textContent = format(v);
    b.setAttribute("aria-valuetext", r.textContent);
  };
  const change = (v) => {
    write(Math.min(max, Math.max(min, Math.round(v / step2) * step2)));
    update();
  };
  b.onpointerdown = (e) => {
    if (e.button !== 0) return;
    if (assign2?.()) {
      e.preventDefault();
      return;
    }
    pointer = e.pointerId;
    y = e.clientY;
    start = read();
    moved = false;
    b.setPointerCapture(pointer);
  };
  b.onpointermove = (e) => {
    if (pointer !== e.pointerId) return;
    let dy = y - e.clientY;
    if (Math.abs(dy) > 1) moved = true;
    if (moved) change(start + dy * (max - min) / (e.shiftKey ? 950 : 145));
  };
  b.onpointerup = b.onpointercancel = () => {
    pointer = null;
  };
  b.ondblclick = () => change(def2);
  b.onkeydown = (e) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      change(read() + (e.key === "ArrowUp" ? 1 : -1) * step2 * (e.shiftKey ? 1 : Math.max(1, Math.round((max - min) / step2 / 60))));
    } else if (e.key === "Enter") assign2?.();
  };
  b.update = update;
  update();
  return b;
}
var vizSizes = new WeakMap();
var vizResize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(function (entries) {
  for (var i = 0; i < entries.length; i++) vizSizes.delete(entries[i].target);
}) : null;
function plot(canvas, draw) {
  // Measuring a canvas costs a style+layout flush; cache it and let a
  // ResizeObserver invalidate the entry when the layout really changes.
  var size = vizSizes.get(canvas);
  if (!size) {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    size = { w: w, h: h, d: Math.min(PERF.dpr, devicePixelRatio || 1) };
    vizSizes.set(canvas, size);
    if (vizResize) vizResize.observe(canvas);
  }
  var pw = Math.round(size.w * size.d), ph = Math.round(size.h * size.d);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  var c = canvas.getContext("2d");
  c.setTransform(size.d, 0, 0, size.d, 0, 0);
  c.clearRect(0, 0, size.w, size.h);
  c.strokeStyle = "#b4e3ab";
  c.lineWidth = 1.25;
  c.beginPath();
  for (var x = 0; x < size.w; x++) {
    var y = size.h * (0.5 - 0.41 * draw(x / Math.max(1, size.w - 1)));
    if (x) c.lineTo(x, y);
    else c.moveTo(x, y);
  }
  c.stroke();
}

// effects.js
var effects = ["Off", "Stereo Delay", "Ping-Pong Delay", "BBD Delay", "Tape Delay", "Chorus", "Dual Chorus", "Ensemble", "6-Stage Phaser", "12-Stage Phaser", "Flanger", "Bit Crusher", "3-Band Resonator"];
var masters = ["Off", "Room", "Plate", "Hall", "Shimmer", "Blackhole"];
var impulseCache = new Map();
function impulseResponse(c, type) {
  let key = type + "@" + c.sampleRate, buf = impulseCache.get(key);
  if (buf) return buf;
  let length = { Room: 0.75, Plate: 1.8, Hall: 3, Shimmer: 3.8, Blackhole: 5 }[type] || 1;
  buf = c.createBuffer(2, Math.ceil(c.sampleRate * length), c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    let d = buf.getChannelData(ch), last = 0;
    for (let k = 0; k < d.length; k++) {
      last = 0.72 * last + 0.28 * (Math.random() * 2 - 1);
      d[k] = last * Math.exp(-k / d.length * 6) * (1 - Math.exp(-k / 180));
    }
  }
  impulseCache.set(key, buf);
  return buf;
}
function effect(c, type, a = 0.35, b = 0.28) {
  let input = c.createGain(), output = c.createGain(), nodes = [input, output], make = (name, ...args) => {
    let n = c[name](...args);
    nodes.push(n);
    return n;
  }, gain = (v) => {
    let n = make("createGain");
    n.gain.value = v;
    return n;
  }, updaters = [], ramp = (param, value, tc = 0.012) => param.setTargetAtTime(value, c.currentTime, tc);
  if (type === "Off") {
    input.connect(output);
    return { input, output, set: () => {}, dispose: () => nodes.forEach((n) => n.disconnect()) };
  }
  let isMaster = masters.includes(type);
  let dry = gain(isMaster ? 0 : 1 - b * 0.55), wet = gain(b);
  input.connect(dry).connect(output);
  wet.connect(output);
  updaters.push((a2, b2) => {
    ramp(dry.gain, isMaster ? 0 : 1 - b2 * 0.55);
    ramp(wet.gain, b2);
  });
  if (isMaster) {
    let conv = make("createConvolver");
    conv.buffer = impulseResponse(c, type);
    input.connect(conv).connect(wet);
    if (type === "Shimmer") {
      let shift = new AudioWorkletNode(c, "bhar-texture", { outputChannelCount: [2], processorOptions: { mode: "shimmer" } });
      nodes.push(shift);
      input.connect(shift).connect(gain(0.62)).connect(conv);
    }
  } else if (type === "Bit Crusher") {
    let crush = new AudioWorkletNode(c, "bhar-texture", { outputChannelCount: [2], processorOptions: { mode: "crush", amount: a } });
    nodes.push(crush);
    input.connect(crush).connect(wet);
    let sent = a;
    updaters.push((a2) => {
      if (Math.abs(a2 - sent) > 1e-4) {
        sent = a2;
        crush.port.postMessage({ amount: a2 });
      }
    });
  } else if (type === "3-Band Resonator") {
    let bands = [];
    for (let k = 0; k < 3; k++) {
      let f = make("createBiquadFilter");
      f.type = "bandpass";
      f.frequency.value = (170 + a * 510) * [1, 1.5, 2.77][k];
      f.Q.value = 16;
      input.connect(f).connect(wet);
      bands.push([f, [1, 1.5, 2.77][k]]);
    }
    updaters.push((a2) => {
      for (let [f, mult] of bands) ramp(f.frequency, (170 + a2 * 510) * mult, 0.02);
    });
  } else if (type.includes("Phaser")) {
    let n = input, l = make("createOscillator"), dep = gain(240 + a * 460);
    l.frequency.value = 0.2 + a * 1.7;
    l.connect(dep);
    updaters.push((a2) => {
      ramp(l.frequency, 0.2 + a2 * 1.7, 0.05);
      ramp(dep.gain, 240 + a2 * 460, 0.02);
    });
    for (let j = 0; j < (type[0] === "6" ? 6 : 12); j++) {
      let f = make("createBiquadFilter");
      f.type = "allpass";
      f.frequency.value = 450 + j * 120;
      dep.connect(f.frequency);
      n.connect(f);
      n = f;
    }
    n.connect(wet);
    l.start();
  } else {
    let delay = type.includes("Delay"), panA = make("createStereoPanner"), panB = make("createStereoPanner");
    panA.pan.value = -0.82;
    panB.pan.value = 0.82;
    let ds = [make("createDelay", 2), make("createDelay", 2)];
    ds.forEach((d, j) => {
      d.delayTime.value = delay ? 0.09 + a * 0.65 + j * 0.047 : type === "Flanger" ? 4e-3 + j * 1e-3 : 0.017 + j * 8e-3;
      input.connect(d);
      d.connect(j ? panB : panA).connect(wet);
      let f = make("createBiquadFilter");
      f.frequency.value = type === "BBD Delay" ? 2600 : type === "Tape Delay" ? 4200 : 8500;
      let fb = gain(delay ? 0.32 + b * 0.32 : 0.12);
      d.connect(f).connect(fb).connect(ds[type === "Ping-Pong Delay" ? 1 - j : j]);
      let lfo = null;
      if (!delay || type === "Tape Delay" || type === "BBD Delay") {
        let l = make("createOscillator");
        l.frequency.value = 0.19 + a * 1.1 + j * 0.18;
        l.connect(gain(delay ? 11e-4 : type === "Flanger" ? 2e-3 : 4e-3)).connect(d.delayTime);
        l.start();
        lfo = l;
      }
      updaters.push((a2, b2) => {
        ramp(d.delayTime, delay ? 0.09 + a2 * 0.65 + j * 0.047 : type === "Flanger" ? 4e-3 + j * 1e-3 : 0.017 + j * 8e-3, 0.03);
        ramp(fb.gain, delay ? 0.32 + b2 * 0.32 : 0.12);
        if (lfo) ramp(lfo.frequency, 0.19 + a2 * 1.1 + j * 0.18, 0.05);
      });
    });
  }
  return {
    input,
    output,
    set: (a2, b2) => {
      for (let i = 0; i < updaters.length; i++) updaters[i](a2, b2);
    },
    dispose: () => nodes.forEach((n) => {
      if (n instanceof OscillatorNode) n.stop();
      n.disconnect();
    })
  };
}

// audio-engine.js
// Only the parameters the DSP actually reads are posted to the worklet. The old
// code structured-cloned the whole patch (including 3 x 64 sequencer steps) on
// every knob movement, which showed up as UI jank on phones.
function dspState(state) {
  let parts = new Array(state.parts.length);
  for (let i = 0; i < state.parts.length; i++) {
    let p = state.parts[i];
    parts[i] = {
      mode: p.mode, limit: p.limit, steal: p.steal, priority: p.priority, legato: p.legato,
      unison: p.unison, detune: p.detune, variance: p.variance, glide: p.glide, curve: p.curve,
      glideLegato: p.glideLegato, gated: p.gated, gliss: p.gliss,
      level: p.level, pan: p.pan, spread: p.spread, blend: p.blend,
      fm: p.fm, fmRoute: p.fmRoute, ring: p.ring, noise: p.noise, color: p.color,
      noiseAttack: p.noiseAttack, noiseRelease: p.noiseRelease, noiseSustain: p.noiseSustain,
      egDepth: p.egDepth, keytrack: p.keytrack, cutLfo: p.cutLfo, cutOsc: p.cutOsc, series: p.series,
      osc: p.osc, channels: p.channels, sv: p.sv, lad: p.lad, env: p.env, lfo: p.lfo, routes: p.routes
    };
  }
  return { bpm: state.bpm, parts };
}
var Audio = class {
  async start(s2, voices2) {
    this.c = new AudioContext({ latencyHint: PERF.latency, sampleRate: 48e3 });
    await Promise.all([ENGINE_CODE, FX_CODE, REC_CODE].map(async (code) => {
      let u = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      try {
        await this.c.audioWorklet.addModule(u);
      } finally {
        URL.revokeObjectURL(u);
      }
    }));
    let c = this.c;
    this.w = new AudioWorkletNode(c, "bhar-analog", { numberOfInputs: 1, numberOfOutputs: 3, outputChannelCount: [2, 2, 2] });
    this.w.port.onmessage = (e) => {
      let d = e.data;
      if (typeof d === "number") voices2(d);
      else if (d && d.load !== undefined) governor(d);
    };
    this.bus = c.createGain();
    this.out = c.createGain();
    this.an = c.createAnalyser();
    this.an.fftSize = 512;
    let lim = c.createDynamicsCompressor();
    lim.threshold.value = -5;
    lim.ratio.value = 16;
    lim.attack.value = 3e-3;
    lim.release.value = 0.11;
    let guard = c.createWaveShaper();
    guard.curve = Float32Array.from({ length: 4097 }, (_, i) => {
      let x = i / 2048 - 1, m = Math.abs(x);
      return m <= 0.92 ? x : Math.sign(x) * (0.92 + 0.078 * Math.tanh((m - 0.92) / 0.078));
    });
    this.bus.connect(this.out).connect(lim).connect(guard).connect(this.an).connect(c.destination);
    this.msg({ type: "budget", voices: PERF.cap });
    await c.resume();
    this.update(s2);
  }
  msg(m) {
    this.w?.port.postMessage(m);
  }
  // Rebuilds the effect graph only when the effect *layout* changes; every
  // continuous control is ramped on the existing nodes instead. Dragging CTRL 1
  // used to tear down and rebuild both reverbs (and regenerate their impulse
  // responses) on every animation frame.
  update(s2) {
    if (!this.w) return;
    this.msg({ type: "state", state: dspState(s2) });
    this.out.gain.setTargetAtTime(s2.volume * 1.58, this.c.currentTime, 0.02);
    let parts = s2.parts;
    let key = [s2.master1, s2.master2, s2.bus].join("|") + "//" + parts.map((p) => p.fx).join("|");
    if (key !== this.key) {
      this.key = key;
      this.pKey = "";
      this.build(s2);
      return;
    }
    let pKey = [s2.width, s2.morph].join("|") + "//" + parts.map((p) => [p.ctrl1, p.ctrl2, p.send1, p.send2].join(",")).join("|");
    if (pKey !== this.pKey) {
      this.pKey = pKey;
      this.tune(s2, false);
    }
  }
  build(s2) {
    let c = this.c, add = (n) => (this.fx.push(n), n);
    if (this.fx) {
      this.w.disconnect();
      for (let n of this.fx) n.dispose ? n.dispose() : n.disconnect();
    }
    this.fx = [];
    let mix = add(c.createGain()), split = add(c.createChannelSplitter(2)), merge = add(c.createChannelMerger(2));
    mix.connect(split);
    this.widthGains = [];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      let g = add(c.createGain());
      g.gain.value = (1 + (i === j ? 1 : -1) * s2.width / 100) / 2;
      split.connect(g, i);
      g.connect(merge, 0, j);
      this.widthGains.push({ g, i, j });
    }
    merge.connect(this.bus);
    this.masters = [s2.master1, s2.master2].map((t) => t === "Off" ? null : add(effect(c, t, 0.5, 0.78)));
    this.masterGains = [];
    this.morphGains = [];
    this.masters.forEach((m, j) => {
      if (!m) return;
      let g = add(c.createGain());
      g.gain.value = 1;
      this.masterGains.push({ g, j });
      m.output.connect(g).connect(mix);
      if (j === 0 && s2.bus === "Dual Mono" && this.masters[1]) {
        let h = add(c.createGain());
        this.morphGains.push({ g: h });
        m.output.connect(h).connect(this.masters[1].input);
      }
    });
    this.inserts = [];
    this.sendGains = [];
    s2.parts.forEach((p, i) => {
      let e = p.fx === "Off" ? null : add(effect(c, p.fx, p.ctrl1, p.ctrl2));
      this.inserts.push(e);
      if (e) this.w.connect(e.input, i);
      let o = e ? e.output : this.w;
      o.connect(mix, e ? 0 : i);
      this.masters.forEach((m, j) => {
        if (!m) return;
        let g = add(c.createGain());
        g.gain.value = 0;
        this.sendGains.push({ g, part: i, slot: j });
        o.connect(g, e ? 0 : i);
        g.connect(m.input);
      });
    });
    this.tune(s2, true);
  }
  tune(s2, instant) {
    let now = this.c.currentTime, tc = 0.012;
    let set = (g, v) => {
      if (instant) g.gain.value = v;
      else g.gain.setTargetAtTime(v, now, tc);
    };
    for (let w of this.widthGains) set(w.g, (1 + (w.i === w.j ? 1 : -1) * s2.width / 100) / 2);
    let dual = s2.bus === "Dual Mono" && this.masters[1];
    for (let m of this.masterGains) set(m.g, m.j === 0 && dual ? 1 - s2.morph : 1);
    for (let h of this.morphGains) set(h.g, s2.morph);
    for (let s of this.sendGains) set(s.g, s2.parts[s.part]["send" + (s.slot + 1)]);
    for (let i = 0; i < this.inserts.length; i++) {
      let e = this.inserts[i];
      if (e) e.set(s2.parts[i].ctrl1, s2.parts[i].ctrl2);
    }
  }
};

// sequencer.js
var Clock = class {
  constructor(audio2, state, draw) {
    Object.assign(this, { audio: audio2, state, draw, held: [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Map(), /* @__PURE__ */ new Map()], step: [0, 0, 0], next: [0, 0, 0], last: [null, null, null], chord: [0], running: false });
    setInterval(() => this.tick(), 22);
  }
  send(i, n, v, id, at) {
    for (const [j, d] of this.chord.entries()) {
      let note2 = n + d;
      if (note2 >= 0 && note2 <= 127) this.audio.msg({ type: "on", i, n: note2, v, id: id + ":" + j, at });
    }
  }
  off(i, id, at) {
    this.chord.forEach((_, j) => this.audio.msg({ type: "off", i, id: id + ":" + j, at }));
  }
  input(i, n, v, id, on) {
    let p = this.state().parts[i], h = this.held[i];
    if (on) {
      if (!h.size && p.seq.trigger) {
        this.step[i] = 0;
        this.next[i] = 0;
      }
      h.set(id, { n, v });
    } else h.delete(id);
    if (!p.arp.on && !p.seq.on) {
      on ? this.send(i, n, v, id) : this.off(i, id);
    } else if (!on) this.off(i, id);
  }
  tick() {
    if (!this.audio.w) return;
    let c = this.audio.c, s2 = this.state(), now = c.currentTime, base = 15 / s2.bpm;
    s2.parts.forEach((p, i) => {
      let h = [...this.held[i].values()], seq = p.seq.on && (this.running || p.seq.trigger && h.length), arp = p.arp.on && h.length;
      if (!p.enabled || !seq && !arp) {
        this.next[i] = 0;
        if (this.last[i]) {
          this.last[i].forEach((id) => this.off(i, id));
          this.last[i] = null;
        }
        return;
      }
      if (this.next[i] < now - 0.12) this.next[i] = now + 0.015;
      while (this.next[i] < now + 0.09) {
        let k = this.step[i]++, t = this.next[i], sw = (s2.swing - 50) / 50 * 0.75, dt = base * (seq || p.arp.swing ? 1 + (k % 2 ? -sw : sw) : 1);
        this.next[i] += dt;
        if (seq) {
          if (p.seq.once && k >= p.seq.length) {
            if (this.last[i]) {
              this.last[i].forEach((id) => this.off(i, id, t));
              this.last[i] = null;
            }
            continue;
          }
          ;
          let index = k % p.seq.length, x = p.seq.steps[index];
          this.draw(i, index, t - now);
          let trans = h.length && p.seq.transpose !== "Off" ? h.at(-1).n - (p.seq.transpose === "Start Key" ? p.seq.steps.find((z) => z.notes.length)?.notes[0] || 60 : 60) : 0;
          if (this.last[i] && !x.tie) {
            this.last[i].forEach((id) => this.off(i, id, t));
            this.last[i] = null;
          }
          if (x.rest || x.tie && this.last[i]) continue;
          let ids = [];
          for (let j = 0; j < x.ratchet; j++) for (const [m, n] of x.notes.entries()) {
            let id = `s${i}-${k}-${j}-${m}`, at = t + j * dt / x.ratchet;
            this.send(i, n + trans, x.vel, id, at);
            if (p.seq.steps[(index + 1) % p.seq.length].tie && j === x.ratchet - 1) ids.push(id);
            else this.off(i, id, at + x.gate * dt / x.ratchet);
          }
          if (ids.length) this.last[i] = ids;
          if (x.mod) this.audio.msg({ type: "step", i, dest: p.seq.dest, value: x.mod, at: t });
          else this.audio.msg({ type: "step", i, dest: p.seq.dest, value: 0, at: t });
        } else {
          let a = p.arp;
          if (a.pattern !== "Order") h.sort((x2, y) => a.pattern === "Down" ? y.n - x2.n : x2.n - y.n);
          let notes = Array.from({ length: a.oct }, (_, o) => h.map((x2) => ({ n: x2.n + o * 12, v: x2.v }))).flat();
          if (a.octOrder === "Per Note") notes.sort((x2, y) => x2.n % 12 - y.n % 12 || x2.n - y.n);
          if (a.dir.startsWith("Down")) notes.reverse();
          if (a.dir.includes("/")) notes = notes.concat([...notes].reverse().slice(a.turn === "Once" ? 1 : 0, a.turn === "Once" ? -1 : void 0));
          let idx = k % notes.length;
          if (a.pattern.startsWith("Random")) {
            idx = Math.floor(Math.random() * notes.length);
            if (a.pattern === "Random No Repeat" && idx === this.rand && notes.length > 1) idx = (idx + 1) % notes.length;
            this.rand = idx;
          }
          let x = notes[idx], id = "a" + i + "-" + k;
          this.send(i, x.n, x.v, id, t);
          this.off(i, id, t + dt * a.gate);
          this.draw(i, k % 16, t - now);
        }
      }
    });
  }
};

// presets.js
var osc = () => ({ oct: 0, tune: 0, beat: 0, track: 100, reset: true, shape: "Triangle", angle: 0.18, pw: 0.5, mix: 0.12, sync: 0, pitchLfo: 0, pitchEg: 0, waveLfo: 0 });
var eg = (attack, decay, sustain, release2) => ({ delay: 0, attack, hold: 0, decay, sustain, release: release2, ac: 0, dc: 0, rc: 0, scale: 100, vel: 0, sync: false, div: 1, loop: false, latch: false });
function part(i) {
  return { enabled: i === 0, mode: "Poly", limit: 8, steal: "Oldest Note", priority: "Last", legato: true, unison: 3, detune: 24, variance: 3, low: 12, high: 127, channel: i + 1, glide: 0, curve: "Constant Time", glideLegato: false, gated: false, gliss: false, osc: [osc(), { ...osc(), beat: 0.8 }, { ...osc(), oct: -1 }], fm: 0, fmRoute: "1\u21922", ring: "1\xD72", noise: "Red + White", color: 0.4, noiseAttack: 0.01, noiseRelease: 0.12, noiseSustain: true, channels: [0.72, 0.32, 0.14, 0, 0, 0].map((level) => ({ level, sv: true, lad: true })), sv: { cut: 3600, res: 1, mode: "LP", space: 0, series: false }, lad: { cut: 1800, res: 2, mode: "LP", slope: 4 }, linked: false, keytrack: 40, series: false, blend: 0.77, egDepth: 0.55, cutLfo: 0, cutOsc: 0, env: [eg(0.02, 0.45, 0.27, 0.35), eg(0.025, 0.32, 0.74, 0.42), eg(0.05, 0.42, 0.32, 0.4)], lfo: Array.from({ length: 4 }, (_, j) => ({ rate: 0.3 + j * 0.45, range: "Medium", shape: "Tri / Sine", var: 0.7, phase: 0, sync: false, div: 1, uni: false, reset: false, delay: 0, fade: 0, out: 0, repeats: 0, smooth: 0 })), routes: [], level: 0.8, pan: 0, spread: 0.42, fx: "Off", ctrl1: 0.32, ctrl2: 0.28, send1: 0.12, send2: 0, arp: { on: false, oct: 1, dir: "Up", pattern: "Up", octOrder: "Interleaved", turn: "Once", gate: 0.58, swing: true }, seq: { on: false, length: 16, once: false, trigger: false, transpose: "Off", dest: "lad.cut", steps: Array.from({ length: 64 }, (_, k) => ({ notes: k < 16 && k % 2 === 0 ? [[48, 55, 60], [48], [51, 58], [55], [46, 53, 58], [46], [50, 57], [55]][k / 2] : [], vel: 0.8, gate: 0.65, tie: false, rest: false, ratchet: 1, mod: 0 })) } };
}
function init4() {
  return { name: "Velvet Horizon", bpm: 112, swing: 50, volume: 0.7, width: 100, master1: "Hall", master2: "Off", bus: "Stereo", morph: 0, parts: [0, 1, 2].map(part) };
}
var data = [["Velvet Horizon", "Single"], ["Walnut Strings", "Layer", 0.48, 1900, "Ensemble"], ["Solar Sync", "Single", 0.013, 4300, "Tape Delay"], ["Substructure", "Single", 5e-3, 630, "Off"], ["Glass Current", "Single", 0.02, 2800, "Ping-Pong Delay"], ["Amber Circuit", "Multi", 8e-3, 2400, "Stereo Delay"], ["Night Divide", "Split", 0.07, 1300, "Chorus"], ["Violet Bloom", "Layer", 0.72, 4800, "Dual Chorus"], ["Lunar Choir", "Layer", 0.88, 2700, "Ensemble"], ["Tidal Resonance", "Single", 0.14, 680, "3-Band Resonator"], ["Dust Relay", "Single", 8e-3, 5300, "Bit Crusher"], ["Orbit Foundry", "Multi", 0.032, 3400, "6-Stage Phaser"], ["Black Walnut", "Split", 0.21, 1100, "Flanger"], ["Event Horizon", "Layer", 0.8, 3200, "Tape Delay"]];
var factory = data.map(([name, type, a, cut, fx], i) => {
  let s2 = init4(), [p, b, c] = s2.parts;
  s2.name = name;
  s2.type = type;
  if (i) {
    p.env[1].attack = a;
    p.lad.cut = cut;
    p.fx = fx;
    p.osc[0].angle = i % 3 * 0.22;
    p.osc[1].mix = i % 4 * 0.24;
  }
  if (type !== "Single") {
    b.enabled = true;
    b.osc[0].oct = type === "Split" ? -1 : 1;
    b.level = 0.46;
    b.pan = -0.33;
    b.lad.cut = cut * 0.65;
    b.env[1].attack = a * 1.5;
  }
  if (type === "Split") {
    b.high = 59;
    p.low = 60;
  }
  if (type === "Multi") {
    c.enabled = true;
    c.level = 0.31;
    c.osc[0].oct = -1;
    b.arp.on = true;
    b.arp.oct = 2;
  }
  if (i === 2) {
    p.osc[1].sync = 1;
    p.osc[1].tune = 7;
    p.channels[1].level = 0.74;
  }
  if (i === 3) {
    p.mode = "Mono";
    p.fm = 0.21;
    p.glide = 0.09;
  }
  if (i === 4) {
    p.arp.on = true;
    p.arp.oct = 3;
    p.arp.pattern = "Random No Repeat";
  }
  if (i === 8 || i === 13) {
    s2.master1 = i === 8 ? "Shimmer" : "Blackhole";
    p.send1 = 0.55;
  }
  return s2;
});

// expansion.js - 25 Nexus-inspired EDM presets: rave leads, rich pads and EDM plucks.
// Every entry starts from the init patch and lists only what differs from it, one
// object per layer. The same data is mirrored in ../json/bhar-synth.json.
function tweak(target, patch) {
  for (const k in patch) {
    const v = patch[k];
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object") tweak(target[k], v);
    else target[k] = v;
  }
  return target;
}
var SAW = (tune = 0, oct = 0, more) => ({ shape: "Saw", angle: 0, mix: 0, pw: 0.5, tune, oct, beat: 0, reset: false, ...more });
var PULSE = (tune = 0, oct = 0, pw = 0.5, more) => ({ shape: "Saw", angle: 0, mix: 1, pw, tune, oct, beat: 0, reset: false, ...more });
var TRI = (tune = 0, oct = 0, more) => ({ shape: "Triangle", angle: 0.5, mix: 0, pw: 0.5, tune, oct, beat: 0, reset: true, ...more });
var EG = (attack, decay, sustain, release2, more) => ({ attack, decay, sustain, release: release2, ...more });
var MIX = (...levels) => Object.fromEntries(levels.map((level, i) => [i, { level }]));
var ROUTE = (source, dest, amount, controller = "Constant", transform = "None") => ({ source, controller, dest, amount, transform });
// performance mappings shared by the bank: MOD wheel, pad Y and pad X always do something musical
var VIBRATO = (amount = 0.05) => [0, 1, 2].map((i) => ROUTE("LFO 1", `osc.${i}.tune`, amount, "Mod Wheel"));
var CUTOFF = (source, amount) => [ROUTE(source, "sv.cut", amount), ROUTE(source, "lad.cut", amount)];
var SPREAD = (amount = 0.035) => [ROUTE("Pad X", "osc.1.tune", amount), ROUTE("Pad X", "osc.2.tune", -amount)];
// CTRL 1 value that puts an insert delay on a note value (in beats) at the patch tempo
var ECHO = (bpm, beats) => +Math.min(1, Math.max(0, (60 / bpm * beats - 0.09) / 0.65)).toFixed(2);
var HELD = (chord) => [chord, ...Array(14).fill("-"), 0];
var RIFFS = {
  anthem: [69, 0, 69, 72, 0, 69, 0, 76, 0, 74, 0, 72, 74, 0, 72, 0],
  mono: [45, 0, 45, 57, 0, 45, 48, 0, 45, 0, 52, 0, 50, 48, 45, 43],
  stab: [57, 0, 0, 57, 0, 0, 57, 0, 0, 57, 0, 0, 60, 0, 55, 0],
  chords: [[45, 57, 60, 64], [41, 57, 60, 65], [48, 55, 60, 64], [43, 55, 59, 62]].flatMap(HELD),
  arp: [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]].flatMap(([a, b, c]) => [a, b, c, a + 12, b, c, a + 12, b, a, b, c, a + 12, b, c, a + 12, c]),
  bounce: [69, 0, 0, 72, 0, 0, 76, 0, 69, 0, 0, 74, 0, 72, 0, 0]
};
function riff(p, list, gate = 0.6) {
  p.seq.length = list.length;
  p.seq.steps.forEach((x, k) => {
    const v = k < list.length ? list[k] : 0;
    x.notes = v && v !== "-" ? [].concat(v) : [];
    x.tie = v === "-";
    x.gate = gate;
  });
}
function patch(name, type, bpm, global, ...layers) {
  const s2 = tweak(init4(), { name, type, bpm, ...global });
  layers.forEach(({ riff: r, gate, ...rest }, i) => {
    const p = tweak(s2.parts[i], rest);
    p.enabled = true;
    if (r) riff(p, RIFFS[r], gate);
  });
  return s2;
}
var LEAD = "Rave Lead", PAD = "Rich Pad", PLUCK = "EDM Pluck";
var expansion = [
  // ---- rave leads ---------------------------------------------------------
  patch("Hyper Anthem", LEAD, 140, { master1: "Hall", width: 125 }, {
    variance: 4, spread: 0.7, level: 0.58,
    osc: { 0: SAW(0), 1: SAW(0.14), 2: SAW(-0.24) }, channels: MIX(0.6, 0.58, 0.58),
    sv: { cut: 7000, res: 1 }, lad: { cut: 9000, res: 0.5 }, blend: 0.15, keytrack: 50, egDepth: 0.25,
    env: { 0: EG(2e-3, 0.5, 0.5, 0.3), 1: EG(4e-3, 0.35, 0.82, 0.28) }, lfo: { 0: { rate: 5.6 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
    fx: "Stereo Delay", ctrl1: ECHO(140, 0.75), ctrl2: 0.22, send1: 0.26, riff: "anthem", gate: 0.7
  }, {
    variance: 5, spread: 0.9, level: 0.4,
    osc: { 0: SAW(0.09, 1), 1: SAW(-0.15, 1), 2: SAW(0.27) }, channels: MIX(0.45, 0.45, 0.5),
    sv: { cut: 9500, res: 0.8 }, blend: 0.1, keytrack: 50, egDepth: 0.2,
    env: { 0: EG(2e-3, 0.5, 0.5, 0.3), 1: EG(4e-3, 0.35, 0.82, 0.28) }, lfo: { 0: { rate: 5.6 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35)],
    fx: "Chorus", ctrl1: 0.3, ctrl2: 0.45, send1: 0.3, riff: "anthem", gate: 0.7
  }),
  patch("Hoover Riot", LEAD, 150, { master1: "Plate", width: 115 }, {
    mode: "Unison", unison: 3, limit: 6, detune: 32, variance: 2, glide: 0.07, spread: 0.6, level: 1,
    osc: { 0: SAW(0, 0, { pitchEg: -4 }), 1: PULSE(0, -1, 0.35, { waveLfo: 0.28, pitchEg: -4 }), 2: SAW(0.05, 1, { mix: 0.4, pitchEg: -4 }) },
    channels: MIX(0.6, 0.7, 0.4), sv: { cut: 6000 }, lad: { cut: 5200, res: 1.5 }, blend: 0.75, egDepth: 0.2,
    env: { 0: EG(2e-3, 0.4, 0.6, 0.25), 1: EG(0.012, 0.3, 0.85, 0.22), 2: EG(1e-3, 0.16, 0, 0.1, { dc: -0.3 }) },
    lfo: { 0: { rate: 5.4 }, 2: { rate: 3.1, var: 1 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "osc.1.pw", 0.3)],
    fx: "Ensemble", ctrl1: 0.55, ctrl2: 0.62, send1: 0.2, riff: "mono", gate: 0.85
  }),
  patch("Warehouse Stab", LEAD, 145, { master1: "Plate", width: 110 }, {
    limit: 6, variance: 5, spread: 0.5, level: 1,
    osc: { 0: SAW(0), 1: SAW(3, 0, { beat: 0.6 }), 2: SAW(7, 0, { beat: -0.5 }) }, channels: MIX(0.75, 0.7, 0.7),
    lad: { cut: 900, res: 3.2 }, sv: { cut: 1400 }, blend: 0.85, keytrack: 55, egDepth: 0.62,
    env: { 0: EG(1e-3, 0.34, 0.2, 0.2, { dc: -0.4, vel: 0.3 }), 1: EG(1e-3, 0.32, 0.25, 0.16) },
    routes: [...CUTOFF("Mod Wheel", 0.3), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "BBD Delay", ctrl1: ECHO(145, 0.75), ctrl2: 0.2, send1: 0.22, riff: "stab", gate: 0.5
  }),
  patch("Laser Sync", LEAD, 138, { master1: "Hall", width: 110 }, {
    mode: "Mono", glide: 0.06, spread: 0.1, level: 1,
    osc: { 0: SAW(0, 0, { reset: true, pitchLfo: 0.12 }), 1: SAW(5, 1, { reset: true, sync: 1, pitchEg: 14 }), 2: PULSE(0, -1, 0.5, { pitchLfo: 0.12 }) },
    channels: MIX(0.35, 1, 0.45), sv: { cut: 8000 }, lad: { cut: 6500, res: 1.2 }, blend: 0.5, egDepth: 0.15,
    env: { 0: EG(2e-3, 0.4, 0.6, 0.25), 1: EG(3e-3, 0.3, 0.8, 0.2), 2: EG(1e-3, 0.55, 0.25, 0.3) },
    lfo: { 0: { rate: 5.6, delay: 0.3, fade: 0.4 } },
    routes: [ROUTE("Mod Wheel", "osc.1.tune", 0.8), ROUTE("Pad X", "osc.1.tune", 0.4), ...CUTOFF("Pad Y", 0.35)],
    fx: "Tape Delay", ctrl1: ECHO(138, 0.75), ctrl2: 0.24, send1: 0.22, riff: "mono", gate: 0.85
  }),
  patch("Acid Screech", LEAD, 136, { master1: "Room", width: 100, volume: 0.85 }, {
    mode: "Mono", glide: 0.05, glideLegato: true, spread: 0, level: 1,
    osc: { 0: SAW(0, 0, { reset: true }), 1: PULSE(0, 0, 0.5, { reset: true }), 2: TRI(0, -1) }, channels: MIX(1, 1, 0.8),
    lad: { cut: 700, res: 6.5 }, sv: { cut: 700, res: 3 }, blend: 0.8, keytrack: 30, egDepth: 0.7,
    env: { 0: EG(1e-3, 0.32, 0.25, 0.2, { dc: -0.4, vel: 0.5 }), 1: EG(2e-3, 0.25, 0.7, 0.1) },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.45), ROUTE("Pad X", "lad.res", 0.2)],
    fx: "Tape Delay", ctrl1: ECHO(136, 0.75), ctrl2: 0.18, send1: 0.12, riff: "mono", gate: 0.9
  }),
  patch("Festival Saw", LEAD, 128, { master1: "Hall", width: 130 }, {
    mode: "Unison", unison: 4, limit: 8, detune: 26, variance: 3, glide: 0.09, curve: "Exponential", spread: 0.85, level: 1,
    osc: { 0: SAW(0), 1: SAW(-0.08), 2: SAW(0.05, 1) }, channels: MIX(0.75, 0.75, 0.45),
    sv: { cut: 8500, res: 1 }, lad: { cut: 9000, res: 0.5 }, blend: 0.2, keytrack: 50, egDepth: 0.2,
    env: { 0: EG(2e-3, 0.5, 0.55, 0.3), 1: EG(5e-3, 0.4, 0.85, 0.3) }, lfo: { 0: { rate: 5.5 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
    fx: "Ping-Pong Delay", ctrl1: ECHO(128, 0.75), ctrl2: 0.25, send1: 0.3, riff: "anthem", gate: 0.8
  }),
  patch("Dutch Square", LEAD, 128, { master1: "Plate", width: 105 }, {
    mode: "Mono", legato: false, glide: 0.11, spread: 0.1, level: 1,
    osc: { 0: PULSE(0, 1, 0.5, { reset: true, pitchEg: 5 }), 1: SAW(-0.06, 0, { reset: true, pitchEg: 5 }), 2: PULSE(0, 2, 0.5, { reset: true }) },
    channels: MIX(1, 0.6, 0.3), sv: { cut: 5000 }, lad: { cut: 4200, res: 2.5 }, blend: 0.6, egDepth: 0.3,
    env: { 0: EG(1e-3, 0.18, 0.4, 0.15), 1: EG(1e-3, 0.2, 0.75, 0.09), 2: EG(1e-3, 0.05, 0, 0.05) }, lfo: { 0: { rate: 6 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "osc.0.pw", 0.35)],
    fx: "Stereo Delay", ctrl1: ECHO(128, 0.5), ctrl2: 0.18, send1: 0.16, riff: "bounce", gate: 0.75
  }),
  ...[0].map(() => {
    // sixteenth-note trance gate; the MOD wheel dissolves it into a sustained chord
    const gate = { 3: { shape: "Pulse", var: 0.5, sync: true, div: 0.25, reset: true, smooth: 0.9, rate: 9.2 } };
    const chop = (depth) => [ROUTE("LFO 4", "level", depth), ROUTE("LFO 4", "level", -depth, "Mod Wheel")];
    const eg = { 0: EG(0.02, 0.6, 0.6, 0.4), 1: EG(0.02, 0.4, 0.9, 0.35) };
    return patch("Trance Gate 138", LEAD, 138, { master1: "Hall", width: 130 }, {
      variance: 4, spread: 0.75, level: 0.3,
      osc: { 0: SAW(0), 1: SAW(0.13), 2: SAW(-0.21) }, channels: MIX(0.6, 0.58, 0.58),
      sv: { cut: 6000, res: 1.2 }, blend: 0.15, keytrack: 50, egDepth: 0.2, env: eg, lfo: gate,
      routes: [...chop(0.28), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
      fx: "Ping-Pong Delay", ctrl1: ECHO(138, 0.75), ctrl2: 0.3, send1: 0.3, riff: "chords"
    }, {
      variance: 5, spread: 0.9, level: 0.2,
      osc: { 0: SAW(0.08, 1), 1: SAW(-0.14, 1), 2: SAW(0.25) }, channels: MIX(0.45, 0.45, 0.5),
      sv: { cut: 8000, res: 0.8 }, blend: 0.1, keytrack: 50, egDepth: 0.2, env: eg, lfo: gate,
      routes: [...chop(0.19), ...CUTOFF("Pad Y", 0.35)],
      fx: "Chorus", ctrl1: 0.3, ctrl2: 0.4, send1: 0.3, riff: "chords"
    });
  }),
  patch("Power Fifths", LEAD, 132, { master1: "Plate", width: 120 }, {
    variance: 4, spread: 0.6, level: 0.8,
    osc: { 0: SAW(0), 1: SAW(7, 0, { beat: 0.7 }), 2: SAW(-0.11) }, channels: MIX(0.6, 0.45, 0.55),
    sv: { cut: 4200 }, lad: { cut: 3200, res: 2 }, blend: 0.55, keytrack: 50, egDepth: 0.45,
    env: { 0: EG(2e-3, 0.4, 0.35, 0.3), 1: EG(3e-3, 0.5, 0.7, 0.25) }, lfo: { 0: { rate: 5.5 } },
    routes: [...VIBRATO(), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "Flanger", ctrl1: 0.3, ctrl2: 0.4, send1: 0.25, riff: "anthem", gate: 0.7
  }),

  // ---- rich pads ----------------------------------------------------------
  patch("Cathedral Saws", PAD, 120, { master1: "Hall", master2: "Shimmer", width: 140 }, {
    variance: 6, spread: 0.9, level: 0.55,
    osc: { 0: SAW(0), 1: SAW(0.12), 2: SAW(-0.17) }, channels: MIX(0.55, 0.55, 0.55),
    sv: { cut: 2400, res: 0.8, series: true }, blend: 0.1, keytrack: 45, egDepth: 0.3, cutLfo: 0.08,
    env: { 0: EG(1.2, 2, 0.6, 2.5), 1: EG(0.9, 1.5, 0.85, 2.6) }, lfo: { 1: { rate: 0.13, range: "Low" } },
    routes: [...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
    fx: "Ensemble", ctrl1: 0.22, ctrl2: 0.55, send1: 0.45, send2: 0.15, riff: "chords"
  }, {
    variance: 7, spread: 1, level: 0.4,
    osc: { 0: SAW(0.07, 1), 1: SAW(-0.1, 1), 2: TRI(0, -1) }, channels: MIX(0.35, 0.35, 0.45),
    sv: { cut: 3200, res: 0.8, series: true }, blend: 0.1, keytrack: 45, egDepth: 0.25,
    env: { 0: EG(1.6, 2, 0.6, 3), 1: EG(1.4, 1.5, 0.85, 3) },
    routes: [...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35)],
    fx: "12-Stage Phaser", ctrl1: 0.12, ctrl2: 0.3, send1: 0.4, send2: 0.25, riff: "chords"
  }),
  patch("PWM Velvet", PAD, 110, { master1: "Plate", width: 125 }, {
    variance: 5, spread: 0.8, level: 0.5,
    osc: { 0: PULSE(0, 0, 0.5, { waveLfo: 0.3 }), 1: PULSE(0.08, 0, 0.42, { waveLfo: -0.25 }), 2: PULSE(-0.06, -1, 0.5, { waveLfo: 0.18 }) },
    channels: MIX(0.5, 0.5, 0.45), sv: { cut: 2200 }, lad: { cut: 1500, res: 1.2 }, blend: 0.8, keytrack: 50, egDepth: 0.35,
    env: { 0: EG(0.8, 1.6, 0.55, 1.8), 1: EG(0.5, 1, 0.9, 1.8) }, lfo: { 2: { rate: 0.55, var: 1 } },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "osc.0.pw", 0.3), ROUTE("Pad X", "osc.1.pw", -0.3)],
    fx: "Ensemble", ctrl1: 0.3, ctrl2: 0.5, send1: 0.4, riff: "chords"
  }),
  patch("Shimmer Halo", PAD, 100, { master1: "Shimmer", master2: "Hall", width: 150 }, {
    variance: 8, spread: 1, level: 1,
    osc: { 0: SAW(0, 1), 1: SAW(0.1, 1), 2: TRI(0, 0) }, channels: { ...MIX(0.9, 0.9, 0.9), 4: { level: 0.1 } },
    noise: "White + Purple", color: 0.6, noiseAttack: 1.2, noiseRelease: 2,
    sv: { cut: 2600, res: 2, mode: "BP", space: 40 }, lad: { cut: 5000, res: 0.5 }, blend: 0.35, keytrack: 60, egDepth: 0.2,
    env: { 0: EG(2, 3, 0.7, 3), 1: EG(1.6, 2, 0.8, 3.5) }, lfo: { 1: { rate: 0.09, range: "Low" } },
    routes: [ROUTE("LFO 2", "sv.cut", 0.08), ...CUTOFF("Mod Wheel", 0.35), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "sv.res", 0.2)],
    fx: "Dual Chorus", ctrl1: 0.2, ctrl2: 0.5, send1: 0.65, send2: 0.2, riff: "chords"
  }),
  patch("Choir Of Glass", PAD, 96, { master1: "Hall", width: 130 }, {
    variance: 6, spread: 0.8, level: 0.8,
    osc: { 0: SAW(0, 0, { pitchLfo: 0.08 }), 1: PULSE(0.06, 0, 0.3, { waveLfo: 0.15, pitchLfo: 0.08 }), 2: SAW(-0.08, 1, { pitchLfo: 0.08 }) },
    channels: { ...MIX(0.5, 0.45, 0.3), 4: { level: 0.08 } }, noise: "White + Purple", color: 0.4, noiseAttack: 0.3, noiseRelease: 1,
    sv: { cut: 3200 }, lad: { cut: 2600, res: 1 }, blend: 0.7, keytrack: 50, egDepth: 0.2,
    env: { 0: EG(0.6, 1.2, 0.7, 1.6), 1: EG(0.45, 1.2, 0.85, 1.6) },
    lfo: { 0: { rate: 5.2, delay: 0.5, fade: 0.8 }, 2: { rate: 0.4, var: 1 } },
    routes: [...CUTOFF("Mod Wheel", 0.3), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "osc.1.pw", 0.3)],
    fx: "3-Band Resonator", ctrl1: 0.5, ctrl2: 0.6, send1: 0.5, riff: "chords"
  }),
  ...[0].map(() => {
    // quarter-note "sidechain" pump: LFO 4 ducks the level at every beat and lets it swell back
    const pump = { 3: { shape: "Saw / Ramp", var: 0, sync: true, div: 1, uni: true, reset: true, smooth: 0.85, rate: 2.1 } };
    const duck = [ROUTE("LFO 4", "level", 0.72), ROUTE("LFO 4", "level", 0.72)];
    return patch("Sidechain Sunrise", PAD, 126, { master1: "Hall", width: 135 }, {
      variance: 5, spread: 0.85, level: 0.06,
      osc: { 0: SAW(0), 1: SAW(0.13), 2: SAW(-0.2) }, channels: MIX(0.36, 0.36, 0.36),
      sv: { cut: 3000, res: 1, series: true }, blend: 0.1, keytrack: 50, egDepth: 0.2,
      env: { 0: EG(0.4, 1.2, 0.7, 1.4), 1: EG(0.25, 1, 0.9, 1.4) }, lfo: pump,
      routes: [...duck, ...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
      fx: "Chorus", ctrl1: 0.3, ctrl2: 0.5, send1: 0.4, riff: "chords"
    }, {
      variance: 6, spread: 1, level: 0.04,
      osc: { 0: SAW(0.08, 1), 1: SAW(-0.12, 1), 2: SAW(0.22, -1) }, channels: MIX(0.25, 0.25, 0.32),
      sv: { cut: 3600, res: 1, series: true }, blend: 0.1, keytrack: 50, egDepth: 0.2,
      env: { 0: EG(0.4, 1.2, 0.7, 1.4), 1: EG(0.25, 1, 0.9, 1.4) }, lfo: pump,
      routes: [...duck, ...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35)],
      fx: "Stereo Delay", ctrl1: ECHO(126, 1), ctrl2: 0.2, send1: 0.4, riff: "chords"
    });
  }),
  patch("Silk Strings", PAD, 118, { master1: "Hall", width: 130 }, {
    variance: 5, spread: 0.8, level: 1, series: true,
    osc: { 0: SAW(0, 0, { pitchLfo: 0.07 }), 1: SAW(0.09, 1, { pitchLfo: 0.07 }), 2: SAW(-0.1, 0, { pitchLfo: 0.07 }) },
    channels: { 0: { level: 0.55, lad: false }, 1: { level: 0.4, lad: false }, 2: { level: 0.55, lad: false } },
    sv: { cut: 160, res: 0.5, mode: "HP" }, lad: { cut: 4800, res: 0.6, slope: 2 }, blend: 1, keytrack: 40, egDepth: 0.15,
    env: { 0: EG(0.3, 1, 0.7, 0.9), 1: EG(0.16, 0.8, 0.9, 0.9) }, lfo: { 0: { rate: 5.4, delay: 0.4, fade: 0.6 } },
    routes: [ROUTE("Mod Wheel", "lad.cut", 0.3), ROUTE("Pad Y", "lad.cut", 0.35), ...SPREAD()],
    fx: "Ensemble", ctrl1: 0.45, ctrl2: 0.6, send1: 0.4, riff: "chords"
  }),
  patch("Blackhole Drift", PAD, 90, { master1: "Blackhole", master2: "Plate", width: 150 }, {
    variance: 7, spread: 0.6, level: 0.85, ring: "2\xD73",
    osc: { 0: SAW(0, -1), 1: PULSE(0.07, 0, 0.4, { waveLfo: 0.3 }), 2: TRI(7, 0, { beat: 0.3, reset: false }) },
    channels: { ...MIX(0.55, 0.5, 0.35), 3: { level: 0.18 } },
    sv: { cut: 900 }, lad: { cut: 520, res: 3 }, blend: 0.9, keytrack: 35, egDepth: 0.35, cutLfo: 0.22,
    env: { 0: EG(3, 4, 0.5, 4), 1: EG(1.8, 2, 0.85, 4.5) },
    lfo: { 1: { rate: 0.07, range: "Slow" }, 2: { rate: 0.21, range: "Low", var: 1 }, 3: { rate: 0.11, range: "Low" } },
    routes: [ROUTE("LFO 4", "pan", 0.4), ROUTE("Mod Wheel", "lad.cut", 0.5), ROUTE("Pad Y", "lad.cut", 0.4), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "12-Stage Phaser", ctrl1: 0.1, ctrl2: 0.45, send1: 0.6, send2: 0.15, riff: "chords"
  }),
  patch("Glass Aurora", PAD, 105, { master1: "Shimmer", master2: "Hall", width: 140 }, {
    variance: 2, spread: 0.7, level: 0.85, fm: 0.32,
    osc: { 0: TRI(0, 0), 1: TRI(0, 1), 2: TRI(0, 2, { beat: 1.1 }) }, channels: MIX(0.1, 0.6, 0.2),
    sv: { cut: 6000, res: 0.5 }, blend: 0, keytrack: 30, egDepth: 0.1,
    env: { 0: EG(1e-3, 1.5, 0.3, 2), 1: EG(0.01, 2.2, 0.25, 2.8, { dc: -0.3 }), 2: EG(1e-3, 1.2, 0.1, 1.5) },
    routes: [ROUTE("Mod EG", "fm", 0.35), ROUTE("Mod Wheel", "fm", 0.3), ...CUTOFF("Pad Y", 0.35)],
    fx: "Ping-Pong Delay", ctrl1: ECHO(105, 0.75), ctrl2: 0.3, send1: 0.5, riff: "chords"
  }, {
    variance: 6, spread: 0.9, level: 0.6,
    osc: { 0: SAW(0), 1: SAW(0.11), 2: SAW(-0.14, 1) }, channels: MIX(0.45, 0.45, 0.4),
    sv: { cut: 1800, res: 0.8, series: true }, blend: 0.1, keytrack: 45, egDepth: 0.25,
    env: { 0: EG(1.6, 2, 0.6, 3), 1: EG(1.4, 2, 0.8, 3) },
    routes: [...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35), ...SPREAD()],
    fx: "Ensemble", ctrl1: 0.25, ctrl2: 0.5, send1: 0.3, send2: 0.3, riff: "chords"
  }),

  // ---- EDM plucks ---------------------------------------------------------
  patch("Trance Pluck 138", PLUCK, 138, { master1: "Plate", width: 125 }, {
    variance: 4, spread: 0.7, level: 0.75,
    osc: { 0: SAW(0), 1: SAW(0.13), 2: SAW(-0.19) }, channels: MIX(0.6, 0.6, 0.6),
    sv: { cut: 520, res: 2.2, series: true }, blend: 0.1, keytrack: 70, egDepth: 0.85,
    env: { 0: EG(1e-3, 0.45, 0.12, 0.3, { dc: -0.5, vel: 0.35 }), 1: EG(1e-3, 0.55, 0.1, 0.32, { dc: -0.3 }) },
    routes: [...CUTOFF("Mod Wheel", 0.5), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "sv.res", 0.25)],
    fx: "Ping-Pong Delay", ctrl1: ECHO(138, 0.75), ctrl2: 0.32, send1: 0.28, riff: "arp", gate: 0.5
  }, {
    variance: 5, spread: 0.9, level: 0.45,
    osc: { 0: SAW(0.1, 1), 1: SAW(-0.08, 1), 2: PULSE(0, 0, 0.5) }, channels: MIX(0.5, 0.5, 0.35),
    sv: { cut: 640, res: 1.6, series: true }, blend: 0.1, keytrack: 70, egDepth: 0.8,
    env: { 0: EG(1e-3, 0.4, 0.1, 0.28, { dc: -0.5, vel: 0.35 }), 1: EG(1e-3, 0.5, 0.08, 0.3, { dc: -0.3 }) },
    routes: [...CUTOFF("Mod Wheel", 0.5), ...CUTOFF("Pad Y", 0.35)],
    fx: "Chorus", ctrl1: 0.3, ctrl2: 0.4, send1: 0.3, riff: "arp", gate: 0.5
  }),
  patch("Tropic Marimba", PLUCK, 110, { master1: "Room", width: 110 }, {
    variance: 1, spread: 0.35, level: 0.6,
    osc: { 0: TRI(0, 0), 1: TRI(0, 2, { beat: 0.4 }), 2: TRI(0, -1) }, channels: { ...MIX(0.7, 0, 0.3), 4: { level: 0.12 } },
    noise: "Red + White", color: 0.7, noiseAttack: 1e-3, noiseRelease: 0.02, noiseSustain: false,
    sv: { cut: 2200, res: 0.8 }, blend: 0, keytrack: 80, egDepth: 0.5,
    env: { 0: EG(1e-3, 0.15, 0.1, 0.2, { vel: 0.3 }), 1: EG(1e-3, 0.75, 0, 0.4, { dc: -0.4 }), 2: EG(1e-3, 0.09, 0, 0.08) },
    routes: [ROUTE("Mod EG", "channels.1.level", 0.5), ...CUTOFF("Mod Wheel", 0.4), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "fm", 0.3)],
    fx: "Stereo Delay", ctrl1: ECHO(110, 0.75), ctrl2: 0.16, send1: 0.3, riff: "bounce", gate: 0.5
  }),
  patch("Mainstage Pluck", PLUCK, 128, { master1: "Hall", width: 130 }, {
    variance: 4, spread: 0.6, level: 0.85,
    osc: { 0: SAW(0), 1: PULSE(0.08, 0, 0.5), 2: SAW(-0.12, 1) }, channels: MIX(0.6, 0.45, 0.45),
    sv: { cut: 700, res: 1.5 }, lad: { cut: 500, res: 2.5 }, blend: 0.6, keytrack: 65, egDepth: 0.8,
    env: { 0: EG(1e-3, 0.5, 0.12, 0.3, { dc: -0.5, vel: 0.3 }), 1: EG(1e-3, 0.6, 0.15, 0.4, { dc: -0.25 }) },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "Stereo Delay", ctrl1: ECHO(128, 1), ctrl2: 0.26, send1: 0.42, riff: "arp", gate: 0.55
  }, {
    variance: 4, spread: 0.8, level: 0.5,
    osc: { 0: SAW(0.06, -1), 1: SAW(-0.07, 0), 2: TRI(0, -1) }, channels: MIX(0.5, 0.45, 0.4),
    sv: { cut: 520, res: 1 }, lad: { cut: 380, res: 1.5 }, blend: 0.6, keytrack: 65, egDepth: 0.75,
    env: { 0: EG(1e-3, 0.45, 0.1, 0.28, { dc: -0.5, vel: 0.3 }), 1: EG(1e-3, 0.55, 0.12, 0.38, { dc: -0.25 }) },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35)],
    fx: "Chorus", ctrl1: 0.3, ctrl2: 0.35, send1: 0.3, riff: "arp", gate: 0.55
  }),
  patch("Crystal Bell", PLUCK, 120, { master1: "Shimmer", master2: "Plate", width: 135 }, {
    variance: 1, spread: 0.6, level: 0.9, limit: 10,
    // OSC 1 sits at 3.5x the note; ring-modulating it with OSC 2 adds the 2.5x and 4.5x bell partials
    osc: { 0: TRI(-2.31, 2), 1: TRI(0, 0), 2: TRI(0, 1, { beat: 0.8 }) }, channels: { ...MIX(0, 0.65, 0.16), 3: { level: 0.1 } },
    sv: { cut: 9000, res: 0.5 }, blend: 0, keytrack: 0, egDepth: 0,
    env: { 1: EG(1e-3, 1.6, 0, 1.8, { dc: -0.45, rc: -0.3 }), 2: EG(1e-3, 0.7, 0, 0.7, { dc: -0.4 }) },
    routes: [ROUTE("Mod EG", "channels.3.level", 0.4), ROUTE("Mod Wheel", "fm", 0.5), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "osc.0.tune", 0.3)],
    fx: "Ping-Pong Delay", ctrl1: ECHO(120, 0.75), ctrl2: 0.28, send1: 0.45, send2: 0.2, riff: "bounce", gate: 0.5
  }),
  patch("Deep Chord Pluck", PLUCK, 124, { master1: "Plate", width: 115 }, {
    limit: 6, variance: 4, spread: 0.5, level: 1,
    osc: { 0: SAW(0, 0, { mix: 0.3 }), 1: SAW(3, 0, { mix: 0.3, beat: 0.4 }), 2: SAW(7, 0, { mix: 0.3, beat: -0.3 }) },
    channels: MIX(1, 0.9, 0.9), lad: { cut: 700, res: 2.4 }, sv: { cut: 700, res: 2 }, blend: 0.6, keytrack: 40, egDepth: 0.7,
    env: { 0: EG(1e-3, 0.45, 0.12, 0.28, { dc: -0.45, vel: 0.4 }), 1: EG(2e-3, 0.5, 0.2, 0.3) },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.4), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "BBD Delay", ctrl1: ECHO(124, 0.75), ctrl2: 0.3, send1: 0.3, riff: "stab", gate: 0.5
  }),
  patch("Arp Runner", PLUCK, 132, { master1: "Plate", width: 125 }, {
    variance: 3, spread: 0.7, level: 0.85,
    osc: { 0: SAW(0), 1: PULSE(0, 0, 0.3), 2: SAW(0.1, 1) }, channels: MIX(0.6, 0.4, 0.4),
    sv: { cut: 1000, res: 1.5 }, lad: { cut: 700, res: 2.8 }, blend: 0.5, keytrack: 60, egDepth: 0.7,
    env: { 0: EG(1e-3, 0.3, 0.1, 0.2, { dc: -0.45 }), 1: EG(1e-3, 0.3, 0.3, 0.2) }, lfo: { 1: { rate: 0.1, range: "Low" } },
    arp: { on: true, oct: 2, dir: "Up/Down", gate: 0.5 },
    routes: [...CUTOFF("LFO 2", 0.12), ...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "lad.res", 0.25)],
    fx: "Ping-Pong Delay", ctrl1: ECHO(132, 0.75), ctrl2: 0.3, send1: 0.28, riff: "chords"
  }),
  patch("Pizzicato Lights", PLUCK, 130, { master1: "Hall", width: 120 }, {
    variance: 3, spread: 0.6, level: 0.9,
    osc: { 0: SAW(0), 1: SAW(0.06, 1), 2: PULSE(0, -1, 0.5) }, channels: { ...MIX(0.6, 0.35, 0.3), 4: { level: 0.1 } },
    noise: "Red + White", color: 0.8, noiseAttack: 1e-3, noiseRelease: 0.03, noiseSustain: false,
    sv: { cut: 500, res: 1, series: true }, blend: 0.1, keytrack: 75, egDepth: 0.75,
    env: { 0: EG(1e-3, 0.2, 0, 0.15, { dc: -0.4, vel: 0.3 }), 1: EG(1e-3, 0.22, 0, 0.18, { dc: -0.3 }) },
    routes: [...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "sv.res", 0.25)],
    fx: "Chorus", ctrl1: 0.3, ctrl2: 0.3, send1: 0.5, riff: "arp", gate: 0.4
  }),
  patch("Neon Rain", PLUCK, 122, { master1: "Hall", master2: "Shimmer", width: 150 }, {
    variance: 3, spread: 1, level: 0.65,
    osc: { 0: PULSE(0, 1, 0.25), 1: SAW(0.1, 0), 2: TRI(0, 2) }, channels: MIX(0.5, 0.5, 0.25),
    sv: { cut: 900, res: 3 }, blend: 0, keytrack: 70, egDepth: 0.7,
    env: { 0: EG(1e-3, 0.28, 0.05, 0.2, { dc: -0.45 }), 1: EG(1e-3, 0.36, 0, 0.28, { dc: -0.3 }) },
    routes: [ROUTE("Random", "sv.cut", 0.15), ...CUTOFF("Mod Wheel", 0.45), ...CUTOFF("Pad Y", 0.35), ROUTE("Pad X", "sv.res", 0.25)],
    fx: "Ping-Pong Delay", ctrl1: ECHO(122, 0.5), ctrl2: 0.42, send1: 0.35, send2: 0.2, riff: "arp", gate: 0.4
  })
];
factory.push(...expansion);

function legacy(x) {
  let s2 = init4(), p = s2.parts[0], m = x.params;
  s2.name = x.name;
  for (let i = 0; i < 3; i++) {
    let o = m["osc" + (i + 1)];
    if (o) {
      p.channels[i].level = o.on ? o.level : 0;
      p.osc[i].oct = Math.round((o.octave - 0.5) * 4);
      p.osc[i].tune = Math.round((o.semitone - 0.5) * 14);
      p.osc[i].angle = o.wtPos || 0;
    }
  }
  if (m.master) s2.volume = m.master.volume;
  return s2;
}

// oscillator.js
function wave(p, s2, a, hz2 = 100) {
  let k = s2 === "Saw" ? Math.min(0.95, Math.max(1e-4, hz2 * (6e-6 + a * 994e-6))) : Math.max(1e-3, Math.min(0.999, 1 - a));
  return p < k ? 2 * p / k - 1 : 1 - 2 * (p - k) / (1 - k);
}

// envelopes.js
var curve = (x, c) => x ** 2 ** (c * 2);
function env(e, t, r = -1, held = 0) {
  let scale = e.scale / 100, a = e.attack * scale, d = e.decay * scale, h = e.hold * scale;
  t -= e.delay * scale;
  if (r >= 0 && !e.latch) return held * (1 - curve(Math.min(1, r / (e.release * scale + 1e-3)), e.rc));
  if (t < 0) return 0;
  if (e.loop) t %= a + d + h + 1e-3;
  if (t < a) return curve(t / a, e.ac);
  t -= a + h;
  return t < 0 ? 1 : t < d ? 1 - (1 - e.sustain) * curve(t / d, e.dc) : e.sustain;
}

// app.js
var clone = (x) => structuredClone(x);
var load = (key, def2) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? def2;
  } catch {
    return def2;
  }
};
var store = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    status("STORAGE FULL OR UNAVAILABLE");
    return false;
  }
};
var status = (x) => {
  $("#status").textContent = x;
  if (typeof stage !== "undefined" && stage && stage.on) stageSay(x);
  return x;
};
var s = load("bhar-one-state", init4());
var saved = clone(s);
var compare = null;
var focus = [0];
var tab = "Overview";
var bank = 0;
var page = 0;
var step = 0;
var oct = 0;
var setup = null;
var assign = "";
var detail = "Voice";
var hold = false;
var slots = load("bhar-one-slots", {});
var snapshots = load("bhar-one-snapshots", []);
var imported = [];
var persist;
var refreshAudio;
var ccLearn = false;
var lastKnob = "";
var ccMap = load("bhar-one-cc", {});
var taps = [];
var keyBase = 48;
var voices = 0;
var audio = new Audio();
var clock = new Clock(audio, () => s, (i, j, d) => setTimeout(() => {
  if (i !== focus[0]) return;
  document.querySelectorAll(".seqbar button").forEach((x) => x.classList.toggle("playing", +x.dataset.step === j));
}, Math.max(0, d * 1e3)));
var part2 = () => s.parts[focus[0]];
var getv = (p) => get(p.startsWith("$") ? s : part2(), p.replace(/^\$/, ""));
var pct = (x) => Math.round(x * 100) + "%";
var hz = (x) => x >= 1e3 ? (x / 1e3).toFixed(1) + "k" : Math.round(x) + "Hz";
var sec = (x) => x >= 1 ? x.toFixed(2) + "s" : Math.round(x * 1e3) + "ms";
var note = (n) => ["C", "C\u266F", "D", "D\u266F", "E", "F", "F\u266F", "G", "G\u266F", "A", "A\u266F", "B"][n % 12] + (Math.floor(n / 12) - 1);
var E = ["Filter EG", "Amp EG", "Mod EG"];
var sources = ["Constant", "LFO 1", "LFO 2", "LFO 3", "LFO 4", ...E, "Noise EG", "Mod Wheel", "Pitch Wheel", "Pad X", "Pad Y", "Pressure", "Velocity", "Aftertouch", "Key Pitch", "Gate", "Sustain", "Random"];
var defs = {};
var def = (p, l, a, b, d = 0.01, f) => defs[p] = [l, a, b, d, f];
for (let i = 0; i < 3; i++) {
  let o = "osc." + i + ".", e = "env." + i + ".";
  def(o + "oct", "OCTAVE", -2, 2, 1, (x) => ["32\u2032", "16\u2032", "8\u2032", "4\u2032", "2\u2032"][x + 2]);
  def(o + "tune", "FREQ", -7, 7, 0.01);
  def(o + "beat", "BEAT", -7, 7, 0.01, hz);
  def(o + "track", "TRACK", 0, 200, 1, (x) => x + "%");
  for (const [k, l] of [["angle", "ANGLE"], ["pw", "PULSE"], ["mix", "MIX"]]) def(o + k, l, 0, 1, 0.01, pct);
  for (const [k, l] of [["pitchLfo", "LFO 1 PITCH"], ["pitchEg", "MOD EG PITCH"], ["waveLfo", "LFO 3 WAVE"]]) def(o + k, l, k === "waveLfo" ? -1 : -12, k === "waveLfo" ? 1 : 12, 0.01);
  for (let k of ["delay", "attack", "hold", "decay", "release"]) def(e + k, k.toUpperCase(), 0, 10, 1e-3, sec);
  def(e + "sustain", "SUSTAIN", 0, 1, 0.01, pct);
  for (let k of ["ac", "dc", "rc", "vel"]) def(e + k, { ac: "ATTACK CURVE", dc: "DECAY CURVE", rc: "RELEASE CURVE", vel: "VELOCITY" }[k], -1, 1, 0.01, pct);
  def(e + "scale", "TIME SCALE", 10, 1e3, 1, (x) => x + "%");
}
for (let i = 0; i < 4; i++) {
  let p = `lfo.${i}.`;
  def(p + "rate", "RATE", 1e-3, 1e3, 1e-3, hz);
  for (let [k, l] of [["var", "VAR"], ["phase", "START PHASE"], ["smooth", "SMOOTHING"]]) def(p + k, l, 0, 1, 0.01, pct);
  for (let k of ["delay", "fade", "out"]) def(p + k, k === "fade" ? "FADE IN" : k === "out" ? "FADE OUT" : "DELAY", 0, 20, 1e-3, sec);
  def(p + "repeats", "REPEATS", 0, 32, 1, (x) => x || "\u221E");
}
for (let [p, l, a, b, d, f] of [["$bpm", "TEMPO", 10, 280, 1, (x) => x + " BPM"], ["$swing", "SWING", 0, 100, 1, (x) => x + "%"], ["$volume", "OUTPUT", 0, 1, 0.01, pct], ["$width", "WIDTH", 0, 200, 1, (x) => x + "%"], ["$morph", "BUS MORPH", 0, 1, 0.01, pct], ["level", "VCA", 0, 1, 0.01, pct], ["pan", "PAN", -1, 1, 0.01, pct], ["spread", "SPREAD", 0, 1, 0.01, pct], ["blend", "FILTER MIX", 0, 1, 0.01, pct], ["sv.cut", "CUTOFF", 20, 2e4, 1, hz], ["lad.cut", "CUTOFF", 20, 2e4, 1, hz], ["sv.res", "RES", 0, 10, 0.1], ["lad.res", "RES", 0, 10, 0.1], ["sv.space", "SPACING", -100, 100, 1, (x) => x + "%"], ["keytrack", "KEY TRACK", -200, 200, 1, (x) => x + "%"], ["fm", "LINEAR FM", 0, 1, 0.01, pct], ["color", "COLOR MIX", 0, 1, 0.01, pct], ["noiseAttack", "ATTACK", 0, 5, 1e-3, sec], ["noiseRelease", "RELEASE", 0, 5, 1e-3, sec], ["egDepth", "FILTER EG", -1, 1, 0.01, pct], ["cutLfo", "LFO 2", -1, 1, 0.01, pct], ["cutOsc", "OSC FM", -1, 1, 0.01, pct], ["limit", "POLY COUNT", 2, 16, 1], ["unison", "UNISON COUNT", 2, 16, 1], ["detune", "DETUNE", 0, 100, 1, (x) => x + "%"], ["variance", "PITCH VAR", 0, 50, 1, (x) => x + "\xA2"], ["glide", "GLIDE", 0, 4, 1e-3, sec], ["low", "LOW KEY", 12, 127, 1, note], ["high", "HIGH KEY", 12, 127, 1, note], ["channel", "MIDI CH", 1, 16, 1], ["arp.oct", "OCTAVES", 1, 4, 1], ["arp.gate", "GATE", 0.01, 1, 0.01, pct], ["seq.length", "LENGTH", 1, 64, 1]]) def(p, l, a, b, d, f);
for (let i = 0; i < 6; i++) def(`channels.${i}.level`, ["OSC 1", "OSC 2", "OSC 3", "RING", "NOISE", "AUX"][i], 0, 1, 0.01, pct);
for (let [p, l] of [["ctrl1", "CTRL 1"], ["ctrl2", "CTRL 2"], ["send1", "SEND 1"], ["send2", "SEND 2"]]) def(p, l, 0, 1, 0.01, pct);
var labels = { shape: "Wave mode", reset: "Note-on reset", sync: "Sync", fmRoute: "FM route", ring: "Ring pair", noise: "Noise pair", noiseSustain: "Sustain", mode: "Mode", steal: "Voice stealing", priority: "Note priority", legato: "Legato", curve: "Glide curve", glideLegato: "Glide legato", gated: "Gated glide", gliss: "Glissando", series: "Series routing", linked: "Link cutoff", slope: "Slope", loop: "Loop", latch: "Latch", uni: "Unipolar", div: "Clock division", fx: "Insert effect", master1: "Master 1", master2: "Master 2", bus: "Routing", on: "Enabled", octOrder: "Octave order", turn: "Turnaround", swing: "Follow swing", once: "One shot", trigger: "Note trigger", transpose: "Transpose", dest: "Mod destination", dir: "Direction", pattern: "Pattern" };
var modDests = Object.keys(defs).filter((k) => /^(osc\.\d\.(angle|pw|tune|mix|beat)|channels\.\d\.level|(sv|lad)\.(cut|res)|pan|spread|level|blend|fm|color)$/.test(k));
function changed() {
  clearTimeout(persist);
  persist = setTimeout(() => store("bhar-one-state", s), 800);
  invalidateViz();
  if (!refreshAudio) refreshAudio = requestAnimationFrame(() => {
    refreshAudio = 0;
    audio.update(s);
  });
}
function put(p, v) {
  if (p.startsWith("$")) set(s, p.slice(1), v);
  else for (let i of focus) {
    let t = s.parts[i];
    if ((p === "sv.cut" || p === "lad.cut") && t.linked) {
      let other = p === "sv.cut" ? "lad.cut" : "sv.cut";
      set(t, other, Math.max(20, Math.min(2e4, get(t, other) * v / get(t, p))));
    }
    set(t, p, v);
  }
  lastKnob = p;
  if (p === "glide") {
    let b = $("#glideToggle");
    if (b) {
      let on = part2().glide > 0;
      b.classList.toggle("on", on);
      b.textContent = on ? "Glide On" : "Glide Off";
      b.setAttribute("aria-pressed", String(on));
      if (on) for (const i of focus) glideMemory[i] = s.parts[i].glide;
    }
  }
  if (p === "$bpm") syncTempo();
  if (p === "$volume") syncMasterVolume();
  changed();
  updateKnobs(p);
  if ((p === "sv.cut" || p === "lad.cut") && part2().linked) updateKnobs(p === "sv.cut" ? "lad.cut" : "sv.cut");
}
function assignTo(p) {
  if (!assign) return false;
  if (!modDests.includes(p)) {
    status("CHOOSE A MODULATABLE SOUND CONTROL");
    return true;
  }
  for (let i of focus) s.parts[i].routes.push({ source: assign, controller: "Constant", dest: p, amount: 0.25, transform: "None" });
  status(assign.toUpperCase() + " \u2192 " + p.toUpperCase());
  assign = "";
  document.body.classList.remove("assigning");
  changed();
  show("Mod Matrix");
  return true;
}
function bounds(p) {
  let d = defs[p];
  if (/^lfo\.\d\.rate$/.test(p)) {
    let [a, b] = { Slow: [1e-3, 1], Low: [0.01, 10], Medium: [0.1, 100], High: [1, 1e3] }[getv(p.replace("rate", "range"))] || [0.1, 100];
    return [d[0], a, b, d[3], (x) => x < 10 ? +x.toFixed(3) + "Hz" : hz(x)];
  }
  return d;
}
var knobIndex = new Map();
function K(p, l) {
  let [label, min, max, step2, fmt] = bounds(p), b = knob(l || label, () => getv(p), (v) => put(p, v), min, max, step2, fmt, () => assignTo(p));
  b.dataset.param = p;
  let list = knobIndex.get(p);
  if (!list) knobIndex.set(p, list = []);
  list.push(b);
  return b;
}
function updateKnobs(p) {
  let list = knobIndex.get(p);
  if (!list) return;
  for (let i = 0; i < list.length; i++) if (list[i].isConnected) list[i].update();
  if (list.length > 16) knobIndex.set(p, list.filter((n) => n.isConnected));
}
function controls(paths, mini = false) {
  let a = el("div", "controls" + (mini ? " mini" : ""));
  paths.forEach((p) => a.append(Array.isArray(p) ? K(...p) : K(p)));
  return a;
}
function title(name, more, src) {
  let t = el("div", "title", name);
  if (more) {
    let x = el("span");
    if (src) x.append(button("DEST", () => startAssign(src)));
    x.append(button("\u25B8 MORE", () => open(more)));
    t.append(x);
  }
  return t;
}
function panel(name, more, ...children) {
  let n = el("section", "panel");
  n.append(title(name, more), ...children);
  return n;
}
function togg(text, path) {
  return button(text, (e) => {
    put(path, !getv(path));
    e.currentTarget.classList.toggle("on", getv(path));
    if (path === "seq.on" || path === "arp.on") {
      panic();
      clock.step.fill(0);
      if (tab === "Sequencer") renderScreen();
    }
  }, getv(path));
}
function field(path, options, label) {
  let n = el("label", "field", label || labels[path.split(".").at(-1)] || defs[path]?.[0] || path);
  let v = getv(path), x;
  if (options) {
    x = el("select");
    options.forEach((z) => {
      let [val, txt] = Array.isArray(z) ? z : [z, z];
      x.add(new Option(txt, val));
    });
    x.value = v;
    x.onchange = () => {
      put(path, typeof v === "number" ? +x.value : x.value);
      if (path.endsWith(".range")) {
        let rate = path.replace("range", "rate"), [, lo, hi] = bounds(rate);
        put(rate, Math.max(lo, Math.min(hi, getv(rate))));
        renderScreen();
        renderPanels();
      } else if (path === "fx" || path.endsWith(".on")) renderPanels();
    };
  } else if (typeof v === "boolean") {
    x = el("input");
    x.type = "checkbox";
    x.checked = v;
    x.onchange = () => {
      put(path, x.checked);
      if (path.endsWith(".on")) renderPanels();
    };
  } else {
    x = el("input");
    x.type = "number";
    let [, min, max, d] = bounds(path) || [null, 0, 1, 0.01];
    Object.assign(x, { min, max, step: d, value: v });
    x.onchange = () => put(path, Math.min(max, Math.max(min, +x.value)));
  }
  n.append(x);
  return n;
}
function fields(...args) {
  let n = el("div", "fields");
  args.forEach((p) => n.append(Array.isArray(p) ? field(...p) : field(p)));
  return n;
}
function seqbar() {
  let b = el("div", "seqbar");
  for (let j = 0; j < 16; j++) {
    let i = page * 16 + j, x = part2().seq.steps[i], n = button(String(j + 1).padStart(2, "0"), () => {
      step = i;
      show("Sequencer");
    });
    n.dataset.step = i;
    if (x.notes.length && !x.rest) n.classList.add("filled");
    b.append(n);
  }
  return b;
}
function renderPanels() {
  let left = $("#left"), right = $("#right"), clockNode = $("#clock") || el("div", "clock");
  left.replaceChildren();
  right.replaceChildren();
  for (let i = 0; i < 3; i++) {
    let n = el("div", "oscbody"), c = el("canvas", "wave");
    c.dataset.osc = i;
    n.append(c, controls(["oct", "tune", "angle", "pw", "mix"].map((k) => `osc.${i}.${k}`), true));
    left.append(panel("OSCILLATOR 0" + (i + 1), "Osc " + i, n));
  }
  waveCanvases = Array.from(left.querySelectorAll("canvas.wave"));
  waveDirty = true;
  left.append(panel("RING MOD & NOISE", "Noise", controls(["fm", "color", "noiseAttack", "noiseRelease"], true)));
  let lf = el("div", "lfogrid");
  for (let i = 0; i < 4; i++) {
    let n = el("div");
    n.append(title("LFO " + (i + 1), "LFO " + i, "LFO " + (i + 1)), controls([`lfo.${i}.rate`, `lfo.${i}.var`], true));
    lf.append(n);
  }
  left.append(panel("LOW FREQUENCY OSCILLATORS", null, lf));
  let ar = el("div", "row compact");
  ar.append(togg("Arp", "arp.on"), togg("Sequence", "seq.on"));
  left.append(panel("ARP & SEQUENCER", "Arpeggiator", ar, seqbar()));
  let clockPanel = panel("MASTER CLOCK", null, clockNode);
  clockPanel.lastElementChild.id = "clock";
  left.append(clockPanel);
  let routes = el("div", "mixroutes");
  for (let i = 0; i < 6; i++) {
    let n = el("div");
    n.append(togg("S", `channels.${i}.sv`), togg("L", `channels.${i}.lad`));
    routes.append(n);
  }
  right.append(panel("DUAL BUS MIXER", "Mixer", controls(Array.from({ length: 6 }, (_, i) => `channels.${i}.level`), true), routes));
  let filters = el("div", "filterseg");
  for (let [t, k] of [["SVF", "sv"], ["LADDER", "lad"]]) {
    let n = el("div");
    n.append(title(t, t), controls([k + ".cut", k + ".res"], true));
    filters.append(n);
  }
  right.append(panel("DUAL FILTERS", "Filters", filters, controls(["blend", "egDepth", "keytrack"], true)));
  let es = el("div", "envs");
  E.forEach((name, i) => {
    let n = el("div");
    n.append(title(name, "EG " + i, name), controls(["attack", "decay", "sustain", "release"].map((x, j) => [`env.${i}.${x}`, "ADSR"[j]]), true));
    es.append(n);
  });
  right.append(panel("ENVELOPE GENERATORS", null, es));
  right.append(panel("VCA / EFFECTS / OUTPUT", "Effects", controls(["level", "pan", "spread", "send1", "$volume"], true)));
  let banks = el("div", "banks"), matrix = el("div", "matrix");
  for (let i = 0; i < 8; i++) {
    banks.append(button("ABCDEFGH"[i], () => {
      bank = i;
      renderPanels();
    }, bank === i));
    let k = bank * 8 + i, n = button("" + (i + 1) + (slots[k] ? " \u2022" : ""), (e) => {
      if (e.shiftKey) {
        slots[k] = clone(s);
        store("bhar-one-slots", slots);
        renderPanels();
        status("PERFORMANCE SLOT SAVED");
      } else if (slots[k]) use(slots[k]);
      else status("EMPTY SLOT \xB7 SHIFT-CLICK TO SAVE");
    });
    n.title = slots[k]?.name || "Shift-click to save current sound";
    matrix.append(n);
  }
  right.append(panel("PERFORMANCE SET", "Performance Set", banks, matrix));
}
function renderCenter() {
  let f = $("#focus"), z = $("#zones"), a = $("#assign"), c = $("#clock"), soft = $("#soft");
  f.replaceChildren();
  z.replaceChildren();
  a.replaceChildren();
  for (let i = 0; i < 3; i++) {
    f.append(button("SYNTH " + (i + 1), (e) => {
      focus = e.shiftKey ? focus.includes(i) && focus.length > 1 ? focus.filter((n) => n !== i) : [.../* @__PURE__ */ new Set([...focus, i])] : [i];
      render3();
    }, focus.includes(i)));
    z.append(button("KB " + (i + 1), (e) => {
      if (e.shiftKey) {
        focus = [i];
        render3();
        open("Voice");
        return;
      }
      s.parts[i].enabled = !s.parts[i].enabled;
      changed();
      renderCenter();
      if (tab === "Overview") renderScreen();
    }, s.parts[i].enabled));
  }
  for (let [t, k] of [["MW", "Mod Wheel"], ["PAD X", "Pad X"], ["PAD Y", "Pad Y"], ["KB", "Key Pitch"], ["VEL", "Velocity"], ["AT", "Aftertouch"]]) a.append(button(t, () => startAssign(k), assign === k));
  c.replaceChildren(K("$bpm"), K("$swing"), button("\u2212", () => put("$bpm", Math.max(10, s.bpm - 1))), button("+", () => put("$bpm", Math.min(280, s.bpm + 1))), button("TAP", () => {
    let now = performance.now();
    if (now - (taps.at(-1) || 0) > 2400) taps = [];
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length > 1) put("$bpm", Math.max(10, Math.min(280, Math.round(6e4 * (taps.length - 1) / (now - taps[0])))));
  }), button(clock.running ? "STOP" : "PLAY", togglePlay, clock.running));
  soft.replaceChildren(K("lad.cut", "SOFT 1"), K("lad.res", "SOFT 2"), K("blend", "SOFT 3"), K("send1", "SOFT 4"));
  let ix = () => Math.max(0, all().findIndex((x) => x.name === s.name));
  let enc = knob("MASTER", ix, (v) => use(all()[v]), 0, Math.max(1, all().length - 1), 1, (x) => String(x + 1).padStart(2, "0"));
  enc.classList.add("encoder");
  enc.onclick = () => open("Voice");
  soft.append(enc);
}
function startAssign(k) {
  assign = assign === k ? "" : k;
  document.body.classList.toggle("assigning", !!assign);
  status(assign ? "DESTINATION ASSIGN \xB7 SELECT A SOUND KNOB" : "ASSIGN CANCELLED");
  renderCenter();
}
function show(t) {
  tab = t;
  renderScreen();
}
function open(d) {
  detail = d;
  show("Detail");
}
function togglePlay() {
  boot().then(() => {
    clock.running = !clock.running;
    if (clock.running) {
      clock.step.fill(0);
      clock.next.fill(0);
      if (!s.parts.some((p) => p.enabled && p.seq.on)) {
        part2().seq.on = true;
        part2().enabled = true;
        changed();
        renderPanels();
      }
    } else panic();
    renderCenter();
    if (tab === "Sequencer") renderScreen();
  });
}
function renderScreen() {
  let n = $("#screen");
  vizRebuild();
  n.scrollTop = 0;
  n.replaceChildren();
  [...$("#tabs").children].forEach((b) => b.classList.toggle("on", b.textContent === tab));
  n.append(el("div", "crumb", `BHAR ONE  /  SYNTH ${focus.map((i) => i + 1).join(" + ")}  /  ${tab.toUpperCase()}`));
  if (tab === "Overview") {
    n.append(el("h1", "", s.name), el("div", "tag", `${s.type || "USER"} PATCH  \u2022  THREE-PART ANALOG ENGINE`), el("canvas", "scope"));
    let info = el("div", "layerInfo");
    for (let [i, p] of s.parts.entries()) {
      let x = el("div");
      x.append(el("strong", "", `SYNTH 0${i + 1} \xB7 ${p.enabled ? "ON" : "OFF"}`), el("span", "", `${p.mode.toUpperCase()}  /  CH ${p.channel}`));
      let bar2 = el("div", "zonebar"), inset = el("i");
      inset.style.cssText = `margin-left:${(p.low - 12) / 115 * 100}%;width:${Math.max(0, p.high - p.low) / 115 * 100}%`;
      if (!p.enabled) inset.style.opacity = ".2";
      bar2.append(inset);
      x.append(bar2);
      info.append(x);
    }
    n.append(info);
    let bar = el("div", "filebar");
    bar.append(button("COMPARE", comparePreset, !!compare), button("SNAPSHOT", snapshot), button("VOICE SETUP", () => open("Voice")));
    n.append(bar);
    return;
  }
  if (tab === "Mod Matrix") {
    n.append(el("h2", "", "Modulation matrix"));
    let r = el("div", "routes");
    part2().routes.forEach((m, i) => {
      let row = el("div", "route");
      let pick = (k, opts) => {
        let z = el("select");
        z.setAttribute("aria-label", k);
        opts.forEach((t) => z.add(new Option(t, t)));
        z.value = m[k];
        z.onchange = () => {
          m[k] = z.value;
          changed();
        };
        return z;
      };
      let amount = el("input");
      Object.assign(amount, { type: "number", min: -1, max: 1, step: 0.01, value: m.amount });
      amount.setAttribute("aria-label", "Amount");
      amount.onchange = () => {
        m.amount = Math.min(1, Math.max(-1, +amount.value));
        changed();
      };
      row.append(pick("source", sources), pick("controller", sources), pick("dest", modDests), pick("transform", ["None", "Limit Low", "Limit High", "Squared", "Cubed"]), amount, button("\xD7", () => {
        part2().routes.splice(i, 1);
        changed();
        renderScreen();
      }));
      r.append(row);
    });
    n.append(r, el("div", "tag", part2().routes.length ? "Source \xD7 controller \xD7 amount" : "No routes. Add one here or press DEST on an LFO or envelope."), button("+ ROUTE", () => {
      part2().routes.push({ source: "LFO 1", controller: "Constant", dest: "lad.cut", transform: "None", amount: 0.2 });
      changed();
      renderScreen();
    }));
    return;
  }
  if (tab === "Sequencer") {
    sequence(n);
    return;
  }
  if (tab === "Presets") {
    presets(n);
    return;
  }
  n.append(el("h2", "", detail.replace(/^Osc (\d)$/, (_, k) => "Oscillator " + (+k + 1)).replace(/^LFO (\d)$/, (_, k) => "LFO " + (+k + 1)).replace(/^EG (\d)$/, (_, k) => E[k])));
  let f;
  if (detail.startsWith("Osc ")) {
    let i = +detail.at(-1), p = `osc.${i}.`;
    f = fields([p + "shape", ["Triangle", "Saw"]], p + "reset", ...i ? [[p + "sync", [[0, "Off"], [1, "OSC 1"], [i === 1 ? 3 : 2, `OSC ${i === 1 ? 3 : 2}`]]]] : [], p + "track", p + "beat", p + "pitchLfo", p + "pitchEg", p + "waveLfo", [p + "oct", [[-2, "32\u2032"], [-1, "16\u2032"], [0, "8\u2032"], [1, "4\u2032"], [2, "2\u2032"]]]);
  } else if (detail.startsWith("EG ")) {
    let i = +detail.at(-1), p = `env.${i}.`;
    let c = el("canvas", "curve");
    c.dataset.eg = i;
    n.append(c);
    f = fields(...["delay", "attack", "hold", "decay", "sustain", "release", "ac", "dc", "rc", "vel", "scale", "loop", "latch", "sync"].map((x) => p + x), [p + "div", [[4, "1/1"], [2, "1/2"], [1, "1/4"], [0.5, "1/8"], [0.25, "1/16"], [0.75, "1/8 D"], [1 / 3, "1/8 T"]]]);
    n.append(button("DEST", () => startAssign(E[i])));
  } else if (detail.startsWith("LFO ")) {
    let i = +detail.at(-1), p = `lfo.${i}.`;
    f = fields([p + "shape", ["Tri / Sine", "Pulse", "Saw / Ramp", "S&H / Noise"]], [p + "range", ["Slow", "Low", "Medium", "High"]], p + "rate", p + "var", p + "sync", [p + "div", [[4, "1/1"], [2, "1/2"], [1, "1/4"], [0.5, "1/8"], [0.25, "1/16"], [0.75, "1/8 D"], [1 / 3, "1/8 T"]]], p + "uni", p + "phase", p + "reset", p + "delay", p + "fade", p + "out", p + "repeats", p + "smooth");
    n.append(button("DEST", () => startAssign("LFO " + (i + 1))));
  } else if (detail === "Voice") {
    f = fields(["mode", ["Poly", "Mono", "Unison"]], "limit", ["steal", ["No Stealing", "Oldest Note", "Quietest Note", "Newest Note"]], ["priority", ["Low", "High", "Last"]], "legato", "unison", "detune", "variance", "low", "high", "channel", "glide", ["curve", ["Constant Rate", "Constant Time", "Exponential"]], "glideLegato", "gated", "gliss");
  } else if (detail === "Noise") {
    f = fields(["fmRoute", ["1\u21922", "1\u21923", "3\u21921"]], ["ring", ["1\xD72", "2\xD73"]], ["noise", ["Red + White", "Red + Purple", "White + Purple"]], "noiseSustain", "noiseAttack", "noiseRelease");
  } else if (detail === "Mixer") {
    f = fields(...Array.from({ length: 6 }, (_, i) => [[`channels.${i}.sv`, null, defs[`channels.${i}.level`][0] + " \u2192 SVF"], [`channels.${i}.lad`, null, defs[`channels.${i}.level`][0] + " \u2192 Ladder"]]).flat());
    n.append(button("CONNECT AUX MIC", async () => {
      try {
        await boot();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audio.aux?.disconnect();
        audio.stream?.getTracks().forEach((t) => t.stop());
        audio.stream = stream;
        audio.aux = audio.c.createMediaStreamSource(stream);
        audio.aux.connect(audio.w);
        status("AUX CONNECTED \xB7 USE HEADPHONES TO AVOID FEEDBACK");
      } catch {
        status("MICROPHONE ACCESS UNAVAILABLE");
      }
    }), button("DISCONNECT AUX", () => {
      audio.aux?.disconnect();
      audio.stream?.getTracks().forEach((t) => t.stop());
      status("AUX DISCONNECTED");
    }));
  } else if (detail === "SVF") {
    f = fields(["sv.mode", ["LP", "HP", "BP", "Notch"]], "sv.space", "sv.series");
  } else if (detail === "LADDER") {
    f = fields(["lad.mode", ["LP", "HP"]], ["lad.slope", [[1, "6 dB"], [2, "12 dB"], [3, "18 dB"], [4, "24 dB"]]]);
  } else if (detail === "Filters") {
    f = fields("linked", "series", "blend", "keytrack", "egDepth", "cutLfo", "cutOsc");
  } else if (detail === "Arpeggiator") {
    f = fields("arp.on", "arp.oct", ["arp.dir", ["Up", "Down", "Up/Down", "Down/Up"]], ["arp.pattern", ["Up", "Down", "Order", "Random", "Random No Repeat"]], ["arp.octOrder", ["Interleaved", "Per Note"]], ["arp.turn", ["Once", "Twice"]], "arp.gate", "arp.swing");
  } else if (detail === "Effects") {
    f = fields(["fx", effects], "ctrl1", "ctrl2", "send1", "send2", ["$master1", masters, "Master 1"], ["$master2", masters, "Master 2"], ["$bus", ["Stereo", "Dual Mono"], "Master bus"], "$morph", "$width");
  } else if (detail === "Performance Set") {
    n.append(el("p", "", "Select a bank A\u2013H, then select a slot. Shift-click a slot to store the current patch. Export or import all 64 slots from Presets."));
    return;
  }
  if (f) n.append(f);
}
function sequence(n) {
  let q = part2().seq, x = q.steps[step];
  n.append(el("h2", "", "64-step polyphonic sequencer"));
  let b = el("div", "row compact");
  for (let j = 0; j < 4; j++) b.append(button("PAGE " + (j + 1), () => {
    page = j;
    step = j * 16;
    renderScreen();
    renderPanels();
  }, page === j));
  b.append(button(clock.running ? "STOP" : "PLAY", togglePlay, clock.running));
  n.append(b, seqbar());
  let g = el("div", "seqgrid");
  let root = keyBase;
  for (let k = 7; k >= 0; k--) {
    let pitch2 = root + k;
    g.append(el("span", "", note(pitch2)));
    for (let j = 0; j < 16; j++) {
      let idx = j + 16 * page, a = q.steps[idx], on = a.notes.includes(pitch2), z = button(on ? "\u25CF" : "\xB7", () => {
        if (on) a.notes = a.notes.filter((v) => v !== pitch2);
        else a.notes.push(pitch2);
        step = idx;
        changed();
        renderScreen();
        renderPanels();
      }, on);
      z.title = note(pitch2) + ", step " + (idx + 1);
      g.append(z);
    }
  }
  n.append(g);
  let ed = el("div", "stepedit fields");
  function edit(label, type, value, fn, min, max, d) {
    let l = el("label", "field", label), z = el("input");
    z.type = type;
    if (type === "checkbox") z.checked = value;
    else z.value = value;
    if (type === "number") Object.assign(z, { min, max, step: d });
    z.onchange = () => {
      fn(type === "checkbox" ? z.checked : type === "number" ? Math.min(max, Math.max(min, +z.value)) : z.value);
      changed();
      renderScreen();
      renderPanels();
    };
    l.append(z);
    ed.append(l);
  }
  edit("STEP " + (step + 1) + " NOTES", "text", x.notes.join(" "), (v) => x.notes = [...new Set(v.trim().split(/[ ,]+/).filter((z) => /^\d+$/.test(z)).map(Number).filter((z) => z >= 0 && z <= 127))]);
  edit("Lane root", "number", root, (v) => keyBase = v, 12, 116, 1);
  edit("Velocity", "number", x.vel, (v) => x.vel = v, 0.01, 1, 0.01);
  edit("Gate", "number", x.gate, (v) => x.gate = v, 0.01, 1, 0.01);
  edit("Tie", "checkbox", x.tie, (v) => x.tie = v);
  edit("Rest", "checkbox", x.rest, (v) => x.rest = v);
  edit("Ratchet", "number", x.ratchet, (v) => x.ratchet = v, 1, 4, 1);
  edit("Step mod", "number", x.mod, (v) => x.mod = v, -1, 1, 0.01);
  n.append(ed, fields("seq.on", "seq.length", "seq.once", "seq.trigger", ["seq.transpose", ["Off", "Start Key", "Interval"]], ["seq.dest", modDests]));
}
function all() {
  return [...userPatches, ...factory, ...imported, ...snapshots.map((x) => x.state)];
}
var BANKS = { "Rave Lead": "Rave Leads", "Rich Pad": "Rich Pads", "EDM Pluck": "EDM Plucks" };
function listing() {
  let list = all(), i = list.findIndex((x) => x.name === s.name);
  for (let p of [$("#preset"), $("#stagePreset")]) {
    p.replaceChildren();
    let groups = {};
    for (let [i2, x] of list.entries()) {
      let label = BANKS[x.type] || "Classic Bank";
      if (!groups[label]) {
        groups[label] = el("optgroup");
        groups[label].label = label;
        p.append(groups[label]);
      }
      groups[label].append(new Option(x.name + (x.type ? "  /  " + x.type.toUpperCase() : ""), i2));
    }
    if (i < 0) {
      p.add(new Option(s.name, "current"));
      p.value = "current";
    } else p.value = i;
  }
}
function use(p) {
  if (!p) return;
  panic();
  s = clone(p);
  saved = clone(s);
  compare = null;
  changed();
  render3();
  status("LOADED \xB7 " + s.name.toUpperCase());
}
function comparePreset(e) {
  if (e?.shiftKey) {
    use({ ...init4(), name: "Init Preset", type: "Init" });
    return;
  }
  if (compare) {
    s = compare;
    compare = null;
  } else {
    compare = clone(s);
    s = clone(saved);
  }
  changed();
  render3();
  status(compare ? "COMPARE \xB7 SAVED PATCH" : "COMPARE \xB7 EDITED PATCH");
}
function snapshot() {
  let state = clone(s);
  state.name = s.name + " \xB7 " + (/* @__PURE__ */ new Date()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  snapshots.unshift({ stamp: (/* @__PURE__ */ new Date()).toISOString(), state });
  snapshots = snapshots.slice(0, 16);
  store("bhar-one-snapshots", snapshots);
  saved = clone(s);
  compare = null;
  render3();
  status("SNAPSHOT SAVED");
}
function download(type, data2) {
  let a = el("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: "BHAR ONE", type, data: data2 }, null, 2)], { type: "application/json" }));
  a.download = "bhar-one-" + type + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}
function presets(n) {
  n.append(el("h2", "", "Preset library"));
  let b = el("div", "filebar");
  b.append(button("COMPARE", comparePreset, !!compare), button("SNAPSHOT", snapshot), button("INIT", () => use({ ...init4(), name: "Init Preset" })), button("IMPORT JSON", () => $("#file").click()), button("EXPORT PRESET", () => download("preset", s)), button("EXPORT TIMBRE", () => download("timbre", part2())), button("EXPORT SET", () => download("set", slots)), button("LOAD ORIGINAL BANK", async () => {
    try {
      let x = await fetch(new URL("../json/bhar-synth.json", import.meta.url)).then((r) => r.json());
      imported = x.legacy.presets.map(legacy);
      listing();
      renderScreen();
      status("ORIGINAL BANK CONVERTED");
    } catch {
      status("COULD NOT LOAD ORIGINAL BANK");
    }
  }));
  n.append(b);
  for (let x of all()) {
    let r = el("div", "row compact");
    r.append(button(x.name, () => use(x), x.name === s.name), el("span", "tag", x.type || "USER"));
    n.append(r);
  }
}
function patchOK(x) {
  return !!(x && typeof x.name === "string" && x.parts?.length === 3 && x.parts.every((p) => p.osc?.length === 3 && p.env?.length === 3 && p.lfo?.length === 4 && p.seq?.steps?.length === 64 && p.channels?.length === 6 && Array.isArray(p.routes)));
}
$("#file").onchange = async (e) => {
  try {
    let x = JSON.parse(await e.target.files[0].text());
    if (x.presets?.length) {
      imported = x.presets.every(patchOK) ? x.presets : x.presets.map(legacy);
      use(imported[0]);
    } else if (x.type === "set" && Object.values(x.data).every(patchOK)) {
      slots = x.data;
      store("bhar-one-slots", slots);
      render3();
      status("PERFORMANCE SET IMPORTED");
    } else if (x.type === "timbre" && patchOK({ ...init4(), parts: [x.data, x.data, x.data] })) {
      s.parts[focus[0]] = x.data;
      changed();
      render3();
      status("TIMBRE IMPORTED");
    } else if (patchOK(x.data || x)) use(x.data || x);
    else throw Error("Unknown preset format");
  } catch {
    status("IMPORT FAILED \xB7 INVALID BHAR JSON");
  }
  e.target.value = "";
};
var glideMemory = [0.16, 0.16, 0.16];
function renderGlide() {
  let n = $("#glideDeck");
  let toggle = button(part2().glide ? "Glide On" : "Glide Off", () => {
    let enabled = part2().glide > 0;
    for (let i of focus) {
      let p = s.parts[i];
      if (enabled && p.glide) glideMemory[i] = p.glide;
      p.glide = enabled ? 0 : glideMemory[i];
    }
    changed();
    for (const k of document.querySelectorAll('[data-param="glide"]')) k.update();
    if (tab === "Detail" && detail === "Voice") renderScreen();
    renderGlide();
  }, part2().glide > 0);
  toggle.id = "glideToggle";
  toggle.setAttribute("aria-pressed", String(part2().glide > 0));
  let amount = K("glide", "TIME");
  let more = button("Settings", () => open("Voice"));
  more.id = "glideSettings";
  n.replaceChildren(toggle, amount, more);
}
function render3() {
  syncTempo();
  syncMasterVolume();
  listing();
  renderGlide();
  renderPanels();
  renderCenter();
  renderScreen();
}
var userPatches = load("bhar-one-user-patches", []);
var inputOwners = /* @__PURE__ */ new Map();
var pitch = $("#pitch");
var wheel = $("#wheel");
async function boot() {
  if (audio.w) {
    if (audio.c.state !== "running") await audio.c.resume();
    return;
  }
  if (!setup) {
    status("STARTING AUDIO ENGINE\u2026");
    setup = audio.start(s, (v) => {
      voices = v;
    }).then(() => {
      status("READY \xB7 PLAY THE KEYBOARD");
      for (const [key, value] of Object.entries(expression)) expr(key, value);
    }).catch((e) => {
      setup = null;
      status("AUDIO ERROR \xB7 " + e.message);
      throw e;
    });
  }
  return setup;
}
function panic() {
  audio.msg({ type: "panic" });
  for (let h of clock.held) h.clear();
  clock.last.fill(null);
  clock.next.fill(0);
  inputOwners.clear();
  counts.clear();
  document.querySelectorAll(".key.down").forEach((k) => k.classList.remove("down"));
  stageMark(-1, false);
}
var counts = /* @__PURE__ */ new Map();
var keyEls = [];
function highlight(n, delta) {
  let v = Math.max(0, (counts.get(n) || 0) + delta);
  counts.set(n, v);
  keyEls[n]?.classList.toggle("down", !!v);
  stageMark(n, !!v);
}
async function play(n, v, id, channel, visual = n) {
  if (inputOwners.has(id)) release(id);
  let addressed = s.parts.flatMap((p, i) => p.enabled && n >= p.low && n <= p.high && (!channel || p.channel === channel) ? [i] : []), a = { addressed, n, visual };
  inputOwners.set(id, a);
  highlight(visual, 1);
  try {
    await boot();
    if (inputOwners.get(id) === a) addressed.forEach((i) => clock.input(i, n, v, id, true));
  } catch {
    release(id);
  }
}
function release(id) {
  let a = inputOwners.get(id);
  if (!a) return;
  inputOwners.delete(id);
  highlight(a.visual, -1);
  a.addressed.forEach((i) => clock.input(i, a.n, 0, id, false));
}
$("#panic").onclick = () => {
  panic();
  status("ALL NOTES OFF");
};
$("#preset").onchange = $("#stagePreset").onchange = (e) => use(all()[e.target.value]);
for (let [id, d] of [["prev", -1], ["next", 1], ["stagePrev", -1], ["stageNext", 1]]) $("#" + id).onclick = () => {
  let a = all(), i = a.findIndex((x) => x.name === s.name);
  use(a[(i + d + a.length) % a.length]);
};
[...$("#tabs").children].forEach((b) => b.onclick = () => show(b.textContent));
var keyboard = $("#keys");
var white = 0;
for (let n = 36; n <= 96; n++) {
  let black = [1, 3, 6, 8, 10].includes(n % 12), b = button(black ? "" : n % 12 === 0 ? note(n) : "", () => {
  });
  b.className = "key" + (black ? " black" : "");
  b.dataset.note = n;
  b.style.left = (black ? white - 0.32 : white) / 36 * 100 + "%";
  b.style.width = (black ? 0.64 : 1) / 36 * 100 + "%";
  b.setAttribute("aria-label", note(n));
  b.tabIndex = n === 60 ? 0 : -1;
  keyEls[n] = b;
  keyboard.append(b);
  if (!black) white++;
}
var pointers = /* @__PURE__ */ new Map();
function slide(e) {
  let id = "p" + e.pointerId, n = +(document.elementFromPoint(e.clientX, e.clientY)?.closest(".key")?.dataset.note || 0);
  if (pointers.get(id) === n) return;
  release(id);
  pointers.set(id, n);
  if (n) play(n + 12 * oct, e.pointerType === "pen" && e.pressure ? e.pressure : 0.83, id, null, n);
}
keyboard.onpointerdown = (e) => {
  keyboard.setPointerCapture(e.pointerId);
  slide(e);
};
keyboard.onpointermove = (e) => {
  if (pointers.has("p" + e.pointerId)) slide(e);
};
keyboard.onpointerup = keyboard.onpointercancel = (e) => {
  let id = "p" + e.pointerId;
  release(id);
  pointers.delete(id);
};
var map = {};
["zsxdcvgbhnjm,l.;/", "q2w3er5t6y7ui9o0p"].forEach((row, j) => [...row].forEach((k, i) => map[k] = 48 + j * 12 + i));
window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") {
    assign = "";
    document.body.classList.remove("assigning");
    panic();
    renderCenter();
    return;
  }
  let k = e.key.toLowerCase();
  if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest("input,select,textarea") && map[k]) {
    e.preventDefault();
    play(map[k] + 12 * oct, 0.82, "k" + e.code, null, map[k]);
  }
});
window.addEventListener("keyup", (e) => release("k" + e.code));
window.addEventListener("blur", () => [...inputOwners.keys()].filter((x) => x[0] !== "m").forEach(release));
for (let [id, d] of [["octDown", -1], ["octUp", 1]]) $("#" + id).onclick = () => {
  oct = Math.min(2, Math.max(-2, oct + d));
  $("#octVal").textContent = (oct > 0 ? "+" : "") + oct;
};
var expression = {};
function expr(key, value) {
  expression[key] = value;
  audio.msg({ type: "expr", key, value });
}
pitch.oninput = () => expr("Pitch Wheel", +pitch.value);
pitch.onpointerup = pitch.onpointercancel = pitch.onblur = () => {
  pitch.value = 0;
  expr("Pitch Wheel", 0);
};
wheel.oninput = () => expr("Mod Wheel", +wheel.value);
$("#hold").onclick = (e) => {
  hold = !hold;
  e.currentTarget.classList.toggle("on", hold);
};
var pad = $("#pad");
function xy(x, y, p) {
  pad.firstElementChild.style.left = `calc(${x * 100}% - 3px)`;
  pad.firstElementChild.style.top = `calc(${y * 100}% - 3px)`;
  expr("Pad X", x * 2 - 1);
  expr("Pad Y", 1 - y * 2);
  expr("Pressure", p);
}
function padMove(e) {
  let r = pad.getBoundingClientRect();
  xy(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)), e.pressure || 0.5);
}
pad.onpointerdown = (e) => {
  pad.setPointerCapture(e.pointerId);
  padMove(e);
};
pad.onpointermove = (e) => {
  if (pad.hasPointerCapture(e.pointerId)) padMove(e);
};
pad.onpointerup = pad.onpointercancel = () => {
  if (!hold) xy(0.5, 0.5, 0);
  else expr("Pressure", 0);
};
// midi.js - USB MIDI input. One connection is shared by the header button and
// the full-screen stage button. Ports are re-bound whenever a controller is
// plugged in or removed, and a browser that already holds the permission
// reconnects on its own at start-up.
var midiAccess = null;
var midiSeen = "";
var midiBtns = [$("#midi"), $("#stageMidi")];
var midiUi = { pitch: null, mod: null, raf: 0, last: 0 };
function midiPaint(t) {
  // slower devices redraw the faders at their reduced frame rate (PERF.frameMs)
  if (PERF.frameMs && t - midiUi.last < PERF.frameMs - 2) {
    midiUi.raf = requestAnimationFrame(midiPaint);
    return;
  }
  midiUi.raf = 0;
  midiUi.last = t;
  if (midiUi.mod !== null) wheel.value = midiUi.mod;
  if (midiUi.pitch !== null && !pitch.matches(":active")) pitch.value = midiUi.pitch;
  midiUi.mod = midiUi.pitch = null;
}
// wheels can send hundreds of messages a second: the sound follows every one, the faders are redrawn at most once per frame
function midiShow(key, value) {
  midiUi[key] = value;
  if (!midiUi.raf) midiUi.raf = requestAnimationFrame(midiPaint);
}
function midiMessage(port, d) {
  let st = d[0];
  if (st >= 240 || d.length < 2) return;
  let cmd = st & 240, ch = (st & 15) + 1, n = d[1], v = d.length > 2 ? d[2] : 0, id = "m" + port + ":" + ch + ":" + n;
  if (cmd === 144 && v) play(n, v / 127, id, null);
  else if (cmd === 128 || cmd === 144) release(id);
  else if (cmd === 224) {
    let bend = (v * 128 + n - 8192) / 8192;
    expr("Pitch Wheel", bend);
    midiShow("pitch", bend);
  } else if (cmd === 208 || cmd === 160) expr("Aftertouch", (cmd === 208 ? n : v) / 127);
  else if (cmd === 176) {
    if (ccLearn && lastKnob) {
      ccMap[n] = lastKnob;
      store("bhar-one-cc", ccMap);
      ccLearn = false;
      status("MIDI CC " + n + " \u2192 " + lastKnob);
    }
    if (defs[ccMap[n]]) {
      let [, min, max] = defs[ccMap[n]];
      put(ccMap[n], Math.round((min + (max - min) * v / 127) / defs[ccMap[n]][3]) * defs[ccMap[n]][3]);
    }
    if (n === 1) {
      expr("Mod Wheel", v / 127);
      midiShow("mod", v / 127);
    }
    if (n === 64) expr("Sustain", +(v >= 64));
    if (n === 120 || n === 123) panic();
  }
}
function midiNames() {
  return midiAccess ? [...midiAccess.inputs.values()].filter((x) => x.state !== "disconnected").map((x) => x.name || "MIDI INPUT") : [];
}
function midiBind() {
  let names = midiNames();
  for (const b of midiBtns) {
    b.classList.toggle("on", names.length > 0);
    b.setAttribute("aria-pressed", String(names.length > 0));
  }
  for (const p of midiAccess.inputs.values()) p.onmidimessage = (e) => midiMessage(p.id, e.data);
  wakeSync();
  return names;
}
async function midiConnect(quiet) {
  try {
    if (!midiAccess) {
      if (!navigator.requestMIDIAccess) throw Error(window.isSecureContext === false ? "USB MIDI NEEDS AN HTTPS PAGE" : "NO WEB MIDI IN THIS BROWSER \xB7 USE CHROME OR EDGE");
      midiAccess = await navigator.requestMIDIAccess();
      midiAccess.onstatechange = (event) => {
        if (event.port?.state === "disconnected") {
          let prefix = "m" + event.port.id + ":";
          for (const id of [...inputOwners.keys()]) if (id.startsWith(prefix)) release(id);
          expr("Sustain", 0);
        }
        // opening a port raises this event again: only announce a real change of controllers
        let names = midiBind().join(", ");
        if (names !== midiSeen) {
          midiSeen = names;
          status(names ? "MIDI \xB7 " + names : "USB MIDI CONTROLLER REMOVED");
        }
      };
    }
    let names = midiBind();
    midiSeen = names.join(", ");
    if (names.length) status("MIDI \xB7 " + midiSeen + (quiet || coarse.matches ? "" : " \xB7 SHIFT-CLICK MIDI FOR CC LEARN"));
    else if (!quiet) status("NO USB MIDI INPUTS \xB7 CONNECT YOUR CONTROLLER");
  } catch (e2) {
    if (quiet) return;
    const why = e2.name === "NotAllowedError" || e2.name === "SecurityError" ? (coarse.matches ? "PERMISSION BLOCKED \xB7 ALLOW MIDI IN THE SITE SETTINGS, THEN RELOAD" : "PERMISSION BLOCKED \xB7 CLICK THE LOCK ICON IN THE ADDRESS BAR, ALLOW MIDI, THEN RELOAD") : e2.message;
    console.error("USB MIDI error:", e2);
    status("MIDI UNAVAILABLE \xB7 " + why);
  }
}
for (const b of midiBtns) b.onclick = async (e) => {
  if (e.shiftKey) {
    ccLearn = true;
    status("CC LEARN \xB7 ADJUST A KNOB, THEN MOVE A MIDI CC");
    return;
  }
  // this tap is a user gesture: start the audio engine with it, so the very first note from the controller sounds
  await boot().catch(() => {
  });
  midiConnect(false);
};
if (navigator.permissions && navigator.requestMIDIAccess) {
  navigator.permissions.query({ name: "midi" }).then((perm) => {
    if (perm.state === "granted") midiConnect(true);
  }).catch(() => {
  });
}
// Browsers only start audio from a touch, click or key press. Start the engine on
// the first one anywhere on the page (not just on a key), and wake it again when
// the tab returns, so notes arriving from a controller are never silent.
var AUDIO_GESTURES = ["pointerup", "touchend", "click", "keydown"];
function audioUnlockDone() {
  for (const t of AUDIO_GESTURES) window.removeEventListener(t, audioUnlock, true);
}
function audioUnlock() {
  if (audio.w && audio.c.state === "running") return audioUnlockDone();
  // if the engine cannot start here, stop asking: playing a key still retries
  boot().catch(audioUnlockDone);
}
for (const t of AUDIO_GESTURES) window.addEventListener(t, audioUnlock, { capture: true, passive: true });
// Keep the screen awake while the stage is open or a controller is connected:
// when nobody touches the glass the phone would otherwise sleep and cut the sound.
var wakeLock = null;
var wakeBusy = false;
async function wakeSync() {
  let want = !document.hidden && (stage.on || midiNames().length > 0);
  if (!navigator.wakeLock || wakeBusy || want === !!wakeLock) return;
  wakeBusy = true;
  try {
    if (want) {
      let lock = await navigator.wakeLock.request("screen");
      lock.addEventListener("release", () => {
        if (wakeLock === lock) wakeLock = null;
      });
      wakeLock = lock;
    } else {
      let lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch {
  }
  wakeBusy = false;
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (audio.w && audio.c.state !== "running") audio.c.resume().catch(() => {
  });
  wakeSync();
});
$("#initialize").onclick = () => use({ ...init4(), name: "Init Preset", type: "Init", master1: "Off", parts: init4().parts.map((p) => ({ ...p, send1: 0, channels: p.channels.map((c, i) => ({ ...c, level: i === 0 ? 0.75 : 0 })), osc: p.osc.map((o) => ({ ...o, mix: 0, beat: 0 })), env: p.env.map((e, i) => i === 1 ? { ...e, attack: 8e-3, sustain: 0.85, release: 0.18 } : e) })) });
var dialog = $("#patchDialog");
$("#savePatch").onclick = () => {
  dialog.returnValue = "";
  $("#patchName").value = s.name;
  dialog.showModal();
  $("#patchName").select();
};
dialog.onclose = () => {
  if (dialog.returnValue !== "save") return;
  let name = $("#patchName").value.trim();
  if (!name) return;
  let next = { ...clone(s), name, type: "USER" }, list = [next, ...userPatches.filter((x) => x.name !== name)];
  if (!store("bhar-one-user-patches", list)) return;
  userPatches = list;
  s = next;
  store("bhar-one-state", s);
  saved = clone(s);
  compare = null;
  changed();
  render3();
  status("SAVED LOCALLY \xB7 " + name.toUpperCase());
};
var recording = null;
var countIn = null;
var pendingTake = null;
var recBtn = $("#record");
var recTime = $("#recTime");
function makeWav(blocks) {
  let frames = blocks.reduce((n, x) => n + x.length / 2, 0), v = new DataView(new ArrayBuffer(44 + frames * 4));
  function str(o2, x) {
    [...x].forEach((c, i) => v.setUint8(o2 + i, c.charCodeAt(0)));
  }
  str(0, "RIFF");
  v.setUint32(4, 36 + frames * 4, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, 48e3, true);
  v.setUint32(28, 192e3, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, frames * 4, true);
  let o = 44;
  for (const block of blocks) for (let x of block) {
    x = Math.max(-1, Math.min(1, x));
    v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true);
    o += 2;
  }
  return new Blob([v], { type: "audio/wav" });
}
var takeDialog = $("#takeDialog");
var takeAudio = $("#takeAudio");
function clearTake() {
  takeAudio.pause();
  takeAudio.removeAttribute("src");
  takeAudio.load();
  if (pendingTake) URL.revokeObjectURL(pendingTake.url);
  pendingTake = null;
}
takeDialog.addEventListener("close", clearTake);
$("#discardTake").onclick = () => takeDialog.close();
$("#saveTake").onclick = () => {
  if (!pendingTake) return;
  let a = el("a");
  a.href = pendingTake.url;
  a.download = pendingTake.name;
  a.click();
  status("WAV SAVED \xB7 48 kHz STEREO");
};
function resetRec() {
  recBtn.disabled = false;
  recBtn.classList.remove("recording");
  recBtn.setAttribute("aria-pressed", "false");
  recBtn.textContent = "\u25CF Record WAV";
  recTime.textContent = "48 kHz \xB7 Stereo";
}
function startTake(c, at) {
  let node = new AudioWorkletNode(c, "bhar-recorder", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" }), mute = c.createGain();
  mute.gain.value = 0;
  audio.an.connect(node);
  node.connect(mute).connect(c.destination);
  let take = { node, mute, blocks: [], start: at, name: s.name };
  recording = take;
  node.port.onmessage = ({ data: data2 }) => {
    if (data2 !== "done") {
      take.blocks.push(data2);
      return;
    }
    audio.an.disconnect(node);
    node.disconnect();
    mute.disconnect();
    recording = null;
    resetRec();
    if (take.cancelled) return;
    if (!take.blocks.length) {
      status("NO AUDIO CAPTURED");
      return;
    }
    let seconds = take.blocks.reduce((n, b) => n + b.length, 0) / 96e3;
    pendingTake = { url: URL.createObjectURL(makeWav(take.blocks)), name: (take.name.replace(/[^a-z0-9]+/gi, "-") || "bhar") + "-" + Date.now() + ".wav" };
    takeAudio.src = pendingTake.url;
    $("#takeInfo").textContent = take.name + " \xB7 " + seconds.toFixed(1) + " seconds \xB7 16-bit PCM";
    takeDialog.showModal();
    animate(takeDialog, { opacity: 0, y: 12, scale: 0.98 });
    status("RECORDING READY \xB7 LISTEN BEFORE SAVING");
  };
  node.port.postMessage({ at });
  return take;
}
recBtn.onclick = async () => {
  if (countIn) {
    const cancelled = countIn;
    countIn = null;
    cancelled.gain.gain.value = 0;
    cancelled.take.cancelled = true;
    recBtn.disabled = true;
    cancelled.take.node.port.postMessage("stop");
    status("RECORDING CANCELLED");
    return;
  }
  if (recording) {
    silenceMetronome();
    recBtn.disabled = true;
    recording.node.port.postMessage("stop");
    return;
  }
  recBtn.disabled = true;
  try {
    await boot();
    let c = audio.c;
    if (c.sampleRate !== 48e3) throw Error("48 kHz audio context unavailable");
    let spacing = 60 / s.bpm, start = c.currentTime + 0.065, at = start + 4 * spacing, gain = c.createGain();
    gain.connect(c.destination);
    const take = startTake(c, at), token = { take, gain };
    countIn = token;
    recBtn.disabled = false;
    recBtn.classList.add("recording");
    recBtn.setAttribute("aria-pressed", "true");
    recBtn.textContent = "Cancel Count-in";
    status("GET READY \xB7 FOUR QUARTER-NOTE BEATS");
    for (let i = 0; i < 4; i++) {
      let t = start + i * spacing, o = c.createOscillator(), v = c.createGain();
      o.frequency.value = i === 0 ? 1600 : 1050;
      v.gain.setValueAtTime(1e-4, t);
      v.gain.exponentialRampToValueAtTime(0.105, t + 4e-3);
      v.gain.exponentialRampToValueAtTime(1e-4, t + 0.055);
      o.connect(v).connect(gain);
      o.start(t);
      o.stop(t + 0.06);
      setTimeout(() => {
        if (countIn === token) {
          recTime.textContent = i + 1 + " / 4";
          animate(recTime, { opacity: 0.35, scale: 1.22 });
        }
      }, Math.max(0, (t - c.currentTime) * 1e3));
    }
    setTimeout(() => {
      gain.disconnect();
      if (countIn === token) {
        countIn = null;
        recBtn.textContent = "\u25A0 Stop Recording";
        status("RECORDING MASTER OUTPUT \xB7 CLICK EXCLUDED");
      }
    }, Math.max(0, (at - c.currentTime) * 1e3));
  } catch (e) {
    resetRec();
    status("RECORDING ERROR \xB7 " + e.message);
  }
};
var metro = false;
var metroNext = 0;
var metroBeat = 0;
var clickBus;
var metroEpoch = 0;
var met = $("#metro");
var meter = $("#meter");
var beat = $("#beat");
function silenceMetronome() {
  metro = false;
  metroEpoch++;
  metroNext = 0;
  metroBeat = 0;
  if (clickBus) clickBus.gain.value = 0;
  met.classList.remove("on");
  met.setAttribute("aria-pressed", "false");
  met.textContent = "Click Off";
  beat.textContent = "\u2014";
  beat.classList.remove("accent");
}
meter.value = load("bhar-one-meter", "4/4");
meter.onchange = () => {
  store("bhar-one-meter", meter.value);
  metroBeat = 0;
  metroEpoch++;
};
met.onclick = async () => {
  try {
    await boot();
    metro = !metro;
    metroEpoch++;
    metroNext = 0;
    metroBeat = 0;
    met.classList.toggle("on", metro);
    met.setAttribute("aria-pressed", String(metro));
    met.textContent = metro ? "Click On" : "Click Off";
    beat.textContent = "\u2014";
    if (!clickBus) {
      clickBus = audio.c.createGain();
      clickBus.connect(audio.c.destination);
    }
    clickBus.gain.value = metro ? 1 : 0;
  } catch {
  }
};
setInterval(() => {
  if (!metro || !audio.w) return;
  if (countIn) {
    metroNext = 0;
    metroBeat = 0;
    return;
  }
  let c = audio.c, now = c.currentTime, [n, d] = meter.value.split("/").map(Number), interval = 60 / s.bpm * 4 / d;
  if (metroNext < now) metroNext = now + 0.015;
  while (metroNext < now + 0.075) {
    let index = metroBeat++ % n, t = metroNext, epoch = metroEpoch, o = c.createOscillator(), g = c.createGain();
    o.frequency.value = index === 0 ? 1530 : 980;
    g.gain.setValueAtTime(1e-4, t);
    g.gain.exponentialRampToValueAtTime(index === 0 ? 0.105 : 0.061, t + 3e-3);
    g.gain.exponentialRampToValueAtTime(1e-4, t + 0.048);
    o.connect(g).connect(clickBus);
    o.start(t);
    o.stop(t + 0.05);
    metroNext += interval;
    setTimeout(() => {
      if (metro && metroEpoch === epoch) {
        beat.textContent = String(index + 1) + " / " + n;
        beat.classList.toggle("accent", index === 0);
        animate(beat, { opacity: 0.48, scale: index === 0 ? 1.26 : 1.1 });
      }
    }, Math.max(0, (t - now) * 1e3));
  }
}, 20);
var masterVolume = $("#masterVolume");
function syncMasterVolume() {
  let percent = Math.round(s.volume * 100);
  masterVolume.value = percent;
  $("#masterVolumeValue").textContent = percent + "%";
  masterVolume.style.setProperty("--fill", percent + "%");
  masterVolume.setAttribute("aria-valuetext", percent + " percent");
}
masterVolume.oninput = () => put("$volume", +masterVolume.value / 100);
var tempo = $("#metroTempo");
function syncTempo() {
  tempo.value = s.bpm;
}
function commitTempo() {
  if (tempo.value.trim() && Number.isFinite(+tempo.value)) put("$bpm", Math.min(280, Math.max(10, Math.round(+tempo.value))));
  else syncTempo();
}
tempo.onchange = commitTempo;
tempo.onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    commitTempo();
    tempo.blur();
  }
};
var guide = $("#manualDialog");
var manualOpen = $("#manualOpen");
var manualLang = $("#manualLang");
var manualBody = $("#manualBody");
var motion = matchMedia("(prefers-reduced-motion: reduce)");
var tamil = load("bhar-one-guide-tamil", false);
var chapter = 0;
function animate(target, properties) {
  if (!motion.matches && gsapWithCSS) {
    gsapWithCSS.fromTo(target, properties, { opacity: 1, x: 0, y: 0, scale: 1, duration: 0.32, ease: "power2.out", clearProps: "transform,opacity", overwrite: "auto" });
  }
}
function renderGuide() {
  let i = +tamil, nav = $("#manualIndex");
  guide.lang = tamil ? "ta" : "en";
  $("#manualTitle").textContent = tamil ? "\u0BAA\u0BAF\u0BA9\u0BB0\u0BCD \u0B95\u0BC8\u0BAF\u0BC7\u0B9F\u0BC1" : "User manual";
  manualLang.textContent = tamil ? "Read in English" : "\u0BA4\u0BAE\u0BBF\u0BB4\u0BBF\u0BB2\u0BCD \u0BAA\u0B9F\u0BBF\u0B95\u0BCD\u0B95";
  manualLang.lang = tamil ? "en" : "ta";
  manualLang.setAttribute("aria-pressed", String(tamil));
  $("#manualClose").setAttribute("aria-label", tamil ? "\u0B95\u0BC8\u0BAF\u0BC7\u0B9F\u0BCD\u0B9F\u0BC8 \u0BAE\u0BC2\u0B9F\u0BC1" : "Close manual");
  nav.setAttribute("aria-label", tamil ? "\u0B95\u0BC8\u0BAF\u0BC7\u0B9F\u0BCD\u0B9F\u0BBF\u0BA9\u0BCD \u0BAA\u0B95\u0BC1\u0BA4\u0BBF\u0B95\u0BB3\u0BCD" : "Manual chapters");
  nav.replaceChildren();
  chapters.forEach((x, j) => {
    let b = button(x[i], () => {
      chapter = j;
      renderGuide();
      nav.children[j].focus();
    }, chapter === j);
    if (chapter === j) b.setAttribute("aria-current", "true");
    nav.append(b);
  });
  let current = chapters[chapter];
  manualBody.replaceChildren(el("h3", "", current[i]));
  current[2].forEach((p) => manualBody.append(el("p", "", p[i])));
  manualBody.scrollTop = 0;
  if (guide.open) animate(manualBody, { opacity: 0.25, y: 8 });
}
manualOpen.onclick = () => {
  renderGuide();
  guide.showModal();
  animate(guide, { opacity: 0, y: 16, scale: 0.975 });
  manualLang.focus();
};
manualLang.onclick = () => {
  tamil = !tamil;
  store("bhar-one-guide-tamil", tamil);
  renderGuide();
};
$("#manualClose").onclick = () => guide.close();
guide.addEventListener("click", (e) => {
  if (e.target === guide) {
    let r = guide.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) guide.close();
  }
});
guide.addEventListener("close", () => manualOpen.focus());
var signal = new Float32Array(512);
var waveCanvases = [];
var waveDirty = true;
var frameClock = 0;
var scopeEl = null;
var curveEl = null;
function invalidateViz() {
  waveDirty = true;
}
function vizRebuild() {
  scopeEl = null;
  curveEl = null;
  waveDirty = true;
}
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  if (PERF.frameMs && t - frameClock < PERF.frameMs) return;
  frameClock = t;
  if (recording && !countIn) {
    let d = Math.max(0, Math.floor(audio.c.currentTime - recording.start));
    recTime.textContent = String(Math.floor(d / 60)).padStart(2, "0") + ":" + String(d % 60).padStart(2, "0");
  }
  // the full-screen keyboard covers every scope and curve: leave the main thread to touch and MIDI input
  if (stage.on) return;
  let p = part2();
  if (waveDirty) {
    waveDirty = false;
    for (let i = 0; i < waveCanvases.length; i++) {
      let cv = waveCanvases[i];
      if (!cv.isConnected) continue;
      let o = p.osc[+cv.dataset.osc];
      plot(cv, (x) => {
        let q = x * 1.999 % 1;
        return wave(q, o.shape, o.angle) * (1 - o.mix) + (q >= o.pw ? 1 : -1) * o.mix;
      });
    }
  }
  if (!scopeEl || !scopeEl.isConnected) scopeEl = $(".scope");
  if (scopeEl) {
    if (audio.an && voices) {
      audio.an.getFloatTimeDomainData(signal);
      plot(scopeEl, (x) => Math.tanh(signal[Math.round(x * 511)] * 4));
    } else {
      let t2 = t;
      plot(scopeEl, (x) => 0.43 * Math.sin(x * 26 + t2 * 1e-3) * Math.sin(Math.PI * x) + 0.11 * Math.sin(x * 73 + t2 * 18e-4));
    }
  }
  if (!curveEl || !curveEl.isConnected) curveEl = $(".curve");
  if (curveEl) {
    let e = p.env[curveEl.dataset.eg], end = e.delay + e.attack + e.hold + e.decay + 0.55, held = env(e, end);
    plot(curveEl, (x) => {
      let time = x * (end + e.release + 0.04);
      return 1.75 * env(e, time, time > end ? time - end : -1, held) - 0.86;
    });
  }
}
function bootRenderLoop() {
  wireEngineReadout();
  window.addEventListener("resize", invalidateViz, { passive: true });
  window.addEventListener("orientationchange", invalidateViz, { passive: true });
  requestAnimationFrame(frame);
}

// stage.js - full-screen performance keyboard.
// The deck (performance controls + keys) is promoted to a fixed layer that
// fills the viewport and, where the browser allows it, real full-screen is
// requested as well. The keys are never re-created: the 61-key strip is made
// wider than its viewport and slid sideways, so touch, computer-keyboard and
// MIDI input keep working exactly as before.
var deckEl = $(".deck");
var fullBtn = $("#fullKeys");
var keysView = $("#keysView");
var keyMap = $("#keyMap");
var keyMapWin = $("#keyMapWin");
var rotateBtn = $("#stageRotate");
var isBlackKey = (n) => [1, 3, 6, 8, 10].includes(n % 12);
var whiteNotes = [];
for (let n = 36; n <= 96; n++) if (!isBlackKey(n)) whiteNotes.push(n);
var WHITE_COUNT = whiteNotes.length;
var ZOOMS = [7, 8, 10, 12, 15, 18, 22, 26, 29, WHITE_COUNT];
var stage = { on: false, native: false, visible: WHITE_COUNT, start: 7, manual: false, wide: null, locked: false, canRotate: true };
var coarse = matchMedia("(pointer: coarse)");
var fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
(function drawKeyMap() {
  let svg = `<svg viewBox="0 0 ${WHITE_COUNT} 10" preserveAspectRatio="none" aria-hidden="true">`, w = 0;
  for (let n = 36; n <= 96; n++) {
    if (isBlackKey(n)) continue;
    svg += `<rect x="${w + 0.06}" y="0" width="0.88" height="10" fill="${n % 12 ? "#c3cde6" : "#eef3ff"}"/>`;
    w++;
  }
  w = 0;
  for (let n = 36; n <= 96; n++) {
    if (isBlackKey(n)) svg += `<rect x="${(w - 0.3).toFixed(2)}" y="0" width="0.6" height="6" fill="#161b30"/>`;
    else w++;
  }
  keyMap.insertAdjacentHTML("afterbegin", svg + "</svg>");
})();
var stageToast = $("#stageToast");
var stageToastTimer = 0;
function stageSay(text) {
  stageToast.textContent = text;
  stageToast.classList.add("show");
  clearTimeout(stageToastTimer);
  stageToastTimer = setTimeout(() => stageToast.classList.remove("show"), 2600);
}
// sounding notes are dotted on the mini keyboard, so notes played on a
// controller stay visible even when they are outside the keys on screen
var mapMarks = [];
function stageMark(n, on) {
  if (n < 0) {
    for (const m of mapMarks) if (m) m.hidden = true;
    return;
  }
  if (n < 36 || n > 96 || !keyMap) return;
  let m = mapMarks[n];
  if (!m) {
    if (!on) return;
    let w = whiteNotes.filter((x) => x < n).length;
    m = mapMarks[n] = el("i", "mapNote" + (isBlackKey(n) ? " black" : ""));
    m.style.left = ((isBlackKey(n) ? w - 0.3 : w + 0.06) / WHITE_COUNT * 100).toFixed(3) + "%";
    m.style.width = ((isBlackKey(n) ? 0.6 : 0.88) / WHITE_COUNT * 100).toFixed(3) + "%";
    keyMap.insertBefore(m, keyMapWin);
  }
  m.hidden = !on;
}
function stageFit() {
  let w = keysView.clientWidth || window.innerWidth, fit = Math.floor(w / (coarse.matches ? 38 : 26)), pick = ZOOMS[0];
  for (const z of ZOOMS) if (z <= fit) pick = z;
  return pick;
}
function stageView(visible, start) {
  stage.visible = Math.max(ZOOMS[0], Math.min(WHITE_COUNT, visible));
  stage.start = Math.max(0, Math.min(WHITE_COUNT - stage.visible, Math.round(start)));
  let lo = note(whiteNotes[stage.start]), hi = note(whiteNotes[stage.start + stage.visible - 1]);
  deckEl.style.setProperty("--keys-w", (WHITE_COUNT / stage.visible * 100).toFixed(3) + "%");
  deckEl.style.setProperty("--keys-x", (-stage.start / WHITE_COUNT * 100).toFixed(3) + "%");
  deckEl.style.setProperty("--key-w", ((keysView.clientWidth || window.innerWidth) / stage.visible).toFixed(1) + "px");
  keyMapWin.style.left = stage.start / WHITE_COUNT * 100 + "%";
  keyMapWin.style.width = stage.visible / WHITE_COUNT * 100 + "%";
  $("#keysRange").textContent = lo + "\u2013" + hi;
  keyMap.setAttribute("aria-valuemin", 0);
  keyMap.setAttribute("aria-valuemax", WHITE_COUNT - stage.visible);
  keyMap.setAttribute("aria-valuenow", stage.start);
  keyMap.setAttribute("aria-valuetext", lo + " to " + hi);
  $("#keysLeft").disabled = stage.start <= 0;
  $("#keysRight").disabled = stage.start >= WHITE_COUNT - stage.visible;
  $("#keysFewer").disabled = stage.visible <= ZOOMS[0];
  $("#keysMore").disabled = stage.visible >= WHITE_COUNT;
}
function stageZoom(dir) {
  let i = ZOOMS.findIndex((z) => z >= stage.visible), next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))];
  stage.manual = true;
  stageView(next, stage.start + (stage.visible - next) / 2);
}
function stageRefit() {
  if (!stage.on) return;
  let wide = window.innerWidth >= window.innerHeight;
  if (wide !== stage.wide) {
    stage.wide = wide;
    stage.manual = false;
  }
  stageView(stage.manual ? stage.visible : stageFit(), stage.start);
  invalidateViz();
}
function stageRotateState() {
  rotateBtn.hidden = !(stage.on && stage.native && stage.canRotate && coarse.matches && screen.orientation && screen.orientation.lock);
}
function stageEnter() {
  if (stage.on) return;
  stage.on = true;
  stage.manual = false;
  stage.wide = null;
  document.documentElement.classList.add("stage-open");
  deckEl.classList.add("stage");
  fullBtn.setAttribute("aria-pressed", "true");
  fullBtn.title = "Leave the full-screen keyboard (Esc)";
  fullBtn.lastElementChild.textContent = "Exit";
  stageRefit();
  // the entrance fade competes with the switch to full screen on slow phones
  if (PERF.tier === "high" && !coarse.matches) animate(deckEl, { opacity: 0, scale: 0.985 });
  status(coarse.matches ? "FULL-SCREEN KEYBOARD" : "FULL-SCREEN KEYBOARD \xB7 ESC TO EXIT");
  wakeSync();
  let root = document.documentElement, request = root.requestFullscreen || root.webkitRequestFullscreen;
  if (request && !fsElement()) {
    try {
      let asked = request.call(root, { navigationUI: "hide" });
      if (asked && asked.catch) asked.catch(() => {
      });
    } catch {
    }
  }
}
function stageExit() {
  if (!stage.on) return;
  stage.on = false;
  if (stage.locked) {
    try {
      screen.orientation.unlock();
    } catch {
    }
    stage.locked = false;
  }
  if (stage.native && fsElement()) {
    try {
      let left = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      if (left && left.catch) left.catch(() => {
      });
    } catch {
    }
  }
  stage.native = false;
  document.documentElement.classList.remove("stage-open");
  deckEl.classList.remove("stage");
  for (const k of ["--keys-w", "--keys-x", "--key-w"]) deckEl.style.removeProperty(k);
  fullBtn.setAttribute("aria-pressed", "false");
  fullBtn.title = "Open the keyboard and performance controls full screen";
  fullBtn.lastElementChild.textContent = "Full Screen";
  stageRotateState();
  invalidateViz();
  stageToast.classList.remove("show");
  wakeSync();
  status("KEYBOARD RESTORED");
  deckEl.scrollIntoView({ block: "nearest" });
}
fullBtn.onclick = () => stage.on ? stageExit() : stageEnter();
for (const name of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(name, () => {
  let active = !!fsElement();
  if (active && stage.on) stage.native = true;
  else if (!active && stage.native) {
    stage.native = false;
    stageExit();
  }
  stageRotateState();
});
rotateBtn.onclick = async () => {
  try {
    if (stage.locked) {
      screen.orientation.unlock();
      stage.locked = false;
    } else {
      await screen.orientation.lock(window.innerWidth >= window.innerHeight ? "portrait" : "landscape");
      stage.locked = true;
    }
  } catch {
    stage.canRotate = false;
    stageRotateState();
  }
};
$("#stagePanic").onclick = () => {
  panic();
  status("ALL NOTES OFF");
};
$("#keysLeft").onclick = () => stageView(stage.visible, stage.start - 7);
$("#keysRight").onclick = () => stageView(stage.visible, stage.start + 7);
$("#keysFewer").onclick = () => stageZoom(-1);
$("#keysMore").onclick = () => stageZoom(1);
var mapGrab = null;
function mapMove(e) {
  let r = keyMap.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * WHITE_COUNT;
  stageView(stage.visible, x - mapGrab.offset);
}
keyMap.onpointerdown = (e) => {
  let r = keyMap.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * WHITE_COUNT;
  mapGrab = { id: e.pointerId, offset: x >= stage.start && x <= stage.start + stage.visible ? x - stage.start : stage.visible / 2 };
  keyMap.setPointerCapture(e.pointerId);
  mapMove(e);
};
keyMap.onpointermove = (e) => {
  if (mapGrab && mapGrab.id === e.pointerId) mapMove(e);
};
keyMap.onpointerup = keyMap.onpointercancel = () => {
  mapGrab = null;
};
keyMap.onkeydown = (e) => {
  let d = { ArrowLeft: -1, ArrowRight: 1, PageDown: -7, PageUp: 7, Home: -WHITE_COUNT, End: WHITE_COUNT }[e.key];
  if (!d) return;
  e.preventDefault();
  stageView(stage.visible, stage.start + d);
};
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && stage.on && !document.querySelector("dialog[open]")) stageExit();
});
deckEl.addEventListener("contextmenu", (e) => {
  if (stage.on && !e.target.closest("select")) e.preventDefault();
});
window.addEventListener("resize", stageRefit, { passive: true });
window.addEventListener("orientationchange", () => setTimeout(stageRefit, 250), { passive: true });
if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => stage.on && requestAnimationFrame(stageRefit)).observe(keysView);
stageView(WHITE_COUNT, 0);
stage.start = 7;

render3();
animate(document.querySelectorAll(".column, .atelier, .deck"), { opacity: 0.3, y: 10 });
bootRenderLoop();
fetch(new URL("../json/bhar-synth.json", import.meta.url)).then((r) => {
  if (!r.ok) throw Error();
  return r.json();
}).then((bank2) => {
  if (bank2.presets?.length && bank2.presets.every(patchOK)) {
    factory.splice(0, factory.length, ...bank2.presets);
    listing();
    if (tab === "Presets") renderScreen();
  }
}).catch(() => {
});
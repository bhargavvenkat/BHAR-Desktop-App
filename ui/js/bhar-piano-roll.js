/* ============================================================
   BHAR Keys · Piano Roll Studio
   A glassmorphic, Logic-flavoured piano roll for the BHAR Keys engine.
   Sections:  1 utils · 2 state · 3 presets · 4 audio · 5 render
              6 interaction · 7 MIDI I/O · 8 UI · 9 boot
   ============================================================ */
(function () {
  'use strict';

  /* ------------------------------------------------------------------
     1 · UTILITIES
     ------------------------------------------------------------------ */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const uid = (() => { let i = 0; return () => 'n' + (++i).toString(36); })();
  const deep = (o) => JSON.parse(JSON.stringify(o));
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const mod = isMac ? '⌘' : 'Ctrl+';

  const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const BLACK = [1, 3, 6, 8, 10];
  const isBlack = (m) => BLACK.indexOf(((m % 12) + 12) % 12) > -1;
  const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12];
  const octave = (m) => Math.floor(m / 12) - 1;
  const fullName = (m) => noteName(m) + octave(m);
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  const SCALES = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    harmonic: [0, 2, 3, 5, 7, 8, 11],
    melodic: [0, 2, 3, 5, 7, 9, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    phrygian: [0, 1, 3, 5, 7, 8, 10],
    lydian: [0, 2, 4, 6, 7, 9, 11],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    pentMajor: [0, 2, 4, 7, 9],
    pentMinor: [0, 3, 5, 7, 10],
    blues: [0, 3, 5, 6, 7, 10],
    whole: [0, 2, 4, 6, 8, 10],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  };
  const SCALE_LABELS = {
    major: 'Major', minor: 'Natural minor', harmonic: 'Harmonic minor', melodic: 'Melodic minor',
    dorian: 'Dorian', phrygian: 'Phrygian', lydian: 'Lydian', mixolydian: 'Mixolydian',
    pentMajor: 'Major pentatonic', pentMinor: 'Minor pentatonic', blues: 'Blues',
    whole: 'Whole tone', chromatic: 'Chromatic'
  };
  const CHORDS = [
    ['Major', [0, 4, 7]], ['Minor', [0, 3, 7]], ['Dom 7', [0, 4, 7, 10]],
    ['Min 7', [0, 3, 7, 10]], ['Maj 7', [0, 4, 7, 11]], ['Sus 4', [0, 5, 7]],
    ['Add 9', [0, 4, 7, 14]], ['6th', [0, 4, 7, 9]], ['Octave', [0, 12]],
    ['Power 5', [0, 7, 12]], ['Minor 9', [0, 3, 7, 10, 14]], ['Maj 9', [0, 4, 7, 11, 14]]
  ];

  /* colour ramp for velocity — 0 soft cyan · 1 hard rose */
  const VEL_STOPS = [
    [0.0, [86, 166, 245]],
    [0.26, [104, 118, 246]],
    [0.50, [124, 92, 246]],
    [0.72, [172, 82, 226]],
    [0.88, [228, 74, 150]],
    [1.0, [242, 64, 104]]
  ];
  function velRGB(v) {
    const t = clamp((v - 1) / 126, 0, 1);
    for (let i = 1; i < VEL_STOPS.length; i++) {
      if (t <= VEL_STOPS[i][0]) {
        const [t0, c0] = VEL_STOPS[i - 1], [t1, c1] = VEL_STOPS[i];
        const k = (t - t0) / (t1 - t0 || 1);
        return [Math.round(lerp(c0[0], c1[0], k)), Math.round(lerp(c0[1], c1[1], k)), Math.round(lerp(c0[2], c1[2], k))];
      }
    }
    return VEL_STOPS[VEL_STOPS.length - 1][1];
  }
  const rgb = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a == null ? 1 : a) + ')';
  const lighten = (c, k) => c.map((x) => Math.round(lerp(x, 255, k)));
  const darken = (c, k) => c.map((x) => Math.round(x * (1 - k)));

  function fmtTempo(t) { return (Math.round(t * 10) / 10).toFixed(1); }
  function fmtPos(beat) {
    const b = Math.max(0, beat);
    const bar = Math.floor(b / 4) + 1;
    const beatIn = Math.floor(b % 4) + 1;
    const div = Math.floor((b % 1) * 4) + 1;
    const tick = Math.floor(((b * 4) % 1) * 240) + 1;
    return bar + ' ' + beatIn + ' ' + div + ' ' + String(tick).padStart(3, '0');
  }

  /* ------------------------------------------------------------------
     2 · STATE
     ------------------------------------------------------------------ */
  const S = {
    /* musical */
    tempo: 120, bars: 4, beatsPerBar: 4, ppq: 96,
    notes: [], sel: new Set(), pedal: [],
    /* view */
    pxB: 56, rowH: 18, pxX: 0, pxY: 0, midiTop: 108, midiBottom: 21,
    zoom: 56, vzoom: 18,
    /* tools */
    mode: 'roll', tool: 'pencil', snap: true, showKeys: false, follow: true,
    /* quantize */
    quantOn: true, grid: 0.25, strength: 100, swing: 50, humanize: 0,
    scaleOn: false, snapScale: false, root: 0, scale: 'major',
    /* expression */
    vel: 89, lenMode: 'auto',
    sustainOn: false, sustainAmt: 0,
    /* transport */
    playing: false, loop: true, loopStart: 0, loopEnd: 16, metro: false,
    playhead: 0, recArmed: false,
    /* engine */
    preset: null, presets: [], groups: {}, source: 'json',
    master: 82, roomMix: 45, octave: 3,
    history: [], future: [], lastAudition: 0, hoverId: null
  };
  const rows = () => S.midiTop - S.midiBottom + 1;
  const totalBeats = () => S.bars * S.beatsPerBar;
  const xOf = (beat) => beat * S.pxB - S.pxX;
  const beatOf = (px) => (px + S.pxX) / S.pxB;
  const yOf = (midi) => (S.midiTop - midi) * S.rowH - S.pxY;
  const midiOf = (py) => S.midiTop - Math.floor((py + S.pxY) / S.rowH);
  const inScale = (m) => (SCALES[S.scale] || SCALES.major).indexOf((((m - S.root) % 12) + 12) % 12) > -1;
  const snapBeat = (b) => (S.snap ? Math.round(b / S.grid) * S.grid : b);
  const snapMidi = (m) => {
    if (!S.snapScale) return m;
    let m2 = clamp(m, S.midiBottom, S.midiTop);
    for (let d = 0; d < 13; d++) {
      if (inScale(m2 + d) && m2 + d <= S.midiTop) return m2 + d;
      if (inScale(m2 - d) && m2 - d >= S.midiBottom) return m2 - d;
    }
    return m2;
  };

  /* ------------------------------------------------------------------
     3 · PRESET STORE
     ------------------------------------------------------------------ */
  function ingestLibrary(data) {
    if (!data || !data.presets) return false;
    S.groups = data.groups || {};
    S.presets = data.presets.map((p, i) => Object.assign({ idx: i }, p));
    S.demos = data.demos || {};
    return true;
  }
  function presetByName(name) {
    return S.presets.find((p) => p.name === name) || S.presets[0] || null;
  }
  function groupInk(g) {
    const grp = S.groups[g];
    return (grp && grp.ink) || '#c6b9ff';
  }
  function demoNotesFor(preset) {
    const g = preset && preset.group;
    const demo = (S.demos && S.demos[g]) || [[60, 0, 0.5, 0.8], [64, 0.5, 0.5, 0.72], [67, 1, 1, 0.78]];
    return demo.map((d) => ({ id: uid(), midi: d[0], start: d[1], dur: Math.max(0.06, d[2]), vel: Math.round((d[3] || 0.8) * 127) }));
  }

  /* ------------------------------------------------------------------
     4 · AUDIO ENGINE
     ------------------------------------------------------------------ */
  const A = {
    ctx: null, master: null, comp: null, dry: null,
    roomIn: null, roomGain: null, conv: null,
    delayIn: null, delay: null, delayFb: null, delayGain: null,
    waveCache: Object.create(null), voices: new Set(), noise: null
  };

  function makePulseWave(ctx, duty) {
    const key = 'p' + duty;
    if (A.waveCache[key]) return A.waveCache[key];
    const n = 32, real = new Float32Array(n), imag = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      real[i] = (2 / (i * Math.PI)) * Math.sin(i * Math.PI * duty);
      imag[i] = 0;
    }
    /* build sine-phase pulse by summing sines via imag */
    const r2 = new Float32Array(n), i2 = new Float32Array(n);
    for (let i = 1; i < n; i++) i2[i] = (2 / (i * Math.PI)) * Math.sin(i * Math.PI * duty);
    const w = ctx.createPeriodicWave(r2, i2, { disableNormalization: false });
    A.waveCache[key] = w;
    return w;
  }

  function makeImpulse(ctx, seconds, decay) {
    const rate = ctx.sampleRate;
    const len = Math.max(1, Math.floor(rate * seconds));
    const buf = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay) * (1 - Math.exp(-i / (rate * 0.004)));
        d[i] = (Math.random() * 2 - 1) * env * (c ? 0.92 : 1);
      }
    }
    return buf;
  }

  function ensureAudio() {
    if (A.ctx) {
      if (A.ctx.state === 'suspended') A.ctx.resume();
      return A.ctx;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx({ latencyHint: 'interactive' });
    A.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.82;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 3.2;
    comp.attack.value = 0.004; comp.release.value = 0.22;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 2; limiter.ratio.value = 14;
    limiter.attack.value = 0.002; limiter.release.value = 0.1;

    master.connect(comp); comp.connect(limiter); limiter.connect(ctx.destination);
    A.master = master; A.comp = comp;

    /* per-voice send buses (a Send node has a single input, so every
       voice gets its own — avoids summing multiple outputs into one input) */
    const dry = ctx.createGain(); dry.gain.value = 1; dry.connect(master);
    A.dry = dry;
    const roomBus = ctx.createGain(); roomBus.gain.value = 1;
    const delayBus = ctx.createGain(); delayBus.gain.value = 1;
    A.roomBus = roomBus; A.delayBus = delayBus;

    /* reverb */
    const conv = ctx.createConvolver();
    conv.buffer = makeImpulse(ctx, 2.9, 2.6);
    const roomGain = ctx.createGain(); roomGain.gain.value = 0.42;
    const roomIn = ctx.createGain(); roomIn.gain.value = 1;
    const roomHP = ctx.createBiquadFilter(); roomHP.type = 'highpass'; roomHP.frequency.value = 220;
    const roomLP = ctx.createBiquadFilter(); roomLP.type = 'lowpass'; roomLP.frequency.value = 6200;
    roomBus.connect(roomIn);
    roomIn.connect(roomHP); roomHP.connect(roomLP); roomLP.connect(conv);
    conv.connect(roomGain); roomGain.connect(master);
    A.conv = conv; A.roomIn = roomIn; A.roomGain = roomGain;

    /* ping-pong-ish delay */
    const delayIn = ctx.createGain();
    const dl = ctx.createDelay(1.6); dl.delayTime.value = 0.28;
    const fb = ctx.createGain(); fb.gain.value = 0.32;
    const dlLP = ctx.createBiquadFilter(); dlLP.type = 'lowpass'; dlLP.frequency.value = 3200;
    const dlGain = ctx.createGain(); dlGain.gain.value = 0.9;
    delayBus.connect(delayIn);
    delayIn.connect(dl); dl.connect(dlLP); dlLP.connect(fb); fb.connect(dl);
    dlLP.connect(dlGain); dlGain.connect(master);
    A.delayIn = delayIn; A.delay = dl; A.delayFb = fb; A.delayGain = dlGain;

    /* noise buffer for percussive transients */
    const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
    const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    A.noise = nb;

    applyMix();
    return ctx;
  }

  function applyMix() {
    if (!A.ctx) return;
    const m = S.master / 100;
    A.master.gain.setTargetAtTime(Math.pow(m, 1.25) * 1.12, A.ctx.currentTime, 0.02);
    const r = S.roomMix / 100;
    A.roomGain.gain.setTargetAtTime(r * 0.85, A.ctx.currentTime, 0.05);
  }

  /* --- custom periodic wave cache for pulse/sync types --- */
  function oscType(ctx, node, wave) {
    switch (wave) {
      case 'sine': case 'triangle': case 'sawtooth': case 'square':
        node.type = wave; break;
      case 'tri': node.type = 'triangle'; break;
      case 'saw': node.type = 'sawtooth'; break;
      case 'pulse33': node.setPeriodicWave(makePulseWave(ctx, 0.33)); break;
      case 'pulse20': node.setPeriodicWave(makePulseWave(ctx, 0.2)); break;
      case 'pwm': node.setPeriodicWave(makePulseWave(ctx, 0.42)); break;
      case 'sync': node.type = 'sawtooth'; break;
      default: node.type = 'sawtooth';
    }
  }

  const WMUL = { sine: 1, tri: 1.35, triangle: 1.35, saw: 0.62, sawtooth: 0.62, square: 0.5, pulse33: 0.55, pulse20: 0.5, pwm: 0.55, sync: 0.6 };

  /* Build & start one voice. Returns a handle with release(seconds). */
  function startVoice(preset, midi, vel, when, outTargets) {
    const ctx = ensureAudio();
    if (!ctx) return null;
    const t = Math.max(ctx.currentTime, when || ctx.currentTime);
    const p = preset || {};
    const fc = mtof(midi);
    const vn = clamp(vel, 1, 127) / 127;

    const amp = p.amp || [0.01, 0.4, 0.7, 0.3];
    const flt = p.filter || [1800, 1.2, 1, 0.02, 0.6, 2];
    const level = (p.level == null ? 1 : p.level);
    const layers = p.layers || [['sine', 0, 0, 0.85, 0]];

    /* per-voice mixer */
    const vGain = ctx.createGain();
    vGain.gain.value = 0.0001;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const kt = clamp(flt[2] || 1, 0, 4);
    const base = clamp(flt[0] * Math.pow(2, ((midi - 60) / 12) * 0.35 * kt), 60, 16000);
    const q = clamp(flt[1] || 1, 0.2, 22);
    filter.Q.value = q;
    const envOct = flt[5] == null ? 1.5 : flt[5];
    const nBright = 0.45 + vn * 1.15;
    const fOpen = clamp(base * Math.pow(2, envOct * 0.55 * nBright), 80, 17000);
    const fBody = clamp(base * Math.pow(2, envOct * 0.12), 70, 16000);
    filter.frequency.setValueAtTime(fOpen, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(70, fBody), t + Math.max(0.06, flt[4] || 0.4));

    /* drive stage */
    const drive = p.drive || 1;
    let pre = vGain;
    if (drive > 1.02) {
      const ws = ctx.createWaveShaper();
      const n = 1024, curve = new Float32Array(n), k = drive * 1.6;
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        curve[i] = Math.tanh(x * k) / Math.tanh(k);
      }
      ws.curve = curve; ws.oversample = '2x';
      vGain.connect(ws);
      pre = ws;
    }
    pre.connect(filter);

    /* merge into outs */
    const outs = (outTargets ? outTargets.filter(Boolean) : []);
    if (!outs.length) outs.push(A.dry);
    const roomSend = ctx.createGain();
    roomSend.gain.value = clamp((p.room == null ? 0.25 : p.room) * 0.9, 0, 1.2);
    filter.connect(roomSend); roomSend.connect(A.roomBus);
    outs.forEach((o) => filter.connect(o));

    /* delay only when the patch asks for it */
    if (p.echo) {
      const ds = ctx.createGain(); ds.gain.value = clamp(p.echo[2] || 0.25, 0, 1);
      filter.connect(ds); ds.connect(A.delayBus);
      A.delay.delayTime.setTargetAtTime(clamp(p.echo[1] || 0.25, 0.02, 1.4), t, 0.05);
      A.delayFb.gain.setTargetAtTime(clamp(p.echo[0] || 0.2, 0, 0.85), t, 0.05);
    }

    /* ---- layers ---- */
    const oscs = [], mods = [];
    const detuneSpread = [];
    layers.forEach((L, li) => {
      const wave = L[0], semi = L[1] || 0, cents = L[2] || 0, lg = L[3] == null ? 0.7 : L[3], pan = L[4] || 0;
      const o = ctx.createOscillator();
      oscType(ctx, o, wave);
      const f = fc * Math.pow(2, semi / 12);
      o.frequency.setValueAtTime(f, t);
      o.detune.setValueAtTime(cents + (p.drift ? rnd(-p.drift, p.drift) : 0), t);

      /* glide from previous note (mono-style) */
      if (p.glide) o.detune.setTargetAtTime(cents, t, Math.max(0.01, p.glide * 0.5));

      const g = ctx.createGain();
      const mul = (WMUL[wave] || 0.6);
      g.gain.value = lg * mul;

      /* pwm shimmer: slow LFO on layer gain */
      if (wave === 'pwm' && p.pwm) {
        const lfo = ctx.createOscillator(); lfo.frequency.value = 0.28 + (p.pwm || 0.3);
        const lg2 = ctx.createGain(); lg2.gain.value = lg * mul * (p.pwm || 0.3) * 0.5;
        lfo.connect(lg2); lg2.connect(g.gain); lfo.start(t); mods.push(lfo);
      }
      /* vibrato */
      if (p.vibrato && li === 0) {
        const lfo = ctx.createOscillator(); lfo.frequency.value = clamp(p.vibrato[0], 0.2, 14);
        const lg3 = ctx.createGain(); lg3.gain.value = clamp(p.vibrato[1], 0, 60);
        const ramp = ctx.createGain(); ramp.gain.setValueAtTime(0, t);
        ramp.gain.linearRampToValueAtTime(1, t + Math.min(0.9, Math.max(0.15, amp[1] * 1.4)));
        lfo.connect(lg3); lg3.connect(ramp); ramp.connect(o.detune);
        lfo.start(t); mods.push(lfo);
      }
      /* FM pair */
      if (p.fm && li === 0) {
        const mo = ctx.createOscillator(); mo.type = 'sine';
        mo.frequency.setValueAtTime(f * (p.fm[0] || 2), t);
        const mg = ctx.createGain();
        const ix = (p.fm[1] || 1.5) * f * (p.fm[2] || 0.3) * 0.5;
        mg.gain.setValueAtTime(ix * (0.35 + vn), t);
        mg.gain.exponentialRampToValueAtTime(Math.max(0.001, ix * 0.06), t + Math.max(0.08, p.fm[3] || 0.05) * 8);
        mo.connect(mg); mg.connect(o.frequency);
        mo.start(t); mods.push(mo);
      }

      let tail = o;
      if (pan && ctx.createStereoPanner) {
        const sp = ctx.createStereoPanner();
        sp.pan.value = clamp(pan, -1, 1);
        o.connect(g); g.connect(sp); tail = sp;
      } else {
        o.connect(g);
      }
      tail.connect(vGain);
      o.start(t);
      oscs.push(o);
      detuneSpread.push(cents);
    });

    /* ---- amp envelope ---- */
    const peak = clamp(0.30 * level * Math.pow(vn, 1.35) * (p.layers ? 1 : 0.9), 0.0005, 1.1);
    const aT = Math.max(0.003, amp[0] || 0.01);
    const dT = Math.max(0.02, amp[1] || 0.3);
    const sus = clamp(amp[2] == null ? 0.7 : amp[2], 0, 1);
    const rel = Math.max(0.03, amp[3] || 0.25);
    vGain.gain.setValueAtTime(0.0001, t);
    vGain.gain.linearRampToValueAtTime(peak, t + aT);
    vGain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * sus), t + aT + dT);

    /* tremolo */
    if (p.trem) {
      const lfo = ctx.createOscillator(); lfo.frequency.value = clamp(p.trem[0], 0.2, 12);
      const amt = ctx.createGain(); amt.gain.value = clamp(p.trem[1], 0, 0.8) * peak;
      lfo.connect(amt); amt.connect(vGain.gain);
      lfo.start(t); mods.push(lfo);
    }
    /* filter motion */
    if (p.motion) {
      const lfo = ctx.createOscillator(); lfo.frequency.value = clamp(p.motion[0], 0.02, 8);
      const amt = ctx.createGain(); amt.gain.value = clamp(p.motion[1], 0, 4000);
      lfo.connect(amt); amt.connect(filter.frequency);
      lfo.start(t); mods.push(lfo);
    }
    /* chorus: mild detune wobble */
    if (p.chorus) {
      const lfo = ctx.createOscillator(); lfo.frequency.value = clamp(p.chorusRate || 0.35, 0.05, 4);
      const amt = ctx.createGain(); amt.gain.value = clamp(p.chorus, 0, 1) * 14;
      lfo.connect(amt);
      oscs.forEach((o) => amt.connect(o.detune));
      lfo.start(t); mods.push(lfo);
    }

    const voice = {
      midi, preset: p, t0: t, gain: vGain, filter, oscs, mods,
      held: false, released: false, peak, rel,
      release(whenArgs) {
        const at = Math.max(ctx.currentTime, whenArgs || ctx.currentTime);
        if (voice.released) return;
        voice.released = true;
        voice.gain.gain.cancelScheduledValues(at);
        const cur = Math.max(0.0001, voice.gain.gain.value);
        voice.gain.gain.setValueAtTime(cur, at);
        voice.gain.gain.exponentialRampToValueAtTime(0.0001, at + rel);
        oscs.forEach((o) => { try { o.stop(at + rel + 0.05); } catch (e) {} });
        mods.forEach((o) => { try { o.stop(at + rel + 0.05); } catch (e) {} });
        setTimeout(() => { A.voices.delete(voice); try { vGain.disconnect(); roomSend.disconnect(); } catch (e) {} }, (rel + 0.2) * 1000);
        voice.stopAt = at + rel;
      },
      hold() { voice.held = true; },
      unhold() { if (voice.held) { voice.held = false; voice.release(); } }
    };
    A.voices.add(voice);
    return voice;
  }

  function stopAllVoices(fade) {
    A.voices.forEach((v) => v.release(A.ctx ? A.ctx.currentTime + (fade || 0.01) : 0));
  }

  function auditionNote(midi, vel, dur) {
    const v = startVoice(S.preset, midi, vel, null);
    if (!v) return;
    setTimeout(() => v.release(), Math.max(80, (dur || 0.9) * 1000));
  }

  function metroClick(time, accent) {
    const ctx = ensureAudio(); if (!ctx) return;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.value = accent ? 1760 : 1200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(accent ? 0.075 : 0.045, time + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
    o.connect(g); g.connect(A.master);
    o.start(time); o.stop(time + 0.08);
  }

  /* ------------------------------------------------------------------
     5 · CANVAS RENDERING
     ------------------------------------------------------------------ */
  const els = {};
  const KEYS_W = 88;
  let dpr = Math.min(2, window.devicePixelRatio || 1);

  let rollC, rollX, keysC, keysX, rulerC, rulerX, velC, velX;
  let rollW = 0, rollH = 0, keysH = 0, rulerW = 0, velW = 0, velH = 0;

  function hostSize(host) {
    if (!host) return { w: 0, h: 0 };
    return { w: host.clientWidth || 0, h: host.clientHeight || 0 };
  }

  function fit(canvas, host, w, h) {
    if (!canvas) return { ctx: null, w: 0, h: 0 };
    if (w == null) {
      const hs = hostSize(host);
      const r = canvas.getBoundingClientRect();
      w = Math.round(hs.w || r.width);
      h = Math.round(hs.h || r.height);
    }
    if (!w || !h || w < 2 || h < 2) return { ctx: null, w: 0, h: 0 };
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: c, w: w, h: h };
  }

  function measure() {
    if (!els.roll || !els.keys || !els.ruler || !els.vel) return;
    const r1 = fit(els.roll, els.canvasWrap); rollC = r1.ctx; rollW = r1.w; rollH = r1.h;
    const r2 = fit(els.keys, els.keysWrap); keysC = r2.ctx; keysH = r2.h;
    const r3 = fit(els.ruler, els.rulerWrap); rulerC = r3.ctx; rulerW = r3.w;
    const r4 = fit(els.vel, els.velStrip); velC = r4.ctx; velW = r4.w; velH = r4.h;
  }

  function sizeOK() {
    if (!els.canvasWrap) return false;
    return rollH > 2 && Math.abs(rollH - els.canvasWrap.clientHeight) < 2 &&
      Math.abs(rollW - els.canvasWrap.clientWidth) < 2;
  }

  function begin(c, w, h) {
    c.save();
    c.clearRect(0, 0, w, h);
    c.translate(0.5, 0.5);
  }
  function end(c) { c.restore(); }

  const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';

  /* ---------- grid ---------- */
  function drawRoll() {
    const c = rollC; if (!c) return;
    const dark = isDark();
    begin(c, rollW, rollH);

    /* lane colours */
    for (let m = S.midiTop; m >= S.midiBottom; m--) {
      const y = yOf(m);
      if (y > rollH || y + S.rowH < 0) continue;
      const black = isBlack(m);
      const inKey = S.showKeys && inScale(m);
      if (dark) {
        c.fillStyle = black ? '#131424' : '#191a2c';
      } else {
        c.fillStyle = black ? '#eceaf7' : '#ffffff';
      }
      c.fillRect(-1, y, rollW + 1, S.rowH);
      if (inKey) {
        c.fillStyle = dark ? 'rgba(124,92,255,.13)' : 'rgba(124,92,255,.055)';
        c.fillRect(-1, y, rollW + 1, S.rowH);
      }
      if (m % 12 === 0) {
        c.fillStyle = dark ? 'rgba(255,255,255,.13)' : 'rgba(21,22,42,.15)';
        c.fillRect(-1, y + S.rowH - 1, rollW + 1, 1.2);
      } else {
        c.fillStyle = dark ? 'rgba(255,255,255,.045)' : 'rgba(21,22,42,.055)';
        c.fillRect(-1, y + S.rowH - 1, rollW + 1, 1);
      }
    }

    /* horizontal octave separators (C labels) */
    if (S.rowH >= 13) {
      c.font = '600 8px ' + getComputedStyle(document.body).fontFamily;
      c.textBaseline = 'middle';
      for (let m = S.midiTop; m >= S.midiBottom; m--) {
        if (m % 12 !== 0) continue;
        const y = yOf(m);
        if (y < -12 || y > rollH + 12) continue;
        c.fillStyle = dark ? 'rgba(255,255,255,.18)' : 'rgba(21,22,42,.14)';
        c.fillText('C' + octave(m), 3, y + S.rowH + 4);
      }
    }

    /* vertical grid */
    const gridBeat = S.pxB >= 96 ? S.grid : S.pxB >= 44 ? Math.max(S.grid, 0.25) : 0.5;
    const startB = Math.floor(beatOf(0));
    const endB = Math.ceil(beatOf(rollW));
    for (let b = startB; b <= endB; b++) {
      const x = Math.round(xOf(b));
      if (x < -1 || x > rollW + 1) continue;
      const isBar = b % S.beatsPerBar === 0;
      const isBeat = b % 1 === 0;
      if (isBar) {
        c.fillStyle = dark ? 'rgba(160,150,255,.32)' : 'rgba(124,92,255,.30)';
        c.fillRect(x, 0, 1.2, rollH);
      } else if (isBeat) {
        c.fillStyle = dark ? 'rgba(255,255,255,.10)' : 'rgba(21,22,42,.11)';
        c.fillRect(x, 0, 1, rollH);
      } else {
        c.fillStyle = dark ? 'rgba(255,255,255,.04)' : 'rgba(21,22,42,.05)';
        c.fillRect(x, 0, 1, rollH);
      }
    }
    /* sub-grid when zoomed in */
    if (gridBeat < 1 && S.pxB * gridBeat > 6) {
      for (let b = Math.floor(beatOf(0) / gridBeat) * gridBeat; b < beatOf(rollW) + gridBeat; b += gridBeat) {
        if (Math.abs(b % 1) < 1e-6) continue;
        const x = Math.round(xOf(b));
        c.fillStyle = dark ? 'rgba(255,255,255,.018)' : 'rgba(21,22,42,.02)';
        c.fillRect(x, 0, 1, rollH);
      }
    }

    /* loop region */
    const lx0 = xOf(S.loopStart), lx1 = xOf(S.loopEnd);
    if (S.loop && lx1 > 0 && lx0 < rollW) {
      c.fillStyle = dark ? 'rgba(124,92,255,.05)' : 'rgba(124,92,255,.028)';
      c.fillRect(Math.max(-1, lx0), 0, Math.min(rollW, lx1) - Math.max(0, lx0), rollH);
      if (lx0 > -2 && lx0 < rollW) {
        c.fillStyle = 'rgba(124,92,255,.75)';
        c.fillRect(Math.round(lx0 - 1), 0, 2, rollH);
      }
      if (lx1 > 0 && lx1 < rollW) {
        c.fillStyle = 'rgba(124,92,255,.75)';
        c.fillRect(Math.round(lx1 - 1), 0, 2, rollH);
      }
    }

    /* empty state */
    if (!S.notes.length) {
      c.save();
      c.textAlign = 'center';
      c.font = '600 13px ' + getComputedStyle(document.body).fontFamily;
      c.fillStyle = dark ? 'rgba(255,255,255,.32)' : 'rgba(21,22,42,.3)';
      c.fillText('Click anywhere to draw a note', rollW / 2, rollH / 2 - 6);
      c.font = '500 10.5px ' + getComputedStyle(document.body).fontFamily;
      c.fillStyle = dark ? 'rgba(255,255,255,.18)' : 'rgba(21,22,42,.22)';
      c.fillText('or drop a .mid file onto the grid', rollW / 2, rollH / 2 + 12);
      c.restore();
    }

    /* notes */
    const selArr = [];
    for (let i = 0; i < S.notes.length; i++) {
      const n = S.notes[i];
      const y = yOf(n.midi);
      if (y > rollH || y + S.rowH < 0) continue;
      const x = xOf(n.start);
      const w = Math.max(3, n.dur * S.pxB);
      if (x > rollW || x + w < 0) continue;
      drawNote(c, n, x, y, w);
      if (S.sel.has(n.id)) selArr.push([n, x, y, w]);
    }

    /* sustained note tails (pedal) */
    if (S.sustainAmt > 0) {
      c.globalAlpha = 0.35;
    }
    c.globalAlpha = 1;

    /* selection outlines on top */
    selArr.forEach(([n, x, y, w]) => {
      const h = S.rowH - 2;
      c.save();
      c.shadowColor = 'rgba(124,92,255,.75)';
      c.shadowBlur = 9;
      c.strokeStyle = '#ffffff';
      c.lineWidth = 2;
      strokeRound(c, x + 0.5, y + 1, w, h, Math.min(4, h / 2));
      c.restore();
      c.strokeStyle = 'rgba(150,116,255,1)';
      c.lineWidth = 1.3;
      strokeRound(c, x + 1.2, y + 1.7, Math.max(1, w - 1.4), Math.max(1, h - 1.4), Math.min(3.4, h / 2));
    });

    /* hover ring */
    if (S.hoverId && !S.sel.has(S.hoverId)) {
      const hn = S.notes.find((x) => x.id === S.hoverId);
      if (hn) {
        const hy = yOf(hn.midi), hx = xOf(hn.start), hw = Math.max(3, hn.dur * S.pxB);
        if (hy < rollH && hy + S.rowH > 0) {
          c.save();
          c.strokeStyle = dark ? 'rgba(255,255,255,.85)' : 'rgba(255,255,255,.95)';
          c.lineWidth = 1.4;
          strokeRound(c, hx + 0.5, hy + 1, hw, S.rowH - 2, Math.min(4, (S.rowH - 2) / 2));
          c.restore();
        }
      }
    }

    /* marquee is DOM */

    /* playhead */
    const phx = xOf(S.playhead);
    if (phx >= -1 && phx <= rollW + 1) {
      const g = c.createLinearGradient(0, 0, 0, rollH);
      g.addColorStop(0, 'rgba(124,92,255,.95)');
      g.addColorStop(0.5, 'rgba(176,107,255,.75)');
      g.addColorStop(1, 'rgba(47,199,214,.6)');
      c.fillStyle = g;
      c.fillRect(Math.round(phx) - 0.5, 0, 1.6, rollH);
      c.fillStyle = 'rgba(124,92,255,.14)';
      c.fillRect(Math.round(phx) - 14, 0, 28, rollH);
    }

    end(c);
  }

  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, h / 2, w / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r);
    c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }
  function strokeRound(c, x, y, w, h, r) {
    roundRect(c, x, y, w, h, r);
    c.stroke();
  }

  function drawNote(c, n, x, y, w) {
    const h = Math.max(5, S.rowH - 2);
    const base = velRGB(n.vel);
    const selected = S.sel.has(n.id);
    const r = Math.min(4.5, h / 2);
    const y0 = y + 1;

    /* shadow */
    c.save();
    c.shadowColor = rgb(darken(base, 0.35), 0.28);
    c.shadowBlur = selected ? 12 : 6;
    c.shadowOffsetY = selected ? 3 : 1.6;

    const g = c.createLinearGradient(0, y0, 0, y0 + h);
    g.addColorStop(0, rgb(lighten(base, selected ? 0.26 : 0.13)));
    g.addColorStop(0.44, rgb(base));
    g.addColorStop(1, rgb(darken(base, selected ? 0.05 : 0.2)));
    c.fillStyle = g;
    roundRect(c, x, y0, w, h, r);
    c.fill();
    c.restore();

    /* top gloss */
    const gl = c.createLinearGradient(0, y0, 0, y0 + h * 0.5);
    gl.addColorStop(0, 'rgba(255,255,255,' + (selected ? 0.6 : 0.38) + ')');
    gl.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gl;
    roundRect(c, x + 0.5, y0 + 0.5, Math.max(1, w - 1), h * 0.55, r);
    c.fill();

    /* sustain tail */
    if (S.sustainAmt > 0) {
      const tail = w + Math.min(120, n.dur * S.pxB * (S.sustainAmt / 100) * 2.4) + 6;
      const tg = c.createLinearGradient(x + w, 0, x + tail, 0);
      tg.addColorStop(0, rgb(base, 0.4 * (S.sustainAmt / 100)));
      tg.addColorStop(1, rgb(base, 0));
      c.fillStyle = tg;
      roundRect(c, x + w - 2, y0 + h * 0.16, tail - w + 2, h * 0.68, 2.5);
      c.fill();
    }

    /* label */
    const fr = Math.max(0, Math.round((n.start % 1) * 4) + 1);
    if (w > 26 && h >= 9) {
      c.save();
      roundRect(c, x, y0, w, h, r);
      c.clip();
      c.font = '600 ' + Math.min(9.5, Math.max(7, h - 4)) + 'px ' + getComputedStyle(document.body).fontFamily;
      c.textBaseline = 'middle';
      c.fillStyle = 'rgba(255,255,255,' + (selected ? 0.98 : 0.86) + ')';
      c.fillText(fullName(n.midi), x + 4, y0 + h / 2 + 0.4);
      if (w > 66) {
        c.fillStyle = 'rgba(255,255,255,.55)';
        const lw = w > 96 ? n.dur.toFixed(2) + '·' + n.vel + '·' + fr : n.dur.toFixed(2);
        c.fillText(lw, x + 6 + c.measureText(fullName(n.midi)).width + 6, y0 + h / 2 + 0.4);
      }
      c.restore();
    }
    /* resize grip */
    if (w > 16 && h > 7) {
      c.fillStyle = 'rgba(255,255,255,.55)';
      c.fillRect(x + w - 4.5, y0 + h / 2 - 2, 1, 4);
      c.fillRect(x + w - 2.5, y0 + h / 2 - 2, 1, 4);
    }
  }

  /* ---------- piano keys ---------- */
  function drawKeys() {
    const c = keysC; if (!c) return;
    const dark = isDark();
    begin(c, KEYS_W, keysH);
    c.clearRect(-1, -1, KEYS_W + 2, keysH + 2);

    for (let m = S.midiTop; m >= S.midiBottom; m--) {
      const y = yOf(m);
      if (y > keysH || y + S.rowH < 0) continue;
      const black = isBlack(m);
      const h = S.rowH - 1;
      const pressed = S.pressed && S.pressed.has(m);
      const inKey = S.showKeys && inScale(m);

      if (black) {
        c.fillStyle = pressed ? '#7c5cff' : (dark ? '#20213a' : '#2b2d45');
        roundRect(c, 4, y + 0.5, KEYS_W - 15, h, 2.5); c.fill();
        if (!pressed) {
          const gg = c.createLinearGradient(0, y, 0, y + h);
          gg.addColorStop(0, 'rgba(255,255,255,.28)');
          gg.addColorStop(0.6, 'rgba(255,255,255,.03)');
          c.fillStyle = gg;
          roundRect(c, 4, y + 0.5, KEYS_W - 15, h * 0.7, 2.5); c.fill();
        }
      } else {
        c.fillStyle = pressed ? '#b7a4ff' : (dark ? '#dfe1ef' : '#ffffff');
        roundRect(c, 1, y + 0.5, KEYS_W - 2, h, 2.5); c.fill();
        c.strokeStyle = dark ? 'rgba(255,255,255,.1)' : 'rgba(21,22,42,.14)';
        c.lineWidth = 0.8;
        roundRect(c, 1, y + 0.5, KEYS_W - 2, h, 2.5); c.stroke();
        if (inKey) {
          c.fillStyle = 'rgba(124,92,255,.14)';
          roundRect(c, 1, y + 0.5, KEYS_W - 2, h, 2.5); c.fill();
        }
      }
      if (m % 12 === 0 && S.rowH >= 11) {
        c.font = '600 ' + Math.min(9, S.rowH - 4) + 'px ' + getComputedStyle(document.body).fontFamily;
        c.textBaseline = 'middle';
        c.fillStyle = black ? '#fff' : (dark ? '#5b5e7d' : '#8a8ca6');
        c.fillText(fullName(m), KEYS_W - 22, y + S.rowH / 2);
      }
    }
    /* playhead fade on keys edge */
    end(c);
  }

  /* ---------- ruler ---------- */
  function drawRuler() {
    const c = rulerC; if (!c) return;
    const dark = isDark();
    const h = 26;
    begin(c, rulerW, h);
    c.clearRect(-1, -1, rulerW + 2, h + 2);

    /* loop bracket */
    if (S.loop) {
      const a = xOf(S.loopStart), b = xOf(S.loopEnd);
      if (b > 0 && a < rulerW) {
        c.fillStyle = 'rgba(124,92,255,.16)';
        c.fillRect(Math.max(-1, a), 0, Math.min(rulerW, b) - Math.max(0, a), 4);
        c.fillStyle = 'rgba(124,92,255,.85)';
        c.fillRect(Math.max(-1, a), 0, Math.min(rulerW, b) - Math.max(0, a), 1.5);
      }
    }

    const showBeats = S.pxB >= 40;
    const startB = Math.floor(beatOf(0));
    const endB = Math.ceil(beatOf(rulerW));
    c.font = '600 9px ' + getComputedStyle(document.body).fontFamily;
    c.textBaseline = 'middle';
    const fam = getComputedStyle(document.body).fontFamily;

    for (let b = startB; b <= endB; b++) {
      const x = Math.round(xOf(b)) + 0.5;
      if (x < -20 || x > rulerW + 20) continue;
      const isBar = b % S.beatsPerBar === 0;
      if (isBar) {
        c.fillStyle = dark ? 'rgba(255,255,255,.5)' : 'rgba(21,22,42,.42)';
        c.fillRect(x, 10, 1, 8);
        c.font = '600 10px ' + fam;
        c.fillStyle = dark ? 'rgba(255,255,255,.92)' : 'rgba(21,22,42,.72)';
        c.fillText(String(Math.floor(b / S.beatsPerBar) + 1), x + 5, 15);
      } else if (showBeats) {
        c.fillStyle = dark ? 'rgba(255,255,255,.2)' : 'rgba(21,22,42,.2)';
        c.fillRect(x, 13, 1, 5);
        if (S.pxB >= 70 && Math.abs(b % 1) < 1e-6) {
          c.font = '500 8px ' + fam;
          c.fillStyle = dark ? 'rgba(255,255,255,.4)' : 'rgba(21,22,42,.34)';
          c.fillText(String((Math.floor(b) % S.beatsPerBar) + 1), x + 3, 17);
        }
      }
    }

    /* playhead marker */
    const px = xOf(S.playhead);
    if (px > -6 && px < rulerW + 6) {
      c.fillStyle = '#7c5cff';
      c.beginPath();
      c.moveTo(px - 4.5, 1); c.lineTo(px + 4.5, 1);
      c.lineTo(px + 4.5, 8); c.lineTo(px, 12.5); c.lineTo(px - 4.5, 8);
      c.closePath(); c.fill();
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.fillRect(px - 1.2, 2, 2.4, 6);
    }
    end(c);
  }

  /* ---------- velocity lane ---------- */
  function drawVel() {
    const c = velC; if (!c) return;
    const dark = isDark();
    begin(c, velW, velH);
    c.clearRect(-1, -1, velW + 2, velH + 2);

    const padTop = 16, padBot = 6;
    const usable = Math.max(8, velH - padTop - padBot);
    /* guide lines */
    for (let v = 0; v <= 4; v++) {
      const y = padTop + usable * (v / 4);
      c.fillStyle = dark ? 'rgba(255,255,255,.06)' : 'rgba(21,22,42,.06)';
      c.fillRect(-1, y, velW + 1, 1);
    }
    /* bars */
    for (const n of S.notes) {
      const x = xOf(n.start);
      const w = Math.max(2, Math.min(11, n.dur * S.pxB - 1));
      if (x > velW || x + w < 0) continue;
      const y = padTop + usable * (1 - (n.vel - 1) / 126);
      const h = padTop + usable - y;
      const base = velRGB(n.vel);
      const sel = S.sel.has(n.id);
      const g = c.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, rgb(lighten(base, 0.28), sel ? 1 : 0.95));
      g.addColorStop(1, rgb(base, sel ? 0.85 : 0.55));
      c.fillStyle = g;
      roundRect(c, x + 0.5, y, w, Math.max(1.5, h), 2);
      c.fill();
      /* cap */
      c.fillStyle = sel ? '#fff' : rgb(lighten(base, 0.45));
      c.beginPath(); c.arc(x + 0.5 + w / 2, y + 1.4, sel ? 2.6 : 1.9, 0, 6.284); c.fill();
    }
    /* playhead */
    const px = xOf(S.playhead);
    if (px > -1 && px < velW + 1) {
      c.fillStyle = 'rgba(124,92,255,.9)';
      c.fillRect(Math.round(px), 0, 1.4, velH);
    }
    end(c);
  }

  let rafId = 0, needsDraw = true;
  function scheduleDraw() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0; needsDraw = false;
      if (!sizeOK()) measure();
      drawRoll(); drawKeys(); drawRuler(); drawVel();
    });
  }
  function drawAll() { needsDraw = true; scheduleDraw(); }

  /* ------------------------------------------------------------------
     6 · MIDI FILE I/O  (zero dependency)
     ------------------------------------------------------------------ */
  const MidiFile = (function () {
    function Reader(buf) { this.d = new DataView(buf); this.p = 0; }
    Reader.prototype.u8 = function () { return this.d.getUint8(this.p++); };
    Reader.prototype.u16 = function () { const v = this.d.getUint16(this.p); this.p += 2; return v; };
    Reader.prototype.u32 = function () { const v = this.d.getUint32(this.p); this.p += 4; return v; };
    Reader.prototype.str = function (n) {
      let s = '';
      for (let i = 0; i < n; i++) s += String.fromCharCode(this.d.getUint8(this.p + i));
      this.p += n; return s;
    };
    Reader.prototype.vlq = function () {
      let v = 0, b;
      do { b = this.d.getUint8(this.p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80);
      return v;
    };

    function parse(arrayBuffer) {
      const r = new Reader(arrayBuffer);
      if (r.str(4) !== 'MThd') throw new Error('Not a MIDI file');
      const hlen = r.u32(); r.u16(); const ntrks = r.u16(); const div = r.u16();
      r.p = 8 + hlen;
      const ppq = (div & 0x8000) ? 96 : (div || 96);
      const out = []; const tempos = []; let name = '';
      for (let tr = 0; tr < ntrks && r.p < arrayBuffer.byteLength - 8; tr++) {
        const id = r.str(4);
        const len = r.u32();
        const end = r.p + len;
        if (id !== 'MTrk') { r.p = end; continue; }
        let tick = 0, status = 0;
        const open = {}; /* key -> [{tick,vel,ch}] */
        while (r.p < end) {
          let delta = r.vlq(); tick += delta;
          let b = r.d.getUint8(r.p);
          if (b & 0x80) { status = b; r.p++; } else { b = status; }
          const hi = status & 0xf0, ch = status & 0x0f;
          if (status === 0xff) {
            const type = r.u8(); const l = r.vlq();
            if (type === 0x03 && !name) { let s = ''; for (let i = 0; i < l; i++) s += String.fromCharCode(r.d.getUint8(r.p + i)); name = s; }
            if (type === 0x51 && l === 3) {
              const us = (r.d.getUint8(r.p) << 16) | (r.d.getUint8(r.p + 1) << 8) | r.d.getUint8(r.p + 2);
              tempos.push({ tick, bpm: 60000000 / us });
            }
            r.p += l;
          } else if (status === 0xf0 || status === 0xf7) {
            const l = r.vlq(); r.p += l;
          } else if (hi === 0x90 || hi === 0x80) {
            const note = r.u8(), vel = r.u8();
            const key = ch + ':' + note;
            const isOn = hi === 0x90 && vel > 0;
            if (isOn) {
              (open[key] = open[key] || []).push({ tick, vel });
            } else {
              const q = open[key] && open[key].shift();
              if (q) out.push({ midi: note, tick: q.tick, len: Math.max(1, tick - q.tick), vel: q.vel, ch });
            }
          } else if (hi === 0xc0 || hi === 0xd0) {
            r.p += 1;
          } else if (hi === 0xa0 || hi === 0xb0 || hi === 0xe0) {
            r.p += 2;
          } else { r.p++; }
        }
        /* close hanging notes */
        Object.keys(open).forEach((k) => {
          const note = +k.split(':')[1];
          open[k].forEach((q) => out.push({ midi: note, tick: q.tick, len: ppq / 2, vel: q.vel, ch: 0 }));
        });
        r.p = end;
      }
      return { notes: out, ppq, tempos, name };
    }

    /* --- writer --- */
    function vlq(n) {
      const out = [n & 0x7f]; n >>= 7;
      while (n > 0) { out.unshift((n & 0x7f) | 0x80); n >>= 7; }
      return out;
    }
    function str(s) { return Array.from(s).map((c) => c.charCodeAt(0)); }

    function write(notes, ppq, bpm, trackName) {
      ppq = ppq || 96;
      const ev = [];
      notes.forEach((n) => {
        const on = Math.max(0, Math.round(n.start * ppq));
        const off = on + Math.max(1, Math.round(n.dur * ppq));
        ev.push({ t: on, o: 1, d: [0x90, n.midi & 0x7f, clamp(Math.round(n.vel), 1, 127)] });
        ev.push({ t: off, o: 0, d: [0x80, n.midi & 0x7f, 0] });
      });
      ev.sort((a, b) => a.t - b.t || a.o - b.o);

      const trk = [];
      /* tempo + name */
      const us = Math.round(60000000 / (bpm || 120));
      trk.push(0, 0xff, 0x03, trackName.length, ...str(trackName));
      trk.push(0, 0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff);
      trk.push(0, 0xff, 0x58, 0x04, 4, 2, 24, 8);
      let last = 0;
      ev.forEach((e) => {
        trk.push(...vlq(e.t - last), ...e.d);
        last = e.t;
      });
      trk.push(0, 0xff, 0x2f, 0x00);

      const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (ppq >> 8) & 0xff, ppq & 0xff];
      const tlen = trk.length;
      const tbody = [0x4d, 0x54, 0x72, 0x6b, (tlen >>> 24) & 0xff, (tlen >>> 16) & 0xff, (tlen >>> 8) & 0xff, tlen & 0xff];
      return new Uint8Array([...head, ...tbody, ...trk]);
    }

    function toGrid(parsed, gridBeat, capBars) {
      const beatPerTick = 1 / parsed.ppq;
      const notes = parsed.notes.map((n) => {
        const start = n.tick * beatPerTick;
        const dur = Math.max(0.0625, n.len * beatPerTick);
        const vel = clamp(n.vel || 90, 1, 127);
        return {
          id: uid(),
          midi: clamp(n.midi, 0, 127),
          start,
          dur,
          vel
        };
      });
      /* normalise start */
      if (notes.length) {
        const min = Math.min.apply(null, notes.map((n) => n.start));
        if (min > 0.0001) notes.forEach((n) => { n.start = +(n.start - min).toFixed(6); });
      }
      /* round to a musical grid so the roll looks tidy */
      notes.forEach((n) => {
        n.start = Math.round(n.start / gridBeat) * gridBeat;
        n.dur = Math.max(gridBeat / 2, Math.round(n.dur / (gridBeat / 2)) * (gridBeat / 2));
      });
      const beats = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
      const bars = clamp(Math.ceil(beats / 4) || 1, 1, capBars || 64);
      return { notes, bars, bpm: parsed.tempos.length ? Math.round(parsed.tempos[0].bpm * 10) / 10 : null, name: parsed.name };
    }

    return { parse, write, toGrid };
  })();

  /* ------------------------------------------------------------------
     7 · EDIT OPERATIONS
     ------------------------------------------------------------------ */
  function snapshot(label) {
    S.history.push({ notes: deep(S.notes), sel: Array.from(S.sel), pedal: deep(S.pedal), label: label || '' });
    if (S.history.length > 80) S.history.shift();
    S.future.length = 0;
    syncHistoryButtons();
  }
  function undo() {
    if (!S.history.length) return;
    S.future.push({ notes: deep(S.notes), sel: Array.from(S.sel), pedal: deep(S.pedal) });
    const h = S.history.pop();
    S.notes = h.notes; S.sel = new Set(h.sel); S.pedal = h.pedal;
    afterEdit(); syncHistoryButtons();
    toast(h.label ? 'Undid ' + h.label : 'Undone', 'i-undo');
  }
  function redo() {
    if (!S.future.length) return;
    S.history.push({ notes: deep(S.notes), sel: Array.from(S.sel), pedal: deep(S.pedal) });
    const f = S.future.pop();
    S.notes = f.notes; S.sel = new Set(f.sel); S.pedal = f.pedal;
    afterEdit(); syncHistoryButtons();
    toast('Redone', 'i-redo');
  }
  function syncHistoryButtons() {
    if (!els.btnUndo) return;
    els.btnUndo.style.opacity = S.history.length ? 1 : 0.35;
    els.btnRedo.style.opacity = S.future.length ? 1 : 0.35;
  }

  function selectedNotes() {
    return S.notes.filter((n) => S.sel.has(n.id));
  }

  function sweep() {
    /* tidy: clamp negatives */
    S.notes.forEach((n) => { if (n.start < 0) { n.dur += n.start; n.start = 0; } if (n.dur < 0.03125) n.dur = 0.03125; });
  }

  function quantize(force) {
    const targets = S.sel.size ? selectedNotes() : S.notes;
    if (!targets.length) { toast('Nothing to quantize', 'i-quantize', 'warn'); return; }
    if (!S.quantOn && !force) { toast('Time quantize is off', 'i-quantize', 'warn'); return; }
    snapshot('quantize');
    const g = S.grid;
    const k = clamp(S.strength, 0, 100) / 100;
    const swingAmt = clamp(S.swing - 50, -50, 50) / 100; /* -0.5..0.5 */
    targets.forEach((n) => {
      const idx = Math.round(n.start / g);
      let target = idx * g;
      /* swing pushes off-beats late */
      if (idx % 2 !== 0) target += g * swingAmt * 0.66;
      n.start = Math.max(0, lerp(n.start, target, k));
      if (S.humanize > 0) {
        const j = (S.humanize / 100) * g * 0.42;
        n.start = Math.max(0, n.start + rnd(-j, j));
        n.vel = clamp(Math.round(n.vel + rnd(-1, 1) * (S.humanize / 100) * 18), 1, 127);
      }
      n.dur = Math.max(g / 4, Math.round(n.dur / (g / 4)) * (g / 4));
    });
    afterEdit();
    toast(targets.length + ' note' + (targets.length > 1 ? 's' : '') + ' quantized to ' + gridLabel(), 'i-quantize', 'ok');
  }

  function gridLabel() {
    const map = { 1: '1 bar', 0.5: '1/2', 0.25: '1/4', 0.1666667: '1/8T', 0.125: '1/8', 0.0833333: '1/16T', 0.0625: '1/16', 0.03125: '1/32' };
    return map[S.grid] || (S.grid + ' beat');
  }

  function deleteSelection() {
    if (!S.sel.size) return;
    snapshot('delete');
    S.notes = S.notes.filter((n) => !S.sel.has(n.id));
    S.sel.clear();
    afterEdit();
  }
  function duplicateSelection() {
    const sel = selectedNotes();
    if (!sel.length) return;
    snapshot('duplicate');
    const minStart = Math.min.apply(null, sel.map((n) => n.start));
    const maxEnd = Math.max.apply(null, sel.map((n) => n.start + n.dur));
    const off = Math.max(S.grid, Math.ceil((maxEnd - minStart) / S.grid) * S.grid);
    const copies = sel.map((n) => Object.assign({}, n, { id: uid(), start: n.start + off }));
    const room = MAX_BARS * S.beatsPerBar;
    const fits = copies.filter((n) => n.start + n.dur <= room + 1e-6);
    if (!fits.length) { S.history.pop(); syncHistoryButtons(); toast('No room left to duplicate', 'i-copy', 'warn'); return; }
    ensureBarsFor(Math.max.apply(null, fits.map((n) => n.start + n.dur)));
    S.notes = S.notes.concat(fits);
    S.sel = new Set(fits.map((n) => n.id));
    afterEdit();
    toast('Duplicated ' + fits.length + ' note' + (fits.length > 1 ? 's' : ''), 'i-copy');
  }
  function transposeSelection(semis) {
    const sel = selectedNotes();
    if (!sel.length) return;
    const lo = Math.min.apply(null, sel.map((n) => n.midi));
    const hi = Math.max.apply(null, sel.map((n) => n.midi));
    const d = clamp(semis, S.midiBottom - lo, S.midiTop - hi);      /* move the chord as a unit */
    if (!d) return;
    snapshot('transpose');
    sel.forEach((n) => { n.midi += d; });
    afterEdit();
    toast('Transposed ' + (d > 0 ? '+' : '') + d, 'i-note');
    if (sel.length === 1) auditionThrottled(sel[0].midi, sel[0].vel, 0.3);
  }
  function nudgeSelection(beats) {
    const sel = selectedNotes();
    if (!sel.length) return;
    const minS = Math.min.apply(null, sel.map((n) => n.start));
    const maxE = Math.max.apply(null, sel.map((n) => n.start + n.dur));
    const d = Math.min(Math.max(beats, -minS), MAX_BARS * S.beatsPerBar - maxE);
    if (!d) return;
    snapshot('nudge');
    ensureBarsFor(maxE + d);
    sel.forEach((n) => { n.start = r6(n.start + d); });
    afterEdit();
  }
  function velocityOp(op) {
    const sel = selectedNotes();
    const list = sel.length ? sel : S.notes;
    if (!list.length) { toast('No notes to shape', 'i-wave', 'warn'); return; }
    snapshot('velocity ' + op);
    if (op === 'ramp') {
      const sorted = list.slice().sort((a, b) => a.start - b.start);
      sorted.forEach((n, i) => { n.vel = clamp(Math.round(lerp(40, 127, i / Math.max(1, sorted.length - 1))), 1, 127); });
    } else if (op === 'random') {
      list.forEach((n) => { n.vel = clamp(Math.round(n.vel * rnd(0.68, 1.12)), 12, 127); });
    } else if (op === 'accel') {
      list.forEach((n) => {
        const beat = Math.round(n.start);
        const strong = beat % S.beatsPerBar === 0;
        n.vel = clamp(Math.round(n.vel * (strong ? 1.14 : 0.9)), 1, 127);
      });
    } else if (op === 'reset') {
      list.forEach((n) => { n.vel = S.vel; });
    }
    afterEdit();
  }
  function setSustainAmt(v) {
    S.sustainAmt = v;
    if (A.ctx) A.roomGain.gain.setTargetAtTime((S.roomMix / 100) * 0.85 * (1 + v / 260), A.ctx.currentTime, 0.08);
    renderSusVisual();
  }

  function afterEdit() {
    sweep();
    drawAll();
    updateStats();
    updateSelectionUI();
  }


  /* ------------------------------------------------------------------
     8 · TRANSPORT
     ------------------------------------------------------------------ */
  S.pressed = new Set();
  const T = { startTime: 0, startBeat: 0, active: [], prevBeat: 0, raf: 0 };

  function nowBeat() {
    if (!S.playing || !A.ctx) return S.playhead;
    return T.startBeat + (A.ctx.currentTime - T.startTime) * (S.tempo / 60);
  }
  function setPlayhead(beat, keepPlaying) {
    S.playhead = clamp(beat, 0, totalBeats());
    if (S.playing && A.ctx) {
      releaseActive();
      T.startBeat = S.playhead; T.startTime = A.ctx.currentTime; T.prevBeat = S.playhead;
    }
    drawAll(); updatePosReadout();
  }
  function releaseActive() {
    T.active.forEach((v) => v.release());
    T.active.length = 0;
  }
  function play() {
    ensureAudio();
    if (!A.ctx) { toast('Audio unavailable in this browser', 'i-play', 'warn'); return; }
    if (S.playing) return;
    if (S.playhead >= S.loopEnd - 0.01 || S.playhead > totalBeats() - 0.01) S.playhead = S.loop ? S.loopStart : 0;
    S.playing = true;
    T.startTime = A.ctx.currentTime + 0.04;
    T.startBeat = S.playhead;
    T.prevBeat = S.playhead;
    T.active.length = 0;
    els.btnPlay.classList.add('is-playing');
    document.body.classList.add('is-playing');
    if (els.statPreset) els.statPreset.classList.add('is-live');
    tickTransport();
    if (window.gsap) gsap.fromTo(els.btnPlay, { scale: 0.9 }, { scale: 1, duration: 0.5, ease: 'elastic.out(1,.5)' });
  }
  function stop(rewind) {
    S.playing = false;
    cancelAnimationFrame(T.raf);
    releaseActive();
    els.btnPlay.classList.remove('is-playing');
    document.body.classList.remove('is-playing');
    if (els.statPreset) els.statPreset.classList.remove('is-live');
    if (rewind !== false) setPlayhead(S.loop ? S.loopStart : 0);
    drawAll();
  }
  function togglePlay() { S.playing ? stop() : play(); }

  function tickTransport() {
    if (!S.playing) return;
    const ctx = A.ctx;
    if (ctx.state === 'suspended') ctx.resume();
    let pos = nowBeat();
    const end = S.loop ? S.loopEnd : totalBeats();

    /* wrap */
    if (pos >= end) {
      releaseActive();
      if (S.loop) {
        pos = S.loopStart;
        T.startBeat = pos; T.startTime = ctx.currentTime; T.prevBeat = pos;
      } else {
        stop(); return;
      }
    }

    /* trigger notes crossing the window */
    const from = T.prevBeat, to = pos;
    const susExtra = (S.sustainOn ? 1 : 0) * (S.sustainAmt / 100) * 3 + (S.heldSus ? 4 : 0);
    for (let i = 0; i < S.notes.length; i++) {
      const n = S.notes[i];
      if (n.start > from - 1e-6 && n.start <= to + 1e-6) {
        const when = T.startTime + (n.start - T.startBeat) * (60 / S.tempo);
        const v = startVoice(S.preset, n.midi, n.vel, when);
        if (v) {
          const durBeats = n.dur + susExtra;
          v.endBeat = n.start + durBeats;
          v.noteId = n.id;
          T.active.push(v);
        }
      }
    }
    /* release */
    const t = ctx.currentTime;
    for (let i = T.active.length - 1; i >= 0; i--) {
      const v = T.active[i];
      if (!v) continue;
      if (S.heldSus && S.sustainOn) continue;
      if (pos >= v.endBeat) {
        v.release();
        T.active.splice(i, 1);
      }
    }

    if (S.metro) {
      const beatIdx = Math.floor(pos);
      if (beatIdx !== T.metroLast) {
        T.metroLast = beatIdx;
        metroClick(ctx.currentTime, beatIdx % S.beatsPerBar === 0);
      }
    }

    T.prevBeat = pos;
    S.playhead = pos;

    /* auto-follow */
    if (S.follow) {
      const px = xOf(pos);
      if (px > rollW * 0.82 || px < 0) {
        S.pxX = Math.max(0, pos * S.pxB - rollW * 0.3);
      }
    }
    updatePosReadout();
    drawRoll(); drawRuler(); drawVel();
    syncGliders();
    T.raf = requestAnimationFrame(tickTransport);
  }

  function updatePosReadout() {
    els.roPos.textContent = fmtPos(S.playhead);
  }

  /* ------------------------------------------------------------------
     9 · POINTER EDITING ON THE ROLL
     One gesture at a time, owned by a single pointer. Every gesture
     follows the same life-cycle:  down → (decide) → move* → up | cancel.
     Undo snapshots are taken lazily, the first time a gesture really
     changes something, so a plain click never pollutes the history.
     ------------------------------------------------------------------ */
  const MAX_BARS = 64;
  const MIN_NOTE = 0.03125;                       /* shortest note we allow: 1/32 beat */
  const D = {
    pointerId: null, mode: null,
    startX: 0, startY: 0, lastX: 0, lastY: 0,
    orig: [], hit: null, anchor: 0, lastMidi: 0,
    additive: false, moved: false, snapped: false, changed: false,
    collapseTo: null, intent: null, fromAlt: false,
    selBase: [], selBefore: [],
    brushCell: 0, brushY: 0,
    panX0: 0, panY0: 0,
    velSnap: false
  };

  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const rowValid = (m) => m >= S.midiBottom && m <= S.midiTop;
  const minDur = () => Math.max(MIN_NOTE, S.grid >= 1 ? 0.5 : S.grid / 2);
  const noteW = (n) => Math.max(3, n.dur * S.pxB);          /* same width the renderer draws */
  const maxBeats = () => MAX_BARS * S.beatsPerBar;

  function rollPoint(e) {
    const r = els.roll.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function ensureSnapshot(label) {
    if (D.snapped) return;
    snapshot(label);
    D.snapped = true;
  }
  /* grow the region so it contains `endBeat`; keeps a custom loop untouched */
  function ensureBarsFor(endBeat) {
    const need = clamp(Math.ceil(endBeat / S.beatsPerBar - 1e-9), 1, MAX_BARS);
    if (need <= S.bars) return false;
    const loopWasFull = S.loopEnd >= totalBeats() - 1e-6;
    S.bars = need;
    if (loopWasFull) S.loopEnd = totalBeats();
    updateStats();
    return true;
  }
  function auditionThrottled(midi, vel, dur) {
    const now = performance.now();
    if (now - (S.lastAuditionMs || 0) < 90) return;
    S.lastAuditionMs = now;
    auditionNote(midi, vel, dur);                /* creates the AudioContext on first use */
  }

  /* --- hit testing: pixel-exact, identical to what the renderer draws --- */
  function hitTest(mx, my) {
    const midi = midiOf(my);
    for (let i = S.notes.length - 1; i >= 0; i--) {
      const n = S.notes[i];
      if (n.midi !== midi) continue;
      const x0 = xOf(n.start);
      if (mx >= x0 - 1 && mx <= x0 + noteW(n) + 1) return n;
    }
    return null;
  }
  /* resize grip lives inside the note's right edge; short notes keep a draggable body */
  function nearRightEdge(n, mx) {
    const w = noteW(n);
    const x1 = xOf(n.start) + w;
    const zone = Math.min(7, w * 0.4);
    return mx >= x1 - zone && mx <= x1 + 1;
  }

  /* --- same-pitch neighbours: never let drawn / resized notes overlap --- */
  function nextStartAfter(midi, start, skip) {
    let best = Infinity;
    for (let i = 0; i < S.notes.length; i++) {
      const o = S.notes[i];
      if (o === skip || o.midi !== midi) continue;
      if (o.start > start + 1e-6 && o.start < best) best = o.start;
    }
    return best;
  }
  function prevEndBefore(midi, pos, skip) {
    let best = 0;
    for (let i = 0; i < S.notes.length; i++) {
      const o = S.notes[i];
      if (o === skip || o.midi !== midi) continue;
      const e = o.start + o.dur;
      if (e <= pos + 1e-6 && e > best) best = e;
    }
    return best;
  }
  function noteCovering(midi, beat) {
    for (let i = 0; i < S.notes.length; i++) {
      const o = S.notes[i];
      if (o.midi === midi && beat >= o.start - 1e-6 && beat < o.start + o.dur - 1e-6) return o;
    }
    return null;
  }

  function defaultDur() {
    if (S.lenMode !== 'auto') return parseFloat(S.lenMode);
    return Math.max(S.grid, S.grid * 2);
  }

  /* ---------------------------------------------------------------- *
     pointer down
     ---------------------------------------------------------------- */
  function onRollPointerDown(e) {
    if (D.pointerId != null) return;                              /* second finger / button mid-gesture */
    if (e.button === 1 || (e.button === 0 && e.altKey && e.shiftKey)) { startPan(e); return; }
    if (e.button !== 0) return;                                   /* right-click belongs to the context menu */
    if (isMac && e.ctrlKey) return;                               /* ctrl-click is a context click on macOS */

    const ae = document.activeElement;                            /* leave tempo / text fields so hotkeys work again */
    if (ae && ae !== document.body && (ae.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName))) ae.blur();

    const p = rollPoint(e);
    try { els.canvasWrap.setPointerCapture(e.pointerId); } catch (err) {}
    D.pointerId = e.pointerId;
    D.mode = null; D.hit = null; D.orig = []; D.intent = null;
    D.moved = false; D.snapped = false; D.changed = false; D.collapseTo = null;
    D.startX = D.lastX = p.x; D.startY = D.lastY = p.y;
    D.additive = e.shiftKey || e.metaKey || (!isMac && e.ctrlKey);
    D.fromAlt = !!e.altKey;
    D.selBefore = Array.from(S.sel);
    D.selBase = D.additive ? D.selBefore.slice() : [];

    if (S.tool === 'erase') {
      D.mode = 'erase';
      eraseAt(p.x, p.y);
      return;
    }

    const n = hitTest(p.x, p.y);
    if (n) { grabNote(n, p.x); return; }

    if (S.tool === 'brush' && !D.fromAlt) {
      D.mode = 'brush';
      D.brushCell = null; D.brushY = p.y;
      brushTo(p.x, p.y);
      return;
    }

    /* empty space. One press, two possible gestures — the direction of the
       first real movement decides, so a plain click still writes a note while
       a drag frames notes (Logic style):
         · clearly horizontal first → draw a note and size it live
         · vertical / diagonal      → rubber-band frame selection
         · ⌥ / Alt held, select tool → always frame                         */
    D.mode = 'pending';
    if (!D.additive) { S.sel.clear(); updateSelectionUI(); drawRoll(); }
    if (D.fromAlt || S.tool === 'select') D.intent = 'frame';
  }

  /* A press on the empty chrome around the roll (margins, gaps, page background)
     also starts a rubber band, so you can begin outside the grid and sweep in.
     Controls, panels, menus and the key / ruler / velocity lanes are left alone. */
  const NOT_A_FRAME_START = 'button,input,select,textarea,a,label,kbd,[contenteditable="true"],canvas,' +
    '#inspector,#topbar,#controls,#editorBar,#keysWrap,#rulerWrap,#velStrip,.vel-keys,.vel-ruler,.roll-foot,.corner,' +
    '.drawer,.drawer-scrim,.ctx,.pop,.toast-stack,.boot,.sheet-host,.marker';
  /* a press outside the grid may only begin a frame when it lands on the empty
     chrome wrapped around the roll — never on the page margin or other panels */
  const FRAME_CHROME = '.roll-wrap,.editor,.stage,.roll-grid';
  function onOutsidePointerDown(e) {
    if (D.pointerId != null || e.button !== 0) return;
    if (isMac && e.ctrlKey) return;
    const t = e.target;
    if (!t || !t.closest || els.canvasWrap.contains(t) || t.closest(NOT_A_FRAME_START)) return;
    if (!t.closest(FRAME_CHROME)) return;                          /* page margin, stage gap → ignore */
    if (document.body.classList.contains('is-booting')) return;
    const p = rollPoint(e);
    if (p.x < -4 || p.y < -4 || p.x > rollW + 4 || p.y > rollH + 4) return;   /* far from the grid → ignore */
    try { els.canvasWrap.setPointerCapture(e.pointerId); } catch (err) {}
    D.pointerId = e.pointerId;
    D.hit = null; D.orig = []; D.intent = 'frame';
    D.moved = false; D.snapped = false; D.changed = false; D.collapseTo = null;
    D.startX = D.lastX = p.x; D.startY = D.lastY = p.y;
    D.additive = e.shiftKey || e.metaKey || (!isMac && e.ctrlKey);
    D.fromAlt = !!e.altKey;
    D.selBefore = Array.from(S.sel);
    D.selBase = D.additive ? D.selBefore.slice() : [];
    D.mode = 'pending';                                           /* becomes a marquee on the first real movement */
    if (!D.additive) { S.sel.clear(); updateSelectionUI(); drawRoll(); }
    e.preventDefault();                                           /* no text selection / native drag while sweeping */
  }

  function grabNote(n, mx) {
    const edge = nearRightEdge(n, mx);
    const wasSel = S.sel.has(n.id);
    if (D.additive && wasSel && !edge) {                          /* shift-click toggles a selected note off */
      S.sel.delete(n.id);
      updateSelectionUI(); drawAll();
      return;                                                     /* D.mode stays null: nothing to drag */
    }
    if (!wasSel) {
      if (!D.additive) S.sel.clear();
      S.sel.add(n.id);
    } else if (!D.additive && !edge) {
      D.collapseTo = n.id;                                        /* plain click inside a group narrows it on release */
    }
    D.hit = n;
    D.lastMidi = n.midi;
    D.mode = edge ? 'resize' : 'move';
    D.orig = selectedNotes().map((x) => ({ n: x, start: x.start, dur: x.dur, midi: x.midi }));
    els.roll.style.cursor = edge ? 'ew-resize' : 'grabbing';
    if (!wasSel && !edge) auditionThrottled(n.midi, n.vel, 0.35);
    updateSelectionUI(); drawAll();
  }

  /* ---------------------------------------------------------------- *
     erase + brush
     ---------------------------------------------------------------- */
  function eachPointOnSegment(x0, y0, x1, y1, step, fn) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / step));
    for (let i = 1; i <= n; i++) fn(lerp(x0, x1, i / n), lerp(y0, y1, i / n));
  }
  function eraseAt(mx, my) {
    const n = hitTest(mx, my);
    if (!n) return;
    ensureSnapshot('erase');
    S.notes = S.notes.filter((x) => x !== n);
    S.sel.delete(n.id);
    D.changed = true;
    drawRoll(); updateStats();
  }
  function paintCell(cell, midi) {
    const g = S.grid;
    const start = r6(cell * g);
    if (start < 0 || !rowValid(midi)) return;
    if (start >= totalBeats() - 1e-9) {
      ensureBarsFor(start + g);
      if (start >= totalBeats() - 1e-9) return;
    }
    const clash = S.notes.some((o) => o.midi === midi && o.start < start + g - 1e-6 && o.start + o.dur > start + 1e-6);
    if (clash) return;
    ensureSnapshot('brush');
    S.notes.push({ id: uid(), midi: midi, start: start, dur: g, vel: S.vel });
    D.changed = true;
    auditionThrottled(midi, S.vel, 0.2);
  }
  function brushTo(mx, my) {
    const g = S.grid;
    const c1 = Math.floor(beatOf(mx) / g + 1e-9);
    const c0 = D.brushCell == null ? c1 : D.brushCell;
    const steps = Math.min(512, Math.abs(c1 - c0));
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 1;
      const cell = steps ? Math.round(lerp(c0, c1, t)) : c1;
      const y = lerp(D.brushY, my, t);
      paintCell(cell, snapMidi(midiOf(y)));
    }
    D.brushCell = c1; D.brushY = my;
    drawRoll(); updateStats();
  }

  /* ---------------------------------------------------------------- *
     pencil: click writes a note, horizontal drag sizes it
     ---------------------------------------------------------------- */
  function createNoteAt(mx, my) {
    let midi = midiOf(my);
    if (!rowValid(midi)) return null;                             /* below / above the keyboard range */
    midi = snapMidi(midi);

    const raw = Math.max(0, beatOf(mx));
    /* the note starts on the grid line to the LEFT of the click, so it always
       appears under the pointer instead of jumping up to half a cell away */
    let start = r6(S.snap ? Math.floor(raw / S.grid + 1e-9) * S.grid : raw);
    if (start >= totalBeats() - 1e-9) {                           /* click beyond the region → extend it */
      ensureBarsFor(start + minDur());
      if (start >= totalBeats() - 1e-9) return null;
    }
    const covering = noteCovering(midi, start);                   /* off-grid note edge: start where it ends */
    if (covering) start = r6(covering.start + covering.dur);
    if (start >= totalBeats() - 1e-9) return null;

    let dur = Math.min(defaultDur(), totalBeats() - start);
    dur = Math.max(MIN_NOTE, Math.min(dur, nextStartAfter(midi, start, null) - start));

    ensureSnapshot('draw');
    const note = { id: uid(), midi: midi, start: start, dur: dur, vel: S.vel };
    S.notes.push(note);
    if (!D.additive) S.sel.clear();
    S.sel.add(note.id);
    D.changed = true;
    auditionThrottled(midi, S.vel, 0.3);
    return note;
  }

  function sizeDraw(mx) {
    const n = D.hit;
    if (!n) return;
    const floor = minDur();
    const b = clamp(snapBeat(beatOf(mx)), 0, maxBeats());
    if (b >= D.anchor) {
      n.start = D.anchor;
      let d = Math.max(floor, b - D.anchor);
      d = Math.min(d, nextStartAfter(n.midi, D.anchor, n) - D.anchor, maxBeats() - D.anchor);
      n.dur = Math.max(MIN_NOTE, r6(d));
    } else {                                                      /* dragging backwards */
      let s = Math.max(0, Math.min(b, D.anchor - floor));
      s = Math.max(s, prevEndBefore(n.midi, D.anchor, n));
      n.start = r6(Math.min(s, D.anchor - MIN_NOTE));
      n.dur = r6(D.anchor - n.start);
    }
    ensureBarsFor(n.start + n.dur);
    drawRoll(); updateStats();
  }

  /* ---------------------------------------------------------------- *
     drag move / resize (works on the whole selection as one rigid body)
     ---------------------------------------------------------------- */
  function dragMove(mx, my) {
    const h = D.orig.find((o) => o.n === D.hit) || D.orig[0];
    let dB = snapBeat(h.start + (mx - D.startX) / S.pxB) - h.start;   /* the grabbed note lands on the grid */
    let minS = Infinity, maxE = -Infinity, lo = Infinity, hi = -Infinity;
    D.orig.forEach((o) => {
      minS = Math.min(minS, o.start); maxE = Math.max(maxE, o.start + o.dur);
      lo = Math.min(lo, o.midi); hi = Math.max(hi, o.midi);
    });
    dB = Math.min(Math.max(dB, -minS), maxBeats() - maxE);            /* clamp the group, not each note */
    let dM = midiOf(my) - midiOf(D.startY);
    dM = clamp(dM, S.midiBottom - lo, S.midiTop - hi);
    ensureBarsFor(maxE + dB);
    D.orig.forEach((o) => {
      o.n.start = r6(o.start + dB);
      o.n.midi = dM ? snapMidi(o.midi + dM) : o.midi;
    });
    if (D.hit.midi !== D.lastMidi) {                                  /* hear the new pitch while dragging */
      D.lastMidi = D.hit.midi;
      auditionThrottled(D.hit.midi, D.hit.vel, 0.25);
    }
    drawAll();
  }

  function dragResize(mx) {
    const h = D.orig.find((o) => o.n === D.hit) || D.orig[0];
    const origEnd = h.start + h.dur;
    const delta = snapBeat(origEnd + (mx - D.startX) / S.pxB) - origEnd;   /* same delta for every note */
    const floor = minDur();
    let maxEnd = 0;
    D.orig.forEach((o) => {
      let d = Math.max(Math.min(o.dur, floor), o.dur + delta);
      d = Math.min(d, nextStartAfter(o.n.midi, o.n.start, o.n) - o.n.start, maxBeats() - o.n.start);
      o.n.dur = Math.max(MIN_NOTE, r6(d));
      maxEnd = Math.max(maxEnd, o.n.start + o.n.dur);
    });
    ensureBarsFor(maxEnd);
    drawAll();
  }

  /* ---------------------------------------------------------------- *
     rubber band
     ---------------------------------------------------------------- */
  /* Would the rubber band spanned so far be a *selection* rather than a
     swipe? Two things make it one:
       · it spans more than one piano lane (the classic Logic gesture always
         reaches across rows), or
       · it lands squarely on notes.
     A swipe that stays level on a single empty lane keeps drawing. */
  function lanesSpanned(my) {
    const sy = clamp(D.startY, 0, rollH), cy = clamp(my, 0, rollH);
    const a = midiOf(Math.min(sy, cy));
    const b = midiOf(Math.max(sy, cy) - 0.5);
    return b - a + 1;
  }

  /* Are there notes further along the pressed lane, in the direction the
     pointer is heading? If so the drag is aiming at something to select,
     so it must never turn into a new note. */
  function laneNotesAhead(mx) {
    const midi = snapMidi(midiOf(D.startY));
    const dir = mx >= D.startX ? 1 : -1;
    const from = D.startX, to = mx;
    for (let i = 0; i < S.notes.length; i++) {
      const n = S.notes[i];
      if (n.midi !== midi) continue;
      const nx = xOf(n.start), nx2 = nx + noteW(n);
      if (dir > 0 ? nx2 > from : nx < from) {                     /* note lies ahead of the press */
        if (dir > 0 ? nx <= Math.max(to, from) + noteW(n) : nx2 >= Math.min(to, from)) return true;
      }
    }
    return false;
  }

  function frameWouldCatch(mx, my) {
    const sy = clamp(D.startY, 0, rollH), cy = clamp(my, 0, rollH);
    const sx = clamp(D.startX, 0, rollW), cx = clamp(mx, 0, rollW);
    const x0 = Math.min(sx, cx), x1 = Math.max(sx, cx);
    const y0 = Math.min(sy, cy), y1 = Math.max(sy, cy);

    /* how many lanes does the band touch? half a lane of slack, because the
       last pointer sample usually lands a pixel or two short */
    if (lanesSpanned(my) >= 2) return true;

    const pad = 2;
    for (let i = 0; i < S.notes.length; i++) {
      const n = S.notes[i];
      const ny = yOf(n.midi), nx = xOf(n.start), nw = noteW(n);
      const rowHit = ny + S.rowH > y0 - pad && ny < y1 + pad;
      const timeHit = nx + nw >= x0 - pad && nx <= x1 + pad;
      if (rowHit && timeHit) return true;
    }
    return false;
  }

  /* Turn the live band into a drawing stroke when — and only when — the
     gesture is unambiguous: level, inside one piano lane, with nothing on
     that lane ahead of the pointer. Returns true when it took over. */
  function tryConvertDraw(mx, my) {
    if (D.intent === 'frame' || D.fromAlt) return false;
    const adx = Math.abs(mx - D.startX), ady = Math.abs(my - D.startY);
    if (!(lanesSpanned(my) <= 1 && adx >= 24 && ady <= 8)) return false;
    if (laneNotesAhead(mx)) return false;
    const note = createNoteAt(D.startX, D.startY);
    if (!note) return false;
    els.marquee.hidden = true;
    els.marquee.classList.remove('is-active');
    S.sel = new Set([note.id]);
    D.mode = 'draw'; D.hit = note; D.anchor = note.start; D.moved = true;
    sizeDraw(mx);
    updateSelectionUI();
    return true;
  }

  function startFrame() {
    D.mode = 'marquee';
    D.moved = true;                                                /* a real drag: never a plain click */
    els.marquee.hidden = false;
    els.marquee.classList.add('is-active');
    els.marquee.style.cssText = 'left:' + clamp(D.startX, 0, rollW) + 'px;top:' + clamp(D.startY, 0, rollH) + 'px;width:0;height:0';
  }
  function dragFrame(mx, my) {
    const sx = clamp(D.startX, 0, rollW), sy = clamp(D.startY, 0, rollH);
    const cx = clamp(mx, 0, rollW), cy = clamp(my, 0, rollH);
    const x0 = Math.min(sx, cx), y0 = Math.min(sy, cy);
    const w = Math.abs(cx - sx), h = Math.abs(cy - sy);
    els.marquee.style.cssText = 'left:' + x0 + 'px;top:' + y0 + 'px;width:' + w + 'px;height:' + h + 'px';
    const picked = new Set();
    S.notes.forEach((n) => {
      const ny = yOf(n.midi), nx = xOf(n.start), nw = noteW(n);
      if (ny + S.rowH > y0 && ny < y0 + h && nx + nw >= x0 && nx <= x0 + w) picked.add(n.id);
    });
    if (D.additive) D.selBase.forEach((id) => picked.add(id));
    S.sel = picked;
    updateSelectionUI(); drawRoll();
  }

  /* ---------------------------------------------------------------- *
     pointer move
     ---------------------------------------------------------------- */
  function onRollPointerMove(e) {
    const p = rollPoint(e);
    const mx = p.x, my = p.y;

    if (D.pointerId == null || D.mode == null) {                   /* just hovering */
      if (D.pointerId == null || e.pointerId === D.pointerId) { hoverReadout(mx, my); updateCursor(mx, my); }
      return;
    }
    if (e.pointerId !== D.pointerId) return;

    switch (D.mode) {
      case 'pending': {
        const adx = Math.abs(mx - D.startX), ady = Math.abs(my - D.startY);
        if (Math.max(adx, ady) < 4) return;                        /* still a click */

        /* The band is live within four pixels, like Logic, so the gesture is
           never half-committed and nothing can be written by mistake. */
        startFrame();
        if (tryConvertDraw(mx, my)) break;
        dragFrame(mx, my);
        break;
      }
      case 'marquee': {
        if (tryConvertDraw(mx, my)) break;                          /* a level stroke may still become a note */
        if (my - D.startY >= S.rowH || D.startY - my >= S.rowH) D.intent = 'frame';   /* sweeps rows → it is a frame */
        dragFrame(mx, my);
        break;
      }
      case 'draw':
        sizeDraw(mx);
        break;
      case 'move':
      case 'resize':
        if (!D.moved) {
          if (Math.abs(mx - D.startX) < 3 && Math.abs(my - D.startY) < 3) return;   /* a click, not a drag */
          D.moved = true;
          ensureSnapshot(D.mode);
        }
        D.mode === 'move' ? dragMove(mx, my) : dragResize(mx);
        break;
      case 'marquee':
        dragFrame(mx, my);
        break;
      case 'erase':
        eachPointOnSegment(D.lastX, D.lastY, mx, my, 4, eraseAt);
        break;
      case 'brush':
        brushTo(mx, my);
        break;
      case 'pan':
        S.pxX = clamp(D.panX0 - (mx - D.startX), 0, Math.max(0, totalBeats() * S.pxB - rollW));
        S.pxY = clamp(D.panY0 - (my - D.startY), 0, Math.max(0, rows() * S.rowH - rollH));
        drawAll();
        break;
      default: break;
    }
    D.lastX = mx; D.lastY = my;
    if (D.mode !== 'pan') updateStats();
  }

  /* ---------------------------------------------------------------- *
     pointer up / cancel
     ---------------------------------------------------------------- */
  function releaseCapture(id) {
    try { els.canvasWrap.releasePointerCapture(id); } catch (err) {}
  }
  function endGesture() {
    D.mode = null; D.pointerId = null; D.hit = null; D.orig = [];
    D.collapseTo = null; D.snapped = false; D.changed = false; D.moved = false; D.intent = null;
    els.marquee.hidden = true;
    els.marquee.classList.remove('is-active');
    drawAll();
    updateCursor(D.lastX, D.lastY);
  }

  function onRollPointerUp(e) {
    if (D.pointerId == null || e.pointerId !== D.pointerId) return;
    const id = D.pointerId;
    D.pointerId = null;                                            /* before releasing, so lostpointercapture is ignored */
    releaseCapture(id);
    const mode = D.mode;

    if (mode === 'pending') {
      const inside = D.startX >= 0 && D.startY >= 0 && D.startX <= rollW && D.startY <= rollH;
      const still = !D.moved;                                        /* never resolved into a real drag */
      if (still && D.intent !== 'frame-only' && inside && createNoteAt(D.startX, D.startY)) afterEdit();   /* plain click → write a note */
      else { els.marquee.hidden = true; updateSelectionUI(); drawRoll(); }
    } else if (mode === 'draw') {
      afterEdit();
    } else if (mode === 'move') {
      if (D.moved) afterEdit();
      else if (D.collapseTo) { S.sel = new Set([D.collapseTo]); updateSelectionUI(); }
    } else if (mode === 'resize') {
      if (D.moved) afterEdit();
    } else if (mode === 'erase' || mode === 'brush') {
      if (D.changed) afterEdit();
    } else if (mode === 'marquee') {
      if (S.sel.size) toast(S.sel.size + ' note' + (S.sel.size > 1 ? 's' : '') + ' framed', 'i-note');
    }
    endGesture();
  }

  /* abort the gesture and put everything back (pointercancel, Escape, window blur) */
  function cancelGesture() {
    if (D.pointerId == null && D.mode == null) return;
    const id = D.pointerId;
    const mode = D.mode;
    D.pointerId = null;
    if (id != null) releaseCapture(id);
    if (D.snapped) {                                               /* roll back whatever the gesture wrote */
      const h = S.history.pop();
      if (h) { S.notes = h.notes; S.pedal = h.pedal; S.sel = new Set(h.sel); }
      syncHistoryButtons();
    }
    if (mode === 'pending' || mode === 'marquee') S.sel = new Set(D.selBefore);
    afterEdit();
    endGesture();
  }
  function onRollPointerCancel(e) {
    if (e.pointerId === D.pointerId) cancelGesture();
  }
  function onRollLostCapture(e) {
    if (D.pointerId != null && e.pointerId === D.pointerId) onRollPointerUp(e);
  }

  function startPan(e) {
    if (D.pointerId != null) return;
    const p = rollPoint(e);
    try { els.canvasWrap.setPointerCapture(e.pointerId); } catch (err) {}
    D.pointerId = e.pointerId; D.mode = 'pan'; D.moved = false;
    D.startX = D.lastX = p.x; D.startY = D.lastY = p.y;
    D.panX0 = S.pxX; D.panY0 = S.pxY;
    els.roll.style.cursor = 'grabbing';
    e.preventDefault();
  }

  /* ---------------------------------------------------------------- *
     hover feedback
     ---------------------------------------------------------------- */
  function hoverReadout(mx, my) {
    if (els.hoverChord) els.hoverChord.classList.remove('asleep');
    const midi = midiOf(my);
    const n = hitTest(mx, my);
    const hid = n ? n.id : null;
    if (hid !== S.hoverId) { S.hoverId = hid; drawRoll(); }
    els.hcNote.textContent = fullName(clamp(midi, 0, 127));
    if (n) {
      els.hcVel.textContent = n.vel;
      els.hcLen.textContent = (n.dur * 4).toFixed(2);
    } else {
      els.hcVel.textContent = S.vel;
      els.hcLen.textContent = (defaultDur() * 4).toFixed(2);
    }
  }

  function updateCursor(mx, my) {
    if (D.mode === 'pan') return;
    if (S.tool === 'erase') { els.roll.style.cursor = 'not-allowed'; return; }
    const n = hitTest(mx, my);
    els.roll.style.cursor = n ? (nearRightEdge(n, mx) ? 'ew-resize' : 'grab') : 'crosshair';
  }

  function syncGliders() {
    const on = S.playing || S.scrub;
    els.glider.hidden = false;
    const x = xOf(S.playhead);
    els.glider.style.transform = 'translateX(' + x + 'px)';
    els.glider.style.opacity = on ? 1 : 0.0;
  }

  /* the playhead is scrubbed from the ruler (see bindRuler) */
  function bindGlider() {}

  /* shared pointer-drag helper: one pointer, captured, and always cleaned up —
     pointerup, pointercancel and lost capture all end the drag, so a handler
     can never be left behind reacting to plain mouse movement */
  function trackPointer(el, e, onMove, onEnd) {
    const id = e.pointerId;
    try { el.setPointerCapture(id); } catch (err) {}
    const move = (ev) => { if (ev.pointerId === id) onMove(ev); };
    const done = (ev) => {
      if (ev.pointerId !== id) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', done);
      el.removeEventListener('pointercancel', done);
      el.removeEventListener('lostpointercapture', done);
      try { el.releasePointerCapture(id); } catch (err) {}
      if (onEnd) onEnd(ev);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', done);
    el.addEventListener('pointercancel', done);
    el.addEventListener('lostpointercapture', done);
  }

  /* velocity lane */
  function onVelPointer(e) {
    const r = els.vel.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const padTop = 16, padBot = 6;
    const usable = Math.max(8, r.height - padTop - padBot);
    const v = clamp(Math.round(126 - ((my - padTop) / usable) * 126 + 1), 1, 127);
    const b = beatOf(mx);
    /* find nearest note at this beat */
    let best = null, bestD = 1e9;
    S.notes.forEach((n) => {
      const x = xOf(n.start);
      const d = Math.abs(x - mx);
      if (b >= n.start - 0.02 && b <= n.start + Math.max(n.dur, 0.35) + 0.1 && d < bestD) { best = n; bestD = d; }
    });
    if (best) {
      if (!D.velSnap) { snapshot('velocity'); D.velSnap = true; }
      best.vel = v;
      S.vel = v;
      syncVelUI();
      afterEdit();
      auditionThrottled(best.midi, v, 0.3);
    }
  }
  function bindVelLane() {
    els.vel.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      D.velSnap = false;
      trackPointer(els.vel, e, onVelPointer, () => { D.velSnap = false; });
      onVelPointer(e);
    });
  }

  /* ruler: drag to scrub · shift-drag to set the loop (nearest handle wins) */
  function bindRuler() {
    els.ruler.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = els.ruler.getBoundingClientRect();
      let handle = null;
      const move = (ev) => {
        const b = beatOf(ev.clientX - r.left);
        if (ev.shiftKey && ev.buttons) {
          if (!handle) handle = Math.abs(b - S.loopEnd) < Math.abs(b - S.loopStart) ? 'end' : 'start';
          if (handle === 'end') S.loopEnd = clamp(snapBeat(b), S.loopStart + 0.25, totalBeats());
          else S.loopStart = clamp(snapBeat(b), 0, S.loopEnd - 0.25);
          drawAll();
        } else setPlayhead(b);
      };
      move(e);
      trackPointer(els.ruler, e, move);
    });
    els.ruler.addEventListener('dblclick', () => { S.loopStart = 0; S.loopEnd = totalBeats(); drawAll(); toast('Loop = whole region', 'i-loop'); });
  }

  /* keys audition */
  function bindKeys() {
    const at = (e) => {
      const r = els.keys.getBoundingClientRect();
      return clamp(midiOf(e.clientY - r.top), S.midiBottom, S.midiTop);
    };
    els.keys.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      let last = at(e);
      let voice = startVoice(S.preset, last, S.vel, null);
      S.pressed.add(last); drawKeys();
      trackPointer(els.keys, e, (ev) => {
        const m = at(ev);
        if (m === last) return;
        S.pressed.delete(last);
        if (voice) voice.release();                                /* glissando: don't leave the old key ringing */
        last = m; S.pressed.add(m);
        voice = startVoice(S.preset, m, S.vel, null);
        drawKeys();
      }, () => {
        S.pressed.delete(last);
        if (voice) voice.release();
        drawKeys();
      });
    });
  }

  /* wheel: scroll / zoom */
  function bindWheel() {
    els.canvasWrap.addEventListener('wheel', (e) => {
      const r = els.roll.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const mx = e.clientX - r.left;
        const beatAt = beatOf(mx);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        setZoom(clamp(S.pxB * factor, 20, 260), beatAt, mx);
      } else if (e.shiftKey) {
        e.preventDefault();
        S.pxX = clamp(S.pxX + e.deltaY + e.deltaX, 0, Math.max(0, totalBeats() * S.pxB - rollW));
        drawAll();
      } else {
        e.preventDefault();
        S.pxY = clamp(S.pxY + e.deltaY, 0, Math.max(0, rows() * S.rowH - rollH));
        S.pxX = clamp(S.pxX + e.deltaX, 0, Math.max(0, totalBeats() * S.pxB - rollW));
        drawAll();
      }
    }, { passive: false });
  }

  function setZoom(px, anchorBeat, anchorPx) {
    S.pxB = px;
    S.zoom = px;
    els.zoomRange.value = clamp(px, 24, 180);
    if (anchorBeat != null && anchorPx != null) {
      S.pxX = clamp(anchorBeat * px - anchorPx, 0, Math.max(0, totalBeats() * px - rollW));
    }
    drawAll();
  }
  function setRowH(h, anchorY) {
    const prev = S.rowH;
    S.rowH = clamp(h, 9, 40);
    if (anchorY != null) {
      const midiAtPointer = S.midiTop - Math.floor((anchorY + S.pxY) / prev);
      S.pxY = midiAtPointer * S.rowH - anchorY;
    }
    S.pxY = clamp(S.pxY, 0, Math.max(0, rows() * S.rowH - rollH));
    drawAll();
  }
  function scrollToNotes() {
    if (!S.notes.length) return;
    const lo = Math.min.apply(null, S.notes.map((n) => n.midi));
    const hi = Math.max.apply(null, S.notes.map((n) => n.midi));
    const centre = (lo + hi) / 2;
    S.pxY = clamp((S.midiTop - centre) * S.rowH - rollH / 2, 0, Math.max(0, rows() * S.rowH - rollH));
    drawAll();
  }

  /* ------------------------------------------------------------------
     10 · UI — presets, panels, popovers
     ------------------------------------------------------------------ */
  function toast(msg, icon, kind) {
    const t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.innerHTML = '<svg class="ic"><use href="#' + (icon || 'i-sparkle') + '"/></svg><span>' + msg + '</span>';
    els.toasts.appendChild(t);
    if (window.gsap) {
      gsap.fromTo(t, { y: 14, opacity: 0, scale: 0.96 }, { y: 0, opacity: 1, scale: 1, duration: 0.42, ease: 'back.out(1.7)' });
      gsap.to(t, { y: -8, opacity: 0, duration: 0.3, delay: 2.1, ease: 'power2.in', onComplete: () => t.remove() });
    } else {
      setTimeout(() => t.remove(), 2400);
    }
  }

  function applyPreset(p, silent) {
    if (!p) return;
    S.preset = p;
    const ink = groupInk(p.group);
    const grp = S.groups[p.group] || {};
    els.inspName.textContent = p.name;
    els.inspMeta.textContent = (grp.tab || p.group) + ' · ' + p.family;
    els.inspDesc.textContent = p.desc || '';
    els.roTrackName.textContent = p.name;
    els.roTrackDot.style.background = ink;
    els.roTrackDot.style.boxShadow = '0 0 0 3px ' + ink.replace(')', ',.18)').replace('#', 'rgba(') === ink ? ink : hexA(ink, 0.18);
    els.statPreset.textContent = p.name;
    els.trackThumb.style.background = 'linear-gradient(150deg,' + hexA(ink, 0.22) + ',' + hexA('#2fc7d6', 0.16) + ')';
    thumbWave(p);
    const tpath = els.trackThumb.querySelector('svg path');
    if (tpath) tpath.style.stroke = ink;

    /* layer chips */
    els.layerChips.innerHTML = '';
    const waves = [];
    (p.layers || [['sine', 0, 0, 1, 0]]).forEach((L) => { if (waves.indexOf(L[0]) < 0) waves.push(L[0]); });
    waves.slice(0, 4).forEach((w, i) => {
      const s = document.createElement('span');
      s.className = 'lchip' + (i % 2 ? ' alt' : '');
      s.innerHTML = '<i></i>' + w.toUpperCase();
      els.layerChips.appendChild(s);
    });
    if (p.room != null) {
      const s = document.createElement('span');
      s.className = 'lchip alt';
      s.innerHTML = '<i></i>ROOM ' + Math.round(p.room * 100) + '%';
      els.layerChips.appendChild(s);
    }
    markActivePreset();
    if (!silent) toast('<b>' + p.name + '</b> loaded', 'i-sparkle', 'ok');
    if (window.gsap) {
      gsap.fromTo([els.inspName, els.inspMeta], { y: 6, opacity: 0.2 }, { y: 0, opacity: 1, duration: 0.4, ease: 'power2.out', stagger: 0.04 });
      gsap.fromTo(els.layerChips.children, { y: 5, opacity: 0, scale: 0.9 }, { y: 0, opacity: 1, scale: 1, duration: 0.32, ease: 'back.out(2)', stagger: 0.04 });
    }
  }

  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function thumbWave(p) {
    const svg = els.trackThumb.querySelector('svg');
    const pts = [];
    const n = 26;
    const amp = p.filter ? clamp(p.filter[5] || 2, 1, 10) : 3;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const env = Math.pow(1 - t, 0.9);
      const y = 14 - Math.sin(t * Math.PI * (1.5 + amp * 0.3)) * env * (5 + amp * 0.6);
      pts.push([t * 38 + 3, clamp(y, 2, 26)]);
    }
    let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
    for (let i = 1; i < pts.length; i++) {
      const [x, y] = pts[i], [px, py] = pts[i - 1];
      d += ' Q' + ((px + x) / 2).toFixed(1) + ' ' + py.toFixed(1) + ' ' + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    svg.innerHTML = '<path d="' + d + '"/>';
  }

  /* ---------- preset browser ---------- */
  function buildDrawer() {
    const tabs = els.drawerTabs;
    tabs.innerHTML = '';
    const order = ['__all'].concat(Object.keys(S.groups));
    order.forEach((g) => {
      const b = document.createElement('button');
      b.className = 'dtab' + (g === '__all' ? ' is-on' : '');
      b.dataset.group = g;
      b.textContent = g === '__all' ? 'All' : (S.groups[g].tab || g);
      const count = g === '__all' ? S.presets.length : S.presets.filter((p) => p.group === g).length;
      b.innerHTML = b.textContent + ' <span style="opacity:.55;font-weight:500">' + count + '</span>';
      tabs.appendChild(b);
    });
    els.drawerCount.textContent = S.presets.length;
    renderPresetList('__all', '');
  }

  function renderPresetList(group, q) {
    const list = els.presetList;
    const term = (q || '').toLowerCase().trim();
    const items = S.presets.filter((p) => {
      if (group !== '__all' && p.group !== group) return false;
      if (!term) return true;
      return (p.name + ' ' + p.family + ' ' + p.group + ' ' + (p.desc || '')).toLowerCase().indexOf(term) > -1;
    });
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = '<p style="padding:18px;text-align:center;font-size:11.5px;color:var(--ink-4)">No presets match “' + (q || '') + '”</p>';
      return;
    }
    items.forEach((p) => {
      const ink = groupInk(p.group);
      const card = document.createElement('button');
      card.className = 'pcard' + (S.preset && S.preset.name === p.name ? ' is-active' : '');
      card.dataset.name = p.name;
      card.innerHTML =
        '<span class="pcard-ink" style="background:linear-gradient(150deg,' + hexA(ink, 0.42) + ',' + hexA('#2fc7d6', 0.2) + ')">' +
          '<svg class="ic" style="color:' + ink + '"><use href="#i-wave"/></svg>' +
        '</span>' +
        '<span class="pcard-body">' +
          '<span class="pcard-title"><h4>' + p.name + '</h4><span class="pcard-fam">' + p.family + '</span></span>' +
          '<p>' + (p.desc || '') + '</p>' +
        '</span>' +
        '<span class="pcard-play" title="Audition"><svg class="ic"><use href="#i-play"/></svg></span>';
      card.addEventListener('click', (e) => {
        applyPreset(p);
        const demo = demoNotesFor(p);
        demo.slice(0, 4).forEach((n, i) => {
          const v = startVoice(p, n.midi, n.vel, null);
          setTimeout(() => v && v.release(), (n.dur * 60 / S.tempo + 0.25) * 1000 + i * 10);
        });
      });
      list.appendChild(card);
    });
    if (window.gsap) {
      gsap.fromTo(list.children, { y: 8, opacity: 0 }, { y: 0, opacity: 1, duration: 0.34, ease: 'power2.out', stagger: 0.012, overwrite: true });
    }
  }

  function markActivePreset() {
    $$('.pcard').forEach((c) => c.classList.toggle('is-active', S.preset && c.dataset.name === S.preset.name));
  }

  function openDrawer() {
    ensureAudio();
    els.presetDrawer.hidden = false;
    els.drawerScrim.hidden = false;
    if (window.gsap) {
      gsap.fromTo(els.presetDrawer, { x: 40, opacity: 0, scale: 0.985 }, { x: 0, opacity: 1, scale: 1, duration: 0.5, ease: 'power3.out' });
      gsap.fromTo(els.drawerScrim, { opacity: 0 }, { opacity: 1, duration: 0.3 });
    }
    setTimeout(() => els.presetSearch.focus(), 120);
  }
  function closeDrawer() {
    if (window.gsap) {
      gsap.to(els.presetDrawer, { x: 34, opacity: 0, duration: 0.28, ease: 'power2.in', onComplete: hide });
      gsap.to(els.drawerScrim, { opacity: 0, duration: 0.24, onComplete: () => { els.drawerScrim.hidden = true; } });
    } else hide();
    function hide() { els.presetDrawer.hidden = true; els.presetDrawer.style.opacity = ''; els.presetDrawer.style.transform = ''; }
  }

  /* ---------- knobs ---------- */
  function initKnobs() {
    $$('.knob').forEach((k) => {
      const key = k.dataset.knob;
      const min = +k.dataset.min, max = +k.dataset.max;
      let val = +k.dataset.value;
      const set = (v, animate) => {
        val = clamp(v, min, max);
        k.dataset.value = val;
        k.querySelector('.knob-val').textContent = Math.round(val);
        const p = (val - min) / (max - min);
        const arc = k.querySelector('.knob-fill');
        const circ = 2 * Math.PI * 24;
        const sweep = 0.75;
        arc.style.strokeDasharray = (circ * p * sweep).toFixed(1) + ' ' + circ;
        arc.style.strokeDashoffset = '0';
        arc.style.transform = 'rotate(135deg)';
        k.querySelector('.knob-ind').style.transform = 'rotate(' + (-135 + p * 270) + 'deg)';
        if (key === 'strength') S.strength = val;
        if (key === 'swing') S.swing = val;
        if (key === 'humanize') S.humanize = val;
      };
      k._set = set;
      set(val);
      k.addEventListener('pointerdown', (e) => {
        k.setPointerCapture(e.pointerId);
        const y0 = e.clientY, v0 = val;
        const move = (ev) => set(v0 + (y0 - ev.clientY) / 1.6);
        const up = () => { k.removeEventListener('pointermove', move); k.removeEventListener('pointerup', up); };
        k.addEventListener('pointermove', move);
        k.addEventListener('pointerup', up);
        e.preventDefault();
      });
      k.addEventListener('wheel', (e) => { e.preventDefault(); set(val + (e.deltaY > 0 ? -2 : 2)); }, { passive: false });
      k.addEventListener('dblclick', () => set(+k.dataset.value === 50 && key === 'swing' ? 50 : key === 'strength' ? 100 : 0));
    });
  }

  /* ---------- sliders ---------- */
  function paintSlider(el) {
    const p = ((el.value - el.min) / (el.max - el.min)) * 100;
    el.style.setProperty('--p', p + '%');
  }

  function syncVelUI() {
    els.velSlider.value = S.vel;
    paintSlider(els.velSlider);
    els.velBadge.textContent = S.vel;
    els.velHeadVal.textContent = S.vel;
  }

  function renderSusVisual() {
    const host = els.susVisual;
    if (!host.dataset.built) {
      host.innerHTML = '';
      for (let i = 0; i < 22; i++) host.appendChild(document.createElement('i'));
      host.dataset.built = '1';
    }
    const amt = S.sustainAmt / 100;
    $$('i', host).forEach((b, i) => {
      const t = i / 21;
      const h = 2 + Math.pow(t, 0.62) * amt * 11 + (amt > 0 ? Math.sin(i * 0.9) * amt * 1.6 : 0);
      b.style.height = clamp(h * (0.55 + amt * 0.75), 2, 15) + 'px';
      b.style.opacity = 0.28 + amt * 0.72 + (i / 40);
    });
  }

  function updateStats() {
    els.statNotes.textContent = S.notes.length;
    els.statBars.textContent = S.bars;
    if (S.notes.length) {
      const avg = Math.round(S.notes.reduce((s, n) => s + n.vel, 0) / S.notes.length);
      els.statVel.textContent = avg;
    } else els.statVel.textContent = '—';
    els.selCount.textContent = S.sel.size ? S.sel.size + ' note' + (S.sel.size > 1 ? 's' : '') + ' selected' : '0 notes selected';
    els.selPill.classList.toggle('has', S.sel.size > 0);
  }
  function updateSelectionUI() { updateStats(); }

  /* ---------- mini keyboard ---------- */
  /* ---------- popovers ---------- */
  function showPop(el, anchor, html) {
    el.innerHTML = html;
    el.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = clamp(r.left, 8, window.innerWidth - w - 8);
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = r.top - h - 6;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    if (window.gsap) gsap.fromTo(el, { y: -6, opacity: 0, scale: 0.98 }, { y: 0, opacity: 1, scale: 1, duration: 0.22, ease: 'power2.out' });
  }
  function hidePops() {
    els.popKey.hidden = true;
    els.popTrack.hidden = true;
    els.ctxMenu.hidden = true;
  }

  function buildKeyPop() {
    let html = '<div class="pop-lab">Root note</div><div class="pop-grid" id="popRoots" style="grid-template-columns:repeat(4,1fr)">';
    NOTE_NAMES.forEach((n, i) => {
      html += '<button class="pop-item' + (i === S.root ? ' is-on' : '') + '" data-root="' + i + '">' + n + '</button>';
    });
    html += '</div><div class="pop-lab">Mode</div><div class="pop-grid" id="popScales">';
    Object.keys(SCALES).forEach((k) => {
      html += '<button class="pop-item' + (k === S.scale ? ' is-on' : '') + '" data-scale="' + k + '">' + SCALE_LABELS[k] + '</button>';
    });
    html += '</div>';
    showPop(els.popKey, els.roKey, html);
    $$('[data-root]', els.popKey).forEach((b) => b.addEventListener('click', () => {
      S.root = +b.dataset.root; syncKeyUI(); buildKeyPop();
    }));
    $$('[data-scale]', els.popKey).forEach((b) => b.addEventListener('click', () => {
      S.scale = b.dataset.scale; syncKeyUI(); buildKeyPop(); drawAll();
    }));
  }

  function buildTrackPop() {
    let html = '<div class="pop-lab">Track preset · grouped</div><div class="pop-grid">';
    const byGroup = {};
    S.presets.forEach((p) => { (byGroup[p.group] = byGroup[p.group] || []).push(p); });
    Object.keys(S.groups).forEach((g) => {
      byGroup[g] = byGroup[g] || [];
      if (!byGroup[g].length) return;
      html += '<div class="pop-lab" style="padding-top:7px">' + (S.groups[g].tab || g) + '</div>';
      byGroup[g].forEach((p) => {
        html += '<button class="pop-item' + (S.preset && S.preset.name === p.name ? ' is-on' : '') + '" data-preset="' + p.name + '">' +
          '<span class="dc" style="background:' + groupInk(g) + '"></span>' + p.name +
          '<span style="margin-left:auto;font-size:9px;color:var(--ink-4)">' + p.family + '</span></button>';
      });
    });
    html += '</div>';
    showPop(els.popTrack, els.roTrack, html);
    $$('[data-preset]', els.popTrack).forEach((b) => b.addEventListener('click', () => {
      applyPreset(presetByName(b.dataset.preset));
      hidePops();
    }));
  }

  function syncKeyUI() {
    const label = NOTE_NAMES[S.root] + ' ' + (S.scale === 'major' ? 'major' : SCALE_LABELS[S.scale].toLowerCase());
    els.roKey.textContent = label;
    els.scaleRoot.selectedIndex = S.root;
    els.scaleType.value = S.scale;
  }

  /* ---------- menus (context + top bar) ---------- */
  let openMenuItems = null;
  function openMenu(items, x, y) {
    openMenuItems = items;
    els.ctxMenu.innerHTML = items.map((it, i) => {
      if (it[0] === 'sep') return '<div class="ctx-sep"></div>';
      if (it[0] === 'label') return '<div class="pop-lab">' + it[1] + '</div>';
      return '<button class="ctx-item' + (it[4] ? ' ' + it[4] : '') + '" data-i="' + i + '"' + (it[2] ? '' : ' disabled style="opacity:.4"') + '>' +
        '<svg class="ic"><use href="#' + (it[1] || 'i-dot') + '"/></svg><span>' + it[0] + '</span>' +
        (it[3] ? '<span class="k">' + it[3] + '</span>' : '') + '</button>';
    }).join('');
    els.ctxMenu.hidden = false;
    els.ctxMenu.style.left = '0px'; els.ctxMenu.style.top = '0px';
    const w = els.ctxMenu.offsetWidth, h = els.ctxMenu.offsetHeight;
    els.ctxMenu.style.left = clamp(x, 8, window.innerWidth - w - 8) + 'px';
    els.ctxMenu.style.top = clamp(y, 8, window.innerHeight - h - 8) + 'px';
    if (window.gsap) gsap.fromTo(els.ctxMenu, { y: -4, scale: 0.97, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.18, ease: 'power2.out' });
    $$('.ctx-item', els.ctxMenu).forEach((b) => b.addEventListener('click', () => {
      const it = items[+b.dataset.i];
      hidePops();
      if (it && it[2]) it[2]();
    }));
  }

  function openContext(x, y, ctx) {
    const items = [];
    if (ctx.note) {
      items.push(['Audition', 'i-play', () => auditionNote(ctx.note.midi, ctx.note.vel, 1)]);
      items.push(['Copy', 'i-copy', copySelection, mod + 'C']);
      items.push(['Duplicate', 'i-copy', duplicateSelection, mod + 'D']);
      items.push(['Transpose +12', 'i-note', () => transposeSelection(12)]);
      items.push(['Transpose −12', 'i-note', () => transposeSelection(-12)]);
      items.push(['sep']);
      items.push(['Set velocity 100', 'i-wave', () => { snapshot('velocity'); (S.sel.size ? selectedNotes() : [ctx.note]).forEach((n) => { n.vel = 100; }); afterEdit(); }]);
      items.push(['Trim sustain', 'i-sustain', () => setSustainAmt(Math.max(0, S.sustainAmt - 25))]);
      items.push(['sep']);
      items.push(['Delete', 'i-trash', deleteSelection, '⌫', 'danger']);
    } else {
      items.push(['Paste at playhead', 'i-copy', () => pasteAtPlayhead(), mod + 'V']);
      items.push(['Select all', 'i-note', selectAll, mod + 'A']);
      items.push(['Set loop to region', 'i-loop', () => { S.loopStart = 0; S.loopEnd = totalBeats(); drawAll(); toast('Loop = region', 'i-loop'); }]);
      items.push(['sep']);
      items.push(['Add bar', 'i-grid', () => addBars(1)]);
      items.push(['Clear all notes', 'i-trash', clearAll, null, 'danger']);
    }
    openMenu(items, x, y);
  }

  /* ---------- extra edit functions ---------- */
  function targetNotes() { return S.sel.size ? selectedNotes() : S.notes.slice(); }
  function legato() {
    const list = targetNotes().slice().sort((a, b) => a.start - b.start);
    if (!list.length) { toast('No notes to connect', 'i-note', 'warn'); return; }
    snapshot('legato');
    list.forEach((n) => {
      const next = list.find((o) => o.start > n.start + 1e-6);
      if (next) n.dur = Math.max(S.grid / 2, next.start - n.start);
      else n.dur = Math.max(n.dur, S.grid * 2);
    });
    afterEdit();
    toast('Notes joined (legato)', 'i-note', 'ok');
  }
  function scaleLengths(factor) {
    const list = targetNotes();
    if (!list.length) return;
    snapshot('length');
    list.forEach((n) => { n.dur = clamp(n.dur * factor, S.grid / 4, S.beatsPerBar * 4); });
    afterEdit();
    toast(factor > 1 ? 'Lengths doubled' : 'Lengths halved', 'i-note');
  }
  function reverseSelection() {
    const list = targetNotes();
    if (!list.length) return;
    snapshot('reverse');
    const end = Math.max.apply(null, list.map((n) => n.start + n.dur));
    const starts = list.map((n) => n.start).sort((a, b) => a - b);
    list.forEach((n, i) => { n.start = Math.max(0, starts[starts.length - 1 - i] ); });
    /* keep pitch order descending for a mirrored feel */
    const pitches = list.map((n) => n.midi).sort((a, b) => b - a);
    list.forEach((n, i) => { n.midi = pitches[i % pitches.length]; });
    afterEdit();
    toast('Region reversed', 'i-shuffle', 'ok');
  }
  function fitZoom() {
    if (!rollW) return;
    setZoom(clamp((rollW - 8) / Math.max(1, totalBeats()), 20, 260), 0, 0);
    S.pxX = 0;
    drawAll();
  }
  function removeBar() {
    if (S.bars <= 1) return;
    snapshot('remove bar');
    S.bars -= 1;
    S.loopEnd = Math.min(S.loopEnd, totalBeats());
    S.notes = S.notes.filter((n) => n.start < totalBeats());
    afterEdit();
    toast('Region: ' + S.bars + ' bars', 'i-grid');
  }

  function showShortcuts() {
    const rows = [
      ['Transport', [['Space', 'Play / stop'], ['Enter', 'Return to start'], ['L', 'Cycle on/off'], ['K', 'Metronome']]],
      ['Editing', [['click', 'Write a note'], ['drag →', 'Write and size a note (one lane)'], ['drag ↗ ↓', 'Frame-select notes'], ['⌥ drag', 'Always frame-select'], ['⇧ drag', 'Add to the selection'], ['1 – 4', 'Pencil · Erase · Brush · Select'], ['Q', 'Quantize selection'], ['⌫', 'Delete selected'], ['⌘Z / ⇧⌘Z', 'Undo / redo']]],
      ['Nudge', [['↑ ↓', 'Transpose semitone'], ['⇧↑ ⇧↓', 'Transpose octave'], ['← →', 'Move playhead'], ['⇧← ⇧→', 'Nudge notes by grid']]],
      ['View', [['⌘ scroll', 'Zoom horizontally'], ['scroll', 'Scroll rows'], ['S (hold)', 'Sustain pedal'], ['P / /', 'Preset library']]]
    ];
    const html = '<div class="sheet-scrim" id="sheetScrim"></div><div class="sheet glass" id="shortcutSheet">' +
      '<header class="sheet-head"><h2>' + (manualLang === 'ta' ? 'குறுக்குவழிகள்' : 'Keyboard shortcuts') + '</h2><button class="icon-btn" id="sheetClose" aria-label="Close"><svg class="ic"><use href="#i-close"/></svg></button></header>' +
      '<div class="sheet-body">' + rows.map(([title, list]) =>
        '<section><h3>' + title + '</h3>' + list.map(([k, v]) => '<div class="sheet-row"><kbd>' + k + '</kbd><span>' + v + '</span></div>').join('') + '</section>'
      ).join('') +
      '</div><footer class="sheet-foot"><span>BHAR Piano Roll Editor</span><span>' + S.presets.length + (manualLang === 'ta' ? ' ப்ரீசெட்கள்' : ' presets') + '</span></footer></div>';
    const host = document.createElement('div');
    host.className = 'sheet-host';
    host.innerHTML = html;
    document.body.appendChild(host);
    const close = () => {
      if (window.gsap) {
        gsap.to(host.querySelector('.sheet'), { y: 10, opacity: 0, scale: 0.98, duration: 0.22, ease: 'power2.in' });
        gsap.to(host.querySelector('.sheet-scrim'), { opacity: 0, duration: 0.2, onComplete: () => host.remove() });
      } else host.remove();
      document.removeEventListener('keydown', esc);
    };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', esc);
    host.addEventListener('click', (e) => { if (e.target === host || e.target.id === 'sheetScrim' || e.target.closest('#sheetClose')) close(); });
    if (window.gsap) {
      gsap.fromTo(host.querySelector('.sheet-scrim'), { opacity: 0 }, { opacity: 1, duration: 0.25 });
      gsap.fromTo(host.querySelector('.sheet'), { y: 14, opacity: 0, scale: 0.98 }, { y: 0, opacity: 1, scale: 1, duration: 0.45, ease: 'power3.out' });
      gsap.fromTo(host.querySelectorAll('.sheet-row'), { y: 6, opacity: 0 }, { y: 0, opacity: 1, duration: 0.3, stagger: 0.012, delay: 0.1 });
    }
  }


  /* ------------------------------------------------------------------
     14 · USER MANUAL  (English / தமிழ்)
     ------------------------------------------------------------------ */
  const MANUAL = {
    en: {
      dir: 'ltr',
      lang: 'en',
      title: 'User Manual',
      subtitle: 'BHAR Piano Roll Editor',
      lede: 'A quick tour of every gesture, panel and shortcut. The grid is the page — everything else helps you write on it.',
      tabs: ['Basics', 'Editing', 'Expression', 'Shortcuts'],
      sections: [
        [
          { h: 'The layout', p: 'The piano keyboard runs down the left, the ruler and loop bracket sit on top, the velocity lane sits below the grid, and the inspector on the left holds quantize, scale, velocity, sustain and mix.' },
          { h: 'Writing a note', p: 'Click an empty cell to write a note at the current velocity and length. Keep holding and drag sideways to size it as you draw.' },
          { h: 'Auditioning', p: 'Click a note or double-click it to hear it. Drag down the piano keys on the left to audition pitches, and type A W S E D F T G Y H U J to play from the computer keyboard.' },
          { h: 'Transport', p: 'Space plays and stops. Enter returns to the start. L toggles cycle, K toggles the metronome. Drag the ruler to move the playhead; hold Shift while dragging it to set the loop.' },
          { h: 'Presets', p: 'Open the preset library from the grid button on the right of the toolbar, or press P. Every patch in bhar-keys.json can be loaded and auditioned instantly.' }
        ],
        [
          { h: 'Frame selection', p: 'Press on empty grid and drag: if the band covers a note, the notes inside are selected live. This works in any direction — up, down or across.' },
          { h: 'Drawing vs framing', p: 'A swipe only draws when it touches no note at all. That keeps the gesture predictable: over empty space you write, across notes you select.' },
          { h: 'Moving and resizing', p: 'Drag a note to move it, or drag the whole selection once several notes are selected. Drag a note\u2019s right edge to change its length; the same delta is applied to every selected note.' },
          { h: 'Selecting more', p: 'Hold Shift while framing or clicking to add to the selection. Shift-click a selected note to remove it. Click a note inside a group to narrow the selection to just that note.' },
          { h: 'Tools', p: '1 Pencil, 2 Eraser, 3 Brush (paints notes as you drag), 4 Frame select. The Eraser works with a drag as well as a click.' },
          { h: 'Undo', p: 'Every change is undoable with Cmd/Ctrl+Z, redo with Shift+Cmd/Ctrl+Z. A plain click never creates an undo step.' }
        ],
        [
          { h: 'Velocity', p: 'The slider sets the velocity for new notes and for the current selection. The lane under the grid draws every note\u2019s velocity — drag a bar to reshape it. Ramp, Human, Accent and Reset reshape whole phrases.' },
          { h: 'Quantize', p: 'Pick a grid (1 bar down to 1/32, including triplets), then press Q. Strength blends toward the grid, Swing pushes the off-beats late, Humanize adds small timing and velocity drift.' },
          { h: 'Scale quantize', p: 'Choose a root and mode, then Snap to pull drawn and dragged notes onto the scale. The Keys button shows the scale on the grid.' },
          { h: 'Sustain', p: 'Pedal lets notes ring past their written end; the amount sets how long the tail lasts and is drawn on the notes. Hold S while playing to latch it.' },
          { h: 'MIDI files', p: 'Load MIDI opens a .mid or .midi file, or drop one straight onto the grid. Export writes the current notes back out as a standard MIDI file.' },
          { h: 'Mix', p: 'Master sets output level, Room sets the reverb send. Both apply to every preset.' }
        ],
        [
          { h: 'Transport', p: 'Space — play / stop · Enter — return to start · L — cycle · K — metronome' },
          { h: 'Editing', p: 'Q — quantize · Delete — remove selected · Cmd/Ctrl+D — duplicate · Cmd/Ctrl+A — select all · Cmd/Ctrl+C / V — copy / paste' },
          { h: 'Nudge', p: 'Arrow up / down — transpose a semitone · Shift+arrows — transpose an octave · Shift+left / right — nudge by the grid' },
          { h: 'View', p: 'Cmd/Ctrl + scroll — zoom · scroll — move rows · P or / — preset library · ? — this manual · Escape — deselect' },
          { h: 'Sustain', p: 'Hold S while the transport runs to hold the pedal down.' }
        ]
      ],
      close: 'Close',
      foot: 'Tip: the status bar under the grid always shows what the next gesture will do.'
    },
    ta: {
      dir: 'ltr',
      lang: 'ta',
      title: 'பயனர் கையேடு',
      subtitle: 'BHAR பியானோ ரோல் எடிட்டர்',
      lede: 'ஒவ்வொரு சைகை, பேனல் மற்றும் குறுக்குவழியின் விரைவான வழிகாட்டி. கட்டம் தான் முதன்மை — மற்றவை அதில் எழுத உதவுகின்றன.',
      tabs: ['அடிப்படை', 'திருத்தம்', 'வெளிப்பாடு', 'குறுக்குவழிகள்'],
      sections: [
        [
          { h: 'தள அமைப்பு', p: 'இடதுபுறம் பியானோ விசைப்பலகை, மேலே அளவுகோல் மற்றும் லூப் அடைப்பு, கட்டத்திற்குக் கீழே வேகப்பாதை (velocity), இடதுபுறம் குவாண்டைஸ், ஸ்கேல், வேகம், சஸ்டெய்ன் மற்றும் மிக்ஸ் பேனல்கள் உள்ளன.' },
          { h: 'நோட் எழுதுதல்', p: 'காலியான கலத்தில் கிளிக் செய்தால் தற்போதைய வேகத்திலும் நீளத்திலும் ஒரு நோட் உருவாகும். அழுத்திப் பிடித்து பக்கவாட்டில் இழுத்தால் அதன் நீளத்தை அதே நேரத்தில் மாற்றலாம்.' },
          { h: 'ஒலி கேட்டல்', p: 'ஒரு நோட்டை கிளிக் செய்தால் அல்லது இரட்டைக் கிளிக் செய்தால் ஒலி கேட்கும். இடதுபுற விசைகளை இழுத்தும் ஒலி கேட்கலாம். கணினி விசைப்பலகையில் A W S E D F T G Y H U J அழுத்தி வாசிக்கலாம்.' },
          { h: 'இயக்கம்', p: 'Space — இயக்கு / நிறுத்து. Enter — தொடக்கத்திற்குத் திரும்பு. L — சுழற்சி. K — மெட்ரோனோம். அளவுகோலை இழுத்து பிளேஹெட் நகர்த்தலாம்; Shift அழுத்தி இழுத்தால் லூப் அமையும்.' },
          { h: 'ப்ரீசெட்கள்', p: 'கருவிப்பட்டியின் வலதுபுற கட்டம் பொத்தானில் ப்ரீசெட் நூலகத்தைத் திறக்கலாம், அல்லது P அழுத்தலாம். bhar-keys.json இல் உள்ள ஒவ்வொரு ஒலியையும் உடனே ஏற்றி ஒலிக்கச் செய்யலாம்.' }
        ],
        [
          { h: 'சட்டகத் தேர்வு', p: 'காலியான கட்டத்தில் அழுத்தி இழுக்கவும்: அந்தச் சட்டகம் ஒரு நோட்டைத் தொட்டால், உள்ளே உள்ள நோட்டுகள் நேரடியாகத் தேர்ந்தெடுக்கப்படும். எந்தத் திசையிலும் இது வேலை செய்யும்.' },
          { h: 'வரைதல் vs தேர்வு', p: 'எந்த நோட்டையும் தொடாத இழுவை மட்டுமே வரையும். எனவே சைகை கணிக்கக்கூடியதாக இருக்கும்: காலியான இடத்தில் எழுதும், நோட்டுகளின் மேல் தேர்ந்தெடுக்கும்.' },
          { h: 'நகர்த்துதல் & நீளம்', p: 'ஒரு நோட்டை இழுத்தால் அது நகர்கிறது; பல நோட்டுகள் தேர்ந்தெடுக்கப்பட்டிருந்தால் முழுத் தொகுப்பும் நகர்கிறது. வலது ஓரத்தை இழுத்தால் நீளம் மாறும் — அதே அளவு அனைத்து நோட்டுகளுக்கும் பொருந்தும்.' },
          { h: 'மேலும் தேர்ந்தெடுத்தல்', p: 'Shift அழுத்திப் பிடித்து இழுத்தால் தேர்வில் சேர்க்கப்படும். தேர்ந்தெடுத்த நோட்டை Shift-கிளிக் செய்தால் நீக்கப்படும். குழுவில் உள்ள ஒரு நோட்டைக் கிளிக் செய்தால் தேர்வு அதற்கு மட்டும் சுருங்கும்.' },
          { h: 'கருவிகள்', p: '1 பென்சில், 2 அழிப்பான், 3 தூரிகை (இழுக்கும்போது நோட்டுகளை வரையும்), 4 சட்டகத் தேர்வு. அழிப்பான் கிளிக் மற்றும் இழுவை இரண்டிலும் வேலை செய்யும்.' },
          { h: 'செயல்மீட்பு', p: 'Cmd/Ctrl+Z — செயல்தவிர், Shift+Cmd/Ctrl+Z — மீண்டும் செய். வெறும் கிளிக் எந்த வரலாற்றுப் பதிவையும் உருவாக்காது.' }
        ],
        [
          { h: 'வேகம் (Velocity)', p: 'ஸ்லைடர் புதிய நோட்டுகளுக்கும் தேர்ந்தெடுத்த நோட்டுகளுக்கும் வேகத்தை அமைக்கும். கட்டத்திற்குக் கீழ் உள்ள பாதையில் ஒவ்வொரு நோட்டின் வேகமும் காட்டப்படும் — பட்டையை இழுத்து மாற்றலாம். Ramp, Human, Accent, Reset முழு இசைத்தொடரையும் மாற்றும்.' },
          { h: 'குவாண்டைஸ்', p: 'ஒரு கட்டத்தைத் தேர்ந்தெடுத்து (1 பார் முதல் 1/32 வரை, மும்மடங்குகள் உட்பட) Q அழுத்தவும். Strength கட்டத்தை நோக்கி இழுக்கும், Swing ஒற்றைப்படை துடிப்புகளைத் தாமதப்படுத்தும், Humanize சிறு நேர மாறுபாட்டைச் சேர்க்கும்.' },
          { h: 'ஸ்கேல் குவாண்டைஸ்', p: 'மூல ஸ்வரத்தையும் ராகத்தையும் தேர்ந்தெடுத்து Snap செயல்படுத்தவும் — வரையப்பட்ட மற்றும் இழுக்கப்பட்ட நோட்டுகள் ஸ்கேலுக்குள் வரும். Keys பொத்தான் கட்டத்தில் ஸ்கேலைக் காட்டும்.' },
          { h: 'சஸ்டெய்ன்', p: 'Pedal இயக்கினால் நோட்டுகள் எழுதப்பட்ட முடிவைத் தாண்டியும் ஒலிக்கும்; அளவு வால் நீளத்தைத் தீர்மானிக்கும், அது நோட்டுகளில் வரையப்படும். இயக்கத்தின் போது S அழுத்திப் பிடித்தால் பெடல் பிடித்திருக்கும்.' },
          { h: 'MIDI கோப்புகள்', p: 'Load MIDI மூலம் .mid அல்லது .midi கோப்பைத் திறக்கலாம், அல்லது கட்டத்தின் மேல் இழுத்து விடலாம். Export தற்போதைய நோட்டுகளை நிலையான MIDI கோப்பாகச் சேமிக்கும்.' },
          { h: 'மிக்ஸ்', p: 'Master வெளியீட்டு அளவை அமைக்கும், Room ரிவெர்ப் அளவை அமைக்கும். இரண்டும் அனைத்து ப்ரீசெட்டுகளுக்கும் பொருந்தும்.' }
        ],
        [
          { h: 'இயக்கம்', p: 'Space — இயக்கு / நிறுத்து · Enter — தொடக்கத்திற்கு · L — சுழற்சி · K — மெட்ரோனோம்' },
          { h: 'திருத்தம்', p: 'Q — குவாண்டைஸ் · Delete — தேர்ந்தெடுத்ததை நீக்கு · Cmd/Ctrl+D — நகல் · Cmd/Ctrl+A — எல்லாம் தேர்வு · Cmd/Ctrl+C / V — நகல் / ஒட்டு' },
          { h: 'நகர்த்தல்', p: 'மேல்/கீழ் அம்பு — ஒரு அரைச்சுரம் · Shift+அம்பு — ஒரு ஆக்டேவ் · Shift+இடது/வலது — கட்டத்தின் அளவு நகர்த்து' },
          { h: 'காட்சி', p: 'Cmd/Ctrl + scroll — பெரிதாக்கு · scroll — வரிசைகளை நகர்த்து · P அல்லது / — ப்ரீசெட் நூலகம் · ? — இந்தக் கையேடு · Escape — தேர்வு நீக்கம்' },
          { h: 'சஸ்டெய்ன்', p: 'இயக்கத்தின் போது S அழுத்திப் பிடித்தால் பெடல் அழுத்தியிருக்கும்.' }
        ]
      ],
      close: 'மூடு',
      foot: 'குறிப்பு: கட்டத்திற்குக் கீழ் உள்ள நிலைப்பட்டி அடுத்த சைகை என்ன செய்யும் என்பதை எப்போதும் காட்டும்.'
    }
  };

  let manualLang = 'en';
  let manualHost = null;

  function manualHTML() {
    const L = MANUAL[manualLang];
    const tabBtns = L.tabs.map((t, i) =>
      '<button class="manual-tab' + (i === 0 ? ' is-on' : '') + '" data-pane="' + i + '">' + t + '</button>').join('');
    const panes = L.sections.map((secs, i) => {
      const cards = secs.map((c) =>
        '<article class="manual-card"><h3>' + c.h + '</h3><p>' + c.p + '</p></article>').join('');
      return '<div class="manual-pane' + (i === 0 ? ' is-on' : '') + '" data-pane="' + i + '">' + cards + '</div>';
    }).join('');
    return '<div class="sheet-scrim" id="sheetScrim"></div>' +
      '<div class="sheet manual-sheet glass" id="manualSheet" lang="' + L.lang + '">' +
        '<header class="manual-head">' +
          '<div class="manual-title">' +
            '<span class="manual-kicker">' + L.subtitle + '</span>' +
            '<h2>' + L.title + '</h2>' +
            '<p>' + L.lede + '</p>' +
          '</div>' +
          '<div class="manual-head-right">' +
            '<div class="manual-lang" role="group" aria-label="Language">' +
              '<button class="lang-btn' + (manualLang === 'en' ? ' is-on' : '') + '" data-mlang="en">EN</button>' +
              '<button class="lang-btn' + (manualLang === 'ta' ? ' is-on' : '') + '" data-mlang="ta">தமிழ்</button>' +
            '</div>' +
            '<button class="icon-btn" id="sheetClose" aria-label="' + L.close + '"><svg class="ic"><use href="#i-close"/></svg></button>' +
          '</div>' +
        '</header>' +
        '<nav class="manual-tabs">' + tabBtns + '</nav>' +
        '<div class="manual-body">' + panes + '</div>' +
        '<footer class="manual-foot"><span>' + L.foot + '</span><span class="mono">' + S.presets.length + ' presets</span></footer>' +
      '</div>';
  }

  function wireManual() {
    const host = manualHost;
    if (!host) return;
    host.querySelectorAll('[data-pane]').forEach((b) => b.addEventListener('click', () => {
      if (!b.classList.contains('manual-tab')) return;
      host.querySelectorAll('.manual-tab').forEach((x) => x.classList.toggle('is-on', x === b));
      host.querySelectorAll('.manual-pane').forEach((p) => p.classList.toggle('is-on', p.dataset.pane === b.dataset.pane));
      if (window.gsap) gsap.fromTo(host.querySelector('.manual-pane.is-on'),
        { y: 8, opacity: 0 }, { y: 0, opacity: 1, duration: 0.32, ease: 'power2.out' });
    }));
    host.querySelectorAll('[data-mlang]').forEach((b) => b.addEventListener('click', () => {
      if (manualLang === b.dataset.mlang) return;
      manualLang = b.dataset.mlang;
      try { localStorage.setItem('bhar-manual-lang', manualLang); } catch (e) {}
      const active = host.querySelector('.manual-tab.is-on');
      const pane = active ? active.dataset.pane : '0';
      host.innerHTML = manualHTML().replace(/^[\s\S]*?<div class="sheet-scrim"[^>]*><\/div>/, '');
      wireManual();
      const t = host.querySelector('.manual-tab[data-pane="' + pane + '"]');
      if (t) t.click();
      syncLangButtons();
      if (window.gsap) gsap.fromTo(host.querySelector('.manual-sheet'), { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.35, ease: 'power3.out' });
    }));
    host.querySelector('#sheetClose').addEventListener('click', closeManual);
  }

  function syncLangButtons() {
    $$('.lang-switch .lang-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.lang === manualLang));
    const lbl = document.getElementById('btnManualLabel');
    if (lbl) lbl.textContent = manualLang === 'ta' ? 'கையேடு' : 'Manual';
  }

  function setManualLang(lang) {
    manualLang = lang === 'ta' ? 'ta' : 'en';
    try { localStorage.setItem('bhar-manual-lang', manualLang); } catch (e) {}
    syncLangButtons();
  }

  function openManual() {
    ensureAudio && ensureAudio();
    if (manualHost) closeManual(true);
    manualHost = document.createElement('div');
    manualHost.className = 'sheet-host';
    manualHost.innerHTML = manualHTML();
    document.body.appendChild(manualHost);
    wireManual();
    document.addEventListener('keydown', manualEsc);
    if (window.gsap) {
      gsap.fromTo(manualHost.querySelector('.sheet-scrim'), { opacity: 0 }, { opacity: 1, duration: 0.25 });
      gsap.fromTo(manualHost.querySelector('.manual-sheet'), { y: 18, opacity: 0, scale: 0.985 },
        { y: 0, opacity: 1, scale: 1, duration: 0.5, ease: 'power3.out' });
      gsap.fromTo(manualHost.querySelectorAll('.manual-card'), { y: 10, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.34, ease: 'power2.out', stagger: 0.03, delay: 0.1 });
    }
  }
  function manualEsc(e) { if (e.key === 'Escape') closeManual(); }
  function closeManual(instant) {
    if (!manualHost) return;
    const host = manualHost;
    manualHost = null;
    document.removeEventListener('keydown', manualEsc);
    if (window.gsap && !instant) {
      gsap.to(host.querySelector('.manual-sheet'), { y: 12, opacity: 0, scale: 0.99, duration: 0.22, ease: 'power2.in' });
      gsap.to(host.querySelector('.sheet-scrim'), { opacity: 0, duration: 0.2, onComplete: () => host.remove() });
    } else host.remove();
  }

  function pasteAtPlayhead() {
    if (!S.clip) { toast('Clipboard is empty', 'i-copy', 'warn'); return; }
    snapshot('paste');
    const minS = Math.min.apply(null, S.clip.map((n) => n.start));
    const copies = S.clip.map((n) => Object.assign({}, n, { id: uid(), start: n.start - minS + snapBeat(S.playhead) }));
    S.notes = S.notes.concat(copies);
    S.sel = new Set(copies.map((n) => n.id));
    afterEdit();
    toast('Pasted ' + copies.length + ' note' + (copies.length > 1 ? 's' : ''), 'i-copy');
  }
  function copySelection() {
    const sel = selectedNotes();
    if (!sel.length) return;
    S.clip = deep(sel);
    toast('Copied ' + sel.length + ' note' + (sel.length > 1 ? 's' : ''), 'i-copy');
  }
  function selectAll() {
    S.sel = new Set(S.notes.map((n) => n.id));
    updateSelectionUI(); drawAll();
  }
  function clearAll() {
    if (!S.notes.length) return;
    snapshot('clear');
    S.notes = []; S.sel.clear();
    afterEdit();
    toast('Cleared notes', 'i-trash');
  }
  function addBars(n) {
    S.bars = clamp(S.bars + n, 1, 64);
    S.loopEnd = Math.min(S.loopEnd, totalBeats());
    drawAll();
    toast('Region: ' + S.bars + ' bars', 'i-grid');
  }

  /* ------------------------------------------------------------------
     11 · MIDI LOAD / EXPORT
     ------------------------------------------------------------------ */
  function loadMidiFile(file) {
    if (!file) return;
    if (!/\.(mid|midi)$/i.test(file.name)) {
      toast('Please choose a .mid or .midi file', 'i-load', 'warn');
      return;
    }
    const rdr = new FileReader();
    rdr.onload = () => {
      try {
        const parsed = MidiFile.parse(rdr.result);
        if (!parsed.notes.length) { toast('No notes found in that file', 'i-load', 'warn'); return; }
        const g = MidiFile.toGrid(parsed, clamp(S.grid, 0.03125, 0.5), 64);
        snapshot('load midi');
        S.notes = g.notes;
        S.sel.clear();
        S.bars = clamp(g.bars, 1, 64);
        S.loopStart = 0; S.loopEnd = totalBeats();
        if (g.bpm && g.bpm > 20 && g.bpm < 300) { S.tempo = g.bpm; els.roTempo.textContent = fmtTempo(S.tempo); }
        setPlayhead(0);
        afterEdit();
        scrollToNotes();
        if (S.notes.length) {
          const lo = Math.min.apply(null, S.notes.map((n) => n.midi));
          const hi = Math.max.apply(null, S.notes.map((n) => n.midi));
          S.midiTop = clamp(hi + 4, 60, 120);
          S.midiBottom = clamp(lo - 4, 12, 60);
        }
        drawAll();
        toast('<b>' + file.name + '</b> · ' + S.notes.length + ' notes loaded', 'i-load', 'ok');
        if (window.gsap) {
          gsap.fromTo(els.roll, { opacity: 0.15, scale: 0.995 }, { opacity: 1, scale: 1, duration: 0.6, ease: 'power2.out' });
        }
      } catch (err) {
        console.error(err);
        toast('Could not read that MIDI file', 'i-load', 'warn');
      }
    };
    rdr.readAsArrayBuffer(file);
  }

  function exportMidi() {
    if (!S.notes.length) { toast('Nothing to export yet', 'i-save', 'warn'); return; }
    const byPitch = {};
    S.notes.forEach((n) => { (byPitch[n.midi] = byPitch[n.midi] || []).push(Object.assign({}, n)); });
    const clean = [];
    Object.keys(byPitch).forEach((k) => {
      const list = byPitch[k].sort((a, b) => a.start - b.start);
      list.forEach((n, i) => {
        const nxt = list[i + 1];
        if (nxt && n.start + n.dur > nxt.start) n.dur = Math.max(1 / 96, nxt.start - n.start);
        clean.push(n);
      });
    });
    const bytes = MidiFile.write(clean, 96, S.tempo, (S.preset && S.preset.name) || 'BHAR Keys');
    const blob = new Blob([bytes], { type: 'audio/midi' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = ((S.preset && S.preset.name) || 'bhar-keys').replace(/[^\w\-]+/g, '-').toLowerCase() + '-pianoroll.mid';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Exported <b>' + a.download + '</b>', 'i-save', 'ok');
  }

  /* ------------------------------------------------------------------
     12 · WIRING
     ------------------------------------------------------------------ */
  function cache() {
    const ids = ['app', 'topbar', 'controls', 'stage', 'editor', 'editorBar', 'rollWrap', 'inspector', 'inspScroll',
      'inspName', 'inspMeta', 'inspDesc', 'layerChips', 'trackThumb', 'roPos', 'roTempo', 'roKey', 'roTrack', 'roTrackName', 'roTrackDot',
      'statPreset', 'btnPlay', 'btnStop', 'btnRew', 'btnFF', 'btnRec', 'btnLoop', 'btnMetro', 'btnQuantize', 'btnLoad', 'btnExport',
      'btnPresets', 'btnPresets2', 'fileInput', 'quantGrid', 'quantToggle', 'btnQuantApply', 'scaleRoot', 'scaleType', 'scaleToggle',
      'snapScale', 'velSlider', 'velBadge', 'sustainSlider', 'sustainToggle', 'susVisual', 'lenSel',
      'volSlider', 'volVal', 'roomSlider', 'roomVal', 'zoomRange', 'zoomIn', 'zoomOut', 'vZoomIn', 'vZoomOut',
      'btnUndo', 'btnRedo', 'canvasWrap', 'roll', 'keys', 'ruler', 'vel', 'glider', 'marquee', 'dropVeil',
      'selCount', 'selPill', 'statNotes', 'statBars', 'statVel', 'velHeadVal', 'footHint', 'octLabel',
      'presetDrawer', 'drawerScrim', 'drawerClose', 'drawerTabs', 'presetList', 'presetSearch', 'drawerCount', 'drawerFile',
      'ctxMenu', 'popKey', 'popTrack', 'toasts', 'boot', 'bootBar', 'bootStatus', 'themeToggle', 'hcNote', 'hcVel', 'hcLen', 'hoverChord', 'btnManual',
      'keysWrap', 'rulerWrap', 'velStrip', 'velKeys', 'logoBadge', 'bootUi'];
    ids.forEach((id) => { els[id] = document.getElementById(id); });
    els.modeTabs = $$('.mode-tab');
    els.menubar = $('.menubar');
    if (!els.menubar) els.menubar = document.createElement('nav');
    els.pulled = false;
  }

  function bindUI() {
    /* transport */
    els.btnPlay.addEventListener('click', togglePlay);
    els.btnStop.addEventListener('click', () => stop());
    els.btnRew.addEventListener('click', () => setPlayhead(S.loop ? S.loopStart : 0));
    els.btnFF.addEventListener('click', () => setPlayhead(Math.min(totalBeats(), S.playhead + S.beatsPerBar)));
    els.btnLoop.addEventListener('click', () => {
      S.loop = !S.loop;
      els.btnLoop.classList.toggle('is-on', S.loop);
      drawAll();
      toast(S.loop ? 'Cycle on' : 'Cycle off', 'i-loop');
    });
    els.btnMetro.addEventListener('click', () => {
      S.metro = !S.metro;
      els.btnMetro.classList.toggle('is-on', S.metro);
      toast(S.metro ? 'Metronome on' : 'Metronome off', 'i-metro');
    });
    els.btnRec.addEventListener('click', () => {
      S.recArmed = !S.recArmed;
      els.btnRec.classList.toggle('is-armed', S.recArmed);
      toast(S.recArmed ? 'Record armed — play the mini keyboard' : 'Record disarmed', 'i-rec');
      if (S.recArmed) toast('Play the keyboard row on the left to record', 'i-keys');
    });

    /* tempo */
    els.roTempo.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitTempo(); els.roTempo.blur(); }
      if (e.key === 'Escape') { els.roTempo.textContent = fmtTempo(S.tempo); els.roTempo.blur(); }
    });
    els.roTempo.addEventListener('blur', commitTempo);
    function commitTempo() {
      const v = parseFloat(els.roTempo.textContent);
      if (!isNaN(v)) S.tempo = clamp(v, 20, 300);
      els.roTempo.textContent = fmtTempo(S.tempo);
      if (A.ctx) A.delay.delayTime.setTargetAtTime(Math.min(1.2, (60 / S.tempo) * 0.75), A.ctx.currentTime, 0.05);
    }
    /* tempo drag */
    els.roTempo.addEventListener('pointerdown', (e) => {
      const y0 = e.clientY, v0 = S.tempo;
      const move = (ev) => { S.tempo = clamp(v0 + (y0 - ev.clientY) * 0.4, 20, 300); els.roTempo.textContent = fmtTempo(S.tempo); };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });

    /* top menus */
    els.menubar.querySelectorAll('.menu-item').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = b.getBoundingClientRect();
        openMenu(menuFor(b.dataset.menu), r.left, r.bottom + 6);
        if (window.gsap) gsap.fromTo(b, { y: -1 }, { y: 0, duration: 0.2 });
      });
    });


    /* quantize */
    els.quantToggle.addEventListener('click', () => {
      S.quantOn = !S.quantOn;
      els.quantToggle.dataset.on = S.quantOn ? '1' : '0';
      els.quantToggle.textContent = S.quantOn ? 'On' : 'Off';
    });
    els.quantGrid.addEventListener('change', () => { S.grid = parseFloat(els.quantGrid.value); drawAll(); toast('Grid: ' + gridLabel(), 'i-quantize'); });
    els.btnQuantApply.addEventListener('click', () => quantize(true));
    els.btnQuantize.addEventListener('click', () => quantize(true));

    /* scale */
    els.scaleRoot.addEventListener('change', () => { S.root = els.scaleRoot.selectedIndex; syncKeyUI(); drawAll(); });
    els.scaleType.addEventListener('change', () => { S.scale = els.scaleType.value; syncKeyUI(); drawAll(); });
    els.scaleToggle.addEventListener('click', () => {
      S.scaleOn = !S.scaleOn;
      els.scaleToggle.dataset.on = S.scaleOn ? '1' : '0';
      els.scaleToggle.textContent = S.scaleOn ? 'On' : 'Off';
      drawAll();
    });
    els.snapScale.addEventListener('click', () => {
      S.snapScale = !S.snapScale;
      els.snapScale.dataset.on = S.snapScale ? '1' : '0';
      toast(S.snapScale ? 'Snapping to ' + NOTE_NAMES[S.root] + ' ' + SCALE_LABELS[S.scale].toLowerCase() : 'Chromatic freedom', 'i-magnet');
    });
    els.roKey.addEventListener('click', (e) => { e.stopPropagation(); if (els.popKey.hidden) buildKeyPop(); else hidePops(); });
    els.roTrack.addEventListener('click', (e) => { e.stopPropagation(); if (els.popTrack.hidden) buildTrackPop(); else hidePops(); });

    /* velocity */
    els.velSlider.addEventListener('input', () => {
      S.vel = +els.velSlider.value;
      syncVelUI();
      const targets = S.sel.size ? selectedNotes() : null;
      if (targets) { targets.forEach((n) => { n.vel = S.vel; }); drawAll(); }
    });
    els.velSlider.addEventListener('pointerdown', () => { if (S.sel.size) snapshot('velocity'); });
    $$('[data-vel-op]').forEach((b) => b.addEventListener('click', () => velocityOp(b.dataset.velOp)));

    /* sustain */
    els.sustainSlider.addEventListener('input', () => {
      setSustainAmt(+els.sustainSlider.value);
      paintSlider(els.sustainSlider);
    });
    els.sustainToggle.addEventListener('click', () => {
      S.sustainOn = !S.sustainOn;
      els.sustainToggle.dataset.on = S.sustainOn ? '1' : '0';
      els.sustainToggle.textContent = S.sustainOn ? 'Pedal' : 'Pedal off';
      if (S.sustainOn && S.sustainAmt < 20) { setSustainAmt(60); els.sustainSlider.value = 60; paintSlider(els.sustainSlider); }
      drawAll();
      toast(S.sustainOn ? 'Sustain pedal engaged' : 'Pedal released', 'i-pedal', S.sustainOn ? 'ok' : '');
    });

    /* note length */
    els.lenSel.addEventListener('change', () => { S.lenMode = els.lenSel.value; });

    /* mix */
    els.volSlider.addEventListener('input', () => {
      S.master = +els.volSlider.value;
      els.volVal.textContent = S.master;
      paintSlider(els.volSlider);
      applyMix();
    });
    els.roomSlider.addEventListener('input', () => {
      S.roomMix = +els.roomSlider.value;
      els.roomVal.textContent = S.roomMix;
      paintSlider(els.roomSlider);
      applyMix();
    });

    /* zoom */
    els.zoomRange.addEventListener('input', () => setZoom(+els.zoomRange.value));
    els.zoomIn.addEventListener('click', () => setZoom(clamp(S.pxB * 1.25, 20, 260)));
    els.zoomOut.addEventListener('click', () => setZoom(clamp(S.pxB / 1.25, 20, 260)));
    els.vZoomIn.addEventListener('click', () => setRowH(S.rowH + 2, rollH / 2));
    els.vZoomOut.addEventListener('click', () => setRowH(S.rowH - 2, rollH / 2));

    /* tools */
    $$('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
    $$('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.toggle;
      if (k === 'snap') { S.snap = !S.snap; b.classList.toggle('is-on', S.snap); toast(S.snap ? 'Snap on' : 'Snap off', 'i-magnet'); }
      if (k === 'ghost') { S.showKeys = !S.showKeys; b.classList.toggle('is-on', S.showKeys); drawAll(); }
      if (k === 'scroll') { S.follow = !S.follow; b.classList.toggle('is-on', S.follow); }
    }));

    /* history */
    els.btnUndo.addEventListener('click', undo);
    els.btnRedo.addEventListener('click', redo);

    /* presets */
    els.btnPresets.addEventListener('click', openDrawer);
    els.btnPresets2.addEventListener('click', openDrawer);
    els.drawerClose.addEventListener('click', closeDrawer);
    els.drawerScrim.addEventListener('click', closeDrawer);
    els.presetSearch.addEventListener('input', () => {
      const active = $('.dtab.is-on', els.drawerTabs);
      renderPresetList(active ? active.dataset.group : '__all', els.presetSearch.value);
    });
    els.drawerTabs.addEventListener('click', (e) => {
      const b = e.target.closest('.dtab'); if (!b) return;
      $$('.dtab', els.drawerTabs).forEach((x) => x.classList.remove('is-on'));
      b.classList.add('is-on');
      renderPresetList(b.dataset.group, els.presetSearch.value);
    });

    /* midi */
    els.btnLoad.addEventListener('click', () => { ensureAudio(); els.fileInput.click(); });
    els.fileInput.addEventListener('change', (e) => {
      loadMidiFile(e.target.files[0]);
      e.target.value = '';
    });
    els.btnExport.addEventListener('click', exportMidi);

    /* manual + language */
    if (els.btnManual) els.btnManual.addEventListener('click', openManual);
    $$('.lang-switch .lang-btn').forEach((b) => b.addEventListener('click', () => {
      setManualLang(b.dataset.lang);
      if (manualHost) { closeManual(true); openManual(); }
      else openManual();
    }));
    try { const saved = localStorage.getItem('bhar-manual-lang'); if (saved) manualLang = saved; } catch (e) {}
    syncLangButtons();

    /* theme */
    els.themeToggle.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      els.themeToggle.querySelector('use').setAttribute('href', next === 'dark' ? '#i-sun' : '#i-moon');
      els.themeToggle.title = next === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      try { localStorage.setItem('bhar-theme', next); } catch (e) {}
      drawAll();
    });

    /* octave */

    /* roll pointer */
    const rw = els.canvasWrap;
    rw.addEventListener('pointerdown', onRollPointerDown);
    rw.addEventListener('pointermove', onRollPointerMove);
    rw.addEventListener('pointerup', onRollPointerUp);
    rw.addEventListener('pointercancel', onRollPointerCancel);
    rw.addEventListener('lostpointercapture', onRollLostCapture);
    /* middle-click must not start the browser's autoscroll while we pan */
    rw.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    window.addEventListener('blur', cancelGesture);
    document.addEventListener('pointerdown', onOutsidePointerDown);
    rw.addEventListener('dblclick', (e) => {
      const r = els.roll.getBoundingClientRect();
      const n = hitTest(e.clientX - r.left, e.clientY - r.top);
      if (n) {
        S.sel.clear(); S.sel.add(n.id);
        afterEdit();
        auditionNote(n.midi, n.vel, 1);
        e.preventDefault();
      }
    });
    rw.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const r = els.roll.getBoundingClientRect();
      const n = hitTest(e.clientX - r.left, e.clientY - r.top);
      if (n && !S.sel.has(n.id)) { S.sel.clear(); S.sel.add(n.id); updateSelectionUI(); drawAll(); }
      openContext(e.clientX, e.clientY, { note: n });
    });
    rw.addEventListener('pointerleave', () => {
      if (!D.mode) {
        els.hcNote.textContent = '—';
        if (els.hoverChord) els.hoverChord.classList.add('asleep');
        if (S.hoverId) { S.hoverId = null; drawRoll(); }
      }
    });

    /* drag & drop midi */
    ['dragenter', 'dragover'].forEach((ev) => window.addEventListener(ev, (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') > -1) {
        e.preventDefault();
        els.dropVeil.classList.add('on');
      }
    }));
    ['dragleave', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => {
      if (ev === 'drop') e.preventDefault();
      if (ev === 'drop' && e.dataTransfer && e.dataTransfer.files.length) loadMidiFile(e.dataTransfer.files[0]);
      els.dropVeil.classList.remove('on');
    }));

    /* global click away */
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('#popKey') && !e.target.closest('#roKey')) els.popKey.hidden = true;
      if (!e.target.closest('#popTrack') && !e.target.closest('#roTrack')) els.popTrack.hidden = true;
      if (!e.target.closest('#ctxMenu')) els.ctxMenu.hidden = true;
    });
    document.addEventListener('keydown', hotkeys);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !els.presetDrawer.hidden) closeDrawer();
      if (e.key === 'Escape' && !els.ctxMenu.hidden) els.ctxMenu.hidden = true;
    }, true);
    window.addEventListener('resize', () => { dpr = Math.min(2, window.devicePixelRatio || 1); measure(); drawAll(); });
    window.addEventListener('beforeunload', () => { try { A.ctx && A.ctx.close(); } catch (e) {} });
  }

  function menuFor(key) {
    if (key === 'edit') {
      return [
        ['Undo', 'i-undo', S.history.length ? undo : null, mod + 'Z'],
        ['Redo', 'i-redo', S.future.length ? redo : null, '⇧' + mod + 'Z'],
        ['sep'],
        ['Copy', 'i-copy', copySelection, mod + 'C'],
        ['Paste at playhead', 'i-copy', pasteAtPlayhead, mod + 'V'],
        ['Duplicate', 'i-copy', duplicateSelection, mod + 'D'],
        ['sep'],
        ['Select all', 'i-note', selectAll, mod + 'A'],
        ['Deselect all', 'i-close', () => { S.sel.clear(); afterEdit(); }, 'esc'],
        ['Delete selected', 'i-trash', deleteSelection, '⌫', 'danger'],
        ['sep'],
        ['Clear all notes', 'i-trash', clearAll, null, 'danger']
      ];
    }
    if (key === 'functions') {
      return [
        ['label', 'Timing'],
        ['Quantize selection', 'i-quantize', () => quantize(true), 'Q'],
        ['Quantize legato', 'i-note', legato],
        ['Humanize timing', 'i-sparkle', () => { S.humanize = Math.max(12, S.humanize || 12); afterEdit(); quantize(true); toast('Humanized', 'i-sparkle', 'ok'); }],
        ['sep'],
        ['label', 'Velocity'],
        ['Crescendo', 'i-wave', () => velocityOp('ramp')],
        ['Accent downbeats', 'i-wave', () => velocityOp('accel')],
        ['Humanize velocity', 'i-wave', () => velocityOp('random')],
        ['sep'],
        ['label', 'Transform'],
        ['Transpose +12', 'i-note', () => transposeSelection(12)],
        ['Transpose −12', 'i-note', () => transposeSelection(-12)],
        ['Double lengths', 'i-grid', () => scaleLengths(2)],
        ['Halve lengths', 'i-grid', () => scaleLengths(0.5)],
        ['Reverse region', 'i-shuffle', reverseSelection],
        ['sep'],
        ['label', 'Region'],
        ['Add bar', 'i-grid', () => addBars(1)],
        ['Remove last bar', 'i-grid', removeBar],
        ['Set loop to region', 'i-loop', () => { S.loopStart = 0; S.loopEnd = totalBeats(); drawAll(); }]
      ];
    }
    return [
      ['label', 'Zoom'],
      ['Zoom in', 'i-zoom-in', () => setZoom(clamp(S.pxB * 1.25, 20, 260))],
      ['Zoom out', 'i-zoom-out', () => setZoom(clamp(S.pxB / 1.25, 20, 260))],
      ['Fit region to width', 'i-grid', fitZoom],
      ['Taller rows', 'i-zoom-in', () => setRowH(S.rowH + 2, rollH / 2)],
      ['Shorter rows', 'i-zoom-out', () => setRowH(S.rowH - 2, rollH / 2)],
      ['sep'],
      ['label', 'Show'],
      [S.snap ? 'Snap: on' : 'Snap: off', 'i-magnet', () => { S.snap = !S.snap; drawAll(); toast('Snap ' + (S.snap ? 'on' : 'off'), 'i-magnet'); }],
      [S.showKeys ? 'Scale keys: on' : 'Scale keys: off', 'i-keys', () => { S.showKeys = !S.showKeys; $$('[data-toggle]').forEach((b) => { if (b.dataset.toggle === 'ghost') b.classList.toggle('is-on', S.showKeys); }); drawAll(); }],
      [S.follow ? 'Playhead follow: on' : 'Playhead follow: off', 'i-ff', () => { S.follow = !S.follow; $$('[data-toggle]').forEach((b) => { if (b.dataset.toggle === 'scroll') b.classList.toggle('is-on', S.follow); }); }],
      ['sep'],
      ['User manual', 'i-book', openManual, '?'],
      ['Keyboard shortcuts', 'i-sparkle', showShortcuts, '?'],
      ['Preset library', 'i-grid', openDrawer, 'P']
    ];
  }

  function setTool(t) {
    S.tool = t;
    $$('.tool').forEach((b) => b.classList.toggle('is-on', b.dataset.tool === t));
    els.canvasWrap.style.cursor = t === 'erase' ? 'not-allowed' : 'crosshair';
    if (els.footHint) {
      els.footHint.textContent = t === 'select'
        ? 'Drag across notes to frame them · click still writes a note'
        : t === 'erase'
          ? 'Click or drag over notes to erase them'
          : 'Click to write a note · drag sideways to size it · drag across or down to frame notes';
    }
  }

  /* ------------------------------------------------------------------
     13 · HOTKEYS
     ------------------------------------------------------------------ */
  function hotkeys(e) {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.isContentEditable) {
      if (e.key === 'Escape') {
        e.target.blur();
        if (!els.presetDrawer.hidden) closeDrawer();
      }
      return;
    }
    const cmd = e.metaKey || e.ctrlKey;
    const k = e.key;

    if (D.pointerId != null) {                                     /* a drag is in progress */
      if (k === 'Escape') { e.preventDefault(); cancelGesture(); }
      else if (cmd && /^[zy]$/i.test(k)) e.preventDefault();
      return;
    }

    if (k === ' ') { e.preventDefault(); togglePlay(); return; }
    if (k === 'Enter' && !cmd) { e.preventDefault(); setPlayhead(S.loop ? S.loopStart : 0); return; }
    if (cmd && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (cmd && k.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (cmd && k.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return; }
    if (cmd && k.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
    if (cmd && k.toLowerCase() === 'c') { e.preventDefault(); copySelection(); return; }
    if (cmd && k.toLowerCase() === 'v') { e.preventDefault(); pasteAtPlayhead(); return; }
    if (cmd && k.toLowerCase() === 'r') { e.preventDefault(); els.btnRec.click(); return; }
    if (cmd && k.toLowerCase() === 'b') { e.preventDefault(); els.roTrack.click(); return; }
    if (cmd && k.toLowerCase() === 's') { e.preventDefault(); exportMidi(); return; }

    switch (k.toLowerCase()) {
      case 'q': e.preventDefault(); quantize(true); break;
      case 'l': S.loop = !S.loop; els.btnLoop.classList.toggle('is-on', S.loop); drawAll(); break;
      case 'k': S.metro = !S.metro; els.btnMetro.classList.toggle('is-on', S.metro); break;
      case 'p': openDrawer(); break;
      case '/': e.preventDefault(); openDrawer(); break;
      case '?': e.preventDefault(); openManual(); break;
      case 'h': e.preventDefault(); openManual(); break;
      case '1': setTool('pencil'); break;
      case '2': setTool('erase'); break;
      case '3': setTool('brush'); break;
      case '4': setTool('select'); break;
      case 'delete': case 'backspace': e.preventDefault(); deleteSelection(); break;
      case 'escape': S.sel.clear(); updateSelectionUI(); drawAll(); closeDrawer(); hidePops(); break;
      case 'arrowup': e.preventDefault(); e.shiftKey ? transposeSelection(12) : transposeSelection(1); break;
      case 'arrowdown': e.preventDefault(); e.shiftKey ? transposeSelection(-12) : transposeSelection(-1); break;
      case 'arrowleft': e.preventDefault(); e.shiftKey ? nudgeSelection(-S.grid) : setPlayhead(S.playhead - (e.altKey ? 0.25 : 1)); break;
      case 'arrowright': e.preventDefault(); e.shiftKey ? nudgeSelection(S.grid) : setPlayhead(S.playhead + (e.altKey ? 0.25 : 1)); break;
      case 'home': e.preventDefault(); setPlayhead(0); break;
      case 's':
        S.heldSus = true;
        els.sustainToggle.dataset.on = '1';
        els.sustainToggle.textContent = 'Held';
        break;
      default: break;
    }
  }
  window.addEventListener('keyup', (e) => {
    if (e.key.toLowerCase() === 's') {
      S.heldSus = false;
      els.sustainToggle.dataset.on = S.sustainOn ? '1' : '0';
      els.sustainToggle.textContent = S.sustainOn ? 'Pedal' : 'Pedal off';
    }
  });

  /* typing on the keyboard auditions notes (Logic-style input) */
  const LETTER_KEYS = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j'];
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const i = LETTER_KEYS.indexOf(e.key.toLowerCase());
    if (i < 0) return;
    const m = S.octave * 12 + 12 + i;
    if (m < 0 || m > 127) return;
    const v = startVoice(S.preset, m, S.vel, null);
    S.pressed.add(m); drawKeys();
    setTimeout(() => { S.pressed.delete(m); drawKeys(); if (v) v.release(); }, 430);
    if (S.recArmed) recordLiveNote(m, 0.5);
  });

  function recordLiveNote(midi, dur) {
    snapshot('record');
    S.notes.push({ id: uid(), midi, start: snapBeat(S.playhead), dur: Math.max(S.grid, dur), vel: S.vel });
    afterEdit();
  }

  /* ------------------------------------------------------------------
     14 · BOOT
     ------------------------------------------------------------------ */
  const FALLBACK_LIB = {
    groups: {
      Piano: { tab: 'Piano', label: 'Acoustic', ink: '#c6b9ff' },
      Bass: { tab: 'Bass', label: 'Bass', ink: '#8fdceb' },
      Lead: { tab: 'Leads', label: 'Lead', ink: '#e8a4d8' },
      Pad: { tab: 'Pads', label: 'Pad', ink: '#b1b6ff' },
      Keys: { tab: 'Keys', label: 'Keys & plucks', ink: '#d3b6f4' },
      Ensemble: { tab: 'Ensemble', label: 'Ensemble', ink: '#9bccec' },
      'Modern Keys': { tab: 'Modern Keys', label: 'Modern Keys', ink: '#f7c9a0' }
    },
    presets: [
      { group: 'Piano', family: 'Original piano', name: 'Studio Piano', desc: 'Seven ringing harmonics, a soft hammer strike and a hint of room reverb.' },
      { group: 'Bass', family: 'Moog-inspired', name: 'Velvet Sub', desc: 'A rounded sub under twin oscillators.',
        layers: [['saw', -12, -3, 0.72, 0], ['tri', -12, 4, 0.56, 0], ['sine', -24, 0, 0.48, 0]],
        amp: [0.009, 0.24, 0.78, 0.14], filter: [210, 5.6, 1, 0.01, 0.24, 2.5], drive: 2.1, room: 0.07, level: 1.14 },
      { group: 'Lead', family: 'Moog-inspired', name: 'Neon Glide', desc: 'A singing saw stack that slides between overlapping keys.',
        layers: [['saw', 0, -6, 0.86, -0.14], ['pulse33', 0, 5, 0.64, 0.14], ['tri', -12, 0, 0.27, 0]],
        amp: [0.018, 0.27, 0.78, 0.34], filter: [1250, 4.4, 1.7, 0.07, 0.37, 5], glide: 0.105, vibrato: [5.3, 13],
        echo: [0.19, 0.265, 0.31], room: 0.31, drive: 1.6 },
      { group: 'Pad', family: 'Prophet-inspired', name: 'Polar Silk', desc: 'Slowly opening pulse waves and detuned saws spread into a soft stereo bed.',
        layers: [['pwm', 0, -9, 0.78, -0.68], ['saw', 0, 8, 0.78, 0.68], ['tri', -12, 1, 0.34, 0]],
        amp: [0.68, 1.35, 0.84, 1.9], filter: [620, 4.4, 2, 0.92, 1.7, 2], motion: [0.17, 430], pwm: 0.24,
        chorus: 0.42, room: 0.92, level: 0.92 },
      { group: 'Keys', family: 'Prophet-inspired', name: 'Glass Tines', desc: 'A bright, velocity-sensitive tine fades into a soft electric-key body.',
        layers: [['sine', 0, 0, 0.98, 0], ['tri', 12, 5, 0.23, 0.24], ['sine', 0, -6, 0.28, -0.3]],
        amp: [0.005, 1.32, 0.13, 0.7], filter: [1950, 3.4, 1.1, 0.009, 1, 1.3], fm: [3, 2.7, 0.38, 0.035],
        trem: [3.65, 0.13], chorus: 0.19, room: 0.55, level: 1.08 }
    ],
    demos: {}
  };

  function loadLibrary() {
    return new Promise((resolve) => {
      const paths = ['../json/bhar-keys.json', 'json/bhar-keys.json', '/json/bhar-keys.json'];
      let i = 0;
      const tryNext = () => {
        if (i >= paths.length) { ingestLibrary(FALLBACK_LIB); resolve('fallback'); return; }
        const p = paths[i++];
        fetch(p, { cache: 'no-cache' })
          .then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
          .then((json) => {
            if (ingestLibrary(json)) resolve(p);
            else tryNext();
          })
          .catch(tryNext);
      };
      tryNext();
    });
  }

  function boot() {
    cache();

    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        if (document.body.classList.contains('is-booting')) return;
        measure(); drawAll();
      }).observe(els.rollWrap);
    }

    /* theme from storage */
    let theme = 'dark';
    try { theme = localStorage.getItem('bhar-theme') || 'dark'; } catch (e) {}
    document.documentElement.setAttribute('data-theme', theme);
    els.themeToggle.querySelector('use').setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
    els.themeToggle.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';

    /* scale + key selects */
    Object.keys(SCALES).forEach((k) => {
      const o = document.createElement('option');
      o.value = k; o.textContent = SCALE_LABELS[k];
      els.scaleType.appendChild(o);
    });
    els.scaleType.value = 'major';

    initKnobs();
    bindUI();
    bindGlider();
    bindRuler();
    bindKeys();
    bindWheel();
    bindVelLane();
    syncHistoryButtons();

    [els.velSlider, els.sustainSlider, els.volSlider, els.roomSlider, els.zoomRange].forEach((s) => { if (s) paintSlider(s); });
    syncVelUI();
    renderSusVisual();
    els.sustainToggle.dataset.on = '0';
    els.sustainToggle.textContent = 'Pedal off';
    syncKeyUI();
    const steps = [
      [10, 'Loading key library…'],
      [34, 'Reading bhar-keys.json'],
      [58, 'Tuning the piano roll'],
      [78, 'Wiring transport & sustain'],
      [92, 'Almost there']
    ];
    const bar = els.bootBar;
    const status = els.bootStatus;

    loadLibrary().then((src) => {
      S.source = src;
      const embedded = src.indexOf('json') < 0;
      els.drawerFile.textContent = embedded ? 'embedded library' : 'bhar-keys.json';
      if (embedded) {
        setTimeout(() => toast('bhar-keys.json not reachable — using the embedded library', 'i-load', 'warn'), 900);
      }
      buildDrawer();

      /* start with Studio Piano */
      const first = presetByName('Studio Piano') || S.presets[0];
      applyPreset(first, true);

      /* seed notes from that preset's demo */
      S.notes = demoNotesFor(first);
      /* make it feel composed: add a bar-two answer */
      const extra = S.notes.map((n) => Object.assign({}, n, { id: uid(), start: n.start + 4 }));
      S.notes = S.notes.concat(extra.filter((n) => n.start < totalBeats()));
      S.loopEnd = totalBeats();
      S.midiTop = 84; S.midiBottom = 40;

      measure();
      scrollToNotes();
      afterEdit();
      syncGliders();
      updatePosReadout();

      if (window.gsap) {
        const tl = gsap.timeline();
        tl.to(bar, { width: '100%', duration: 0.9, ease: 'power2.inOut' })
          .to(els.bootUi, { y: -8, opacity: 0, duration: 0.35, ease: 'power2.in' }, '+=0.1')
          .to('#boot .boot-inner', { scale: 1.06, opacity: 0, duration: 0.5, ease: 'power2.inOut' }, '-=0.15')
          .call(() => {
            document.body.classList.remove('is-booting');
            entrance();
          });
        steps.forEach((s, i) => {
          tl.call(() => { bar.style.width = s[0] + '%'; status.textContent = s[1]; }, null, i * 0.18);
        });
      } else {
        document.body.classList.remove('is-booting');
        entrance(true);
      }
    });
  }

  /* staggered entrance */
  function entrance(instant) {
    const parts = [els.topbar, els.controls, els.inspector, els.editorBar, els.rollWrap];
    if (window.gsap && !instant) {
      gsap.set(parts, { opacity: 0, y: 16, scale: 0.995 });
      gsap.to(parts, { opacity: 1, y: 0, scale: 1, duration: 0.75, ease: 'power3.out', stagger: 0.075 });
      gsap.fromTo('.ambient .orb', { scale: 0.85, opacity: 0 }, { scale: 1, opacity: (i) => (isDark() ? 0.34 : 0.55), duration: 2.4, ease: 'power2.out', stagger: 0.12 });
      gsap.to('.orb-a', { xPercent: 6, yPercent: 8, duration: 20, repeat: -1, yoyo: true, ease: 'sine.inOut' });
      gsap.to('.orb-b', { xPercent: -8, yPercent: 10, duration: 24, repeat: -1, yoyo: true, ease: 'sine.inOut' });
      gsap.to('.orb-c', { xPercent: 10, yPercent: -6, duration: 28, repeat: -1, yoyo: true, ease: 'sine.inOut' });
      gsap.to('.orb-d', { xPercent: -6, yPercent: -10, duration: 22, repeat: -1, yoyo: true, ease: 'sine.inOut' });
      gsap.fromTo(els.roll, { opacity: 0 }, { opacity: 1, duration: 1.1, delay: 0.35, ease: 'power2.out' });
      gsap.fromTo('.mode-tab, .menu-item', { y: -6, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, delay: 0.25, stagger: 0.035, ease: 'power2.out' });
      /* draw the seeded notes in one by one */
      gsap.fromTo(els.roll, { scaleY: 0.002, transformOrigin: '50% 50%' }, { scaleY: 1, duration: 0.9, delay: 0.3, ease: 'expo.out' });
    } else {
      parts.forEach((p) => { p.style.opacity = 1; });
    }
    setTimeout(() => { measure(); drawAll(); }, 60);
  }

  /* RAF loop for smooth playhead + glider */
  (function raf() {
    if (S.playing) { syncGliders(); }
    requestAnimationFrame(raf);
  })();


  window.BHAR = { state: S, audio: A, draw: drawAll, quantize, applyPreset, loadMidiFile, exportMidi, play, stop, setSustainAmt, renderPresetList, openDrawer, closeDrawer, toast };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
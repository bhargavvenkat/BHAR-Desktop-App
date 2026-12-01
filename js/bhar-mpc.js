/**
 * BHAR MPC — Real-Time Web Beatmaking Workstation
 * Zero-Latency Web Audio Engine, Offline DSP Buffer Pre-Renderer,
 * Web MIDI API, Low-Latency QWERTY & Touch/Pointer, Lookahead Clock,
 * Smart Strip DSP, Drag-and-Drop Sample Loader & GSAP 3 Choreography.
 */

(() => {
  'use strict';

  /* ========================================================================
     1. EMBEDDED FALLBACK PRESETS (Guarantees local file:// operation)
     ======================================================================== */
  const FALLBACK_CONFIG = {
    defaultKit: 'acoustic-studio',
    kits: [
      {
        id: 'acoustic-studio',
        name: 'Acoustic Studio Kit',
        bpm: 96,
        pads: [
          { pad: 1, name: 'Acoustic Kick', color: 'crimson', midiNote: 36, chokeGroup: null, gain: 1.0, pan: 0, synth: { engine: 'kick', pitchStart: 145, pitchEnd: 46, pitchDecay: 0.065, decay: 0.42, clickFreq: 2800, clickLevel: 0.48, drive: 1.45, subLevel: 0.92 } },
          { pad: 2, name: 'Studio Snare', color: 'amber', midiNote: 38, chokeGroup: null, gain: 0.94, pan: 0, synth: { engine: 'snare', bodyFreq: 192, overtoneFreq: 334, bodyDecay: 0.14, noiseDecay: 0.23, noiseFilterFreq: 2600, noiseQ: 0.85, snappy: 0.85 } },
          { pad: 3, name: 'Rimshot', color: 'amber', midiNote: 37, chokeGroup: null, gain: 0.88, pan: -0.06, synth: { engine: 'rimshot', freqA: 490, freqB: 1480, decay: 0.075, noiseLevel: 0.38 } },
          { pad: 4, name: 'Cross-Stick', color: 'amber', midiNote: 40, chokeGroup: null, gain: 0.85, pan: -0.1, synth: { engine: 'woodperc', freqA: 860, freqB: 1620, decay: 0.055, q: 6.5 } },
          { pad: 5, name: 'Closed Hat', color: 'cyan', midiNote: 42, chokeGroup: 1, gain: 0.78, pan: 0.18, synth: { engine: 'hihat', decay: 0.058, hpf: 7400, bpf: 9800, metallic: 0.72, brightness: 1.0 } },
          { pad: 6, name: 'Pedal Hat', color: 'cyan', midiNote: 44, chokeGroup: 1, gain: 0.74, pan: 0.16, synth: { engine: 'hihat', decay: 0.082, hpf: 5600, bpf: 8200, metallic: 0.55, brightness: 0.85 } },
          { pad: 7, name: 'Open Hat', color: 'cyan', midiNote: 46, chokeGroup: 1, gain: 0.82, pan: 0.22, synth: { engine: 'hihat', decay: 0.54, hpf: 6500, bpf: 10200, metallic: 0.84, brightness: 1.15 } },
          { pad: 8, name: 'Studio Clap', color: 'violet', midiNote: 39, chokeGroup: null, gain: 0.9, pan: 0.04, synth: { engine: 'clap', bursts: 4, spread: 0.011, tailDecay: 0.24, bpf: 1350, q: 1.6 } },
          { pad: 9, name: 'Low Tom', color: 'lime', midiNote: 41, chokeGroup: null, gain: 0.92, pan: 0.28, synth: { engine: 'tom', pitchStart: 122, pitchEnd: 68, decay: 0.36, attackNoise: 0.22 } },
          { pad: 10, name: 'Mid Tom', color: 'lime', midiNote: 45, chokeGroup: null, gain: 0.9, pan: 0.06, synth: { engine: 'tom', pitchStart: 168, pitchEnd: 98, decay: 0.29, attackNoise: 0.25 } },
          { pad: 11, name: 'High Tom', color: 'lime', midiNote: 48, chokeGroup: null, gain: 0.88, pan: -0.22, synth: { engine: 'tom', pitchStart: 235, pitchEnd: 138, decay: 0.24, attackNoise: 0.28 } },
          { pad: 12, name: 'Crash Cymbal', color: 'cyan', midiNote: 49, chokeGroup: 2, gain: 0.82, pan: -0.32, synth: { engine: 'cymbal', decay: 1.45, hpf: 3400, shimmer: 0.9, bellMix: 0.25 } },
          { pad: 13, name: 'Ride Bell', color: 'cyan', midiNote: 51, chokeGroup: null, gain: 0.84, pan: 0.34, synth: { engine: 'ridebell', bellFreqs: [880, 1940, 3180, 4620], decay: 0.92, shimmer: 0.35 } },
          { pad: 14, name: 'Tambourine', color: 'violet', midiNote: 47, chokeGroup: null, gain: 0.78, pan: -0.26, synth: { engine: 'tambourine', decay: 0.26, jingleFreq: 8600 } },
          { pad: 15, name: 'Shaker', color: 'violet', midiNote: 43, chokeGroup: null, gain: 0.72, pan: 0.26, synth: { engine: 'shaker', decay: 0.11, hpf: 5800, attack: 0.018 } },
          { pad: 16, name: 'Cowbell', color: 'amber', midiNote: 50, chokeGroup: null, gain: 0.8, pan: -0.14, synth: { engine: 'cowbell', freqA: 545, freqB: 815, decay: 0.32, bpf: 1150 } }
        ]
      },
      {
        id: 'electronic-club',
        name: 'Electronic 808/909 Kit',
        bpm: 124,
        pads: [
          { pad: 1, name: '808 Sub Kick', color: 'crimson', midiNote: 36, chokeGroup: null, gain: 1.0, pan: 0, synth: { engine: 'kick', pitchStart: 118, pitchEnd: 38, pitchDecay: 0.085, decay: 0.78, clickFreq: 1600, clickLevel: 0.22, drive: 1.85, subLevel: 1.0 } },
          { pad: 2, name: '909 Punch Kick', color: 'crimson', midiNote: 37, chokeGroup: null, gain: 0.98, pan: 0, synth: { engine: 'kick', pitchStart: 185, pitchEnd: 52, pitchDecay: 0.048, decay: 0.32, clickFreq: 3600, clickLevel: 0.62, drive: 1.65, subLevel: 0.88 } },
          { pad: 3, name: 'Trap Snare', color: 'amber', midiNote: 38, chokeGroup: null, gain: 0.94, pan: 0, synth: { engine: 'snare', bodyFreq: 215, overtoneFreq: 390, bodyDecay: 0.09, noiseDecay: 0.19, noiseFilterFreq: 3800, noiseQ: 0.7, snappy: 1.0 } },
          { pad: 4, name: 'Electro Clap', color: 'violet', midiNote: 39, chokeGroup: null, gain: 0.92, pan: 0, synth: { engine: 'clap', bursts: 4, spread: 0.009, tailDecay: 0.28, bpf: 1650, q: 1.25 } },
          { pad: 5, name: '808 Closed Hat', color: 'cyan', midiNote: 40, chokeGroup: 1, gain: 0.76, pan: 0.12, synth: { engine: 'hihat', decay: 0.046, hpf: 8400, bpf: 10800, metallic: 0.95, brightness: 1.15 } },
          { pad: 6, name: '909 Hat Accent', color: 'cyan', midiNote: 41, chokeGroup: 1, gain: 0.78, pan: -0.12, synth: { engine: 'hihat', decay: 0.072, hpf: 7200, bpf: 11500, metallic: 0.68, brightness: 1.25 } },
          { pad: 7, name: '808 Open Hat', color: 'cyan', midiNote: 42, chokeGroup: 1, gain: 0.82, pan: 0.18, synth: { engine: 'hihat', decay: 0.48, hpf: 7600, bpf: 10600, metallic: 0.98, brightness: 1.1 } },
          { pad: 8, name: 'FM Perc', color: 'lime', midiNote: 43, chokeGroup: null, gain: 0.85, pan: -0.2, synth: { engine: 'fmperc', carrier: 320, modulator: 740, modIndex: 480, decay: 0.22 } },
          { pad: 9, name: 'Laser Zap', color: 'violet', midiNote: 44, chokeGroup: null, gain: 0.84, pan: -0.24, synth: { engine: 'laser', freqStart: 1650, freqEnd: 85, decay: 0.28 } },
          { pad: 10, name: 'Sub Drop', color: 'crimson', midiNote: 45, chokeGroup: 3, gain: 0.96, pan: 0, synth: { engine: 'subdrop', freqStart: 88, freqEnd: 28, decay: 1.25 } },
          { pad: 11, name: '808 Rim', color: 'amber', midiNote: 46, chokeGroup: null, gain: 0.82, pan: 0.22, synth: { engine: 'rimshot', freqA: 520, freqB: 1750, decay: 0.045, noiseLevel: 0.2 } },
          { pad: 12, name: '909 Crash', color: 'cyan', midiNote: 47, chokeGroup: 2, gain: 0.8, pan: -0.28, synth: { engine: 'cymbal', decay: 1.35, hpf: 4400, shimmer: 0.95, bellMix: 0.12 } },
          { pad: 13, name: 'Vinyl Crackle Hit', color: 'amber', midiNote: 48, chokeGroup: null, gain: 0.88, pan: 0.08, synth: { engine: 'vinylhit', notes: [261.63, 311.13, 392.0, 466.16], decay: 0.58, crackle: 0.55 } },
          { pad: 14, name: 'Vocal Chop Synth', color: 'violet', midiNote: 49, chokeGroup: 4, gain: 0.86, pan: 0, synth: { engine: 'vocalchop', pitch: 392.0, formant1: 740, formant2: 1480, decay: 0.42 } },
          { pad: 15, name: '808 Cowbell', color: 'lime', midiNote: 50, chokeGroup: null, gain: 0.78, pan: 0.16, synth: { engine: 'cowbell', freqA: 540, freqB: 800, decay: 0.28, bpf: 1220 } },
          { pad: 16, name: 'Riser FX', color: 'violet', midiNote: 51, chokeGroup: null, gain: 0.82, pan: 0, synth: { engine: 'riser', freqStart: 240, freqEnd: 4800, decay: 1.35 } }
        ]
      },
      {
        id: 'hybrid-fusion',
        name: 'Hybrid Fusion Kit',
        bpm: 108,
        pads: [
          { pad: 1, name: 'Hybrid Punch Kick', color: 'crimson', midiNote: 36, chokeGroup: null, gain: 1.0, pan: 0, synth: { engine: 'kick', pitchStart: 158, pitchEnd: 42, pitchDecay: 0.06, decay: 0.56, clickFreq: 3100, clickLevel: 0.52, drive: 1.7, subLevel: 0.96 } },
          { pad: 2, name: 'Crispy Neo Snare', color: 'amber', midiNote: 38, chokeGroup: null, gain: 0.94, pan: 0, synth: { engine: 'snare', bodyFreq: 202, overtoneFreq: 360, bodyDecay: 0.12, noiseDecay: 0.21, noiseFilterFreq: 3200, noiseQ: 0.8, snappy: 0.92 } },
          { pad: 3, name: 'Warm Rim', color: 'amber', midiNote: 37, chokeGroup: null, gain: 0.86, pan: -0.08, synth: { engine: 'rimshot', freqA: 510, freqB: 1560, decay: 0.065, noiseLevel: 0.32 } },
          { pad: 4, name: 'Layered Snap Clap', color: 'violet', midiNote: 39, chokeGroup: null, gain: 0.9, pan: 0.05, synth: { engine: 'clap', bursts: 4, spread: 0.01, tailDecay: 0.26, bpf: 1480, q: 1.4 } },
          { pad: 5, name: 'Tight Studio Hat', color: 'cyan', midiNote: 42, chokeGroup: 1, gain: 0.78, pan: 0.16, synth: { engine: 'hihat', decay: 0.052, hpf: 7800, bpf: 10200, metallic: 0.8, brightness: 1.08 } },
          { pad: 6, name: 'Ghost Hat', color: 'cyan', midiNote: 44, chokeGroup: 1, gain: 0.7, pan: -0.14, synth: { engine: 'hihat', decay: 0.038, hpf: 8800, bpf: 11200, metallic: 0.65, brightness: 0.95 } },
          { pad: 7, name: 'Shimmer Open Hat', color: 'cyan', midiNote: 46, chokeGroup: 1, gain: 0.8, pan: 0.2, synth: { engine: 'hihat', decay: 0.5, hpf: 7000, bpf: 10500, metallic: 0.88, brightness: 1.12 } },
          { pad: 8, name: 'Lo-Fi Shaker', color: 'lime', midiNote: 43, chokeGroup: null, gain: 0.74, pan: 0.24, synth: { engine: 'shaker', decay: 0.1, hpf: 5400, attack: 0.015 } },
          { pad: 9, name: 'Fusion Tom Low', color: 'lime', midiNote: 41, chokeGroup: null, gain: 0.9, pan: 0.22, synth: { engine: 'tom', pitchStart: 134, pitchEnd: 74, decay: 0.34, attackNoise: 0.24 } },
          { pad: 10, name: 'FM Glass Perc', color: 'lime', midiNote: 45, chokeGroup: null, gain: 0.82, pan: -0.18, synth: { engine: 'fmperc', carrier: 440, modulator: 990, modIndex: 360, decay: 0.26 } },
          { pad: 11, name: 'Wood Block', color: 'amber', midiNote: 48, chokeGroup: null, gain: 0.84, pan: -0.22, synth: { engine: 'woodperc', freqA: 980, freqB: 1920, decay: 0.06, q: 7.2 } },
          { pad: 12, name: 'Neo Chord Min9', color: 'violet', midiNote: 49, chokeGroup: 4, gain: 0.86, pan: 0, synth: { engine: 'vinylhit', notes: [220.0, 261.63, 329.63, 392.0, 493.88], decay: 0.68, crackle: 0.35 } },
          { pad: 13, name: 'Neo Chord Maj7', color: 'violet', midiNote: 50, chokeGroup: 4, gain: 0.86, pan: 0, synth: { engine: 'vinylhit', notes: [246.94, 311.13, 369.99, 466.16], decay: 0.68, crackle: 0.35 } },
          { pad: 14, name: 'Formant Lead', color: 'violet', midiNote: 51, chokeGroup: 4, gain: 0.84, pan: 0.06, synth: { engine: 'vocalchop', pitch: 440.0, formant1: 820, formant2: 1620, decay: 0.45 } },
          { pad: 15, name: 'Sub Glide Boom', color: 'crimson', midiNote: 47, chokeGroup: 3, gain: 0.94, pan: 0, synth: { engine: 'subdrop', freqStart: 96, freqEnd: 34, decay: 0.95 } },
          { pad: 16, name: 'Splash Crash', color: 'cyan', midiNote: 40, chokeGroup: 2, gain: 0.8, pan: 0.3, synth: { engine: 'cymbal', decay: 0.98, hpf: 4100, shimmer: 0.88, bellMix: 0.22 } }
        ]
      }
    ]
  };

  /* ========================================================================
     2. CONSTANTS & WORKSTATION STATE
     ======================================================================== */
  // Bottom-to-top physical key mapping:
  // Z X C V -> Pads 1..4 | A S D F -> Pads 5..8 | Q W E R -> Pads 9..12 | 1 2 3 4 -> Pads 13..16
  const KEY_CODE_TO_PAD = {
    KeyZ: 1, KeyX: 2, KeyC: 3, KeyV: 4,
    KeyA: 5, KeyS: 6, KeyD: 7, KeyF: 8,
    KeyQ: 9, KeyW: 10, KeyE: 11, KeyR: 12,
    Digit1: 13, Digit2: 14, Digit3: 15, Digit4: 16
  };

  const state = {
    config: null,
    userKits: [],               // Kits loaded from IndexedDB
    currentKitId: 'acoustic-studio',
    currentKit: null,
    padsConfig: new Map(),      // padId (1..16) -> pad metadata
    padBuffers: new Map(),      // padId (1..16) -> AudioBuffer
    customSamples: new Set(),   // padId set for imported audio
    mutedPads: new Set(),
    soloedPads: new Set(),
    selectedPad: 1,
    lastVelocity: 118,

    // Tempo & Clock
    bpm: 96,
    timeSigNum: 4,
    timeSigDen: 4,
    timeSig: '4/4',
    metronomeOn: false,
    isPlaying: false,
    isRecording: false,
    loopOn: true,
    fixedVelocity: false,
    noteRepeatOn: false,
    noteRepeatDiv: 4, // 1=1/4, 2=1/8, 4=1/16, 8=1/32
    muteSelectMode: false,
    soloSelectMode: false,

    // Sequencer Pattern: Map<stepIndex, Map<padId, velocity>>
    pattern: new Map(),
    currentStep: 0,
    nextNoteTime: 0,
    transportOriginTime: 0,
    schedulerTimer: null,
    rafId: null,
    barCount: 1,
    lastLiveRecorded: null,     // { bar, step, padId } double-trigger guard

    // Count-In & Clean PCM Audio Recording
    countInEnabled: true,
    isCountingIn: false,
    countInStartTime: 0,
    countInBeatDur: 0.5,
    countInBeatsTotal: 4,
    countInTimer: null,
    countInOscs: [],
    isCapturingPcm: false,
    pcmLeftChunks: [],
    pcmRightChunks: [],
    recordedTake: null,         // { audioBuffer, durationSec }
    takePreviewSource: null,
    playTakeWhenReady: false,

    // Smart Strip
    stripMode: 'pitch', // 'pitch' | 'mod' | 'perform' | 'notes'
    stripValue: 0.5,    // normalized 0..1 (center = 0.5)
    pitchBendSemis: 0,
    modAmount: 0,
    lastStrumZone: -1,

    // Active Input / Note Repeat Timers
    heldKeys: new Set(),
    repeatTimers: new Map(),    // keyOrPadToken -> intervalId
    activeVoices: new Set(),    // currently sounding BufferSource descriptors
    chokeGroups: new Map(),     // chokeGroupId -> Set<voice>

    // MIDI
    midiAccess: null,
    midiConnectedName: null
  };

  /* ========================================================================
     3. DOM REFERENCES
     ======================================================================== */
  const dom = {
    chassis: document.getElementById('mpc-chassis'),
    kitSelect: document.getElementById('kit-select'),
    btnSaveKit: document.getElementById('btn-save-kit'),
    btnDeleteKit: document.getElementById('btn-delete-kit'),
    midiBtn: document.getElementById('midi-connect-btn'),
    midiLabel: document.getElementById('midi-label'),

    oledKitName: document.getElementById('oled-kit-name'),
    oledModePill: document.getElementById('oled-mode-pill'),
    oledPad: document.getElementById('oled-pad'),
    oledSample: document.getElementById('oled-sample'),
    oledVel: document.getElementById('oled-vel'),
    oledVelBar: document.getElementById('oled-vel-bar'),
    oledBpm: document.getElementById('oled-bpm'),
    oledTimeSig: document.getElementById('oled-timesig'),
    oledStripMode: document.getElementById('oled-strip-mode'),

    bpmInput: document.getElementById('bpm-input'),
    bpmDec: document.getElementById('bpm-dec'),
    bpmInc: document.getElementById('bpm-inc'),
    bpmDragZone: document.getElementById('bpm-drag-zone'),
    tapTempoBtn: document.getElementById('tap-tempo-btn'),
    metronomeBtn: document.getElementById('metronome-btn'),
    beatLedsContainer: document.getElementById('beat-leds'),
    tsNumInput: document.getElementById('timesig-num'),
    tsDenInput: document.getElementById('timesig-den'),
    tsNumDec: document.getElementById('ts-num-dec'),
    tsNumInc: document.getElementById('ts-num-inc'),

    stripModeTabs: document.getElementById('strip-mode-tabs'),
    smartStrip: document.getElementById('smart-strip'),
    stripLedArray: document.getElementById('strip-led-array'),
    stripCursor: document.getElementById('strip-cursor'),
    stripValueBadge: document.getElementById('strip-value-badge'),

    btnPlay: document.getElementById('btn-play'),
    btnRec: document.getElementById('btn-rec'),
    btnStop: document.getElementById('btn-stop'),
    btnLoop: document.getElementById('btn-loop'),
    btnCountIn: document.getElementById('btn-count-in'),
    btnFixedVel: document.getElementById('btn-fixed-vel'),
    btnNoteRepeat: document.getElementById('btn-note-repeat'),
    btnMute: document.getElementById('btn-mute'),
    btnSolo: document.getElementById('btn-solo'),
    btnClearPad: document.getElementById('btn-clear-pad'),
    btnDemoBeat: document.getElementById('btn-demo-beat'),
    repeatRates: document.getElementById('repeat-rates'),
    barBeatReadout: document.getElementById('bar-beat-readout'),
    takeBar: document.getElementById('take-bar'),
    takeInfo: document.getElementById('take-info'),
    btnPlayTake: document.getElementById('btn-play-take'),
    btnDownloadTake: document.getElementById('btn-download-take'),
    statusToast: document.getElementById('status-toast'),

    saveKitModal: document.getElementById('save-kit-modal'),
    userKitNameInput: document.getElementById('user-kit-name-input'),
    btnCloseSaveModal: document.getElementById('btn-close-save-modal'),
    btnConfirmSaveKit: document.getElementById('btn-confirm-save-kit'),
    btnExportKitJson: document.getElementById('btn-export-kit-json'),

    padMatrix: document.getElementById('pad-matrix'),
    padElements: new Map()
  };

  document.querySelectorAll('.mpc-pad').forEach((el) => {
    const padId = Number(el.dataset.pad);
    dom.padElements.set(padId, el);
  });

  /* ========================================================================
     4. ZERO-LATENCY WEB AUDIO ENGINE
     ======================================================================== */
  let audioCtx = null;
  let masterFilter = null;
  let masterModFilter = null;
  let masterCompressor = null;
  let masterGain = null;
  let clickGain = null;       // Isolated monitor-only bus for Metronome & Count-In
  let pcmCaptureNode = null;  // Sample-accurate clean PCM recorder node

  /* Sample-accurate clean PCM capture.
     The worklet only runs while armed, batches ~46ms chunks (no per-128-frame message
     flood), and reports the exact AudioContext frame of its first sample so the take can
     be aligned to the audio clock instead of a setTimeout. Taps masterGain only, so the
     metronome / count-in (routed to clickGain) can never end up in the recording. */
  const WORKLET_PROCESSOR_CODE = `
    class BharPcmCaptureProcessor extends AudioWorkletProcessor {
      constructor() {
        super();
        this.armed = false;
        this.id = 0;
        this.stopFrame = Infinity;
        this.first = true;
        this.firstFrame = null;
        this.size = 2048;
        this.l = null;
        this.r = null;
        this.fill = 0;
        this.port.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'arm') {
            this.finish();
            this.id = m.id;
            this.armed = true;
            this.stopFrame = Infinity;
            this.first = true;
            this.firstFrame = null;
            this.alloc();
          } else if (m.type === 'stop' && this.armed && m.id === this.id) {
            this.stopFrame = m.frame;
            if (m.frame <= currentFrame) this.finish();
          }
        };
      }
      alloc() {
        this.l = new Float32Array(this.size);
        this.r = new Float32Array(this.size);
        this.fill = 0;
      }
      flush(partial) {
        if (this.fill === 0) return;
        const l = partial ? this.l.slice(0, this.fill) : this.l;
        const r = partial ? this.r.slice(0, this.fill) : this.r;
        this.port.postMessage({ type: 'chunk', id: this.id, l, r }, [l.buffer, r.buffer]);
        this.alloc();
      }
      finish() {
        if (!this.armed) return;
        this.flush(true);
        this.armed = false;
        this.port.postMessage({ type: 'done', id: this.id, firstFrame: this.firstFrame });
      }
      process(inputs) {
        if (!this.armed) return true;
        const inp = inputs[0];
        const a = inp && inp[0];
        const b = (inp && inp[1]) || a;
        const n = a ? a.length : 128;
        const f0 = currentFrame;
        const end = f0 + n;
        const to = end >= this.stopFrame ? Math.max(0, this.stopFrame - f0) : n;
        if (to > 0) {
          if (this.first) { this.first = false; this.firstFrame = f0; }
          let i = 0;
          while (i < to) {
            const c = Math.min(this.size - this.fill, to - i);
            if (a) {
              this.l.set(a.subarray(i, i + c), this.fill);
              this.r.set(b.subarray(i, i + c), this.fill);
            }
            this.fill += c;
            i += c;
            if (this.fill === this.size) this.flush(false);
          }
        }
        if (end >= this.stopFrame) this.finish();
        return true;
      }
    }
    registerProcessor('bhar-pcm-capture', BharPcmCaptureProcessor);
  `;

  let pcmPort = null;           // { arm(id), stop(id, frame) } once the recorder node is ready
  let pcmInitPromise = null;
  let pcmCaptureSeq = 0;
  let activeCapture = null;     // capture currently being recorded
  const pcmCaptures = new Map(); // id -> capture awaiting chunks / 'done'

  function onPcmMessage(m) {
    const cap = pcmCaptures.get(m.id);
    if (!cap) return;
    if (m.type === 'chunk') {
      cap.L.push(m.l);
      cap.R.push(m.r);
    } else if (m.type === 'done') {
      pcmCaptures.delete(m.id);
      cap.firstFrame = m.firstFrame;
      finalizeTake(cap);
    }
  }

  function initPcmRecorderNode(ctx) {
    if (pcmInitPromise || !masterGain) return pcmInitPromise;
    pcmInitPromise = (async () => {
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);

          const node = new AudioWorkletNode(ctx, 'bhar-pcm-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 0,
            channelCount: 2,
            channelCountMode: 'explicit'
          });
          node.port.onmessage = (ev) => onPcmMessage(ev.data);
          masterGain.connect(node);
          pcmCaptureNode = node;
          pcmPort = {
            arm: (id) => node.port.postMessage({ type: 'arm', id }),
            stop: (id, frame) => node.port.postMessage({ type: 'stop', id, frame })
          };
          return;
        } catch (_) {
          // Fall back to ScriptProcessorNode (e.g. worklet blocked by strict origin)
        }
      }

      if (typeof ctx.createScriptProcessor === 'function') {
        const BUF = 1024;
        const sp = ctx.createScriptProcessor(BUF, 2, 2);
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0;
        const fb = { armed: false, id: 0, stopFrame: Infinity, first: true, firstFrame: null };
        sp.onaudioprocess = (ev) => {
          if (!fb.armed) return;
          const inL = ev.inputBuffer.getChannelData(0);
          const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
          // Input block was gathered one buffer before its playbackTime
          const f0 = Math.round(ev.playbackTime * ctx.sampleRate) - BUF;
          const end = f0 + inL.length;
          const to = end >= fb.stopFrame ? Math.max(0, fb.stopFrame - f0) : inL.length;
          if (to > 0) {
            if (fb.first) { fb.first = false; fb.firstFrame = f0; }
            onPcmMessage({ type: 'chunk', id: fb.id, l: inL.slice(0, to), r: inR.slice(0, to) });
          }
          if (end >= fb.stopFrame) {
            fb.armed = false;
            onPcmMessage({ type: 'done', id: fb.id, firstFrame: fb.firstFrame });
          }
        };
        masterGain.connect(sp);
        sp.connect(silentSink);
        silentSink.connect(ctx.destination);
        pcmCaptureNode = sp;
        pcmPort = {
          arm: (id) => {
            if (fb.armed) { fb.armed = false; onPcmMessage({ type: 'done', id: fb.id, firstFrame: fb.firstFrame }); }
            Object.assign(fb, { armed: true, id, stopFrame: Infinity, first: true, firstFrame: null });
          },
          stop: (id, frame) => { if (fb.armed && fb.id === id) fb.stopFrame = frame; }
        };
      }
    })();
    return pcmInitPromise;
  }

  function ensureAudioContext() {
    if (!audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx({ latencyHint: 'interactive' });

      masterFilter = audioCtx.createBiquadFilter();
      masterFilter.type = 'allpass';
      masterFilter.frequency.value = 1000;
      masterFilter.Q.value = 0.7;

      masterModFilter = audioCtx.createBiquadFilter();
      masterModFilter.type = 'peaking';
      masterModFilter.frequency.value = 2200;
      masterModFilter.Q.value = 1.4;
      masterModFilter.gain.value = 0;

      masterCompressor = audioCtx.createDynamicsCompressor();
      masterCompressor.threshold.value = -7;
      masterCompressor.knee.value = 12;
      masterCompressor.ratio.value = 3.2;
      masterCompressor.attack.value = 0.002;
      masterCompressor.release.value = 0.12;

      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.92;

      // Isolated Click Bus -> speakers ONLY (never recorded into masterGain)
      clickGain = audioCtx.createGain();
      clickGain.gain.value = 1.0;
      clickGain.connect(audioCtx.destination);

      masterFilter.connect(masterModFilter);
      masterModFilter.connect(masterCompressor);
      masterCompressor.connect(masterGain);
      masterGain.connect(audioCtx.destination);

      initPcmRecorderNode(audioCtx);
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function createNoiseBuffer(ctx, durationSec = 2.0) {
    const length = Math.ceil(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function makeDistortionCurve(amount = 1.5) {
    const samples = 1024;
    const curve = new Float32Array(samples);
    const k = Math.max(0.01, (amount - 1) * 18);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = Math.tanh(x * (1 + k * 0.25));
    }
    return curve;
  }

  /**
   * High-Precision OfflineAudioContext DSP Synthesizer
   * Pre-renders studio-grade drum, percussion & synth AudioBuffers into RAM
   * so every pad triggers via BufferSource at audioCtx.currentTime with 0 latency.
   */
  async function renderSynthBuffer(padConfig) {
    const s = padConfig.synth || { engine: 'kick' };
    const sampleRate = 44100;
    const duration = Math.min(2.2, Math.max(0.35, (s.decay || 0.4) + 0.35));
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const off = new OfflineCtx(2, Math.ceil(sampleRate * duration), sampleRate);
    const noiseBuf = createNoiseBuffer(off, duration);

    const out = off.createGain();
    out.gain.value = 0.95;
    out.connect(off.destination);

    const t0 = 0;

    switch (s.engine) {
      case 'kick': {
        const osc = off.createOscillator();
        const gain = off.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(s.pitchStart || 145, t0);
        osc.frequency.exponentialRampToValueAtTime(Math.max(24, s.pitchEnd || 44), t0 + (s.pitchDecay || 0.065));

        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.linearRampToValueAtTime(s.subLevel ?? 0.95, t0 + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0008, t0 + (s.decay || 0.45));

        const shaper = off.createWaveShaper();
        shaper.curve = makeDistortionCurve(s.drive || 1.5);
        shaper.oversample = '2x';

        osc.connect(shaper);
        shaper.connect(gain);
        gain.connect(out);
        osc.start(t0);
        osc.stop(t0 + (s.decay || 0.45) + 0.05);

        // Beater click transient
        const clickSrc = off.createBufferSource();
        clickSrc.buffer = noiseBuf;
        const clickFilter = off.createBiquadFilter();
        clickFilter.type = 'bandpass';
        clickFilter.frequency.value = s.clickFreq || 2800;
        clickFilter.Q.value = 1.4;
        const clickGain = off.createGain();
        clickGain.gain.setValueAtTime(s.clickLevel ?? 0.45, t0);
        clickGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.018);

        clickSrc.connect(clickFilter);
        clickFilter.connect(clickGain);
        clickGain.connect(out);
        clickSrc.start(t0);
        clickSrc.stop(t0 + 0.025);
        break;
      }

      case 'snare': {
        // Dual modal shell tones
        const osc1 = off.createOscillator();
        const osc2 = off.createOscillator();
        const bodyGain = off.createGain();
        osc1.type = 'triangle';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime((s.bodyFreq || 195) * 1.45, t0);
        osc1.frequency.exponentialRampToValueAtTime(s.bodyFreq || 195, t0 + 0.035);
        osc2.frequency.setValueAtTime(s.overtoneFreq || 340, t0);

        bodyGain.gain.setValueAtTime(0.75, t0);
        bodyGain.gain.exponentialRampToValueAtTime(0.001, t0 + (s.bodyDecay || 0.13));

        osc1.connect(bodyGain);
        osc2.connect(bodyGain);
        bodyGain.connect(out);
        osc1.start(t0);
        osc2.start(t0);
        osc1.stop(t0 + (s.bodyDecay || 0.13) + 0.03);
        osc2.stop(t0 + (s.bodyDecay || 0.13) + 0.03);

        // Snare wires noise burst
        const noise = off.createBufferSource();
        noise.buffer = noiseBuf;
        const hp = off.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = s.noiseFilterFreq || 2600;
        const bp = off.createBiquadFilter();
        bp.type = 'peaking';
        bp.frequency.value = 5200;
        bp.gain.value = 4.5;

        const nGain = off.createGain();
        nGain.gain.setValueAtTime(s.snappy ?? 0.85, t0);
        nGain.gain.exponentialRampToValueAtTime(0.001, t0 + (s.noiseDecay || 0.22));

        noise.connect(hp);
        hp.connect(bp);
        bp.connect(nGain);
        nGain.connect(out);
        noise.start(t0);
        noise.stop(t0 + (s.noiseDecay || 0.22) + 0.04);
        break;
      }

      case 'rimshot': {
        const oscA = off.createOscillator();
        const oscB = off.createOscillator();
        oscA.type = 'triangle';
        oscB.type = 'sine';
        oscA.frequency.setValueAtTime((s.freqA || 490) * 1.3, t0);
        oscA.frequency.exponentialRampToValueAtTime(s.freqA || 490, t0 + 0.015);
        oscB.frequency.setValueAtTime(s.freqB || 1480, t0);

        const g = off.createGain();
        g.gain.setValueAtTime(0.9, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.07));
        oscA.connect(g);
        oscB.connect(g);
        g.connect(out);
        oscA.start(t0);
        oscB.start(t0);
        oscA.stop(t0 + 0.1);
        oscB.stop(t0 + 0.1);

        const noise = off.createBufferSource();
        noise.buffer = noiseBuf;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 3200;
        bp.Q.value = 1.6;
        const ng = off.createGain();
        ng.gain.setValueAtTime(s.noiseLevel ?? 0.35, t0);
        ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.032);
        noise.connect(bp);
        bp.connect(ng);
        ng.connect(out);
        noise.start(t0);
        noise.stop(t0 + 0.04);
        break;
      }

      case 'woodperc': {
        const o1 = off.createOscillator();
        const o2 = off.createOscillator();
        o1.type = 'sine';
        o2.type = 'triangle';
        o1.frequency.value = s.freqA || 880;
        o2.frequency.value = s.freqB || 1680;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = (s.freqA || 880) * 1.15;
        bp.Q.value = s.q || 6.0;
        const g = off.createGain();
        g.gain.setValueAtTime(0.95, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.055));
        o1.connect(bp);
        o2.connect(bp);
        bp.connect(g);
        g.connect(out);
        o1.start(t0);
        o2.start(t0);
        o1.stop(t0 + 0.09);
        o2.stop(t0 + 0.09);
        break;
      }

      case 'hihat': {
        const freqs = [205.3, 304.4, 369.6, 522.7, 540.1, 800.4];
        const metalMix = off.createGain();
        metalMix.gain.value = (s.metallic ?? 0.8) * 0.25;
        freqs.forEach((f) => {
          const osc = off.createOscillator();
          osc.type = 'square';
          osc.frequency.value = f * (s.brightness || 1.0);
          osc.connect(metalMix);
          osc.start(t0);
          osc.stop(t0 + (s.decay || 0.06) + 0.05);
        });

        const noise = off.createBufferSource();
        noise.buffer = noiseBuf;
        const noiseGain = off.createGain();
        noiseGain.gain.value = 0.65;
        noise.connect(noiseGain);
        noise.start(t0);
        noise.stop(t0 + (s.decay || 0.06) + 0.05);

        const hp = off.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = s.hpf || 7400;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = s.bpf || 9800;
        bp.Q.value = 0.7;

        const env = off.createGain();
        env.gain.setValueAtTime(0.85, t0);
        env.gain.exponentialRampToValueAtTime(0.0008, t0 + (s.decay || 0.06));

        metalMix.connect(hp);
        noiseGain.connect(hp);
        hp.connect(bp);
        bp.connect(env);
        env.connect(out);
        break;
      }

      case 'clap': {
        const bursts = s.bursts || 4;
        const spread = s.spread || 0.011;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = s.bpf || 1400;
        bp.Q.value = s.q || 1.4;
        const hp = off.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 480;
        bp.connect(hp);
        hp.connect(out);

        for (let i = 0; i < bursts; i++) {
          const start = t0 + i * spread;
          const src = off.createBufferSource();
          src.buffer = noiseBuf;
          const g = off.createGain();
          const isLast = i === bursts - 1;
          g.gain.setValueAtTime(isLast ? 0.85 : 0.65, start);
          g.gain.exponentialRampToValueAtTime(0.001, start + (isLast ? (s.tailDecay || 0.24) : 0.024));
          src.connect(g);
          g.connect(bp);
          src.start(start);
          src.stop(start + (s.tailDecay || 0.24) + 0.04);
        }
        break;
      }

      case 'tom': {
        const osc = off.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(s.pitchStart || 165, t0);
        osc.frequency.exponentialRampToValueAtTime(s.pitchEnd || 92, t0 + 0.075);

        const g = off.createGain();
        g.gain.setValueAtTime(0.95, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.3));
        osc.connect(g);
        g.connect(out);
        osc.start(t0);
        osc.stop(t0 + (s.decay || 0.3) + 0.04);

        const atk = off.createBufferSource();
        atk.buffer = noiseBuf;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = (s.pitchStart || 165) * 4.5;
        const ag = off.createGain();
        ag.gain.setValueAtTime(s.attackNoise ?? 0.24, t0);
        ag.gain.exponentialRampToValueAtTime(0.001, t0 + 0.025);
        atk.connect(bp);
        bp.connect(ag);
        ag.connect(out);
        atk.start(t0);
        atk.stop(t0 + 0.035);
        break;
      }

      case 'cymbal': {
        const freqs = [245, 362, 439, 612, 780, 995];
        const mix = off.createGain();
        mix.gain.value = 0.18;
        freqs.forEach((f) => {
          const osc = off.createOscillator();
          osc.type = 'square';
          osc.frequency.value = f;
          osc.connect(mix);
          osc.start(t0);
          osc.stop(t0 + (s.decay || 1.3) + 0.05);
        });

        const noise = off.createBufferSource();
        noise.buffer = noiseBuf;
        const ng = off.createGain();
        ng.gain.value = 0.72;
        noise.connect(ng);
        noise.start(t0);
        noise.stop(t0 + (s.decay || 1.3) + 0.05);

        const hp = off.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = s.hpf || 3600;
        const env = off.createGain();
        env.gain.setValueAtTime(0.9, t0);
        env.gain.exponentialRampToValueAtTime(0.0008, t0 + (s.decay || 1.3));

        mix.connect(hp);
        ng.connect(hp);
        hp.connect(env);
        env.connect(out);
        break;
      }

      case 'ridebell': {
        const freqs = s.bellFreqs || [880, 1940, 3180, 4620];
        freqs.forEach((f, idx) => {
          const osc = off.createOscillator();
          osc.type = idx === 0 ? 'triangle' : 'sine';
          osc.frequency.value = f;
          const g = off.createGain();
          g.gain.setValueAtTime(0.42 / (idx + 1), t0);
          g.gain.exponentialRampToValueAtTime(0.0008, t0 + (s.decay || 0.9) / (1 + idx * 0.25));
          osc.connect(g);
          g.connect(out);
          osc.start(t0);
          osc.stop(t0 + (s.decay || 0.9) + 0.05);
        });
        break;
      }

      case 'tambourine': {
        for (let j = 0; j < 2; j++) {
          const st = t0 + j * 0.032;
          const src = off.createBufferSource();
          src.buffer = noiseBuf;
          const hp = off.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = s.jingleFreq || 8400;
          const g = off.createGain();
          g.gain.setValueAtTime(j === 0 ? 0.55 : 0.75, st);
          g.gain.exponentialRampToValueAtTime(0.001, st + (j === 0 ? 0.03 : (s.decay || 0.25)));
          src.connect(hp);
          hp.connect(g);
          g.connect(out);
          src.start(st);
          src.stop(st + (s.decay || 0.25) + 0.05);
        }
        break;
      }

      case 'shaker': {
        const src = off.createBufferSource();
        src.buffer = noiseBuf;
        const hp = off.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = s.hpf || 5800;
        const g = off.createGain();
        const atk = s.attack || 0.018;
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.7, t0 + atk);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + atk + (s.decay || 0.11));
        src.connect(hp);
        hp.connect(g);
        g.connect(out);
        src.start(t0);
        src.stop(t0 + atk + (s.decay || 0.11) + 0.04);
        break;
      }

      case 'cowbell': {
        const o1 = off.createOscillator();
        const o2 = off.createOscillator();
        o1.type = 'square';
        o2.type = 'square';
        o1.frequency.value = s.freqA || 545;
        o2.frequency.value = s.freqB || 815;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = s.bpf || 1150;
        bp.Q.value = 2.4;
        const g = off.createGain();
        g.gain.setValueAtTime(0.75, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.3));
        o1.connect(bp);
        o2.connect(bp);
        bp.connect(g);
        g.connect(out);
        o1.start(t0);
        o2.start(t0);
        o1.stop(t0 + (s.decay || 0.3) + 0.04);
        o2.stop(t0 + (s.decay || 0.3) + 0.04);
        break;
      }

      case 'fmperc': {
        const carrier = off.createOscillator();
        const mod = off.createOscillator();
        const modGain = off.createGain();
        carrier.type = 'sine';
        mod.type = 'sine';
        carrier.frequency.value = s.carrier || 320;
        mod.frequency.value = s.modulator || 740;
        modGain.gain.setValueAtTime(s.modIndex || 460, t0);
        modGain.gain.exponentialRampToValueAtTime(4, t0 + (s.decay || 0.22));
        mod.connect(modGain);
        modGain.connect(carrier.frequency);

        const g = off.createGain();
        g.gain.setValueAtTime(0.85, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.22));
        carrier.connect(g);
        g.connect(out);
        carrier.start(t0);
        mod.start(t0);
        carrier.stop(t0 + (s.decay || 0.22) + 0.04);
        mod.stop(t0 + (s.decay || 0.22) + 0.04);
        break;
      }

      case 'laser': {
        const osc = off.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(s.freqStart || 1650, t0);
        osc.frequency.exponentialRampToValueAtTime(s.freqEnd || 85, t0 + (s.decay || 0.28));
        const lp = off.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 3200;
        const g = off.createGain();
        g.gain.setValueAtTime(0.7, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.28));
        osc.connect(lp);
        lp.connect(g);
        g.connect(out);
        osc.start(t0);
        osc.stop(t0 + (s.decay || 0.28) + 0.04);
        break;
      }

      case 'subdrop': {
        const osc = off.createOscillator();
        const sub2 = off.createOscillator();
        osc.type = 'sine';
        sub2.type = 'triangle';
        const d = s.decay || 1.25;
        osc.frequency.setValueAtTime(s.freqStart || 88, t0);
        osc.frequency.exponentialRampToValueAtTime(s.freqEnd || 28, t0 + d);
        sub2.frequency.setValueAtTime((s.freqStart || 88) * 2, t0);
        sub2.frequency.exponentialRampToValueAtTime((s.freqEnd || 28) * 2, t0 + d * 0.5);

        const g = off.createGain();
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.95, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + d);

        const g2 = off.createGain();
        g2.gain.setValueAtTime(0.22, t0);
        g2.gain.exponentialRampToValueAtTime(0.001, t0 + 0.25);

        osc.connect(g);
        sub2.connect(g2);
        g.connect(out);
        g2.connect(out);
        osc.start(t0);
        sub2.start(t0);
        osc.stop(t0 + d + 0.05);
        sub2.stop(t0 + 0.3);
        break;
      }

      case 'vinylhit': {
        const notes = s.notes || [261.63, 311.13, 392.0, 466.16];
        const lp = off.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(2400, t0);
        lp.frequency.exponentialRampToValueAtTime(750, t0 + (s.decay || 0.58));
        const g = off.createGain();
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.75, t0 + 0.008);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.58));
        lp.connect(g);
        g.connect(out);

        notes.forEach((freq) => {
          const o = off.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = freq;
          const v = off.createGain();
          v.gain.value = 0.24;
          o.connect(v);
          v.connect(lp);
          o.start(t0);
          o.stop(t0 + (s.decay || 0.58) + 0.05);
        });

        // Subtle vinyl crackle noise
        const crackle = off.createBufferSource();
        crackle.buffer = noiseBuf;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 4600;
        bp.Q.value = 2.0;
        const cg = off.createGain();
        cg.gain.setValueAtTime((s.crackle ?? 0.5) * 0.22, t0);
        cg.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.58));
        crackle.connect(bp);
        bp.connect(cg);
        cg.connect(out);
        crackle.start(t0);
        crackle.stop(t0 + (s.decay || 0.58) + 0.05);
        break;
      }

      case 'vocalchop': {
        const osc = off.createOscillator();
        const osc2 = off.createOscillator();
        osc.type = 'sawtooth';
        osc2.type = 'pulse' in osc2 ? 'sawtooth' : 'sawtooth';
        osc.frequency.setValueAtTime((s.pitch || 392) * 0.96, t0);
        osc.frequency.exponentialRampToValueAtTime(s.pitch || 392, t0 + 0.035);
        osc2.frequency.value = (s.pitch || 392) * 1.005;

        const f1 = off.createBiquadFilter();
        f1.type = 'bandpass';
        f1.frequency.value = s.formant1 || 740;
        f1.Q.value = 4.5;

        const f2 = off.createBiquadFilter();
        f2.type = 'bandpass';
        f2.frequency.value = s.formant2 || 1480;
        f2.Q.value = 5.5;

        const g = off.createGain();
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.95, t0 + 0.018);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + (s.decay || 0.42));

        osc.connect(f1);
        osc2.connect(f2);
        f1.connect(g);
        f2.connect(g);
        g.connect(out);
        osc.start(t0);
        osc2.start(t0);
        osc.stop(t0 + (s.decay || 0.42) + 0.04);
        osc2.stop(t0 + (s.decay || 0.42) + 0.04);
        break;
      }

      case 'riser': {
        const d = s.decay || 1.35;
        const noise = off.createBufferSource();
        noise.buffer = noiseBuf;
        const bp = off.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 3.2;
        bp.frequency.setValueAtTime(s.freqStart || 240, t0);
        bp.frequency.exponentialRampToValueAtTime(s.freqEnd || 4800, t0 + d);

        const osc = off.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(160, t0);
        osc.frequency.exponentialRampToValueAtTime(1120, t0 + d);
        const og = off.createGain();
        og.gain.value = 0.22;

        const env = off.createGain();
        env.gain.setValueAtTime(0.001, t0);
        env.gain.exponentialRampToValueAtTime(0.85, t0 + d * 0.92);
        env.gain.exponentialRampToValueAtTime(0.001, t0 + d);

        noise.connect(bp);
        osc.connect(og);
        og.connect(bp);
        bp.connect(env);
        env.connect(out);
        noise.start(t0);
        osc.start(t0);
        noise.stop(t0 + d + 0.05);
        osc.stop(t0 + d + 0.05);
        break;
      }

      default: {
        const osc = off.createOscillator();
        const g = off.createGain();
        osc.frequency.setValueAtTime(220, t0);
        osc.frequency.exponentialRampToValueAtTime(60, t0 + 0.2);
        g.gain.setValueAtTime(0.8, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.25);
        osc.connect(g);
        g.connect(out);
        osc.start(t0);
        osc.stop(t0 + 0.28);
      }
    }

    return await off.startRendering();
  }

  /**
   * Reconstruct an AudioBuffer from stored channel Float32Arrays (no AudioContext needed if Offline used, or via AudioContext)
   */
  function createAudioBufferFromChannels(channels, sampleRate) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const length = channels[0]?.length || 1;
    const ctx = audioCtx || new OfflineCtx(channels.length, length, sampleRate);
    const buf = ctx.createBuffer(channels.length, length, sampleRate);
    channels.forEach((ch, idx) => {
      buf.getChannelData(idx).set(ch);
    });
    return buf;
  }

  /**
   * Pre-decode sampleUrl / customChannels / sampleDataUrl or bake DSP AudioBuffer into RAM
   */
  async function loadPadBuffer(padConfig) {
    if (padConfig.customAudio && padConfig.customAudio.channels?.length) {
      const buf = createAudioBufferFromChannels(
        padConfig.customAudio.channels,
        padConfig.customAudio.sampleRate || 44100
      );
      state.padBuffers.set(padConfig.pad, buf);
      state.customSamples.add(padConfig.pad);
      return;
    }

    const urlToLoad = padConfig.sampleDataUrl || padConfig.sampleUrl;
    if (urlToLoad) {
      try {
        const resp = await fetch(urlToLoad);
        if (resp.ok) {
          const ctx = ensureAudioContext();
          const arr = await resp.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr);
          state.padBuffers.set(padConfig.pad, decoded);
          if (padConfig.sampleDataUrl) state.customSamples.add(padConfig.pad);
          return;
        }
      } catch (_) {
        // Fall through cleanly to offline DSP synthesis
      }
    }
    const synthBuf = await renderSynthBuffer(padConfig);
    state.padBuffers.set(padConfig.pad, synthBuf);
  }

  /**
   * Choke active voices belonging to a chokeGroup (5ms click-free fade)
   */
  function chokeGroupVoices(groupId, when = audioCtx ? audioCtx.currentTime : 0) {
    if (!groupId || !state.chokeGroups.has(groupId)) return;
    const voices = state.chokeGroups.get(groupId);
    voices.forEach((voice) => {
      try {
        voice.gainNode.gain.cancelScheduledValues(when);
        voice.gainNode.gain.setValueAtTime(voice.gainNode.gain.value, when);
        voice.gainNode.gain.linearRampToValueAtTime(0.0001, when + 0.005);
        voice.source.stop(when + 0.006);
      } catch (_) {}
    });
    voices.clear();
  }

  function chokeAllVoices() {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    state.activeVoices.forEach((voice) => {
      try {
        voice.gainNode.gain.cancelScheduledValues(now);
        voice.gainNode.gain.setValueAtTime(voice.gainNode.gain.value, now);
        voice.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.005);
        voice.source.stop(now + 0.006);
      } catch (_) {}
    });
    state.activeVoices.clear();
    state.chokeGroups.clear();
  }

  function isPadAudible(padId) {
    if (state.mutedPads.has(padId)) return false;
    if (state.soloedPads.size > 0 && !state.soloedPads.has(padId)) return false;
    return true;
  }

  /**
   * Core Zero-Latency BufferSource Trigger
   * @param {number} padId 1..16
   * @param {number} velocity 1..127
   * @param {number|null} scheduleTime audioCtx.currentTime or future lookahead timestamp
   * @param {boolean} fromSequencer avoid re-recording sequencer hits
   */
  function triggerPad(padId, velocity = 118, scheduleTime = null, fromSequencer = false) {
    const ctx = ensureAudioContext();
    const padCfg = state.padsConfig.get(padId);
    const buffer = state.padBuffers.get(padId);
    if (!padCfg || !buffer) return;

    const finalVel = state.fixedVelocity ? 127 : Math.max(1, Math.min(127, Math.round(velocity)));
    const now = scheduleTime !== null ? scheduleTime : ctx.currentTime;

    // 1) AUDIO FIRST — nothing touching the DOM may sit in front of source.start()
    if (isPadAudible(padId)) {
      // Choke overlapping voices in same chokeGroup
      if (padCfg.chokeGroup) {
        chokeGroupVoices(padCfg.chokeGroup, now);
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      // Apply live Smart Strip Pitch Bend
      const playbackRate = Math.pow(2, state.pitchBendSemis / 12);
      source.playbackRate.setValueAtTime(playbackRate, now);

      const gainNode = ctx.createGain();
      const velCurve = Math.pow(finalVel / 127, 1.35);
      const targetGain = Math.max(0.02, velCurve * (padCfg.gain ?? 0.92));
      gainNode.gain.setValueAtTime(targetGain, now);

      let lastNode = gainNode;
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(padCfg.pan || 0, now);
        gainNode.connect(panner);
        lastNode = panner;
      }

      source.connect(gainNode);
      lastNode.connect(masterFilter);

      const voiceDescriptor = { source, gainNode, padId, chokeGroup: padCfg.chokeGroup };
      state.activeVoices.add(voiceDescriptor);
      if (padCfg.chokeGroup) {
        if (!state.chokeGroups.has(padCfg.chokeGroup)) {
          state.chokeGroups.set(padCfg.chokeGroup, new Set());
        }
        state.chokeGroups.get(padCfg.chokeGroup).add(voiceDescriptor);
      }

      source.onended = () => {
        state.activeVoices.delete(voiceDescriptor);
        if (padCfg.chokeGroup && state.chokeGroups.has(padCfg.chokeGroup)) {
          state.chokeGroups.get(padCfg.chokeGroup).delete(voiceDescriptor);
        }
      };

      source.start(now);
    }

    // 2) UI / pattern bookkeeping AFTER the sound is already on its way
    if (!fromSequencer) {
      if (state.isRecording && state.isPlaying) {
        recordHitToPattern(padId, finalVel, now);
      }
      selectPad(padId, finalVel);
    }

    const delayMs = Math.max(0, (now - ctx.currentTime) * 1000);
    if (delayMs < 4) {
      animatePadHit(padId, finalVel);
    } else {
      setTimeout(() => animatePadHit(padId, finalVel), delayMs);
    }
  }

  /**
   * Synthesize high-precision metronome / count-in click on isolated monitor-only clickGain
   * (NEVER routed through masterGain or PCM capture — guarantees clean recording!)
   */
  function scheduleMetronomeClick(time, isDownbeat, forceClick = false) {
    if ((!state.metronomeOn && !forceClick) || !audioCtx || !clickGain) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isDownbeat ? 1760 : 1140, time);
    osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 860 : 620, time + 0.024);

    g.gain.setValueAtTime(isDownbeat ? 0.36 : 0.21, time);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.044);

    osc.connect(g);
    g.connect(clickGain);
    osc.start(time);
    osc.stop(time + 0.05);

    if (forceClick) {
      state.countInOscs.push(osc);
    }
  }

  /* ========================================================================
     5. KIT LOADER, USER KITS (IndexedDB) & PRESET MANAGEMENT
     ======================================================================== */
  const DB_NAME = 'bhar-mpc-db';
  const DB_VERSION = 1;
  const USER_KIT_STORE = 'userKits';

  function openKitDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(USER_KIT_STORE)) {
          db.createObjectStore(USER_KIT_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadUserKitsFromDB() {
    try {
      const db = await openKitDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(USER_KIT_STORE, 'readonly');
        const store = tx.objectStore(USER_KIT_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
    } catch (_) {
      // Fallback to localStorage for metadata-only kits if IndexedDB blocked
      try {
        return JSON.parse(localStorage.getItem('bhar-mpc-user-kits') || '[]');
      } catch (__) {
        return [];
      }
    }
  }

  async function saveUserKitToDB(userKit) {
    try {
      const db = await openKitDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(USER_KIT_STORE, 'readwrite');
        tx.objectStore(USER_KIT_STORE).put(userKit);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {
      const existing = state.userKits.filter((k) => k.id !== userKit.id);
      const compact = {
        ...userKit,
        pads: userKit.pads.map((p) => {
          const copy = { ...p };
          delete copy.customAudio;
          return copy;
        })
      };
      existing.push(compact);
      localStorage.setItem('bhar-mpc-user-kits', JSON.stringify(existing));
    }
  }

  async function deleteUserKitFromDB(kitId) {
    try {
      const db = await openKitDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(USER_KIT_STORE, 'readwrite');
        tx.objectStore(USER_KIT_STORE).delete(kitId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {
      const filtered = state.userKits.filter((k) => k.id !== kitId);
      localStorage.setItem('bhar-mpc-user-kits', JSON.stringify(filtered));
    }
  }

  function populateKitDropdown() {
    dom.kitSelect.innerHTML = '';

    const factoryGroup = document.createElement('optgroup');
    factoryGroup.label = 'Factory Kits';
    state.config.kits.forEach((kit) => {
      const opt = document.createElement('option');
      opt.value = kit.id;
      opt.textContent = kit.name;
      factoryGroup.appendChild(opt);
    });
    dom.kitSelect.appendChild(factoryGroup);

    if (state.userKits.length > 0) {
      const userGroup = document.createElement('optgroup');
      userGroup.label = 'User Kits';
      state.userKits.forEach((kit) => {
        const opt = document.createElement('option');
        opt.value = kit.id;
        opt.textContent = `★ ${kit.name}`;
        userGroup.appendChild(opt);
      });
      dom.kitSelect.appendChild(userGroup);
    }
  }

  function buildCurrentUserKitPayload(kitName, includeBase64Wav = false) {
    const pads = [];
    for (let padId = 1; padId <= 16; padId++) {
      const cfg = state.padsConfig.get(padId);
      if (!cfg) continue;
      const isCustom = state.customSamples.has(padId);
      const padObj = {
        pad: padId,
        name: isCustom ? (cfg.customName || cfg.name) : cfg.name,
        color: cfg.color,
        midiNote: cfg.midiNote,
        chokeGroup: cfg.chokeGroup,
        gain: cfg.gain,
        pan: cfg.pan,
        muted: state.mutedPads.has(padId),
        soloed: state.soloedPads.has(padId),
        synth: cfg.synth ? structuredClone(cfg.synth) : null
      };

      if (isCustom && state.padBuffers.has(padId)) {
        const buf = state.padBuffers.get(padId);
        if (includeBase64Wav) {
          padObj.sampleDataUrl = audioBufferToDataUrl(buf);
        } else {
          const channels = [];
          for (let ch = 0; ch < buf.numberOfChannels; ch++) {
            channels.push(new Float32Array(buf.getChannelData(ch)));
          }
          padObj.customAudio = {
            sampleRate: buf.sampleRate,
            numberOfChannels: buf.numberOfChannels,
            channels
          };
        }
      }
      pads.push(padObj);
    }

    const slug = kitName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
    const existingSameName = state.userKits.find(
      (k) => k.name.toLowerCase() === kitName.toLowerCase()
    );
    const id = existingSameName ? existingSameName.id : `user-${slug}-${Date.now()}`;

    return {
      id,
      name: kitName,
      isUserKit: true,
      bpm: state.bpm,
      timeSigNum: state.timeSigNum,
      timeSigDen: state.timeSigDen,
      savedAt: new Date().toISOString(),
      pads
    };
  }

  function audioBufferToWavArrayBuffer(buffer) {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const length = buffer.length;
    const bytesPerSample = 2;
    const dataSize = length * numChannels * bytesPerSample;
    const out = new ArrayBuffer(44 + dataSize);
    const view = new DataView(out);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < length; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, buffer.getChannelData(ch)[i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return out;
  }

  function audioBufferToDataUrl(buffer) {
    const wavArr = audioBufferToWavArrayBuffer(buffer);
    const bytes = new Uint8Array(wavArr);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `data:audio/wav;base64,${btoa(binary)}`;
  }

  async function loadConfig() {
    try {
      const resp = await fetch('../json/bhar-mpc.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.config = await resp.json();
    } catch (_) {
      state.config = FALLBACK_CONFIG;
      setToast('Loaded built-in studio DSP presets (offline mode)');
    }

    state.userKits = await loadUserKitsFromDB();
    populateKitDropdown();

    const initialKitId = state.config.defaultKit || state.config.kits[0].id;
    await switchKit(initialKitId, false);
  }

  async function switchKit(kitId, animateWave = true) {
    const kit =
      state.userKits.find((k) => k.id === kitId) ||
      state.config.kits.find((k) => k.id === kitId) ||
      state.config.kits[0];
    if (!kit) return;

    state.currentKitId = kit.id;
    state.currentKit = kit;
    dom.kitSelect.value = kit.id;
    dom.btnDeleteKit.hidden = !kit.isUserKit;

    state.padsConfig.clear();
    state.customSamples.clear();
    state.mutedPads.clear();
    state.soloedPads.clear();

    kit.pads.forEach((padCfg) => {
      const clone = structuredClone(padCfg);
      state.padsConfig.set(clone.pad, clone);
      if (clone.muted) state.mutedPads.add(clone.pad);
      if (clone.soloed) state.soloedPads.add(clone.pad);
    });

    // Set kit's native tempo & time sig if not playing
    if (!state.isPlaying && kit.bpm) {
      setBPM(kit.bpm);
    }
    if (!state.isPlaying && kit.timeSigNum && kit.timeSigDen) {
      setTimeSignature(kit.timeSigNum, kit.timeSigDen, false);
    }

    // Pre-decode/bake all 16 AudioBuffers into RAM in parallel
    await Promise.all(
      Array.from(state.padsConfig.values()).map((padCfg) => loadPadBuffer(padCfg))
    );

    // Update Pad DOM metadata
    dom.padElements.forEach((el, padId) => {
      const cfg = state.padsConfig.get(padId);
      if (!cfg) return;
      el.dataset.color = cfg.color || 'cyan';
      el.classList.toggle('has-custom-sample', state.customSamples.has(padId));
      el.classList.toggle('is-muted', state.mutedPads.has(padId));
      el.classList.toggle('is-soloed', state.soloedPads.has(padId));
      const label = el.querySelector('.pad-sample-label');
      if (label) label.textContent = cfg.name;
    });

    dom.oledKitName.textContent = kit.name.toUpperCase();
    selectPad(state.selectedPad, state.lastVelocity);
    setToast(`Loaded ${kit.name} · 16 buffers ready in RAM`);

    if (animateWave) {
      animateKitSwitchRipple();
    }
  }

  /* ========================================================================
     6. PER-PAD CUSTOM SAMPLE IMPORT (Upload Button & Drag-and-Drop)
     ======================================================================== */
  async function importAudioFileToPad(padId, file) {
    if (!file) return;
    const validExt = /\.(wav|mp3|ogg|flac|m4a|aac)$/i;
    if (!file.type.startsWith('audio/') && !validExt.test(file.name)) {
      setToast(`Unsupported file "${file.name}". Drop WAV, MP3, OGG, or FLAC.`);
      return;
    }

    try {
      const ctx = ensureAudioContext();
      const arrayBuffer = await readFileAsArrayBuffer(file);
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

      state.padBuffers.set(padId, audioBuffer);
      state.customSamples.add(padId);

      const cleanName = file.name.replace(/\.[^/.]+$/, '').slice(0, 22);
      const padCfg = state.padsConfig.get(padId);
      if (padCfg) {
        padCfg.customName = cleanName;
      }

      const padEl = dom.padElements.get(padId);
      if (padEl) {
        padEl.classList.add('has-custom-sample');
        const labelEl = padEl.querySelector('.pad-sample-label');
        if (labelEl) labelEl.textContent = cleanName;
        animateSampleDrop(padEl);
      }

      selectPad(padId, 120);
      triggerPad(padId, 118);
      setToast(`Assigned "${file.name}" → Pad ${String(padId).padStart(2, '0')}`);
    } catch (err) {
      setToast(`Could not decode "${file.name}": ${err.message || 'Invalid audio'}`);
    }
  }

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('File read error'));
      reader.readAsArrayBuffer(file);
    });
  }

  function setupPadInteractions() {
    dom.padElements.forEach((padEl, padId) => {
      const uploadBtn = padEl.querySelector('.pad-upload-btn');
      const fileInput = padEl.querySelector('.pad-file-input');

      // Stop propagation on upload button so it doesn't trigger pad hit
      uploadBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      uploadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.click();
      });

      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) importAudioFileToPad(padId, file);
        fileInput.value = '';
      });

      // Drag & Drop Sample Support
      padEl.addEventListener('dragenter', (e) => {
        e.preventDefault();
        padEl.classList.add('is-dragover');
      });
      padEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        padEl.classList.add('is-dragover');
      });
      padEl.addEventListener('dragleave', () => {
        padEl.classList.remove('is-dragover');
      });
      padEl.addEventListener('drop', (e) => {
        e.preventDefault();
        padEl.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) importAudioFileToPad(padId, file);
      });

      // Zero-Latency PointerDown Pad Hit
      padEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        ensureAudioContext();

        // Check Mute/Solo select modes
        if (state.muteSelectMode) {
          togglePadMute(padId);
          return;
        }
        if (state.soloSelectMode) {
          togglePadSolo(padId);
          return;
        }

        // Compute velocity from pointer pressure or vertical strike zone
        const rect = padEl.getBoundingClientRect();
        const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        let vel = Math.round(58 + yRatio * 69);
        if (e.pressure && e.pressure > 0 && e.pressure !== 0.5 && e.pointerType !== 'mouse') {
          vel = Math.round(40 + e.pressure * 87);
        }

        triggerPad(padId, vel);

        if (state.noteRepeatOn) {
          startNoteRepeat(`ptr-${e.pointerId}`, padId, vel);
          const stopPtrRepeat = () => {
            stopNoteRepeat(`ptr-${e.pointerId}`);
            window.removeEventListener('pointerup', stopPtrRepeat);
            window.removeEventListener('pointercancel', stopPtrRepeat);
          };
          window.addEventListener('pointerup', stopPtrRepeat);
          window.addEventListener('pointercancel', stopPtrRepeat);
        }
      });
    });
  }

  /* ========================================================================
     7. NOTE REPEAT ENGINE
     ======================================================================== */
  function startNoteRepeat(token, padId, velocity) {
    stopNoteRepeat(token);
    const intervalMs = ((60 / state.bpm) / state.noteRepeatDiv) * 1000;
    const id = setInterval(() => {
      if (!state.noteRepeatOn) {
        stopNoteRepeat(token);
        return;
      }
      triggerPad(padId, velocity);
    }, Math.max(32, intervalMs));
    state.repeatTimers.set(token, id);
  }

  function stopNoteRepeat(token) {
    if (state.repeatTimers.has(token)) {
      clearInterval(state.repeatTimers.get(token));
      state.repeatTimers.delete(token);
    }
  }

  function stopAllNoteRepeats() {
    state.repeatTimers.forEach((id) => clearInterval(id));
    state.repeatTimers.clear();
  }

  /* ========================================================================
     8. HIGH-PRECISION LOOKAHEAD SEQUENCER, COUNT-IN & CLEAN PCM RECORDER
     ======================================================================== */
  function getTimeSigConfig() {
    const beats = Math.max(1, Math.min(32, state.timeSigNum));
    const den = Math.max(1, Math.min(32, state.timeSigDen));
    const stepsPerBeat = Math.max(1, Math.round(16 / den));
    return {
      beats,
      den,
      stepsPerBeat,
      totalSteps: beats * stepsPerBeat
    };
  }

  function getStepDurationSec() {
    const sig = getTimeSigConfig();
    const quarterSec = 60 / state.bpm;
    return (quarterSec * 4) / (sig.den * sig.stepsPerBeat);
  }

  function getBeatDurationSec() {
    const sig = getTimeSigConfig();
    return getStepDurationSec() * sig.stepsPerBeat;
  }

  function setTimeSignature(num, den, showToastMsg = true) {
    const cleanNum = Math.max(1, Math.min(32, Math.round(Number(num) || 4)));
    const cleanDen = Math.max(1, Math.min(32, Math.round(Number(den) || 4)));
    state.timeSigNum = cleanNum;
    state.timeSigDen = cleanDen;
    state.timeSig = `${cleanNum}/${cleanDen}`;

    dom.tsNumInput.value = cleanNum;
    dom.tsDenInput.value = cleanDen;
    dom.oledTimeSig.textContent = state.timeSig;

    renderBeatLEDs();
    if (showToastMsg) {
      setToast(`Time Signature set to ${state.timeSig}`);
    }
  }

  function renderBeatLEDs() {
    const sig = getTimeSigConfig();
    const ledCount = Math.min(16, sig.beats);
    dom.beatLedsContainer.innerHTML = '';
    for (let i = 0; i < ledCount; i++) {
      const led = document.createElement('span');
      led.className = 'beat-led' + (i === 0 ? ' is-downbeat' : '');
      dom.beatLedsContainer.appendChild(led);
    }
  }

  function pulseBeatLED(beatIndex, barNumber, labelOverride = null) {
    const leds = dom.beatLedsContainer.children;
    const ledIdx = beatIndex % Math.max(1, leds.length);
    for (let i = 0; i < leds.length; i++) {
      const active = i === ledIdx;
      const wasActive = leds[i].classList.contains('is-active');
      leds[i].classList.toggle('is-active', active);
      if (active && !wasActive && typeof gsap !== 'undefined') {
        gsap.fromTo(leds[i], { scale: 1.4 }, { scale: 1.16, duration: 0.14, ease: 'power2.out', overwrite: 'auto' });
      }
    }
    dom.barBeatReadout.textContent = labelOverride || `BAR ${barNumber}.${beatIndex + 1}`;
  }

  let lastRenderedBeatKey = '';

  function startClockVisualLoop() {
    if (state.rafId) return;
    const tick = () => {
      if (!audioCtx || (!state.isPlaying && !state.isCountingIn)) {
        state.rafId = null;
        return;
      }

      const now = audioCtx.currentTime;

      if (state.isCountingIn) {
        const elapsed = now - state.countInStartTime;
        if (elapsed >= 0) {
          const beatIdx = Math.min(
            state.countInBeatsTotal - 1,
            Math.floor(elapsed / state.countInBeatDur)
          );
          const key = `ci-${beatIdx}`;
          if (key !== lastRenderedBeatKey) {
            lastRenderedBeatKey = key;
            pulseBeatLED(beatIdx, 0, `COUNT ${beatIdx + 1}/${state.countInBeatsTotal}`);
            dom.oledModePill.textContent = `COUNT ${beatIdx + 1}/${state.countInBeatsTotal}`;
          }
        }
      } else if (state.isPlaying) {
        const sig = getTimeSigConfig();
        const beatDur = getBeatDurationSec();
        const elapsed = Math.max(0, now - state.transportOriginTime);
        const totalBeats = Math.floor(elapsed / beatDur);
        const barNum = Math.floor(totalBeats / sig.beats) + 1;
        const beatInBar = totalBeats % sig.beats;
        const key = `pl-${barNum}-${beatInBar}`;
        if (key !== lastRenderedBeatKey) {
          lastRenderedBeatKey = key;
          pulseBeatLED(beatInBar, barNum);
        }
      }

      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function scheduleStep(stepIndex, time, barNumber) {
    const sig = getTimeSigConfig();
    const isBeatStart = stepIndex % sig.stepsPerBeat === 0;
    const isDownbeat = stepIndex === 0;

    if (isBeatStart) {
      scheduleMetronomeClick(time, isDownbeat, false);
    }

    const stepEvents = state.pattern.get(stepIndex);
    if (stepEvents) {
      stepEvents.forEach((vel, padId) => {
        // Avoid double-triggering a note that was just played live onto this upcoming step
        if (
          state.lastLiveRecorded &&
          state.lastLiveRecorded.bar === barNumber &&
          state.lastLiveRecorded.step === stepIndex &&
          state.lastLiveRecorded.padId === padId
        ) {
          return;
        }
        triggerPad(padId, vel, time, true);
      });
    }
  }

  function schedulerTick() {
    if (!state.isPlaying || !audioCtx) return;
    const lookaheadSec = 0.09; // 90ms lookahead survives main-thread hiccups without audible stutter
    const sig = getTimeSigConfig();
    const stepDur = getStepDurationSec();

    while (state.nextNoteTime < audioCtx.currentTime + lookaheadSec) {
      scheduleStep(state.currentStep, state.nextNoteTime, state.barCount);

      state.nextNoteTime += stepDur;
      state.currentStep++;
      if (state.currentStep >= sig.totalSteps) {
        state.currentStep = 0;
        if (!state.loopOn) {
          const remainingMs = Math.max(0, (state.nextNoteTime - audioCtx.currentTime) * 1000);
          setTimeout(() => stopTransport(), remainingMs);
          return;
        }
        state.barCount++;
        state.lastLiveRecorded = null;
      }
    }
  }

  function startTransport(originTime = null) {
    ensureAudioContext();
    if (state.isPlaying) return;
    if (state.isCountingIn) {
      // Play pressed during count-in: capture is already running, just go live
      cancelCountIn();
      enterRecordingState();
    }

    const startTime = originTime !== null ? originTime : audioCtx.currentTime + 0.02;
    state.isPlaying = true;
    state.currentStep = 0;
    state.barCount = 1;
    state.transportOriginTime = startTime;
    state.nextNoteTime = startTime;
    state.lastLiveRecorded = null;
    lastRenderedBeatKey = '';

    state.schedulerTimer = setInterval(schedulerTick, 20);
    schedulerTick(); // Schedule beat 1 immediately with zero timer lag
    startClockVisualLoop();

    dom.btnPlay.classList.add('is-active');
    dom.btnPlay.setAttribute('aria-pressed', 'true');
    dom.oledModePill.textContent = state.isRecording ? 'REC LIVE' : 'PLAYING';
  }

  function stopTransport() {
    state.isPlaying = false;
    if (state.schedulerTimer) {
      clearInterval(state.schedulerTimer);
      state.schedulerTimer = null;
    }
    state.currentStep = 0;
    state.barCount = 1;
    state.lastLiveRecorded = null;
    lastRenderedBeatKey = '';

    dom.btnPlay.classList.remove('is-active');
    dom.btnPlay.setAttribute('aria-pressed', 'false');

    if (state.isCountingIn || state.isRecording) {
      stopRecordingEngine();
    } else {
      dom.oledModePill.textContent = 'READY';
    }

    dom.barBeatReadout.textContent = 'BAR 1.1';
    Array.from(dom.beatLedsContainer.children).forEach((l) => l.classList.remove('is-active'));
    chokeAllVoices();
  }

  function recordHitToPattern(padId, velocity, hitTime = null) {
    if (!audioCtx || !state.isPlaying) return;
    const sig = getTimeSigConfig();
    const stepDur = getStepDurationSec();
    const elapsed = Math.max(0, (hitTime !== null ? hitTime : audioCtx.currentTime) - state.transportOriginTime);
    const exactStepFloat = elapsed / stepDur;
    const roundedStep = Math.round(exactStepFloat);
    const targetStep = ((roundedStep % sig.totalSteps) + sig.totalSteps) % sig.totalSteps;
    const targetBar = Math.floor(roundedStep / sig.totalSteps) + 1;

    if (!state.pattern.has(targetStep)) {
      state.pattern.set(targetStep, new Map());
    }
    state.pattern.get(targetStep).set(padId, velocity);
    state.lastLiveRecorded = { bar: targetBar, step: targetStep, padId };

    const totalNotes = Array.from(state.pattern.values()).reduce((sum, m) => sum + m.size, 0);
    setToast(`Rec Pad ${String(padId).padStart(2, '0')} → Step ${targetStep + 1} (${totalNotes} hits)`);
  }

  function cancelCountIn() {
    state.isCountingIn = false;
    if (state.countInTimer) {
      clearTimeout(state.countInTimer);
      state.countInTimer = null;
    }
    state.countInOscs.forEach((osc) => {
      try {
        osc.stop();
      } catch (_) {}
    });
    state.countInOscs = [];
    dom.btnRec.classList.remove('is-counting');
    if (!state.isPlaying) {
      Array.from(dom.beatLedsContainer.children).forEach((l) => l.classList.remove('is-active'));
      dom.barBeatReadout.textContent = 'BAR 1.1';
    }
  }

  // UI/state flip from "counting in" to "recording". Audio capture is already running.
  function enterRecordingState() {
    state.isRecording = true;
    dom.btnRec.classList.remove('is-counting');
    dom.btnRec.classList.add('is-active');
    dom.btnRec.setAttribute('aria-pressed', 'true');
    dom.oledModePill.textContent = 'REC LIVE';
    setToast(
      state.isPlaying
        ? 'Clean PCM + loop recording active (click bypassed)'
        : 'Clean PCM recording active (click bypassed) · Hit pads, click Rec to finish'
    );
  }

  function startRecordingEngine() {
    ensureAudioContext();
    if (state.isRecording || state.isCountingIn) return;

    // Recorder node loads asynchronously on first use; never record into the void
    if (!pcmPort) {
      setToast('Preparing recorder…');
      (pcmInitPromise || Promise.resolve()).then(() => {
        if (pcmPort) startRecordingEngine();
        else setToast('Recording unavailable in this browser');
      });
      return;
    }

    // Stop any playing take preview so it never interferes
    if (state.takePreviewSource) {
      try {
        state.takePreviewSource.stop();
      } catch (_) {}
      state.takePreviewSource = null;
      dom.btnPlayTake.textContent = 'Play Take';
    }

    const useCountIn = state.countInEnabled && !state.isPlaying;
    const sig = getTimeSigConfig();
    const beatDur = getBeatDurationSec();
    const startTime = audioCtx.currentTime + 0.025; // take t=0 (count-in downbeat if counting in)

    // Arm capture NOW, anchored to the audio clock. The take includes the count-in span
    // (click-free) and is aligned to startTime by frame, not by a timer.
    const cap = {
      id: ++pcmCaptureSeq,
      L: [],
      R: [],
      firstFrame: null,
      startFrame: Math.round(startTime * audioCtx.sampleRate),
      trimLead: !useCountIn && !state.isPlaying,
      withCountIn: useCountIn
    };
    pcmCaptures.set(cap.id, cap);
    activeCapture = cap;
    state.isCapturingPcm = true;
    pcmPort.arm(cap.id);

    if (useCountIn) {
      const totalCountSec = sig.beats * beatDur;

      state.isCountingIn = true;
      state.countInStartTime = startTime;
      state.countInBeatDur = beatDur;
      state.countInBeatsTotal = sig.beats;
      state.countInOscs = [];
      lastRenderedBeatKey = '';

      dom.btnRec.classList.add('is-counting');
      dom.btnRec.setAttribute('aria-pressed', 'true');
      setToast(`Count-in (${sig.beats} beats at ${state.bpm} BPM) · recording…`);

      // Clicks go to clickGain only (monitor bus) — never into the capture
      for (let i = 0; i < sig.beats; i++) {
        scheduleMetronomeClick(startTime + i * beatDur, i === 0, true);
      }
      startClockVisualLoop();

      state.countInTimer = setTimeout(() => {
        state.countInTimer = null;
        if (!state.isCountingIn) return;
        state.isCountingIn = false;
        state.countInOscs = [];
        Array.from(dom.beatLedsContainer.children).forEach((l) => l.classList.remove('is-active'));
        dom.barBeatReadout.textContent = 'BAR 1.1';
        enterRecordingState();
      }, Math.max(0, (startTime + totalCountSec - audioCtx.currentTime) * 1000 - 4));
    } else {
      enterRecordingState();
    }
  }

  /**
   * Assemble the finished capture into a stereo AudioBuffer.
   * - Aligned to cap.startFrame (zero-padded / cropped by frame, so count-in length is exact)
   * - Optional leading-silence trim when there was no count-in
   * - Trailing silence trimmed (150ms tail kept), 2ms edge fades
   */
  function buildCleanTakeBuffer(cap) {
    if (!audioCtx || cap.L.length === 0) return null;
    const sr = audioCtx.sampleRate;

    let totalLen = 0;
    for (let i = 0; i < cap.L.length; i++) totalLen += cap.L[i].length;
    if (totalLen === 0) return null;

    const fullL = new Float32Array(totalLen);
    const fullR = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < cap.L.length; i++) {
      fullL.set(cap.L[i], offset);
      fullR.set(cap.R[i], offset);
      offset += cap.L[i].length;
    }

    // Frame alignment to the intended take start
    const align = cap.firstFrame == null ? 0 : cap.startFrame - cap.firstFrame;
    let startIdx = align > 0 ? Math.min(totalLen, align) : 0;
    let leadPad = align < 0 ? -align : 0;

    const threshold = 0.0006;
    let lastSound = totalLen - 1;
    while (lastSound > startIdx && Math.abs(fullL[lastSound]) < threshold && Math.abs(fullR[lastSound]) < threshold) {
      lastSound--;
    }
    if (lastSound <= startIdx) return null; // Nothing audible recorded
    const endIdx = Math.min(totalLen, lastSound + Math.floor(sr * 0.15));

    if (cap.trimLead) {
      let firstSound = startIdx;
      while (firstSound < endIdx && Math.abs(fullL[firstSound]) < threshold && Math.abs(fullR[firstSound]) < threshold) {
        firstSound++;
      }
      startIdx = Math.max(startIdx, firstSound - Math.floor(sr * 0.002));
      leadPad = 0;
    }

    const bodyLen = Math.max(1, endIdx - startIdx);
    const outLen = leadPad + bodyLen;
    const buf = audioCtx.createBuffer(2, outLen, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);
    outL.set(fullL.subarray(startIdx, endIdx), leadPad);
    outR.set(fullR.subarray(startIdx, endIdx), leadPad);

    // Smooth 2ms edge micro-fade to eliminate any start/stop click
    const fadeSamples = Math.min(Math.floor(sr * 0.002), Math.floor(outLen / 4));
    for (let i = 0; i < fadeSamples; i++) {
      const gain = i / fadeSamples;
      outL[i] *= gain;
      outR[i] *= gain;
      outL[outLen - 1 - i] *= gain;
      outR[outLen - 1 - i] *= gain;
    }

    return buf;
  }

  function finalizeTake(cap) {
    const audioBuffer = buildCleanTakeBuffer(cap);
    cap.L = [];
    cap.R = [];

    if (audioBuffer) {
      state.recordedTake = { audioBuffer, durationSec: audioBuffer.duration };
      dom.takeInfo.textContent = `Clean Take: ${audioBuffer.duration.toFixed(2)}s` + (cap.withCountIn ? ' (incl. count-in)' : '');
      dom.takeBar.hidden = false;
      setToast(`Clean take captured (${audioBuffer.duration.toFixed(2)}s, click-free)`);
    } else {
      setToast('Recording stopped (no audio signal captured)');
    }

    // Play Take was pressed while the tail was still being finalised — play it now
    if (state.playTakeWhenReady) {
      state.playTakeWhenReady = false;
      if (audioBuffer) playRecordedTake();
    }
  }

  function stopRecordingEngine() {
    if (state.isCountingIn) {
      cancelCountIn();
    }

    state.isCapturingPcm = false;
    state.isRecording = false;
    dom.btnRec.classList.remove('is-active', 'is-counting');
    dom.btnRec.setAttribute('aria-pressed', 'false');
    dom.oledModePill.textContent = state.isPlaying ? 'PLAYING' : 'READY';

    const cap = activeCapture;
    activeCapture = null;
    if (!cap || !pcmPort || !audioCtx) return;

    // Keep capturing a short, exact tail so the last hit rings out instead of being chopped
    const TAIL_SEC = 0.3;
    const stopFrame = Math.round((audioCtx.currentTime + TAIL_SEC) * audioCtx.sampleRate);
    pcmPort.stop(cap.id, stopFrame);
    setToast('Finishing take…');
  }

  function playRecordedTake() {
    ensureAudioContext();

    // Take is still being finalised (tail capture) — queue playback instead of playing a stale take
    if (activeCapture === null && pcmCaptures.size > 0 && !state.takePreviewSource) {
      state.playTakeWhenReady = true;
      return;
    }
    if (!state.recordedTake?.audioBuffer) return;

    if (state.takePreviewSource) {
      try {
        state.takePreviewSource.stop();
      } catch (_) {}
      state.takePreviewSource = null;
      dom.btnPlayTake.textContent = 'Play Take';
      return;
    }

    const src = audioCtx.createBufferSource();
    src.buffer = state.recordedTake.audioBuffer;
    // Route directly to destination so Play Take never re-triggers or feeds into PCM capture
    src.connect(audioCtx.destination);
    src.onended = () => {
      state.takePreviewSource = null;
      dom.btnPlayTake.textContent = 'Play Take';
    };
    state.takePreviewSource = src;
    dom.btnPlayTake.textContent = 'Stop Take';
    src.start(audioCtx.currentTime);
  }

  function downloadRecordedTake() {
    if (!state.recordedTake?.audioBuffer) return;
    const wavArr = audioBufferToWavArrayBuffer(state.recordedTake.audioBuffer);
    const blob = new Blob([wavArr], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bhar-mpc-clean-take-${Date.now()}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setToast('Saved clean take as WAV (no click)');
  }

  function loadStarterGroove() {
    state.pattern.clear();
    const sig = getTimeSigConfig();
    const addStep = (step, pad, vel) => {
      if (step >= sig.totalSteps) return;
      if (!state.pattern.has(step)) state.pattern.set(step, new Map());
      state.pattern.get(step).set(pad, vel);
    };

    if (state.currentKitId === 'electronic-club') {
      [0, 3, 6, 10, 12].forEach((s) => addStep(s, 1, 122));
      [4, 12].forEach((s) => addStep(s, 3, 114));
      [4, 12].forEach((s) => addStep(s, 4, 92));
      for (let s = 0; s < sig.totalSteps; s += 2) addStep(s, 5, s % 4 === 0 ? 105 : 78);
      addStep(14, 7, 96);
      addStep(0, 13, 96);
      addStep(8, 14, 94);
    } else {
      [0, 6, 8, 10].forEach((s) => addStep(s, 1, 120));
      [4, 12].forEach((s) => addStep(s, 2, 116));
      addStep(7, 3, 72);
      addStep(15, 2, 62);
      for (let s = 0; s < sig.totalSteps; s += 2) addStep(s, 5, s % 4 === 0 ? 102 : 76);
      addStep(14, 7, 94);
      addStep(12, 8, 86);
    }

    setToast(`Loaded starter groove for ${state.currentKit?.name || 'kit'} (${state.timeSig})`);
    if (!state.isPlaying) {
      startTransport();
    }
  }

  /* ========================================================================
     9. TOUCH SMART STRIP (Pitch, Mod, Perform FX, Notes)
     ======================================================================== */
  function buildSmartStripLEDs() {
    dom.stripLedArray.innerHTML = '';
    for (let i = 0; i < 21; i++) {
      const seg = document.createElement('div');
      seg.className = 'strip-led-seg' + (i === 10 ? ' is-center' : '');
      dom.stripLedArray.appendChild(seg);
    }
    updateSmartStripVisuals(0.5);
  }

  function updateSmartStripVisuals(norm) {
    const clamped = Math.max(0, Math.min(1, norm));
    dom.stripCursor.style.left = `${clamped * 100}%`;
    dom.smartStrip.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));

    const segs = dom.stripLedArray.children;
    const activeIdx = Math.round(clamped * (segs.length - 1));
    const centerIdx = 10;

    for (let i = 0; i < segs.length; i++) {
      segs[i].classList.remove('is-lit', 'is-lit-violet', 'is-lit-amber');
      const isBetweenCenter =
        state.stripMode === 'pitch' || state.stripMode === 'perform'
          ? (i >= Math.min(centerIdx, activeIdx) && i <= Math.max(centerIdx, activeIdx))
          : i <= activeIdx;

      if (isBetweenCenter) {
        if (state.stripMode === 'perform') segs[i].classList.add('is-lit-violet');
        else if (state.stripMode === 'notes') segs[i].classList.add('is-lit-amber');
        else segs[i].classList.add('is-lit');
      }
    }
  }

  function applySmartStripDSP(norm, isRelease = false) {
    state.stripValue = Math.max(0, Math.min(1, norm));
    updateSmartStripVisuals(state.stripValue);

    const ctx = audioCtx;
    const now = ctx ? ctx.currentTime : 0;

    switch (state.stripMode) {
      case 'pitch': {
        const semis = isRelease ? 0 : (state.stripValue - 0.5) * 24; // -12..+12 st
        state.pitchBendSemis = semis;
        dom.stripValueBadge.textContent = `${semis >= 0 ? '+' : ''}${semis.toFixed(1)} st`;
        if (ctx) {
          const rate = Math.pow(2, semis / 12);
          state.activeVoices.forEach((v) => {
            try {
              v.source.playbackRate.setTargetAtTime(rate, now, 0.015);
            } catch (_) {}
          });
        }
        break;
      }

      case 'mod': {
        const amt = state.stripValue;
        state.modAmount = amt;
        dom.stripValueBadge.textContent = `${Math.round(amt * 100)}%`;
        if (ctx && masterModFilter) {
          masterModFilter.frequency.setTargetAtTime(600 + amt * 4800, now, 0.02);
          masterModFilter.gain.setTargetAtTime(amt * 11, now, 0.02);
        }
        break;
      }

      case 'perform': {
        const offset = isRelease ? 0 : (state.stripValue - 0.5) * 2; // -1..+1
        if (Math.abs(offset) < 0.08 || isRelease) {
          dom.stripValueBadge.textContent = 'BYPASS';
          if (ctx && masterFilter) {
            masterFilter.type = 'allpass';
            masterFilter.Q.setTargetAtTime(0.7, now, 0.02);
          }
        } else if (offset < 0) {
          // Low-Pass Sweep
          const pct = Math.abs(offset);
          const freq = Math.round(18000 * Math.pow(130 / 18000, pct));
          dom.stripValueBadge.textContent = `LPF ${freq}Hz`;
          if (ctx && masterFilter) {
            masterFilter.type = 'lowpass';
            masterFilter.frequency.setTargetAtTime(freq, now, 0.015);
            masterFilter.Q.setTargetAtTime(2.5 + pct * 6.5, now, 0.02);
          }
        } else {
          // High-Pass Sweep
          const pct = offset;
          const freq = Math.round(35 * Math.pow(4200 / 35, pct));
          dom.stripValueBadge.textContent = `HPF ${freq}Hz`;
          if (ctx && masterFilter) {
            masterFilter.type = 'highpass';
            masterFilter.frequency.setTargetAtTime(freq, now, 0.015);
            masterFilter.Q.setTargetAtTime(2.2 + pct * 5.5, now, 0.02);
          }
        }
        break;
      }

      case 'notes': {
        const zone = Math.min(7, Math.floor(state.stripValue * 8));
        dom.stripValueBadge.textContent = isRelease ? 'STRUM' : `FRET ${zone + 1}`;
        if (!isRelease && zone !== state.lastStrumZone) {
          state.lastStrumZone = zone;
          const vel = Math.round(78 + (zone / 7) * 46);
          triggerPad(state.selectedPad, vel);
        }
        if (isRelease) state.lastStrumZone = -1;
        break;
      }
    }
  }

  function setupSmartStrip() {
    buildSmartStripLEDs();

    dom.stripModeTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.strip-mode-btn');
      if (!btn) return;
      state.stripMode = btn.dataset.mode;
      dom.stripModeTabs.querySelectorAll('.strip-mode-btn').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      dom.oledStripMode.textContent = btn.textContent.toUpperCase();
      applySmartStripDSP(state.stripMode === 'mod' ? state.modAmount : 0.5, state.stripMode !== 'mod');
    });

    const handlePointer = (e) => {
      const rect = dom.smartStrip.getBoundingClientRect();
      const norm = (e.clientX - rect.left) / rect.width;
      applySmartStripDSP(norm, false);
    };

    dom.smartStrip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ensureAudioContext();
      dom.smartStrip.setPointerCapture(e.pointerId);
      handlePointer(e);
    });

    dom.smartStrip.addEventListener('pointermove', (e) => {
      if (e.buttons === 0 && !dom.smartStrip.hasPointerCapture(e.pointerId)) return;
      handlePointer(e);
    });

    const releaseStrip = (e) => {
      if (dom.smartStrip.hasPointerCapture(e.pointerId)) {
        dom.smartStrip.releasePointerCapture(e.pointerId);
      }
      if (state.stripMode === 'pitch' || state.stripMode === 'perform') {
        applySmartStripDSP(0.5, true);
      } else if (state.stripMode === 'notes') {
        applySmartStripDSP(state.stripValue, true);
      }
    };

    dom.smartStrip.addEventListener('pointerup', releaseStrip);
    dom.smartStrip.addEventListener('pointercancel', releaseStrip);
  }

  /* ========================================================================
     10. TEMPO, TAP TEMPO, TIME SIGNATURE & UTILITY CONTROLS
     ======================================================================== */
  function setBPM(newBpm) {
    const clamped = Math.max(40, Math.min(240, Math.round(newBpm)));
    state.bpm = clamped;
    dom.bpmInput.value = clamped;
    dom.oledBpm.textContent = `${clamped} BPM`;
  }

  function setupTempoAndUtilities() {
    dom.bpmDec.addEventListener('click', () => setBPM(state.bpm - 1));
    dom.bpmInc.addEventListener('click', () => setBPM(state.bpm + 1));
    dom.bpmInput.addEventListener('change', () => setBPM(Number(dom.bpmInput.value) || 120));

    // Drag-to-adjust BPM
    let dragStartY = 0;
    let dragStartBpm = state.bpm;
    dom.bpmDragZone.addEventListener('pointerdown', (e) => {
      if (document.activeElement === dom.bpmInput) return;
      dragStartY = e.clientY;
      dragStartBpm = state.bpm;
      dom.bpmDragZone.setPointerCapture(e.pointerId);
    });
    dom.bpmDragZone.addEventListener('pointermove', (e) => {
      if (!dom.bpmDragZone.hasPointerCapture(e.pointerId)) return;
      const deltaY = dragStartY - e.clientY;
      setBPM(dragStartBpm + Math.round(deltaY / 3));
    });

    // Tap Tempo
    const tapTimes = [];
    dom.tapTempoBtn.addEventListener('click', () => {
      ensureAudioContext();
      const now = performance.now();
      if (tapTimes.length > 0 && now - tapTimes[tapTimes.length - 1] > 2000) {
        tapTimes.length = 0;
      }
      tapTimes.push(now);
      if (tapTimes.length > 5) tapTimes.shift();

      if (tapTimes.length >= 2) {
        let sum = 0;
        for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
        const avgMs = sum / (tapTimes.length - 1);
        setBPM(60000 / avgMs);
      }
    });

    // Metronome toggle
    dom.metronomeBtn.addEventListener('click', () => {
      ensureAudioContext();
      state.metronomeOn = !state.metronomeOn;
      dom.metronomeBtn.classList.toggle('is-active', state.metronomeOn);
      dom.metronomeBtn.setAttribute('aria-pressed', String(state.metronomeOn));
      setToast(`Metronome ${state.metronomeOn ? 'ON' : 'OFF'}`);
    });

    // Editable Time Signature
    dom.tsNumDec.addEventListener('click', () => setTimeSignature(state.timeSigNum - 1, state.timeSigDen));
    dom.tsNumInc.addEventListener('click', () => setTimeSignature(state.timeSigNum + 1, state.timeSigDen));
    dom.tsNumInput.addEventListener('change', () => setTimeSignature(dom.tsNumInput.value, dom.tsDenInput.value));
    dom.tsDenInput.addEventListener('change', () => setTimeSignature(dom.tsNumInput.value, dom.tsDenInput.value));
    dom.tsNumInput.addEventListener('keydown', (e) => {
      if (e.key === '/') {
        e.preventDefault();
        dom.tsDenInput.focus();
        dom.tsDenInput.select();
      }
    });

    // Instant-trigger helper (pointerdown for 0ms latency + keyboard Enter support)
    const onInstantAction = (el, handler) => {
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        handler();
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handler();
        }
      });
    };

    // Transport buttons
    onInstantAction(dom.btnPlay, () => {
      if (state.isPlaying) {
        stopTransport();
      } else {
        startTransport();
      }
    });

    onInstantAction(dom.btnRec, () => {
      if (state.isRecording || state.isCountingIn) {
        stopRecordingEngine();
      } else {
        startRecordingEngine();
      }
    });

    onInstantAction(dom.btnCountIn, () => {
      state.countInEnabled = !state.countInEnabled;
      dom.btnCountIn.classList.toggle('is-active', state.countInEnabled);
      dom.btnCountIn.setAttribute('aria-pressed', String(state.countInEnabled));
      setToast(`Count-In (${state.timeSigNum} beats): ${state.countInEnabled ? 'ON' : 'OFF'}`);
    });

    onInstantAction(dom.btnPlayTake, playRecordedTake);
    dom.btnDownloadTake.addEventListener('click', downloadRecordedTake);

    // User Kit Save / Delete / Export
    const closeSaveModal = () => {
      dom.saveKitModal.hidden = true;
    };

    dom.btnSaveKit.addEventListener('click', () => {
      const nextIdx = state.userKits.length + 1;
      dom.userKitNameInput.value = state.currentKit?.isUserKit
        ? state.currentKit.name
        : `User Kit ${nextIdx}`;
      dom.saveKitModal.hidden = false;
      setTimeout(() => {
        dom.userKitNameInput.focus();
        dom.userKitNameInput.select();
      }, 20);
    });

    dom.btnCloseSaveModal.addEventListener('click', closeSaveModal);
    dom.saveKitModal.addEventListener('click', (e) => {
      if (e.target === dom.saveKitModal) closeSaveModal();
    });

    dom.userKitNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        dom.btnConfirmSaveKit.click();
      } else if (e.key === 'Escape') {
        closeSaveModal();
      }
    });

    dom.btnConfirmSaveKit.addEventListener('click', async () => {
      const kitName = dom.userKitNameInput.value.trim();
      if (!kitName) {
        dom.userKitNameInput.focus();
        return;
      }
      const userKit = buildCurrentUserKitPayload(kitName, false);
      await saveUserKitToDB(userKit);
      state.userKits = await loadUserKitsFromDB();
      populateKitDropdown();
      await switchKit(userKit.id, false);
      closeSaveModal();
      setToast(`Saved User Kit "${kitName}"`);
    });

    dom.btnExportKitJson.addEventListener('click', () => {
      const kitName = dom.userKitNameInput.value.trim() || `${state.currentKit?.name || 'BHAR'} User Kit`;
      const exportPayload = buildCurrentUserKitPayload(kitName, true);
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${kitName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setToast(`Exported "${kitName}" as JSON`);
    });

    dom.btnDeleteKit.addEventListener('click', async () => {
      if (!state.currentKit?.isUserKit) return;
      const deletedName = state.currentKit.name;
      await deleteUserKitFromDB(state.currentKit.id);
      state.userKits = await loadUserKitsFromDB();
      populateKitDropdown();
      await switchKit(state.config.defaultKit || state.config.kits[0].id, true);
      setToast(`Deleted User Kit "${deletedName}"`);
    });

    onInstantAction(dom.btnStop, stopTransport);

    dom.btnLoop.addEventListener('click', () => {
      state.loopOn = !state.loopOn;
      dom.btnLoop.classList.toggle('is-active', state.loopOn);
      dom.btnLoop.setAttribute('aria-pressed', String(state.loopOn));
    });

    dom.btnFixedVel.addEventListener('click', () => {
      state.fixedVelocity = !state.fixedVelocity;
      dom.btnFixedVel.classList.toggle('is-active', state.fixedVelocity);
      dom.btnFixedVel.setAttribute('aria-pressed', String(state.fixedVelocity));
      setToast(`Fixed Velocity (127): ${state.fixedVelocity ? 'ON' : 'OFF'}`);
    });

    dom.btnNoteRepeat.addEventListener('click', () => {
      state.noteRepeatOn = !state.noteRepeatOn;
      dom.btnNoteRepeat.classList.toggle('is-active', state.noteRepeatOn);
      dom.btnNoteRepeat.setAttribute('aria-pressed', String(state.noteRepeatOn));
      if (!state.noteRepeatOn) stopAllNoteRepeats();
      setToast(`Note Repeat (1/${state.noteRepeatDiv * 4}): ${state.noteRepeatOn ? 'ON' : 'OFF'}`);
    });

    dom.repeatRates.addEventListener('click', (e) => {
      const pill = e.target.closest('.rate-pill');
      if (!pill) return;
      state.noteRepeatDiv = Number(pill.dataset.div);
      dom.repeatRates.querySelectorAll('.rate-pill').forEach((p) => {
        p.classList.toggle('is-active', p === pill);
      });
    });

    dom.btnMute.addEventListener('click', () => {
      state.muteSelectMode = !state.muteSelectMode;
      if (state.muteSelectMode) state.soloSelectMode = false;
      dom.btnMute.classList.toggle('is-active', state.muteSelectMode);
      dom.btnSolo.classList.remove('is-active');
      chokeAllVoices();
      setToast(state.muteSelectMode ? 'MUTE MODE: Tap pads to mute/unmute (voices choked)' : 'Mute mode exited');
    });

    dom.btnSolo.addEventListener('click', () => {
      state.soloSelectMode = !state.soloSelectMode;
      if (state.soloSelectMode) state.muteSelectMode = false;
      dom.btnSolo.classList.toggle('is-active', state.soloSelectMode);
      dom.btnMute.classList.remove('is-active');
      setToast(state.soloSelectMode ? 'SOLO MODE: Tap pads to solo/unsolo' : 'Solo mode exited');
    });

    dom.btnClearPad.addEventListener('click', async () => {
      const padId = state.selectedPad;
      let removedSeq = false;
      state.pattern.forEach((stepMap) => {
        if (stepMap.delete(padId)) removedSeq = true;
      });

      if (!removedSeq && state.customSamples.has(padId)) {
        const cfg = state.padsConfig.get(padId);
        if (cfg) {
          delete cfg.customName;
          await loadPadBuffer(cfg);
          state.customSamples.delete(padId);
          const padEl = dom.padElements.get(padId);
          if (padEl) {
            padEl.classList.remove('has-custom-sample');
            padEl.querySelector('.pad-sample-label').textContent = cfg.name;
          }
          selectPad(padId, state.lastVelocity);
          setToast(`Restored factory preset on Pad ${padId}`);
          return;
        }
      }
      setToast(removedSeq ? `Cleared sequence notes for Pad ${padId}` : `Pad ${padId} sequence already empty`);
    });

    dom.btnDemoBeat.addEventListener('click', loadStarterGroove);

    dom.kitSelect.addEventListener('change', (e) => {
      switchKit(e.target.value, true);
    });
  }

  function togglePadMute(padId) {
    if (state.mutedPads.has(padId)) {
      state.mutedPads.delete(padId);
    } else {
      state.mutedPads.add(padId);
    }
    dom.padElements.get(padId)?.classList.toggle('is-muted', state.mutedPads.has(padId));
  }

  function togglePadSolo(padId) {
    if (state.soloedPads.has(padId)) {
      state.soloedPads.delete(padId);
    } else {
      state.soloedPads.add(padId);
    }
    dom.padElements.get(padId)?.classList.toggle('is-soloed', state.soloedPads.has(padId));
  }

  /* ========================================================================
     11. WEB MIDI API (USB MIDI CLASS COMPLIANT)
     ======================================================================== */
  function bindMidiInputs(midiAccess) {
    let connectedDevice = null;
    for (const input of midiAccess.inputs.values()) {
      input.onmidimessage = handleMidiMessage;
      if (input.state === 'connected' && !connectedDevice) {
        connectedDevice = input.name || 'USB MIDI Controller';
      }
    }

    if (connectedDevice) {
      state.midiConnectedName = connectedDevice;
      dom.midiBtn.classList.add('is-connected');
      dom.midiBtn.classList.remove('is-error');
      dom.midiLabel.textContent = `Connected: ${connectedDevice}`;
      setToast(`USB MIDI Ready: ${connectedDevice} (Notes 36–51 mapped)`);
    } else {
      state.midiConnectedName = null;
      dom.midiBtn.classList.remove('is-connected');
      dom.midiLabel.textContent = 'USB MIDI: No Device';
    }
  }

  function handleMidiMessage(event) {
    const [status, note, velocity] = event.data;
    const command = status & 0xf0;
    // Note On with velocity > 0
    if (command === 0x90 && velocity > 0) {
      if (note >= 36 && note <= 51) {
        const padId = note - 36 + 1;
        triggerPad(padId, velocity);
      }
    }
  }

  async function initWebMIDI() {
    if (!navigator.requestMIDIAccess) {
      dom.midiBtn.classList.add('is-error');
      dom.midiLabel.textContent = 'USB MIDI: Unsupported';
      setToast('Web MIDI API is not supported in this browser (try Chrome/Edge)');
      return;
    }

    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      state.midiAccess = access;
      bindMidiInputs(access);
      access.onstatechange = () => bindMidiInputs(access);
    } catch (err) {
      dom.midiBtn.classList.add('is-error');
      dom.midiLabel.textContent = 'USB MIDI: Denied';
      setToast(`MIDI access denied: ${err.message}`);
    }
  }

  /* ========================================================================
     12. LOW-LATENCY QWERTY KEYBOARD MAPPING
     ======================================================================== */
  function setupKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (!dom.saveKitModal.hidden) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;

      // Spacebar transport shortcut
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.isPlaying) stopTransport();
        else startTransport();
        return;
      }

      const padId = KEY_CODE_TO_PAD[e.code];
      if (!padId) return;

      e.preventDefault();
      if (e.repeat) return; // Prevent machine-gun key repeat

      ensureAudioContext();
      state.heldKeys.add(e.code);

      const vel = state.fixedVelocity ? 127 : 114;
      triggerPad(padId, vel);

      if (state.noteRepeatOn) {
        startNoteRepeat(`key-${e.code}`, padId, vel);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (state.heldKeys.has(e.code)) {
        state.heldKeys.delete(e.code);
        stopNoteRepeat(`key-${e.code}`);
      }
    });
  }

  /* ========================================================================
     13. OLED READOUT & GSAP 3 ANIMATION CHOREOGRAPHY
     ======================================================================== */
  function selectPad(padId, velocity = state.lastVelocity) {
    state.selectedPad = padId;
    state.lastVelocity = velocity;

    dom.padElements.forEach((el, id) => {
      el.classList.toggle('is-selected', id === padId);
    });

    const cfg = state.padsConfig.get(padId);
    const sampleName = cfg ? cfg.customName || cfg.name : `Pad ${padId}`;
    dom.oledPad.textContent = `PAD ${String(padId).padStart(2, '0')}`;
    dom.oledSample.textContent = sampleName;
    dom.oledVel.textContent = `VEL ${String(velocity).padStart(3, '0')}`;
    dom.oledVelBar.style.width = `${Math.round((velocity / 127) * 100)}%`;
  }

  function animatePadHit(padId, velocity) {
    const padEl = dom.padElements.get(padId);
    if (!padEl) return;

    const intensity = Math.max(0.32, Math.min(1, velocity / 127));
    padEl.style.setProperty('--hit-intensity', intensity.toFixed(2));
    padEl.classList.add('is-hit');

    if (padEl._hitTimeout) clearTimeout(padEl._hitTimeout);
    padEl._hitTimeout = setTimeout(() => {
      padEl.classList.remove('is-hit');
    }, 115);

    if (typeof gsap !== 'undefined') {
      gsap.fromTo(
        padEl,
        { scale: 0.965 },
        { scale: 1, duration: 0.14, ease: 'power2.out', overwrite: 'auto' }
      );
    }
  }

  function animateKitSwitchRipple() {
    if (typeof gsap === 'undefined') return;
    const pads = Array.from(dom.padMatrix.querySelectorAll('.mpc-pad'));
    gsap.fromTo(
      pads,
      { scale: 0.94, opacity: 0.68 },
      {
        scale: 1,
        opacity: 1,
        duration: 0.34,
        ease: 'power3.out',
        stagger: { amount: 0.2, from: 'center', grid: [4, 4] }
      }
    );
  }

  function animateSampleDrop(padEl) {
    if (typeof gsap === 'undefined') return;
    gsap.fromTo(
      padEl,
      { scale: 0.9, boxShadow: '0 0 42px rgba(0, 229, 255, 0.85)' },
      { scale: 1, clearProps: 'boxShadow', duration: 0.42, ease: 'elastic.out(1, 0.55)' }
    );
  }

  function runEntranceChoreography() {
    if (typeof gsap === 'undefined') return;
    const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });

    tl.from(dom.chassis, {
      opacity: 0,
      scale: 0.975,
      y: 16,
      duration: 0.65
    })
      .from(
        '.gsap-deck-item',
        {
          opacity: 0,
          x: -18,
          duration: 0.48,
          stagger: 0.06
        },
        '-=0.4'
      )
      .from(
        '.mpc-pad',
        {
          opacity: 0,
          scale: 0.88,
          y: 14,
          duration: 0.48,
          ease: 'back.out(1.4)',
          stagger: { amount: 0.28, from: 'end', grid: [4, 4] }
        },
        '-=0.38'
      );
  }

  function setToast(message) {
    dom.statusToast.textContent = message;
  }

  /* ========================================================================
     14. BOOTSTRAP WORKSTATION
     ======================================================================== */
  async function init() {
    renderBeatLEDs();
    setupPadInteractions();
    setupSmartStrip();
    setupTempoAndUtilities();
    setupKeyboard();

    dom.midiBtn.addEventListener('click', initWebMIDI);

    // Unlock Web Audio Context automatically on first user gesture
    const unlockOnce = () => {
      ensureAudioContext();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    await loadConfig();
    runEntranceChoreography();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
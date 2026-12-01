(() => {
  "use strict";
  // The instrument renders with the flat, performance-first 2D stage on every
  // device — no 3D perspective, no glow compositing. Polyphony still scales
  // down on Android / coarse-pointer hardware.
  const scriptSrc = document.currentScript ? document.currentScript.src : "";
  const PRESETS_URL = scriptSrc ? new URL("../json/bhar-keys.json", scriptSrc).href : "../json/bhar-keys.json";

  /* =========================================================
     1. BUILD THE KEYBOARD  (midi 48 → 84 = 37 keys, C3 → C6)
     ========================================================= */
  const START_MIDI = 48;      // C3
  const KEY_COUNT  = 37;      // C3 through the added high C6
  const NAMES = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
  const BLACK_PC = new Set([1, 3, 6, 8, 10]);

  // computer-keyboard mapping for each midi note
  const SHORTCUTS = {
    60:"z", 61:"s", 62:"x", 63:"d", 64:"c", 65:"v", 66:"g", 67:"b",
    68:"h", 69:"n", 70:"j", 71:"m",
    72:"q", 73:"2", 74:"w", 75:"3", 76:"e", 77:"r", 78:"5", 79:"t",
    80:"6", 81:"y", 82:"7", 83:"u", 84:"i"
  };
  // extra bindings: "," plays the upper C as well as Q
  const ALIASES = { ",": 72 };
  // what the key badge shows when it differs from SHORTCUTS
  const HINT_OVERRIDE = { 72: "," };

  const byChar = new Map();   // "z" -> midi
  const byMidi = new Map();   // midi -> element

  const keysEl = document.getElementById("keys");
  const noteNameEl = document.getElementById("noteName");
  const noteFreqEl = document.getElementById("noteFreq");

  const noteName = (midi) => NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
  const freqOf   = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

  let whiteCount = 0;
  for (let i = 0; i < KEY_COUNT; i++) {
    const midi = START_MIDI + i;
    const isBlack = BLACK_PC.has(midi % 12);

    const el = document.createElement("div");
    el.className = "key " + (isBlack ? "b" : "w");
    el.dataset.midi = midi;
    el.setAttribute("role", "button"); el.tabIndex=midi===60?0:-1; el.setAttribute('aria-pressed','false');
    el.setAttribute("aria-label", noteName(midi));

    const pc = NAMES[midi % 12];
    const oct = Math.floor(midi / 12) - 1;
    const label = isBlack
      ? pc.replace("#", "♯")
      : (pc === "C" ? `C<sub>${oct}</sub>` : pc);   // octave marker on every C
    const sc = HINT_OVERRIDE[midi] || (SHORTCUTS[midi] ? SHORTCUTS[midi].toUpperCase() : "");
    const hint = !sc ? "" : (isBlack ? sc : `<i>${sc}</i>`);
    el.innerHTML =
      '<div class="face top">' +
        `<span class="hint">${hint}</span>` +
        `<span class="nn">${label}</span>` +
      '</div><div class="face front"></div>';

    if (isBlack) {
      el.style.left = `calc(var(--kw) * ${whiteCount} - var(--bw) / 2)`;
    } else {
      el.style.left = `calc(var(--kw) * ${whiteCount})`;
      whiteCount++;
    }

    keysEl.appendChild(el);
    byMidi.set(midi, el);
    if (SHORTCUTS[midi]) byChar.set(SHORTCUTS[midi], midi);
  }
  for (const ch in ALIASES) byChar.set(ch, ALIASES[ch]);

  /* =========================================================
     2. AUDIO ENGINE  (additive synth + convolution reverb)
     ========================================================= */
  /* Factory bank. Each layer is [wave, semitones, cents, level, pan].
     VCA: attack/decay/sustain/release. VCF: base Hz at C4, peak and held
     ratios, attack, decay, resonance (dB). Effects are sends, not samples. */
  let groups = {};
  let BANK = [];
  let demos = {};
  let presetsReady = false;
  let patchIndex = 0;

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx = null, master, dry, wet, verb, meterTap, outputGuard, noiseBuf = null;

  const heldVoices = new Map();      // midi -> live voice
  const sustained  = new Map();      // midi -> voice kept alive by the pedal
  let pedal = false;

  /* ── External keyboard performance ─────────────────────────
     A physical channel owns its own key gates, pedal and expression.
     Thus unplugging a controller cannot lift a mouse/typing/file note
     at the same pitch. Only physically-down gates follow patch changes. */
  const hwChannels=Array.from({length:16},(_,index)=>({index,down:new Map(),damped:new Map(),voices:new Set(),pedal:false,bend:0,mod:0,expr:null}));
  const BEND_CENTS=200, WHEEL_DEPTH=36;
  function bindExpression(ch,params){
    if(!ch || !params.length)return ()=>{};
    // A shared additive control signal preserves each oscillator's detune,
    // attack scoop and drift. It only feeds voices belonging to this channel.
    let e=ch.expr;
    if(!e){
      const bend=ctx.createConstantSource(),lfo=ctx.createOscillator(),depth=ctx.createGain(),sum=ctx.createGain();
      bend.offset.value=ch.bend*BEND_CENTS;lfo.frequency.value=5.4;depth.gain.value=ch.mod*WHEEL_DEPTH;
      bend.connect(sum);lfo.connect(depth);depth.connect(sum);bend.start();lfo.start();
      e=ch.expr={bend,lfo,depth,sum,users:0};
    }
    const tap=ctx.createGain();e.sum.connect(tap);params.forEach(p=>tap.connect(p));e.users++;
    return ()=>{
      e.sum.disconnect(tap);tap.disconnect();
      if(--e.users===0){e.bend.stop();e.lfo.stop();[e.bend,e.lfo,e.depth,e.sum].forEach(n=>n.disconnect());ch.expr=null;}
    };
  }
  function expressionChanged(ch){
    if(!ch.expr)return;
    const now=ctx.currentTime;
    for(const [param,value] of [[ch.expr.bend.offset,ch.bend*BEND_CENTS],[ch.expr.depth.gain,ch.mod*WHEEL_DEPTH]]){
      param.cancelScheduledValues(now);param.setTargetAtTime(value,now,.009);
    }
  }
  function hwVoice(ch,m,velocity,from=null){
    if(!ensureAudio())return null;
    const v=buildVoice(m,velocity,ctx.currentTime+.001,false,from,ch);
    if(v){v.midi=m;v.hwChannel=ch;ch.voices.add(v);}return v;
  }
  function hwDown(ch,m,velocity){
    let from=null;for(const key of ch.down.keys())from=key;
    const old=ch.down.get(m)||ch.damped.get(m);
    if(ch.down.has(m))perfMidi(ch.index,0x80,m,0);
    perfMidi(ch.index,0x90,m,midiVelocity(velocity));
    if(old?.voice)old.voice.cut(.025);
    ch.damped.delete(m);ch.down.delete(m);
    ch.down.set(m,{velocity,voice:hwVoice(ch,m,velocity,from)});
    paint(m);scheduleScoreSync();
  }
  function hwUp(ch,m,redraw=true,releaseVelocity=0){
    const rec=ch.down.get(m);if(!rec)return;perfMidi(ch.index,0x80,m,releaseVelocity);ch.down.delete(m);
    if((ch.pedal||pedal) && !rec.voice?.dead)ch.damped.set(m,rec);
    else rec.voice?.release();
    paint(m);if(redraw)scheduleScoreSync();
  }
  function liftHwDampers(ch){
    for(const {voice} of ch.damped.values())voice?.release(voice.pedalRelease);
    ch.damped.clear();
  }
  function hwPedal(ch,down,value=down?127:0){
    perfMidi(ch.index,0xb0,64,pedal?127:value,true);
    if(ch.pedal===down)return;ch.pedal=down;
    if(!down&&!pedal)liftHwDampers(ch);
    reflectPedal();scheduleScoreSync();
  }
  function silenceHardware(channels=hwChannels,resetControllers=true){
    const keys=new Set();
    for(const ch of channels){
      for(const m of ch.down.keys()){keys.add(m);perfMidi(ch.index,0x80,m,0);}
      if(ch.voices.size||ch.damped.size||ch.down.size)perfMidi(ch.index,0xb0,120,0);
      if(resetControllers){
        if(ch.pedal)perfMidi(ch.index,0xb0,64,pedal?127:0);
        if(ch.bend)perfMidi(ch.index,0xe0,0,64);
        if(ch.mod)perfMidi(ch.index,0xb0,1,0);
      }
      for(const v of ch.voices)v.cut(.02);
      ch.down.clear();ch.damped.clear();
      if(resetControllers){ch.bend=0;ch.mod=0;ch.pedal=false;expressionChanged(ch);}
    }
    keys.forEach(paint);reflectPedal();scheduleScoreSync();
  }
  function retimbreHardware(){
    for(const ch of hwChannels){
      ch.damped.clear();
      for(const [m,rec] of ch.down)rec.voice=hwVoice(ch,m,rec.velocity);
    }
  }

  const mobileAudio = /Android/i.test(navigator.userAgent || '') || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const voiceLimit = mobileAudio ? 12 : 24, tailReserve = mobileAudio ? 3 : 5;
  let resumePending = false;
  function resumeAudio(gesture=false) {
    if (!ctx || ctx.state==='running' || ctx.state==='closed' || (resumePending && !gesture)) return;
    resumePending=true;
    ctx.resume().catch(()=>{}).finally(()=>{resumePending=false;updateAudioState();});
  }
  function ensureAudio(gesture=false) {
    if (ctx) {
      resumeAudio(gesture);
      return ctx.state !== "closed";
    }
    if (!AudioCtx) return false;
    // Let the browser choose the output rate; generate buffers at that rate.
    try {ctx = new AudioCtx({latencyHint:mobileAudio ? 'balanced' : 'interactive'});} catch {try {ctx = new AudioCtx();} catch {document.getElementById('audioText').textContent='Audio unavailable';return false;}}
    ctx.onstatechange=updateAudioState;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 12;
    comp.ratio.value = 8;
    comp.attack.value = 0.003;
    comp.release.value = 0.16;
    meterTap=ctx.createAnalyser(); meterTap.fftSize=256;
    // Linear for normal levels; a soft ceiling catches residual peaks and
    // instrument + monitor summing without aggressive bass compression.
    const curve = Float32Array.from({length:2049}, (_,i)=>{
      const x=i/1024-1, a=Math.abs(x), knee=.72;
      return Math.sign(x)*(a<=knee ? a : knee+.17*Math.tanh((a-knee)/.17));
    });
    const guard=()=>{const n=ctx.createWaveShaper();n.curve=curve;return n;};
    const captureGuard=guard();outputGuard=guard();
    comp.connect(captureGuard);captureGuard.connect(meterTap);
    meterTap.connect(outputGuard);outputGuard.connect(ctx.destination);

    master = ctx.createGain();
    master.gain.value = Number(document.getElementById('vol').value)/100;
    const headroom=gainNode(.68), dc=ctx.createBiquadFilter();
    dc.type='highpass';dc.frequency.value=18;dc.Q.value=-3;
    master.connect(headroom);headroom.connect(dc);dc.connect(comp);

    dry = ctx.createGain();  dry.gain.value = 0.88;  dry.connect(master);
    verb = ctx.createConvolver();
    verb.buffer = makeImpulse(mobileAudio ? 1.35 : 2.2, 2.6);
    wet = ctx.createGain();  wet.gain.value = 0.23;
    const roomHP=ctx.createBiquadFilter();roomHP.type="highpass";roomHP.frequency.value=150;roomHP.Q.value=-3;
    verb.connect(roomHP);roomHP.connect(wet); wet.connect(master);
    updateAudioState(); resumeAudio(gesture);

    return true;
  }

  /* stereo decaying-noise impulse response */
  function makeImpulse(seconds, decay) {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // slight stereo decorrelation + a soft early-reflection bump
        const er = (i > rate * 0.012 && i < rate * 0.02) ? 0.35 : 0;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (1 + er);
      }
    }
    return buf;
  }

  function getNoise() {
    if (!noiseBuf) {
      const len = Math.floor(ctx.sampleRate * 0.09);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return noiseBuf;
  }

  /* --- one piano note -------------------------------------
     buildVoice() creates a fully scheduled voice that starts at an
     ABSOLUTE AudioContext time, so the MIDI player can line notes up
     with the transport clock instead of firing them late.        */
  function buildPianoVoice(midi, velocity, t0, ringOnly = false, ch=null) {
    if (!ctx) return null;
    const f   = freqOf(midi);
    const ring = (!ringOnly && (pedal||ch?.pedal)) ? 1.9 : 1;                      // pedal lifts the dampers
    const dur = (4.6 * Math.pow(2, -(midi - 60) / 27) + 0.55) * ring;  // bass rings longer

    // voice bus
    const voice = ctx.createGain();
    voice.gain.setValueAtTime(velocity, t0);

    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.Q.value = 0.5;
    tone.frequency.setValueAtTime(Math.min(15000, f * 15 + 2400), t0);
    tone.frequency.exponentialRampToValueAtTime(Math.min(ctx.sampleRate*.48,Math.max(760, f * 2.6)), t0 + dur * 0.82);

    voice.connect(tone);
    const safetyGate = gainNode();
    tone.connect(safetyGate); safetyGate.connect(dry); safetyGate.connect(verb);

    // partials: [harmonic ratio, amplitude, decay factor]
    const partials = [
      [1, 0.52, 1.00], [2, 0.25, 0.70], [3, 0.13, 0.55],
      [4, 0.085, 0.44], [5, 0.05, 0.36], [6, 0.032, 0.30], [7, 0.02, 0.25]
    ];

    const oscs = [], stopTimes = new Map();
    const endSource=(node,t)=>{const end=Math.min(t,stopTimes.get(node)??Infinity);stopTimes.set(node,end);node.stop(end);};
    for (const [ratio, amp, dk] of partials) {
      if(ratio>1 && f*ratio>=ctx.sampleRate*.48)continue; // above Nyquist on high external notes
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = f * ratio;
      osc.detune.value = (Math.random() - 0.5) * 5;

      const g = ctx.createGain();
      const peak = amp * 0.55;
      const dcy  = Math.max(0.35, dur * dk);

      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dcy);

      osc.connect(g); g.connect(voice);
      osc.start(t0);
      endSource(osc,t0 + dcy + 0.08);
      if(ratio!==1)osc.onended=()=>{osc.disconnect();g.disconnect();};
      oscs.push(osc);
    }

    // a touch of detuned warmth on the fundamental
    const warm = ctx.createOscillator();
    warm.type = "triangle";
    warm.frequency.value = f;
    warm.detune.value = 4.5;
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.0001, t0);
    wg.gain.exponentialRampToValueAtTime(0.09, t0 + 0.01);
    wg.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.5);
    warm.connect(wg); wg.connect(voice);
    warm.start(t0); endSource(warm,t0 + dur * 0.6);
    warm.onended=()=>{warm.disconnect();wg.disconnect();};
    oscs.push(warm);

    // hammer / attack transient
    const n = ctx.createBufferSource();
    n.buffer = getNoise();
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = Math.min(7000, f * 3.2 + 500);
    bp.Q.value = 1.1;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0,t0);
    ng.gain.linearRampToValueAtTime(0.16 * velocity,t0+.003);
    ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
    n.connect(bp); bp.connect(ng); ng.connect(voice);
    n.start(t0); endSource(n,t0 + 0.07);
    n.onended=()=>{n.disconnect();bp.disconnect();ng.disconnect();};

    // The original additive piano, hammer transient and reverb are unchanged.
    // A unity output gate permits cancelling already-scheduled notes on stop.
    let released=false, cut=false;
    const stopAt=t=>{for(const o of [...oscs,n]){try{if(stopTimes.get(o)>ctx.currentTime)endSource(o,t);}catch{}}};
    const v={start:t0, endsAt:t0+dur+.08, velocity, scoreRelease:.16, pedalRelease:.24,
      release(time=.22,at=null){
        if(v.dead || cut || released)return;
        const t=at===null?ctx.currentTime:at; if(t<=t0){v.cut(.025);return;}
        released=true;voice.gain.cancelScheduledValues(t);voice.gain.setValueAtTime(velocity,t);
        voice.gain.setTargetAtTime(.0001,t,time*.42);
        v.endsAt=Math.min(v.endsAt,t+time*3+.1);stopAt(v.endsAt);
      },cut(fade=.035){
        if(v.dead||cut)return;cut=true;v.stealing=true;const t=ctx.currentTime;
        safetyGate.gain.setValueAtTime(t<t0?0:1,t);safetyGate.gain.linearRampToValueAtTime(0,t+fade);
        v.endsAt=Math.min(v.endsAt,t+fade+.005);stopAt(v.endsAt);
        // Do not extend the short, pre-scheduled hammer source.
      }};
    const unbind=bindExpression(ch,oscs.map(o=>o.detune));
    return registerVoice(v,oscs[0],()=>{unbind();oscs[0].disconnect();tone.disconnect();voice.disconnect();safetyGate.disconnect();});
  }

  /* One stereo effects rack per patch; individual notes keep their own VCF,
     envelopes and drift. No downloads, samples, worklets or external scripts. */
  const waves = new Map(), curves = new Map();
  const sounding = new Set();
  let rack = null;
  const audition = {voices:new Set(), lit:new Set(), timer:0, active:false, serial:0};
  function gainNode(val=1) { const g=ctx.createGain(); g.gain.value=val; return g; }
  function panNode(val) {
    if (!ctx.createStereoPanner) return gainNode();
    const p=ctx.createStereoPanner(); p.pan.value=val; return p;
  }
  function factoryWave(name) {
    if (waves.has(name)) return waves.get(name);
    const r=new Float32Array(97), i=new Float32Array(97);
    const duty=name==='pulse20' ? .20 : .33;
    const sync=name.startsWith('reset'), ratio=name==='resetHigh' ? 3.65 : 1.56;
    for(let h=1; h<r.length; h++) {
      if(sync) {
        // One master period of a saw reset by hard sync; the two spectra
        // crossfade on each attack. PeriodicWave supplies band-limited tables.
        const N=768;
        for(let n=0;n<N;n++) {
          const x=2*((n*ratio/N)%1)-1, phase=2*Math.PI*n*h/N;
          r[h]+=2*x*Math.cos(phase)/N; i[h]+=2*x*Math.sin(phase)/N;
        }
      } else {
        const a=2*Math.PI*h*duty;
        r[h]=2*Math.sin(a)/(Math.PI*h); i[h]=2*(1-Math.cos(a))/(Math.PI*h);
      }
    }
    const table=ctx.createPeriodicWave(r,i); waves.set(name,table); return table;
  }
  function saturation(drive) {
    if(curves.has(drive)) return curves.get(drive);
    const a=new Float32Array(2049), norm=Math.tanh(drive);
    for(let i=0;i<a.length;i++) a[i]=Math.tanh(drive*(2*i/(a.length-1)-1))/norm;
    curves.set(drive,a); return a;
  }
  function effectsFor(p) {
    if(rack && rack.patch===p) return rack.input;
    if(rack) rack.close();
    const nodes=[], clocks=[], use=n=>(nodes.push(n),n);
    const input=use(gainNode()), sum=use(gainNode());
    input.connect(sum); sum.connect(dry);
    const room=use(gainNode(p.room ?? .4)); sum.connect(room); room.connect(verb);
    if(p.chorus) {
      const lfo=use(ctx.createOscillator()); lfo.frequency.value=p.chorusRate || .43;
      for(const side of [-1,1]) {
        const delay=use(ctx.createDelay(.08)), depth=use(gainNode(.0029*side));
        delay.delayTime.value=side<0 ? .015 : .021;
        lfo.connect(depth); depth.connect(delay.delayTime);
        const wet=use(gainNode(p.chorus*.7)), pan=use(panNode(.88*side));
        input.connect(delay); delay.connect(wet); wet.connect(pan); pan.connect(sum);
      }
      lfo.start(); clocks.push(lfo);
    }
    if(p.echo) {
      const [amount,time,feedback]=p.echo;
      const l=use(ctx.createDelay(1)), r=use(ctx.createDelay(1));
      l.delayTime.value=time; r.delayTime.value=time*.76;
      const send=use(gainNode(amount)), across=use(gainNode(.70)), fb=use(gainNode(feedback));
      const lp=use(ctx.createBiquadFilter()); lp.type='lowpass'; lp.frequency.value=3300; lp.Q.value=-2;
      const hp=use(ctx.createBiquadFilter()); hp.type='highpass'; hp.frequency.value=145;
      input.connect(send); send.connect(hp); hp.connect(l); l.connect(across); across.connect(r);
      r.connect(lp); lp.connect(fb); fb.connect(l);
      const pl=use(panNode(-.62)), pr=use(panNode(.62)); l.connect(pl); r.connect(pr); pl.connect(sum); pr.connect(sum);
    }
    rack={patch:p, input, close(){
      const t=ctx.currentTime; sum.gain.cancelScheduledValues(t); sum.gain.setValueAtTime(1,t); sum.gain.linearRampToValueAtTime(0,t+.045);
      clocks.forEach(c=>c.stop(t+.05));
      setTimeout(()=>nodes.forEach(n=>n.disconnect()),100); rack=null;
    }};
    return input;
  }
  function registerVoice(v, sentinel, clean) {
    sounding.add(v);
    sentinel.onended=()=>{
      v.dead=true; sounding.delete(v); audition.voices.delete(v); player.voices.delete(v); clean();
      if(sustained.get(v.midi)===v){sustained.delete(v.midi);scheduleScoreSync();}
      const ch=v.hwChannel;if(ch){ch.voices.delete(v);if(ch.damped.get(v.midi)?.voice===v){ch.damped.delete(v.midi);scheduleScoreSync();}}
    };
    wakeMeter();
    return v;
  }
  function buildVoice(midi, velocity, t0, sequenced=false, fromMidi=null, ch=null) {
    if(!ctx) return null;
    // Keep fading voices counted until onended; dense MIDI cannot allocate
    // an unbounded stack of graphs during a single look-ahead tick.
    if(sounding.size>=voiceLimit+tailReserve)return null;
    let active=0, victim=null, oldest=null;
    const now=ctx.currentTime;
    for(const v of sounding){
      if(v.stealing || v.endsAt<=now)continue;
      active++;
      if(!oldest || v.start<oldest.start)oldest=v;
      if(v.start>t0)continue;
      const score=(v.endsAt<=now+.6?0:2)+v.velocity;
      if(!victim || score<victim.score || (score===victim.score&&v.start<victim.v.start))victim={v,score};
    }
    if(active>=voiceLimit){
      // Prefer the cheapest victim (soon-to-end, softest; ties go to the
      // oldest). If every active voice starts in the future, cut the
      // oldest anyway — a 26 ms equal-power fade beats dropping the note.
      const target=victim?victim.v:oldest;
      if(!target)return null;
      target.cut(.026);
    }
    if(!BANK[patchIndex]) return null;
    return patchIndex===0 ? buildPianoVoice(midi,velocity,t0,sequenced,ch) : buildSynth(BANK[patchIndex],midi,velocity,t0,fromMidi,ch);
  }
  function buildSynth(p,midi,vel,t0,fromMidi,ch=null) {
    const dest=effectsFor(p), nodes=[], sources=[];
    const use=n=>(nodes.push(n),n), ampNode=use(gainNode()), gate=use(gainNode()), mix=use(gainNode());
    const osc=()=>{ const n=use(ctx.createOscillator()); sources.push(n); return n; };
    const mod=(rate,depth,...targets)=>{
      const o=osc(), g=use(gainNode(depth)); o.frequency.value=rate; o.connect(g); targets.forEach(t=>g.connect(t)); return g;
    };
    const f=freqOf(midi), pitch=[], fmPitch=[], filts=[], sum=p.layers.reduce((n,l)=>n+l[3],0);
    const vco=(wave,hz,cents)=>{
      const o=osc();
      if(['pulse20','pulse33','resetHigh','resetLow'].includes(wave)) o.setPeriodicWave(factoryWave(wave));
      else o.type=({saw:'sawtooth',tri:'triangle',pwm:'sawtooth'})[wave] || wave;
      o.frequency.setValueAtTime(hz,t0);
      if(p.glide && fromMidi!==null && fromMidi!==midi) {
        o.frequency.setValueAtTime(hz*Math.pow(2,(fromMidi-midi)/12),t0);
        o.frequency.exponentialRampToValueAtTime(hz,t0+p.glide);
      }
      const tune=cents+(Math.random()-.5)*1.8;
      o.detune.setValueAtTime(tune+(p.scoop||0),t0);
      if(p.scoop) o.detune.linearRampToValueAtTime(tune,t0+.075);
      pitch.push(o.detune); return o;
    };
    p.layers.forEach(([wave,semi,cents,level,pan],index)=>{
      const hz=f*Math.pow(2,semi/12);if(index>0 && hz>=ctx.sampleRate*.48)return;
      const layer=use(gainNode(level/sum)), pos=use(panNode(pan));
      layer.connect(pos); pos.connect(mix);
      if(wave==='sync') {
        const bright=vco('resetHigh',hz,cents), mellow=vco('resetLow',hz,cents);
        const ga=use(gainNode()), gb=use(gainNode());
        ga.gain.setValueAtTime(.88,t0); ga.gain.linearRampToValueAtTime(.12,t0+p.syncTime);
        gb.gain.setValueAtTime(.12,t0); gb.gain.linearRampToValueAtTime(.88,t0+p.syncTime);
        bright.connect(ga); mellow.connect(gb); ga.connect(layer); gb.connect(layer);
      } else {
        const o=vco(wave,hz,cents); o.connect(layer);
        if(wave==='pwm') {
          // Subtract a moving, delayed copy of a band-limited saw. The
          // changing phase offset is the duty cycle of the resulting pulse.
          const d=use(ctx.createDelay(Math.max(.08,.49/hz))), inv=use(gainNode(-1));
          d.delayTime.value=.32/hz; o.connect(d); d.connect(inv); inv.connect(layer);
          mod((p.pwm || .46)*(1+index*.07),.155/hz,d.delayTime);
        }
        if(index===0 && p.fm) {
          const [ratio,amount,time,held]=p.fm, mo=osc(), depth=use(gainNode());
          mo.frequency.value=Math.min(hz*ratio,ctx.sampleRate*.48); fmPitch.push(mo.detune);depth.gain.setValueAtTime(hz*amount*vel*vel,t0);
          depth.gain.exponentialRampToValueAtTime(Math.max(.01,hz*held),t0+time);
          mo.connect(depth); depth.connect(o.frequency);
        }
      }
    });
    mod(.15+Math.random()*.18, p.drift || 3.2,...pitch);
    if(p.vibrato) {
      const vg=mod(p.vibrato[0],0,...pitch); vg.gain.setValueAtTime(0,t0+.09);
      vg.gain.linearRampToValueAtTime(p.vibrato[1],t0+.45);
    }
    const [base,peak,hold,fa,fd,q]=p.filter;
    const track=Math.pow(2,((midi-60)/12)*.49)*(.55+.48*vel);
    const freq=(m)=>Math.min(ctx.sampleRate*.43,Math.max(42,base*track*m));
    let tail=mix;
    if(p.hp) {
      const hp=use(ctx.createBiquadFilter()); hp.type='highpass'; hp.frequency.value=p.hp; hp.Q.value=-2;
      tail.connect(hp); tail=hp;
    }
    for(let n=0;n<(p.family==='Moog-inspired'?2:1);n++) {
      const lp=use(ctx.createBiquadFilter()), ratio=n===0?1:1.18;
      lp.type='lowpass'; lp.Q.value=n===0?q:-2.5;
      lp.frequency.setValueAtTime(freq(ratio),t0);
      lp.frequency.exponentialRampToValueAtTime(freq(ratio*peak),t0+fa);
      lp.frequency.exponentialRampToValueAtTime(freq(ratio*hold),t0+fa+fd);
      tail.connect(lp); tail=lp; filts.push(lp.detune);
    }
    if(p.motion) mod(p.motion[0],p.motion[1],...filts);
    if(p.formants) {
      const vowel=use(gainNode()), direct=use(gainNode(.42)); tail.connect(direct); direct.connect(vowel);
      for(const [k,hz] of p.formants.entries()) {
        const bp=use(ctx.createBiquadFilter()), g=use(gainNode(k===0 ? 1.38 : 1.08));
        bp.type='bandpass'; bp.frequency.value=hz; bp.Q.value=3.2+k;
        mod(.19,k===0 ? 135 : -175,bp.detune); tail.connect(bp); bp.connect(g); g.connect(vowel);
      }
      tail=vowel;
    }
    const sh=use(ctx.createWaveShaper()); sh.curve=saturation(p.drive || 1.13); tail.connect(sh); tail=sh;
    if(p.trem) { const trem=use(gainNode(1-p.trem[1])); mod(p.trem[0],p.trem[1],trem.gain); tail.connect(trem); tail=trem; }
    tail.connect(ampNode); ampNode.connect(gate); gate.connect(dest);
    const [a,d,s,r]=p.amp, eps=.000012, peakAmp=.38*(p.level || 1)*Math.pow(vel,1.28);
    const sus=Math.max(eps,peakAmp*s), attack=Math.max(.008,a), ta=t0+attack, td=ta+d, ap=ampNode.gain;
    ap.setValueAtTime(eps,t0); ap.linearRampToValueAtTime(peakAmp,ta); ap.exponentialRampToValueAtTime(sus,td);
    const stop=t=>sources.forEach(o=>{try{o.stop(t);}catch{}});
    let released=false, cut=false;
    const v={start:t0, endsAt:Infinity, velocity:vel, release(time=r,at=null) {
      if(v.dead || cut || released) return;
      const t=at===null ? ctx.currentTime : at;
      if(t<=t0) {v.cut(.015); return;}
      released=true;
      // Preserve the exact attack/decay up to note-off even on browsers
      // without cancelAndHoldAtTime, including a pre-scheduled MIDI note-off.
      ap.cancelScheduledValues(t);
      if(t<=ta) ap.linearRampToValueAtTime(eps+(peakAmp-eps)*(t-t0)/attack,t);
      else if(t<=td) ap.exponentialRampToValueAtTime(peakAmp*Math.pow(sus/peakAmp,(t-ta)/d),t);
      else ap.setValueAtTime(sus,t);
      const end=t+Math.max(.024,time);
      ap.exponentialRampToValueAtTime(eps,end); v.endsAt=end+.012; stop(v.endsAt);
    }, cut(fade=.035){
      if(v.dead || cut) return; cut=true;v.stealing=true;
      const t=ctx.currentTime, time=t+fade;
      gate.gain.setValueAtTime(t<t0?0:1,t); gate.gain.linearRampToValueAtTime(0,time);
      v.endsAt=Math.min(v.endsAt,time+.005); stop(v.endsAt);
    }};
    sources.forEach(o=>o.start(t0));
    const unbind=bindExpression(ch,pitch.concat(fmPitch));
    return registerVoice(v,sources[0],()=>{unbind();nodes.forEach(n=>n.disconnect());});
  }

  function noteOn(midi,velocity=.9){
    if(!ensureAudio())return;
    let fromMidi=null;for(const n of heldVoices.keys())fromMidi=n;
    noteOff(midi,true);
    if(sustained.has(midi)){sustained.get(midi).cut(.045);sustained.delete(midi);}
    const v=buildVoice(midi,velocity,ctx.currentTime+.002,false,fromMidi);
    if(v){v.midi=midi;heldVoices.set(midi,v);}
  }
  function noteOff(midi,immediate=false){
    const v=heldVoices.get(midi);if(!v)return;heldVoices.delete(midi);
    if(pedal && !immediate && !v.dead){sustained.set(midi,v);return;}
    if(immediate)v.cut(.045);
    else if(ctx.currentTime<v.start+.022)v.release(undefined,v.start+.022);
    else v.release();
  }
  function releaseSustained(){for(const v of sustained.values())v.release(v.pedalRelease);sustained.clear();}

  /* ── Live grand staff ──────────────────────────────────────
     The score is a projection of note sets, not a sequence of note-on
     messages. Live fingers, the damper pedal and preview/player notes
     all share this projection; release tails are not written as notes. */
  const SVGNS = 'http://www.w3.org/2000/svg';
  const TREBLE_BOTTOM = 30, BASS_BOTTOM = 18; // diatonic E4, G2
  const LETTER_OF_PC = [0,0,1,1,2,3,3,4,4,5,5,6];
  const stepOf = midi => (Math.floor(midi/12)-1)*7+LETTER_OF_PC[midi%12];
  const sheetEl=document.getElementById('sheet'), liveSvg=document.getElementById('liveStaff');
  const noteLayer=document.getElementById('noteLayer'), staffName=document.getElementById('staffName'), staffMeta=document.getElementById('staffMeta');
  const chordKind=document.getElementById('chordKind'), countEl=document.getElementById('noteCount'), scoreMode=document.getElementById('scoreMode');
  let midiMode=false, lastScoreKey=null, staffWidth=360;
  function el(tag,attrs={}){const e=document.createElementNS(SVGNS,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);return e;}
  const GRAND={h:159,space:10,treble:71,bass:141};
  const LETTERS='CDEFGAB', NAT=[0,2,4,5,7,9,11];
  const signedDelta=(pitch,natural)=>((pitch-natural+18)%12)-6;
  const accidentalText=n=>n>0?'♯'.repeat(n):'♭'.repeat(-n);
  const letterName=(l,a)=>LETTERS[l]+accidentalText(a);
  // Exact pitch-class templates; degree offsets also drive the *written*
  // spelling, e.g. G minor has B-flat, not A-sharp. No fuzzy chord guesses.
  const templates=[
    [' major','Major triad',[0,4,7],[0,2,4]],[' minor','Minor triad',[0,3,7],[0,2,4]],
    ['dim','Diminished triad',[0,3,6],[0,2,4]],['aug','Augmented triad',[0,4,8],[0,2,4]],
    ['sus2','Suspended second',[0,2,7],[0,1,4]],['sus4','Suspended fourth',[0,5,7],[0,3,4]],
    ['maj7','Major seventh',[0,4,7,11],[0,2,4,6]],['7','Dominant seventh',[0,4,7,10],[0,2,4,6]],
    ['m7','Minor seventh',[0,3,7,10],[0,2,4,6]],['m(maj7)','Minor major seventh',[0,3,7,11],[0,2,4,6]],
    ['m7♭5','Half-diminished seventh',[0,3,6,10],[0,2,4,6]],['dim7','Diminished seventh',[0,3,6,9],[0,2,4,6]],
    ['6','Major sixth chord',[0,4,7,9],[0,2,4,5]],['m6','Minor sixth chord',[0,3,7,9],[0,2,4,5]],
    ['7sus4','Suspended seventh',[0,5,7,10],[0,3,4,6]],['add9','Added ninth',[0,2,4,7],[0,1,2,4]],['m(add9)','Minor added ninth',[0,2,3,7],[0,1,2,4]],
    ['9','Dominant ninth',[0,2,4,7,10],[0,1,2,4,6]],['maj9','Major ninth',[0,2,4,7,11],[0,1,2,4,6]],['m9','Minor ninth',[0,2,3,7,10],[0,1,2,4,6]],
    ['6/9','Sixth with added ninth',[0,2,4,7,9],[0,1,2,4,5]]
  ];
  function syllables(root,intervals,degrees){
    let best,score=Infinity;
    for(let base=0;base<7;base++){
      if(Math.abs(signedDelta(root,NAT[base]))>1)continue;
      const map=new Map();let cost=0;
      for(let i=0;i<intervals.length;i++){
        const pc=(root+intervals[i])%12,l=(base+degrees[i])%7,a=signedDelta(pc,NAT[l]);
        if(Math.abs(a)>2){cost=Infinity;break;}
        cost+=Math.abs(a)+(Math.abs(a)===2?5:0)+(i===0?Math.abs(a)*.12:0);
        map.set(pc,{l,a});
      }
      if(cost<score){score=cost;best=map;}
    }
    return best;
  }
  const simpleIntervals=['Octave','Minor second','Major second','Minor third','Major third','Perfect fourth','Tritone','Perfect fifth','Minor sixth','Major sixth','Minor seventh','Major seventh'];
  const compoundIntervals=['Octave','Minor ninth','Major ninth','Minor tenth','Major tenth','Perfect eleventh','Aug. eleventh','Perfect twelfth','Minor thirteenth','Major thirteenth','Minor fourteenth','Major fourteenth'];
  function describeNotes(midis){
    const pcs=new Set(midis.map(m=>m%12)),bass=midis[0]%12;
    let title='',kind='Voicing',spelling=null,shortName='';
    // Try the bass as root first: C6 and Am7/C can share the very same keys.
    find:for(const root of pcs)for(const [suffix,quality,intervals,degrees] of templates){
      if(pcs.size!==intervals.length || !intervals.every(v=>pcs.has((root+v)%12)))continue;
      spelling=syllables(root,intervals,degrees);if(!spelling)continue;
      const r=spelling.get(root),b=spelling.get(bass),rootName=letterName(r.l,r.a),slash=root===bass?'':'/'+letterName(b.l,b.a);
      title=rootName+suffix+slash;shortName=rootName+(suffix===' major'?'':suffix===' minor'?'m':suffix)+slash;kind=quality;break find;
    }
    if(!spelling && pcs.size===2){
      const other=[...pcs].find(pc=>pc!==bass), rel=(other-bass+12)%12;
      spelling=syllables(bass,[0,rel],[0,[0,1,1,2,2,3,3,4,5,5,6,6][rel]]);
    }
    const notes=midis.map(m=>{
      const pc=m%12;let l=LETTER_OF_PC[pc],a=pc-NAT[l];
      if(spelling?.has(pc))({l,a}=spelling.get(pc));
      else if(a && (pcs.has(NAT[l]) && !pcs.has(NAT[(l+1)%7]))){l=(l+1)%7;a=-1;}
      const oct=(m-NAT[l]-a)/12-1;
      return {m,l,a,oct,step:oct*7+l,name:letterName(l,a)+oct,staff:m<60?'bass':'treble'};
    });
    if(!title){
      if(notes.length===1){title=notes[0].name;kind='Single note';}
      else if(pcs.size===1){title=letterName(notes[0].l,notes[0].a)+' octaves';kind='Octave voicing';}
      else if(notes.length===2){const n=midis[1]-midis[0];title=n<12?simpleIntervals[n]:n<24?compoundIntervals[n%12]:n+' semitones';kind='Interval';}
      else {title=notes.length+'-note voicing';kind='Pitch collection';}
    }
    return {notes,title,kind,shortName};
  }
  function drawStaff(){
    // Adjust only the *length* of the staves to the available paper. The
    // pitch spacing stays legible on a narrow phone or a wide desktop.
    const r=liveSvg.getBoundingClientRect();
    if(!r.width || !r.height)return;
    const w=Math.max(205,Math.round(r.width*GRAND.h/r.height));
    if(staffWidth===w&&document.getElementById('liveStaves').firstChild)return;
    staffWidth=w;
    liveSvg.setAttribute('viewBox',`0 0 ${staffWidth} ${GRAND.h}`);
    const f=document.createDocumentFragment(), x0=18, end=staffWidth-5;
    for(const bottom of [GRAND.treble,GRAND.bass])for(let n=0;n<5;n++){
      const y=bottom-n*GRAND.space;f.append(el('line',{class:'live-line',x1:x0,x2:end,y1:y,y2:y}));
    }
    const top=GRAND.treble-40,bottom=GRAND.bass;
    f.append(el('path',{class:'live-brace',d:`M${x0-2} ${top} C5 ${top+10} 16 69 5 86 C16 100 5 ${bottom-10} ${x0-2} ${bottom} C10 127 20 103 10 86 C20 70 10 46 ${x0-2} ${top}Z`}));
    f.append(el('line',{class:'live-bound',x1:x0,x2:x0,y1:top,y2:bottom}));
    for(const y of [GRAND.treble,GRAND.bass])f.append(el('line',{class:'live-bound',x1:end,x2:end,y1:y-40,y2:y}));
    f.append(el('use',{href:'#clefTreble',class:'live-clef',transform:`translate(28 ${GRAND.treble-.5}) scale(.04 -.04)`}));
    f.append(el('use',{href:'#clefBass',class:'live-clef',transform:`translate(28 ${GRAND.bass-4.2}) scale(.04 -.04)`}));
    document.getElementById('liveStaves').replaceChildren(f);
    syncScore(true);
  }
  function engraveChord(placed,pedalOnly){
    const frag=document.createDocumentFragment(), anchor=60+(staffWidth-65)*.53, rad=6.32, dx=rad*1.88;
    for(const staff of ['treble','bass']){
      const ns=placed.filter(n=>n.staff===staff);if(!ns.length)continue;
      const bottom=GRAND[staff],base=staff==='bass'?BASS_BOTTOM:TREBLE_BOTTOM,mid=base+4;
      const y=step=>bottom-(step-base)*GRAND.space/2;
      ns.sort((a,b)=>a.step-b.step||a.m-b.m);
      const up=mid-ns[0].step>ns[ns.length-1].step-mid;
      // Walk from the stem's tail toward its tip: adjacent seconds sit on
      // opposite sides of the common stem, including dense chromatic stacks.
      const cols=[];
      for(const n of (up?ns:ns.slice().reverse())){
        let col=0;while(cols[col]?.some(step=>Math.abs(step-n.step)<2))col++;
        (cols[col]??=[]).push(n.step);n.x=anchor+(up?1:-1)*col*dx;n.y=y(n.step);
      }
      const group=el('g',{'data-clef':staff}),ledgers=new Map();
      function ledger(st,n){const b=ledgers.get(st)||[Infinity,-Infinity];b[0]=Math.min(b[0],n.x-rad-3);b[1]=Math.max(b[1],n.x+rad+3);ledgers.set(st,b);}
      for(const n of ns){for(let st=base-2;st>=n.step;st-=2)ledger(st,n);for(let st=base+10;st<=n.step;st+=2)ledger(st,n);}
      for(const [st,[left,right]] of ledgers)group.append(el('line',{class:'live-ledger',x1:left,x2:right,y1:y(st),y2:y(st)}));
      const sx=anchor+(up?1:-1)*rad*.94, high=ns[ns.length-1].y, low=ns[0].y;
      group.append(el('line',{class:'live-stem',x1:sx,x2:sx,y1:up?low:high,y2:up?Math.max(3,high-29):Math.min(staff==='treble'?97:GRAND.h-2,low+29)}));
      const accidentalCols=[], leftmost=Math.min(...ns.map(n=>n.x));
      for(const n of ns.slice().reverse()){
        const showNatural=!n.a && ns.some(o=>o.step===n.step && o.a);
        if(!n.a&&!showNatural)continue;
        const type=n.a>0?'sharp':n.a<0?'flat':'natural',g=GLYPH[type], scale=.03;
        const top=n.y-(g.y1-g.ay)*scale,bot=n.y+(g.ay-g.y0)*scale;
        const copies=Math.max(1,Math.abs(n.a));let c=0;
        const busy=k=>accidentalCols[k]?.some(([a,b])=>top<b+2.2 && bot>a-2.2);
        while(busy(c)||(copies===2&&busy(c+1)))c++;
        for(let k=0;k<copies;k++)(accidentalCols[c+k]??=[]).push([top,bot]);
        for(let j=0;j<copies;j++){
          const ax=leftmost-rad-7-c*11-j*6.3;
          group.append(el('path',{class:'live-acc',d:g.d,'data-m':'a'+n.m,transform:`translate(${ax-g.ax*scale} ${n.y+g.ay*scale}) scale(${scale} ${-scale})`}));
        }
      }
      for(const n of ns){
        const head=el('ellipse',{class:'note-head'+(pedalOnly.has(n.m)?' on-pedal':''),'data-pitch':n.m,cx:n.x,cy:n.y,rx:rad,ry:4.5,transform:`rotate(-18 ${n.x} ${n.y})`});
        const title=el('title');title.textContent=n.name+(pedalOnly.has(n.m)?' · sustained':'');head.append(title);group.append(head);
      }
      frag.append(group);
    }
    let top=0,bottom=GRAND.h;
    for(const n of placed)if(n.m<START_MIDI||n.m>=START_MIDI+KEY_COUNT){top=Math.min(top,n.y-22);bottom=Math.max(bottom,n.y+18);}
    liveSvg.setAttribute('viewBox',`0 ${top} ${staffWidth} ${bottom-top}`);
    noteLayer.replaceChildren(frag);
  }
  /* ---------- Frame-batched score updates ----------
     Note and pedal handlers never do chord analysis or SVG work inline.
     They mark the score dirty; requestAnimationFrame coalesces every
     change made within the same frame into a single describeNotes +
     engrave pass, so live MIDI can fire far more often than we render. */
  let scoreSyncQueued = false, scoreSyncForcePending = false;
  function scheduleScoreSync(force = false) {
    if (force) scoreSyncForcePending = true;
    if (scoreSyncQueued) return;
    scoreSyncQueued = true;
    requestAnimationFrame(() => {
      scoreSyncQueued = false;
      const f = scoreSyncForcePending; scoreSyncForcePending = false;
      syncScore(f);
    });
  }
  /* Cap the expensive SVG re-engraving to ~11 Hz with a trailing edge;
     the text harmony readout still updates every frame. */
  const ENGRAVE_INTERVAL = 90; // ms
  let lastEngraveAt = 0, pendingEngrave = null, engraveTrailingTimer = 0;
  // A queued trailing engrave must never outlive the state it was queued for.
  // Without this, releasing the keys cleared the staff and then the stale
  // timer redrew the previous chord, leaving a "ghost" notehead behind.
  function cancelPendingEngrave() {
    pendingEngrave = null; clearTimeout(engraveTrailingTimer); engraveTrailingTimer = 0;
  }
  function engraveScore(notes, pedalOnly, id) {
    const now = performance.now();
    const wait = ENGRAVE_INTERVAL - (now - lastEngraveAt);
    if (wait <= 0) {
      lastEngraveAt = now; cancelPendingEngrave();
      engraveChord(notes, pedalOnly); return;
    }
    pendingEngrave = { notes, pedalOnly, id };
    clearTimeout(engraveTrailingTimer);
    engraveTrailingTimer = setTimeout(() => {
      const p = pendingEngrave; pendingEngrave = null; engraveTrailingTimer = 0;
      if (p && p.id === lastScoreKey) { lastEngraveAt = performance.now(); engraveChord(p.notes, p.pedalOnly); }
    }, wait);
  }
  function syncScore(force=false){
    const held=new Set([...liveNotes.keys(),...audition.lit,...player.lit]);
    let hwHeld=false;
    for(const ch of hwChannels)for(const m of ch.down.keys()){held.add(m);hwHeld=true;}
    const pedalOnly=new Set([...sustained].filter(([m,v])=>!held.has(m)&&!v.dead).map(([m])=>m));
    for(const ch of hwChannels)for(const [m,rec] of ch.damped)if(!held.has(m)&&!rec.voice?.dead)pedalOnly.add(m);
    const midis=[...held,...pedalOnly].sort((a,b)=>a-b);
    // Keep the file engraver intact. A hand-played chord temporarily takes
    // the paper; lifting it returns to the same position in the MIDI score.
    const file=midiMode && !liveNotes.size && !hwHeld && !pedalOnly.size && !audition.active;
    const id=(file?(player.playing?'run:':'file:'):'live:')+midis.join(',')+'|'+[...pedalOnly].sort((a,b)=>a-b).join(',');
    if(!force&&id===lastScoreKey)return;lastScoreKey=id;
    sheetEl.dataset.view=file?'file':'live';sheetEl.classList.toggle('idle',!midis.length);
    scoreMode.textContent=file?'MIDI score':'Grand staff';
    if(!midis.length){
      cancelPendingEngrave();
      liveSvg.setAttribute('viewBox',`0 0 ${staffWidth} ${GRAND.h}`);
      noteLayer.replaceChildren();chordKind.textContent=file?'MIDI file':'Harmony';staffName.textContent=file?(player.playing?'Rest':'Score ready'):'Play a chord';
      staffMeta.replaceChildren();staffMeta.removeAttribute('title');
      if(file){staffMeta.textContent=player.playing?'Between notes.':'Press play to follow the score.';}
      else {const hint=document.createElement('span');hint.className='chord-hint';hint.innerHTML='<span class="type-help">Hold <kbd>Z</kbd> <kbd>C</kbd> <kbd>B</kbd> together.</span><span class="touch-help">Touch several keys at once.</span>';staffMeta.append(hint);}
      countEl.textContent=file?'MIDI notation':'Listening';noteNameEl.textContent='—';noteNameEl.classList.add('dim');noteFreqEl.textContent='';
      const fsHud=document.getElementById('fsStageHud');
      if(fsHud){fsHud.classList.add('is-idle');document.getElementById('fsChordKind').textContent=file?'MIDI File Playback':'37-Key Performance Stage';document.getElementById('fsChordName').textContent=BANK[patchIndex]?.name||'Studio Piano';document.getElementById('fsChordMeta').textContent=file?(player.playing?'Playing MIDI score…':'Press play to follow the score'):'Click keys, type, or hold Space for sustain · Esc to exit';}
      liveSvg.setAttribute('aria-label','Empty grand staff. Play notes together to see a chord.');return;
    }
    const {notes,title,kind,shortName}=describeNotes(midis);
    engraveScore(notes,pedalOnly,id);
    chordKind.textContent=kind;staffName.textContent=title;staffMeta.replaceChildren();
    const names=notes.map(n=>n.name),list=names.join(' · ');
    if(notes.length===1){staffMeta.textContent=freqOf(midis[0]).toFixed(1)+' Hz';}
    else {const frag=document.createDocumentFragment();for(const n of notes){const tag=document.createElement('span');tag.className='pitch-chip'+(pedalOnly.has(n.m)?' on-pedal':'');tag.textContent=n.name;frag.append(tag);}staffMeta.append(frag);}
    staffMeta.title=list;liveSvg.setAttribute('aria-label',`${title}: ${list}`);
    countEl.textContent=`${notes.length} ${notes.length===1?'note':'notes'}`+(pedalOnly.size?` · ${pedalOnly.size} on pedal`:'');
    noteNameEl.textContent=shortName||(notes.length===1?names[0]:`${notes.length} notes`);noteNameEl.classList.remove('dim');
    noteFreqEl.textContent=notes.length===1?freqOf(midis[0]).toFixed(1)+' Hz':'';
    const fsHud=document.getElementById('fsStageHud');
    if(fsHud){fsHud.classList.remove('is-idle');document.getElementById('fsChordKind').textContent=kind;document.getElementById('fsChordName').textContent=title;document.getElementById('fsChordMeta').textContent=notes.length===1?freqOf(midis[0]).toFixed(1)+' Hz':list;}
  }

  /* =========================================================
     3. VISUAL + INPUT STATE
     ========================================================= */


  function paint(midi) {
    const on=liveNotes.has(midi)||audition.lit.has(midi)||player.lit.has(midi)||hwChannels.some(ch=>ch.down.has(midi));
    const el = byMidi.get(midi);
    if(el){el.classList.toggle('pressed',on);el.setAttribute('aria-pressed',String(on));}
  }

  function press(midi,velocity=.9){noteOn(midi,velocity);perfMidi(LOCAL_LANE,0x90,midi,midiVelocity(velocity));paint(midi);scheduleScoreSync();}
  function lift(midi){perfMidi(LOCAL_LANE,0x80,midi,0);noteOff(midi);paint(midi);scheduleScoreSync();}

  /* Treat every finger and computer key as an independent owner. This
     supports chords on a touch screen and releases aliases correctly. */
  const owners=new Map(), liveNotes=new Map(), pointers=new Set();
  function assign(token,midi,velocity=.92){
    const old=owners.get(token);
    if(old===midi)return;
    if(old!==undefined){
      owners.delete(token); const rec=liveNotes.get(old);
      if(rec){rec.count--;if(!rec.count){liveNotes.delete(old);lift(old);}}
    }
    if(midi===null)return;
    owners.set(token,midi);const rec=liveNotes.get(midi);
    if(rec)rec.count++;else{liveNotes.set(midi,{count:1,velocity});press(midi,velocity);}
  }
  keysEl.addEventListener('pointerdown',e=>{
    const key=e.target.closest('.key'); if(!key || (e.pointerType==='mouse' && e.button!==0))return;
    e.preventDefault();pointers.add(e.pointerId);try{keysEl.setPointerCapture(e.pointerId);}catch{}
    assign('p'+e.pointerId,+key.dataset.midi);
  });
  window.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const key=document.elementFromPoint(e.clientX,e.clientY)?.closest('.key');
    assign('p'+e.pointerId,key?+key.dataset.midi:null,.9);
  },{passive:true});
  const endPointer=e=>{if(pointers.delete(e.pointerId))assign('p'+e.pointerId,null);};
  window.addEventListener('pointerup',endPointer);window.addEventListener('pointercancel',endPointer);keysEl.addEventListener('lostpointercapture',endPointer);

  /* --- sustain pedal: Space (hold) OR the button (latch) ---- */
  const pedalBtn = document.getElementById("pedalLed");
  let spaceHeld = false, pedalLatched = false;

  const pedalStateEl = document.getElementById("pedalState");

  function reflectPedal(){
    const fromKeyboard=hwChannels.some(ch=>ch.pedal),on=pedal||fromKeyboard;
    pedalBtn.classList.toggle('active',on);pedalBtn.setAttribute('aria-pressed',String(on));
    pedalStateEl.textContent=pedal?'on':fromKeyboard?'MIDI':'off';
  }
  function updatePedal(){
    const before=pedal;pedal=spaceHeld||pedalLatched;reflectPedal();
    if(before&&!pedal){releaseSustained();for(const ch of hwChannels)if(!ch.pedal)liftHwDampers(ch);}
    if(before!==pedal){localPedalMidi();scheduleScoreSync();}
  }

  pedalBtn.addEventListener("click", () => {
    ensureAudio();
    pedalLatched = !pedalLatched;
    updatePedal();
    pedalBtn.blur();                      // keep Space for the pedal, not the button
  });

  /* --- computer keyboard ---------------------------------- */
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape' && document.body.classList.contains('piano-fullscreen') && !takeDialog.open){
      const fsEl=document.fullscreenElement||document.webkitFullscreenElement;
      if(!fsEl){e.preventDefault();syncFullscreenUI(false);return;}
    }
    if(takeDialog.open || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('select,textarea,input:not([type=range]),[contenteditable=true]'))return;
    const focused=e.target.closest?.('.key');
    if(focused){
      const m=Number(focused.dataset.midi), last=START_MIDI+KEY_COUNT-1;
      const to=({ArrowLeft:Math.max(START_MIDI,m-1),ArrowRight:Math.min(last,m+1),Home:START_MIDI,End:last})[e.key];
      if(to!==undefined){e.preventDefault();focused.tabIndex=-1;const dest=byMidi.get(to);dest.tabIndex=0;dest.focus({preventScroll:true});return;}
      if(e.key==='Enter'){e.preventDefault();if(!e.repeat)assign('k'+(e.code||e.key),m);return;}
    }
    if(e.code==='Space'){
      if(e.target.closest?.('button,input,summary'))return;
      e.preventDefault();if(!e.repeat){spaceHeld=true;updatePedal();} return;
    }
    if(typeof e.key!=='string')return;
    const m=byChar.get(e.key.toLowerCase()); if(m===undefined)return;
    e.preventDefault();if(e.target.closest?.('button,input[type=range]'))e.target.blur();
    if(!e.repeat)assign('k'+(e.code||e.key),m,.92);
  });
  window.addEventListener('keyup',e=>{
    if(e.code==='Space' && spaceHeld){e.preventDefault();spaceHeld=false;updatePedal();}
    if(e.key==='Meta'){for(const k of [...owners.keys()])if(k[0]==='k')assign(k,null);}
    const token='k'+(e.code||e.key); if(owners.has(token))assign(token,null);
  });
  function clearInputs(){
    spaceHeld=false;pedalLatched=false;updatePedal();
    for(const k of [...owners.keys()])assign(k,null);
    pointers.clear();
  }
  window.addEventListener('blur',clearInputs);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){clearInputs();stopAudition();if(player.playing)pauseRoll();}});

  /* =========================================================
     4. HUD CONTROLS
     ========================================================= */
  const volEl = document.getElementById("vol");
  volEl.addEventListener("input", () => {
    document.getElementById("volVal").textContent=volEl.value+"%";
    if (!ensureAudio()) return;
    master.gain.setTargetAtTime(volEl.value / 100, ctx.currentTime, 0.03);
    if(metro.bus)metro.bus.gain.setTargetAtTime(.52*volEl.value/100,ctx.currentTime,.015);
  });

  function makeToggle(id, bodyClass) {
    const btn = document.getElementById(id);
    btn.addEventListener("click", () => {
      const off = document.body.classList.toggle(bodyClass);
      btn.classList.toggle("on", !off);
      btn.setAttribute("aria-pressed", String(!off));
      btn.blur();
    });
  }
  makeToggle("noteBtn", "no-notes");
  makeToggle("hintBtn", "no-hints");
  // touch-only devices have no computer keyboard: start with letter hints hidden
  if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) {
    document.getElementById("hintBtn").click();
  }

  /* =========================================================
     5. RESPONSIVE SIZING
     ========================================================= */
  const wellEl = document.querySelector('.well');
  const keybedEl = document.querySelector('.keybed');
  const fsBtn = document.getElementById('fsBtn');
  const fsIcon = document.getElementById('fsIcon');
  const fsLabel = document.getElementById('fsLabel');

  function fit() {
    if (!wellEl) return;
    if (!document.body.classList.contains('piano-fullscreen')) {
      document.documentElement.style.removeProperty('--kh');
      const avail = (wellEl.clientWidth - 4) / 23.18;
      const kw = Math.max(7, Math.min(62, avail));
      document.documentElement.style.setProperty("--kw", kw.toFixed(2) + "px");
      // 37 keys get too narrow for lettering on a phone
      document.body.classList.toggle("narrow", kw < 21);
      return;
    }
    const fsHud = document.getElementById('fsStageHud');
    const hudH = (fsHud && getComputedStyle(fsHud).display !== 'none') ? Math.min(fsHud.offsetHeight, 96) + 8 : 0;
    const padX = Math.max(8, Math.min(36, wellEl.clientWidth * 0.02));
    const availW = Math.max(200, wellEl.clientWidth - padX * 2);
    const availH = Math.max(130, wellEl.clientHeight - hudH - 20);
    const isPortraitPhone = wellEl.clientWidth < 560 && wellEl.clientHeight > wellEl.clientWidth * 1.1;
    const kwByW = availW / 23.35;
    const kwByH = availH / (isPortraitPhone ? 7.2 : 5.45);
    const kw = Math.max(10, Math.min(118, kwByW, kwByH));
    const chromeV = kw * 1.65;
    const maxKhForScreen = Math.max(kw * 4.06, (availH - chromeV) / 0.92);
    const maxRatio = isPortraitPhone ? 11.5 : 6.3;
    const targetFrac = isPortraitPhone ? 0.56 : 0.72;
    const targetKh = Math.min(kw * maxRatio, Math.max(kw * 4.06, availH * targetFrac), maxKhForScreen);
    document.documentElement.style.setProperty("--kw", kw.toFixed(2) + "px");
    document.documentElement.style.setProperty("--kh", targetKh.toFixed(2) + "px");
    document.body.classList.toggle("narrow", kw < 21);
  }

  function syncFullscreenUI(active) {
    document.body.classList.toggle('piano-fullscreen', active);
    if (keybedEl) keybedEl.classList.toggle('is-fullscreen', active);
    if (fsBtn) {
      fsBtn.setAttribute('aria-pressed', String(active));
      fsBtn.title = active ? 'Exit full screen (Esc)' : 'Expand piano to full screen';
    }
    if (fsIcon) fsIcon.setAttribute('href', active ? '#i-compress' : '#i-expand');
    if (fsLabel) fsLabel.textContent = active ? 'Exit full screen' : 'Full screen';
    fit();
    requestAnimationFrame(fit);
    setTimeout(fit, 120);
  }

  async function toggleFullscreen() {
    const entering = !document.body.classList.contains('piano-fullscreen');
    if (entering) {
      syncFullscreenUI(true);
      const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
      if (req) {
        try { await req.call(document.documentElement); } catch {}
      }
    } else {
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) { try { await exit.call(document); } catch {} }
      }
      syncFullscreenUI(false);
    }
    fsBtn?.blur();
  }

  if (fsBtn) fsBtn.addEventListener('click', toggleFullscreen);
  const onNativeFullscreenChange = () => {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsEl && document.body.classList.contains('piano-fullscreen')) {
      syncFullscreenUI(false);
    } else {
      fit();
    }
  };
  document.addEventListener('fullscreenchange', onNativeFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onNativeFullscreenChange);
  if (window.ResizeObserver && wellEl) {
    new ResizeObserver(() => fit()).observe(wellEl);
  }

  fit();
  window.addEventListener("resize", fit);


  /* =========================================================
     6. MIDI IMPORT · SCHEDULED PLAYBACK · GRAND STAFF
     A tiny Standard MIDI File reader (format 0 & 1), a tempo-map
     aware scheduler that fires the same synth voices the keys use,
     and a stationary, bar-by-bar grand staff locked to the audio clock.
     ========================================================= */
  const MIDI_LO = START_MIDI, MIDI_HI = START_MIDI + KEY_COUNT - 1;
  const svgEl = document.querySelector(".staff-svg");

  /* ---------- 6a. file reader ---------- */
  function parseSMF(buffer) {
    const dv = new DataView(buffer);
    let p = 0;
    const u8  = () => dv.getUint8(p++);
    const u16 = () => { const v = dv.getUint16(p); p += 2; return v; };
    const u32 = () => { const v = dv.getUint32(p); p += 4; return v; };
    const tag = () => { let t = ""; for (let i = 0; i < 4; i++) t += String.fromCharCode(dv.getUint8(p++)); return t; };
    const vlq = () => { let v = 0, b; do { b = u8(); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };

    if (tag() !== "MThd") throw new Error("that file isn't a MIDI file");
    const hlen = u32();
    u16();                                   // format (0 or 1)
    const ntrks = u16();
    const division = u16();
    p = 8 + hlen;
    const ppq = (division & 0x8000) ? 480 : (division || 480);

    const evs = [];
    let order = 0;
    for (let tr = 0; tr < ntrks && p + 8 <= dv.byteLength; tr++) {
      if (tag() !== "MTrk") break;
      const len = u32();
      const end = Math.min(dv.byteLength, p + len);
      let tick = 0, running = 0;
      // A truncated or damaged track keeps every note read so far.
      try {
      while (p < end) {
        tick += vlq();
        let st = dv.getUint8(p);
        if (st & 0x80) { p++; running = st < 0xf0 ? st : 0; } else { st = running; }
        const hi = st & 0xf0;
        if (hi === 0x80 || hi === 0x90) {
          const note = u8(), vel = u8();
          evs.push({ tick, ord: order++, kind: (hi === 0x90 && vel > 0) ? "on" : "off", note, vel });
        } else if (hi === 0xa0 || hi === 0xb0 || hi === 0xe0) { p += 2; }
        else if (hi === 0xc0 || hi === 0xd0) { p += 1; }
        else if (st === 0xff) {
          const meta = u8(), mlen = vlq(), mstart = p;
          if (meta === 0x51 && mlen >= 3) {
            evs.push({ tick, ord: order++, kind: "tempo",
                       mpq: (dv.getUint8(p) << 16) | (dv.getUint8(p + 1) << 8) | dv.getUint8(p + 2) });
          } else if (meta === 0x58 && mlen >= 2) {
            evs.push({ tick, ord: order++, kind: "timesig",
                       num: dv.getUint8(p), den: 1 << dv.getUint8(p + 1) });
          } else if (meta === 0x03 && mlen) {
            let s = "";
            for (let i = 0; i < mlen; i++) s += String.fromCharCode(dv.getUint8(p + i));
            evs.push({ tick, ord: order++, kind: "name", text: s });
          }
          p = mstart + mlen;
        } else if (st === 0xf0 || st === 0xf7) { const bytes=vlq(); p+=bytes; }
        else { p = end; }
      }
      } catch (err) { if (!(err instanceof RangeError)) throw err; }
      p = end;
    }

    evs.sort((a, b) => a.tick - b.tick || a.ord - b.ord);

    let sec = 0, lastTick = 0, mpq = 500000;
    let timeSig = { num: 4, den: 4 }, title = "", sigSeen = false;
    const segs = [{ tick: 0, sec: 0, mpq: 500000 }];
    const open = new Map();
    const notes = [];

    for (const e of evs) {
      sec += (e.tick - lastTick) * (mpq / 1e6) / ppq;
      lastTick = e.tick;
      if (e.kind === "tempo") { mpq = e.mpq; segs.push({ tick: e.tick, sec, mpq }); }
      else if (e.kind === "timesig") { if (!sigSeen) { timeSig = { num: e.num, den: e.den }; sigSeen = true; } }
      else if (e.kind === "name") { if (!title) title = e.text; }
      else if (e.kind === "on") {
        if (!open.has(e.note)) open.set(e.note, []);
        open.get(e.note).push({ t: sec, vel: e.vel });
      } else if (e.kind === "off") {
        const st = open.get(e.note);
        if (st && st.length) {
          const n = st.shift();
          notes.push({ midi: e.note, t: n.t, dur: Math.max(0.06, sec - n.t), vel: n.vel });
        }
      }
    }
    for (const [midi, arr] of open)
      for (const n of arr) notes.push({ midi, t: n.t, dur: Math.max(0.2, sec - n.t), vel: n.vel });

    if (!notes.length) throw new Error("no notes in that file");
    notes.sort((a, b) => a.t - b.t);

    const duration = notes.reduce((m, n) => Math.max(m, n.t + n.dur), 0);
    const tickToSec = (tk) => {
      let s = segs[0];
      for (const g of segs) { if (g.tick <= tk) s = g; else break; }
      return s.sec + (tk - s.tick) * (s.mpq / 1e6) / ppq;
    };
    const barTicks = (timeSig.num * 4 / timeSig.den) * ppq;
    const barTimes = [];
    for (let k = 0; k < 4000; k++) {
      const t = tickToSec(k * barTicks);
      if (t > duration + 2) break;
      barTimes.push(t);
    }

    let bpmMpq = segs[0].mpq;
    for (const g of segs) if (g.tick === 0) bpmMpq = g.mpq;

    return { notes, duration, bpm: 6e7 / bpmMpq, timeSig, barTimes, title };
  }

  /* ---------- 6b. squeeze the piece into the 37 keys ---------- */
  function fitToRange(notes) {
    let best = 0, bestScore = -1;
    for (const sh of [0, -12, 12, -24, 24, -36, 36, -48, 48]) {
      let score = 0;
      for (const n of notes) { const m = n.midi + sh; if (m >= MIDI_LO && m <= MIDI_HI) score++; }
      if (score > bestScore) { bestScore = score; best = sh; }
    }
    const kept = [], drop = [];
    for (const n of notes) {
      const m = n.midi + best;
      if (m >= MIDI_LO && m <= MIDI_HI) kept.push({ midi: m, t: n.t, dur: n.dur, vel: n.vel });
      else drop.push(n);
    }
    return { notes: kept, shift: best, dropped: drop.length };
  }

  /* ---------- 6c. ENGRAVING ----------
     A miniature engraver. MIDI ticks become real notation: note values,
     dotted values, beams, ties, rests, accidentals, a key signature and
     proportionally spaced measures - laid out like a printed score. */

  const SP = 15, HALF = 7.5, GRID = 4;          // staff space / diatonic step / sixteenths per beat
  const GS = { x0: 30, right: 612, tBottom: 116, bBottom: 236, clefX: 44, keyX: 92 };
  const NH = { rx: 8.6, ry: 6.3 };              // note-head
  const BEAM_T = 6, BEAM_GAP = 9.5;             // beam thickness / separation
  const SHEET = { musicL: 132, barX: 118 };
  let gScroll = null, gPlayhead = null;

  const VALS = [
    { b: 4,     hollow: true,  stem: false, beams: 0, rest: "restWhole"   },
    { b: 2,     hollow: true,  stem: true,  beams: 0, rest: "restHalf"    },
    { b: 1,     hollow: false, stem: true,  beams: 0, rest: "restQuarter" },
    { b: 0.5,   hollow: false, stem: true,  beams: 1, rest: "restEighth"  },
    { b: 0.25,  hollow: false, stem: true,  beams: 2, rest: "rest16th"    },
    { b: 0.125, hollow: false, stem: true,  beams: 3, rest: "rest16th"    }
  ];

  const GLYPH = {
    sharp:   { d: "M97 46V189L50 177V277L97 290V486H128V298L195 314V509H226V322L275 333V234L226 220V77L275 89V-14L226 -26V-214H195V-34L128 -52V-247H97V-59L50 -71V32ZM195 70V214L128 197V54Z",   x0: 50, y0: -247, x1: 275, y1: 509, h: 40, ax: 162, ay: 120 },
    flat:    { d: "M50 615H81V225Q118 262 165 262Q197 262 223.0 240.5Q249 219 249 178Q249 146 230.0 119.0Q211 92 179 65L110 6Q91 -10 76.0 -25.5Q61 -41 50 -55ZM81 12Q107 40 125.0 63.5Q143 87 153 105Q164 124 169.5 140.0Q175 156 175 170Q175 198 162.0 210.5Q149 223 134 223Q118 223 102.5 211.5Q87 200 81 180Z",    x0: 50, y0: -55,  x1: 249, y1: 615, h: 40, ax: 150, ay: 190 },
    natural: { d: "M226 316V-221H195V-9L50 -46V486H83V279ZM197 84V212L81 183V56Z", x0: 50, y0: -221, x1: 226, y1: 486, h: 38, ax: 138, ay: 120 },
    restWhole:   { d: "M50 488V512H733V488H573V378H210V488Z",  x0: 50, y0: 378, x1: 733, y1: 512, w: 15 },
    restHalf:    { d: "M50 244V268H210V378H573V268H733V244Z",  x0: 50, y0: 244, x1: 733, y1: 378, w: 15 },
    restQuarter: { d: "M147 878 307 683Q257 624 230.0 581.0Q203 538 203 494Q203 457 227.0 416.5Q251 376 303 314L287 292Q243 320 205 320Q177 320 163.0 301.5Q149 283 149 257Q149 225 162.5 196.5Q176 168 199 142L186 123Q117 173 84.0 214.0Q51 255 51 303Q51 346 78.0 366.0Q105 386 143 386Q173 386 221 363V365L67 570Q168 659 168 736Q168 797 104 878Z",  x0: 51, y0: 123, x1: 307, y1: 878, h: 38 },
    restEighth:  { d: "M155 269 251 609Q230 590 203.5 582.0Q177 574 151 574Q108 574 79.0 597.0Q50 620 50 663Q50 691 70.0 710.5Q90 730 121 730Q150 730 168.5 711.5Q187 693 187 662Q187 640 177 623Q177 617 189 617Q244 617 294 703H312L191 269Z",  x0: 50, y0: 269, x1: 312, y1: 730, h: 24 },
    rest16th:    { d: "M155 147 251 487Q230 468 203.5 460.0Q177 452 151 452Q108 452 79.0 475.0Q50 498 50 541Q50 569 69.5 588.5Q89 608 121 608Q150 608 168.5 589.5Q187 571 187 540Q187 518 177 501Q177 495 189 495Q230 495 267 541L319 731Q298 712 271.5 704.0Q245 696 219 696Q176 696 147.0 719.0Q118 742 118 785Q118 813 138.0 832.5Q158 852 189 852Q219 852 237.0 833.0Q255 814 255 784Q255 774 252.0 763.5Q249 753 245 745Q245 739 257 739Q312 739 362 825H380L191 147Z", x0: 50, y0: 147, x1: 380, y1: 852, h: 35 }
  };

  const FLAG_D = "M0,0 C11,3 16,11 13.5,25 C9,12 5,6 0,3.5 Z";

  // key signatures: letters, staff positions (steps above the bottom line)
  const SHARP_LETTERS = "FCGDAEB", FLAT_LETTERS = "BEADGCF";
  const SHARP_PC = [6, 1, 8, 3, 10, 5, 0], FLAT_PC = [10, 3, 8, 1, 6, 11, 4];
  const KEY_SHARP_T = [8, 5, 9, 6, 3, 7, 4], KEY_SHARP_B = [6, 3, 7, 4, 1, 5, 2];
  const KEY_FLAT_T  = [4, 7, 3, 6, 2, 5, 1], KEY_FLAT_B  = [2, 5, 1, 4, 0, 3, 6];

  const MAJ_KEYS = [[0,0,0],[7,1,0],[2,2,0],[9,3,0],[4,4,0],[11,5,0],[6,6,0],[1,7,0],
                    [5,0,1],[10,0,2],[3,0,3],[8,0,4],[1,0,5],[6,0,6],[11,0,7]];
  const MIN_KEYS = [[9,0,0],[4,1,0],[11,2,0],[6,3,0],[1,4,0],[8,5,0],[3,6,0],[10,7,0],
                    [2,0,1],[7,0,2],[0,0,3],[5,0,4],[10,0,5],[8,0,7]];
  const TONIC_NAME = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
  const FLAT_NAME  = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","Bb","B"];
  const KS_MAJ = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
  const KS_MIN = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];

  /* ---------- helpers ---------- */

  function pickValue(len) {
    let best = null;
    for (const v of VALS) {
      const base = v.b * GRID;
      for (let d = 0; d <= 2; d++) {
        const units = d === 0 ? base : d === 1 ? base * 1.5 : base * 1.75;
        if (!Number.isInteger(units) || units > len) continue;
        if (!best || units > best.units || (units === best.units && d < best.dots))
          best = { units, dots: d, val: v };
      }
    }
    return best || { units: len, dots: 0, val: VALS[VALS.length - 1] };
  }

  function glyphAt(name, cx, cy, mode) {
    const G = GLYPH[name];
    const s = G.w ? G.w / (G.x1 - G.x0) : G.h / (G.y1 - G.y0);
    const tx = cx - s * (G.ax !== undefined ? G.ax : (G.x0 + G.x1) / 2);
    let ty;
    if (mode === "top") ty = cy + s * G.y1;
    else if (mode === "bottom") ty = cy + s * G.y0;
    else ty = cy + s * (G.ay !== undefined ? G.ay : (G.y0 + G.y1) / 2);
    const g = el("g", { transform: `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(5)} ${(-s).toFixed(5)})` });
    g.appendChild(el("path", { d: G.d, class: "m-glyph" }));
    return g;
  }

  function detectKey(notes) {
    const w = new Array(12).fill(0);
    for (const n of notes) w[n.midi % 12] += n.dur + 0.002;
    const corr = (a, b) => {
      const ma = a.reduce((x, y) => x + y, 0) / 12, mb = b.reduce((x, y) => x + y, 0) / 12;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < 12; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
      return (da && db) ? num / Math.sqrt(da * db) : 0;
    };
    let best = { score: -2, tonic: 0, minor: false };
    for (let t = 0; t < 12; t++) {
      const rot = new Array(12);
      for (let i = 0; i < 12; i++) rot[i] = w[(i + t) % 12];
      const cm = corr(rot, KS_MAJ), cn = corr(rot, KS_MIN);
      if (cm > best.score) best = { score: cm, tonic: t, minor: false };
      if (cn > best.score) best = { score: cn, tonic: t, minor: true };
    }
    const table = best.minor ? MIN_KEYS : MAJ_KEYS;
    const entry = table.find(e => e[0] === best.tonic) || table[0];
    const sharps = entry[1], flats = entry[2];
    const alt = new Map();
    for (let i = 0; i < sharps; i++) alt.set(SHARP_PC[i], "sharp");
    for (let i = 0; i < flats; i++) alt.set(FLAT_PC[i], "flat");
    const name = (flats > 0 ? FLAT_NAME : TONIC_NAME)[best.tonic];
    return { sharps, flats, alt, name: name + (best.minor ? " minor" : " major"), minor: best.minor };
  }

  function keyLetterType(letterIdx) {
    const k = player.key || { sharps: 0, flats: 0 };
    const L = "CDEFGAB";
    const s = SHARP_LETTERS.indexOf(L[letterIdx]);
    if (s >= 0 && s < k.sharps) return "sharp";
    const f = FLAT_LETTERS.indexOf(L[letterIdx]);
    if (f >= 0 && f < k.flats) return "flat";
    return null;
  }

  function measureIndexAt(pos) {
    const bars = player.barTimes;
    let at = 0;
    for (let i = 1; i < bars.length; i++) {
      if (bars[i] <= pos + 0.0001) at = i;
      else break;
    }
    return at;
  }

  function measureBounds(pos) {
    const index = measureIndexAt(pos);
    const start = player.barTimes[index] || 0;
    const fallback = Math.max(0.4, (60 / (player.bpm || 120)) * (player.timeSig.num || 4));
    const end = Math.max(start + 0.08, player.barTimes[index + 1] || Math.max(player.duration, start + fallback));
    return { index, start, end };
  }

  /* ---------- the staff furniture ---------- */

  function buildGrandStaff() {
    const root = document.getElementById("staffGrand");
    root.innerHTML = "";
    const add = (t, a, parent) => { const n = el(t, a); (parent || root).appendChild(n); return n; };

    add("path", { class: "brace",
      d: "M28 56 C19 62 21 104 19 138 Q18 146 13 146 Q18 146 19 154 C21 188 19 230 28 236" });

    for (let i = 0; i < 5; i++) {
      const cls = "gline" + (i === 2 ? " mid" : "");
      add("line", { class: cls, x1: GS.x0, y1: GS.tBottom - i * SP, x2: GS.right, y2: GS.tBottom - i * SP });
      add("line", { class: cls, x1: GS.x0, y1: GS.bBottom - i * SP, x2: GS.right, y2: GS.bBottom - i * SP });
    }

    const tPath = document.querySelector("#clefTreble path").getAttribute("d");
    const bPath = document.querySelector("#clefBass path").getAttribute("d");
    const cT = add("g", { transform: `translate(${GS.clefX} ${GS.tBottom - 2}) scale(0.06 -0.06)` });
    add("path", { d: tPath, fill: "#2b2419" }, cT);
    const cB = add("g", { transform: `translate(${GS.clefX} ${GS.bBottom - 6.3}) scale(0.06 -0.06)` });
    add("path", { d: bPath, fill: "#2b2419" }, cB);

    // key signature
    const key = player.key || { sharps: 0, flats: 0 };
    let x = GS.keyX;
    if (key.sharps) for (let i = 0; i < key.sharps; i++) {
      root.appendChild(glyphAt("sharp", x, GS.tBottom - KEY_SHARP_T[i] * HALF, "center"));
      root.appendChild(glyphAt("sharp", x, GS.bBottom - KEY_SHARP_B[i] * HALF, "center"));
      x += 15;
    }
    if (key.flats) for (let i = 0; i < key.flats; i++) {
      root.appendChild(glyphAt("flat", x, GS.tBottom - KEY_FLAT_T[i] * HALF, "center"));
      root.appendChild(glyphAt("flat", x, GS.bBottom - KEY_FLAT_B[i] * HALF, "center"));
      x += 13.5;
    }

    // time signature
    const tsX = x + 13;
    const num = player.timeSig.num || 4, den = player.timeSig.den || 4;
    for (const mid of [GS.tBottom - 2 * SP, GS.bBottom - 2 * SP]) {
      const a = add("text", { class: "time-signature", x: tsX, y: mid - SP / 2 + 6.5 });
      a.textContent = String(num);
      const b = add("text", { class: "time-signature", x: tsX, y: mid + SP / 2 + 6.5 });
      b.textContent = String(den);
    }

    SHEET.barX = tsX + 17;
    SHEET.musicL = SHEET.barX + 15;

    gScroll = add("g", { id: "scoreLayer" });
    gPlayhead = add("g", { id: "scorePlayhead" });
    add("line", { class: "playhead-glow", x1: 0, y1: 44, x2: 0, y2: 248 }, gPlayhead);
    add("line", { class: "playhead", x1: 0, y1: 44, x2: 0, y2: 248 }, gPlayhead);
  }

  /* ---------- laying out one measure ---------- */

  function layoutMeasure(mIdx) {
    const bt = player.barTimes;
    const start = bt[mIdx] !== undefined ? bt[mIdx] : 0;
    const end = bt[mIdx + 1] !== undefined ? bt[mIdx + 1] : Math.max(player.duration, start + 1);
    const beats = player.timeSig.num || 4;
    const den = player.timeSig.den || 4;
    const beatSec = (end - start) / beats;
    const gridSec = beatSec / GRID;
    const total = beats * GRID;

    // 1. raw segments - a note may begin in one bar and end in the next
    const raw = [];
    for (const n of player.notes) {
      const nEnd = n.t + n.dur;
      if (nEnd <= start + 1e-3 || n.t >= end - 1e-3) continue;
      let g0 = Math.round((Math.max(n.t, start) - start) / gridSec);
      let g1 = Math.round((Math.min(nEnd, end) - start) / gridSec);
      if (g1 <= g0) g1 = g0 + 1;
      g0 = Math.max(0, Math.min(g0, total - 1));
      g1 = Math.max(g0 + 1, Math.min(g1, total));
      raw.push({ midi: n.midi, g0, g1, tiePrev: n.t < start - 1e-3, tieNext: nEnd > end + 1e-3,
                 vel: n.vel, t: n.t, dur: n.dur });
    }

    // 2. written note-heads (values, dots, tie chains)
    const heads = [];
    for (const r of raw) {
      let g = r.g0, remain = r.g1 - r.g0, first = true;
      while (remain > 0) {
        const p = pickValue(remain), rest = remain - p.units;
        heads.push({ midi: r.midi, g, units: p.units, dots: p.dots, val: p.val,
                     tiePrev: first ? r.tiePrev : true, tieNext: rest > 0 || r.tieNext,
                     t: r.t, dur: r.dur, vel: r.vel, staff: r.midi < 60 ? 1 : 0 });
        g += p.units; remain = rest; first = false;
      }
    }

    // 3. chords - one stem per onset per staff
    const events = [], evMap = new Map();
    for (const h of heads) {
      const k = h.staff + ":" + h.g;
      let ev = evMap.get(k);
      if (!ev) { ev = { staff: h.staff, g: h.g, heads: [], notes: [] }; evMap.set(k, ev); events.push(ev); }
      if (!ev.heads.some(x => x.midi === h.midi)) { ev.heads.push(h); ev.notes.push(h); }
    }
    events.sort((a, b) => a.g - b.g);

    // 4. accidentals - they follow the key and last for the whole bar
    const stT = new Map(), stB = new Map();
    for (const ev of events) {
      const st = ev.staff ? stB : stT;
      const heads2 = ev.heads.slice().sort((a, b) => a.midi - b.midi);
      for (const h of heads2) {
        const pc = h.midi % 12, letter = LETTER_OF_PC[pc];
        const kt = keyLetterType(letter), black = BLACK_PC.has(pc);
        const cur = st.get(h.midi);
        let need = null;
        if (black) {
          const sym = kt === "flat" ? "flat" : "sharp";
          if (kt === sym) need = (cur && cur !== sym) ? sym : null;
          else need = sym;
          if (need) st.set(h.midi, need); else st.set(h.midi, sym);
        } else {
          if (kt) need = "natural";
          else need = (cur && cur !== "natural") ? "natural" : null;
          st.set(h.midi, need || "natural");
        }
        h.acc = need;
      }
    }


    // 5. proportional horizontal spacing
    const onsets = [];
    for (const ev of events) if (!onsets.length || onsets[onsets.length - 1] !== ev.g) onsets.push(ev.g);
    if (!onsets.length || onsets[0] !== 0) onsets.unshift(0);
    const widths = onsets.map((g, i) => (i + 1 < onsets.length ? onsets[i + 1] : total) - g);
    const musicL = SHEET.musicL, musicR = GS.right - 12;
    const avail = Math.max(120, musicR - musicL);
    const rawW = widths.map(w => Math.pow(Math.max(1, w), 0.55));
    const sumW = rawW.reduce((a, b) => a + b, 0) || 1;
    const px = rawW.map(r => r / sumW * avail);
    const MINW = 26;
    let deficit = 0;
    px.forEach((v, i) => { if (v < MINW) { deficit += MINW - v; px[i] = MINW; } });
    if (deficit > 0) {
      const donors = px.map(v => Math.max(0, v - MINW));
      const dsum = donors.reduce((a, b) => a + b, 0);
      if (dsum > 0) px.forEach((v, i) => { px[i] = v + donors[i] / dsum * deficit; });
    }
    // an accidental needs room of its own in front of the note
    for (const ev of events) {
      if (!ev.heads.some(h => h.acc)) continue;
      const i = onsets.indexOf(ev.g);
      if (i > 0) px[i - 1] += 16;
    }
    const totW = px.reduce((a, b) => a + b, 0);
    if (totW > avail) px.forEach((v, i) => { px[i] = v * avail / totW; });
    const xOf = new Map();
    let acc = musicL;
    onsets.forEach((g, i) => { xOf.set(g, acc); acc += px[i]; });
    for (const ev of events) ev.x = xOf.get(ev.g) || musicL;
    // any position on the grid can be located between the neighbouring notes
    const xAt = (g) => {
      if (xOf.has(g)) return xOf.get(g);
      let lo = -1, hi = -1;
      for (const og of onsets) { if (og <= g) lo = og; else { hi = og; break; } }
      if (lo < 0) return musicL;
      if (hi < 0) return xOf.get(lo) + px[onsets.indexOf(lo)];
      const f = (g - lo) / Math.max(1, hi - lo);
      return xOf.get(lo) + (xOf.get(hi) - xOf.get(lo)) * f;
    };

    // 6. stems, beam groups
    for (const ev of events) {
      const bottomLine = ev.staff ? GS.bBottom : GS.tBottom;
      const base = ev.staff ? BASS_BOTTOM : TREBLE_BOTTOM;
      const midY = bottomLine - 4 * HALF;
      ev.placed = ev.heads.map(h => ({
        h, step: stepOf(h.midi), y: bottomLine - (stepOf(h.midi) - base) * HALF, dx: 0
      })).sort((a, b) => a.y - b.y);
      let far = ev.placed[0];
      for (const p of ev.placed) if (Math.abs(p.y - midY) > Math.abs(far.y - midY)) far = p;
      ev.up = far.y > midY;
      ev.attachY = ev.up ? ev.placed[ev.placed.length - 1].y : ev.placed[0].y;
      let lvl = 0;
      for (const h of ev.heads) {
        if (h.tiePrev || h.dots > 0 || h.val.beams === 0) { lvl = 0; break; }
        lvl = Math.max(lvl, h.val.beams);
      }
      ev.beamLevel = lvl;
      ev.beamEls = [];
    }

    // beam groups break on the beat (or on the dotted beat in compound metres)
    let groupUnits = Math.max(1, GRID * (4 / den));
    if (den === 8 && beats % 3 === 0 && beats > 3) groupUnits = 6;
    const groups = [];
    const halfUnits = total % 2 === 0 ? total / 2 : groupUnits;
    for (const staff of [0, 1]) {
      let cur = null, curG = -1;
      for (const ev of events) {
        if (ev.staff !== staff) continue;
        const gi = Math.floor(ev.g / groupUnits);
        if (ev.beamLevel > 0 && cur && gi === curG) { cur.events.push(ev); continue; }
        if (cur && cur.events.length > 1) groups.push(cur);
        cur = ev.beamLevel > 0 ? { staff, events: [ev], up: ev.up } : null;
        curG = gi;
      }
      if (cur && cur.events.length > 1) groups.push(cur);
      // plain eighths are beamed across the half bar, the way a score does it
      for (let i = groups.length - 2; i >= 0; i--) {
        const a = groups[i], b = groups[i + 1];
        if (a.staff !== b.staff) continue;
        if (!a.events.every(e => e.beamLevel === 1) || !b.events.every(e => e.beamLevel === 1)) continue;
        if (b.events[0].g - a.events[0].g >= halfUnits) continue;
        if (b.events[0].g !== a.events[a.events.length - 1].g + a.events[a.events.length - 1].g) { /* keep */ }
        a.events = a.events.concat(b.events);
        groups.splice(i + 1, 1);
      }
    }
    for (const g of groups) {
      const ups = g.events.filter(e => e.up).length;
      g.up = ups * 2 >= g.events.length;
      for (const e of g.events) { e.up = g.up; e.group = g; }
      // recompute the attachment points for the shared direction
      for (const e of g.events) {
        e.attachY = e.up ? e.placed[e.placed.length - 1].y : e.placed[0].y;
      }
    }

    // 7. rests for the gaps
    const rests = [];
    for (const staff of [0, 1]) {
      const cov = [];
      for (const ev of events) if (ev.staff === staff)
        for (const h of ev.heads) cov.push([h.g, h.g + h.units]);
      cov.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const c of cov) {
        if (merged.length && c[0] <= merged[merged.length - 1][1])
          merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], c[1]);
        else merged.push([c[0], c[1]]);
      }
      let at = 0;
      const gaps = [];
      for (const m of merged) { if (m[0] > at) gaps.push([at, m[0]]); at = Math.max(at, m[1]); }
      if (at < total) gaps.push([at, total]);
      for (const [a, b] of gaps) {
        if (a === 0 && b >= total) {                 // an empty bar: one whole rest
          rests.push({ staff, g: 0, units: total, dots: 0, val: VALS[0], centred: true });
          continue;
        }
        let p0 = a;
        while (p0 < b) {
          let p1 = b;
          const nb = (Math.floor(p0 / GRID) + 1) * GRID;
          if (nb > p0 && nb < p1) p1 = nb;
          const p = pickValue(p1 - p0);
          rests.push({ staff, g: p0, units: p.units, dots: p.dots, val: p.val });
          p0 += p.units;
        }
      }
    }

    // 8. ties
    const hIndex = new Map(), hEnd = new Map();
    for (const h of heads) {
      hIndex.set(h.staff + ":" + h.midi + ":" + h.g, h);
      hEnd.set(h.staff + ":" + h.midi + ":" + (h.g + h.units), h);
    }
    const ties = [];
    for (const ev of events) for (const h of ev.heads) {
      const nxt = hIndex.get(h.staff + ":" + h.midi + ":" + (h.g + h.units));
      if (nxt) { ties.push({ from: h, to: nxt, staff: h.staff, ev }); continue; }
      if (h.tieNext) ties.push({ from: h, to: null, staff: h.staff, ev });
    }
    // a note that is carried over from the previous bar gets its tie back
    for (const ev of events) for (const h of ev.heads) {
      if (!h.tiePrev) continue;
      if (hEnd.get(h.staff + ":" + h.midi + ":" + h.g)) continue;
      ties.push({ from: null, to: h, staff: h.staff, ev, incoming: true });
    }

    return { start, end, beats, den, beatSec, gridSec, total, events, groups, rests, ties,
             onsets, xOf, xAt, mIdx };
  }

  /* ---------- drawing ---------- */

  function buildWindow(pos) {
    if (!gScroll) return;
    const mb = measureBounds(pos);
    player.measureStart = mb.start;
    player.measureEnd = mb.end;
    player.builtAt = mb.index;
    renderMeasure(mb.index);
  }


  function renderMeasure(mIdx) {
    const L = layoutMeasure(mIdx);
    player.layout = L;
    gScroll.innerHTML = "";
    player.glyphs = [];
    player.beamEls = [];

    // bar lines
    gScroll.appendChild(el("line", { class: "score-bar", x1: SHEET.barX, y1: GS.tBottom - 4 * SP,
      x2: SHEET.barX, y2: GS.bBottom }));
    const lastBar = mIdx >= player.barTimes.length - 1;
    gScroll.appendChild(el("line", { class: "score-bar end", x1: GS.right, y1: GS.tBottom - 4 * SP,
      x2: GS.right, y2: GS.bBottom }));
    if (lastBar) gScroll.appendChild(el("line", { class: "score-bar final", x1: GS.right - 5,
      y1: GS.tBottom - 4 * SP, x2: GS.right - 5, y2: GS.bBottom }));

    // caption
    const cap = el("text", { class: "measure-label", x: GS.x0 + 2, y: 34 });
    cap.textContent = "MEASURE " + (mIdx + 1);
    gScroll.appendChild(cap);
    const keyLbl = el("text", { class: "measure-key", x: GS.right, y: 34 });
    keyLbl.textContent = (player.key ? player.key.name : "") + "  ·  " +
      (player.timeSig.num || 4) + "/" + (player.timeSig.den || 4) +
      "  ·  \u2669 = " + Math.round(player.bpm || 120);
    gScroll.appendChild(keyLbl);

    // the notes
    for (const grp of L.groups) prepBeamGroup(grp);
    for (const ev of L.events) drawEvent(ev, L);

    // the beams
    for (const g of L.groups) drawBeamGroup(g, L);

    // the ties
    for (const t of L.ties) drawTie(t, L);

    // the rests
    for (const r of L.rests) drawRest(r, L);

    updatePlayhead(positionNow());
  }

  function drawEvent(ev, L) {
    const g = el("g", { class: "m-group" });
    const staff = ev.staff;
    const bottomLine = staff ? GS.bBottom : GS.tBottom;
    const base = staff ? BASS_BOTTOM : TREBLE_BOTTOM;
    const midY = bottomLine - 4 * HALF;
    const x = ev.x;
    const up = ev.up;

    // seconds in a chord are pushed to the other side of the stem
    const clusters = [];
    let cur = [ev.placed[ev.placed.length - 1]];
    for (let k = ev.placed.length - 2; k >= 0; k--) {
      if (ev.placed[k + 1].y - ev.placed[k].y < HALF * 1.05) cur.unshift(ev.placed[k]);
      else { clusters.push(cur); cur = [ev.placed[k]]; }
    }
    clusters.push(cur);
    for (const cl of clusters) {
      if (cl.length < 2) continue;
      cl.forEach((p, i) => {
        const away = up ? (i % 2 === 0) : (i % 2 === 1);
        if (away) p.dx = up ? -9.4 : 9.4;
      });
    }

    // accidentals get their own columns
    const accs = ev.placed.filter(p => p.h.acc);
    const cols = [];
    for (const p of accs) {
      let c = 0;
      while (c < cols.length && Math.abs(cols[c] - p.y) < 13) c++;
      cols[c] = p.y;
      p.accCol = c;
    }

    // note-heads, ledger lines, accidentals, dots
    for (const p of ev.placed) {
      const h = p.h;
      const cx = x + p.dx;

      if (p.step < base) for (let st = base - 2; st >= p.step; st -= 2)
        g.appendChild(el("line", { class: "m-ledger", x1: cx - 12.5, y1: bottomLine - (st - base) * HALF,
          x2: cx + 12.5, y2: bottomLine - (st - base) * HALF }));
      if (p.step > base + 8) for (let st = base + 10; st <= p.step; st += 2)
        g.appendChild(el("line", { class: "m-ledger", x1: cx - 12.5, y1: bottomLine - (st - base) * HALF,
          x2: cx + 12.5, y2: bottomLine - (st - base) * HALF }));

      if (h.acc) {
        const gw = h.acc === "natural" ? 10 : 12;
        const ax = cx - NH.rx - 7 - (p.accCol || 0) * 14 - gw / 2;
        g.appendChild(glyphAt(h.acc, ax, p.y, "center"));
      }

      const hollow = h.val.hollow && h.units >= h.val.b * GRID;
      const head=h.headEl=el("ellipse", {
        class: "m-note" + (hollow ? " open" : ""),
        cx, cy: p.y, rx: NH.rx, ry: NH.ry, transform: `rotate(-18 ${cx} ${p.y})`
      });g.appendChild(head);

      if (h.dots) {
        const dotY = ((p.step - base) % 2 === 0) ? p.y - HALF : p.y;
        for (let d = 0; d < h.dots; d++)
          g.appendChild(el("circle", { class: "m-dot", cx: cx + NH.rx + 6 + d * 6, cy: dotY, r: 2 }));
      }
    }

    // the stem
    let tipY = null;
    if (ev.heads.some(h => h.val.stem)) {
      const sx = x + (up ? NH.rx * 0.95 : -NH.rx * 0.95);
      ev.stemX = sx;
      if (ev.group) {
        tipY = ev.group.a + ev.group.b * sx;
      } else {
        let len = 3.4 * SP;
        if (up) { if (ev.attachY - len > midY) len = ev.attachY - midY + 8; }
        else { if (ev.attachY + len < midY) len = midY - ev.attachY + 8; }
        tipY = up ? ev.attachY - len : ev.attachY + len;
      }
      g.appendChild(el("line", { class: "m-stem", x1: sx, y1: ev.attachY, x2: sx, y2: tipY }));

      if (!ev.group && ev.beamLevel > 0) {
        for (let i = 0; i < ev.beamLevel; i++) {
          const oy = up ? tipY + i * (BEAM_T + 3) : tipY - i * (BEAM_T + 3);
          g.appendChild(el("path", { class: "m-flag", d: FLAG_D,
            transform: `translate(${sx} ${oy}) scale(1 ${up ? 1 : -1})` }));
        }
      }
    }

    gScroll.appendChild(g);
    const dur = Math.max.apply(null, ev.heads.map(h => h.dur));
    player.glyphs.push({ t: ev.heads[0].t, dur, el: g, notes: ev.heads, beams: ev.beamEls || [] });
    ev.glyph = g;
  }

  function beamPoly(x1, y1, x2, y2, up) {
    const d = up
      ? `M${x1} ${y1} L${x2} ${y2} L${x2} ${y2 + BEAM_T} L${x1} ${y1 + BEAM_T} Z`
      : `M${x1} ${y1} L${x2} ${y2} L${x2} ${y2 - BEAM_T} L${x1} ${y1 - BEAM_T} Z`;
    return el("path", { class: "m-beam", d });
  }

  function prepBeamGroup(grp) {
    const evs = grp.events, up = grp.up;
    const xs = evs.map(ev => ev.x + (up ? NH.rx * 0.95 : -NH.rx * 0.95));
    const att = evs.map(ev => ev.attachY);
    let b = 0;
    if (evs.length > 1) {
      const dx = xs[xs.length - 1] - xs[0];
      b = dx ? (att[att.length - 1] - att[0]) / dx : 0;
      b = Math.max(-0.2, Math.min(0.2, b));
    }
    const MINSTEM = 2.2 * SP, STEM = 3.4 * SP;
    let a = att[0] - (up ? STEM : -STEM) - b * xs[0];
    const lim = up
      ? Math.min.apply(null, att.map((y, i) => y - MINSTEM - b * xs[i]))
      : Math.max.apply(null, att.map((y, i) => y + MINSTEM - b * xs[i]));
    if (up ? a > lim : a < lim) a = lim;
    grp.a = a; grp.b = b; grp.xs = xs;
  }

  function drawBeamGroup(grp, L) {
    const evs = grp.events, up = grp.up;
    const xs = grp.xs;
    const a = grp.a, b = grp.b;
    const layer = el("g", { class: "m-beams" });
    const levels = evs.map(ev => ev.beamLevel);
    const maxL = Math.max.apply(null, levels);
    for (let lv = 1; lv <= maxL; lv++) {
      const off = (lv - 1) * (BEAM_T + BEAM_GAP - BEAM_T) * (up ? 1 : -1);
      let i = 0;
      while (i < evs.length) {
        if (levels[i] >= lv) {
          let j = i;
          while (j + 1 < evs.length && levels[j + 1] >= lv) j++;
          if (j > i) {
            const x1 = xs[i], x2 = xs[j];
            const p = beamPoly(x1, a + b * x1 + off, x2, a + b * x2 + off, up);
            layer.appendChild(p);
            for (let k = i; k <= j; k++) { evs[k].beamEls = evs[k].beamEls || []; evs[k].beamEls.push(p); }
          } else {
            const dir = (i + 1 < evs.length) ? 1 : -1;
            const x1 = xs[i];
            const x2 = x1 + dir * 13;
            const p = beamPoly(x1, a + b * x1 + off, x2, a + b * x2 + off, up);
            layer.appendChild(p);
            evs[i].beamEls = evs[i].beamEls || []; evs[i].beamEls.push(p);
          }
          i = j + 1;
        } else i++;
      }
    }
    gScroll.appendChild(layer);
    player.beamEls.push(...layer.childNodes);
  }

  function drawTie(t, L) {
    const ev = t.ev;
    const up = ev.up;
    const dir = up ? 1 : -1;
    let x1, y1, x2, y2;
    if (t.incoming) {
      const to = ev.placed.find(p => p.h === t.to);
      if (!to) return;
      x1 = SHEET.barX + 4; y1 = to.y;
      x2 = ev.x + to.dx - NH.rx - 3; y2 = to.y;
    } else {
      const from = ev.placed.find(p => p.h === t.from);
      if (!from) return;
      x1 = ev.x + from.dx + NH.rx + 3; y1 = from.y;
      if (t.to) {
        const ev2 = L.events.find(e => e.staff === t.from.staff && e.g === t.to.g);
        const p2 = ev2 && ev2.placed.find(p => p.h === t.to);
        if (!p2) return;
        x2 = ev2.x + p2.dx - NH.rx - 3; y2 = p2.y;
      } else {
        x2 = GS.right - 3; y2 = y1;
      }
    }
    const dx = Math.max(10, x2 - x1);
    const bulge = 4 + Math.min(14, Math.abs(y2 - y1) * 0.3 + dx * 0.07);
    const d = `M${x1} ${y1} C${x1 + dx * 0.3} ${y1 + dir * bulge} ${x1 + dx * 0.7} ${y2 + dir * bulge} ${x2} ${y2}`;
    const path = el("path", { class: "m-tie", d });
    (ev.glyph || gScroll).appendChild(path);
  }

  function drawRest(r, L) {
    const bottomLine = r.staff ? GS.bBottom : GS.tBottom;
    const midY = bottomLine - 2 * SP;
    const x = r.centred ? (SHEET.musicL + GS.right - 12) / 2 : L.xAt(r.g);
    const g = el("g", { class: "m-rest-group" });
    let mode = "center", cy = midY;
    if (r.val.b === 4) { mode = "top"; cy = midY - SP; }
    else if (r.val.b === 2) { mode = "bottom"; cy = midY; }
    g.appendChild(glyphAt(r.val.rest, x, cy, mode));
    if (r.dots) {
      const dotY = (r.val.b === 4) ? cy - 7.5 : (r.val.b === 2 ? cy + 7.5 : cy);
      for (let d = 0; d < r.dots; d++)
        g.appendChild(el("circle", { class: "m-dot", cx: x + 11 + d * 6, cy: dotY, r: 2 }));
    }
    gScroll.appendChild(g);
  }

  function updatePlayhead(pos) {
    const L = player.layout;
    if (!L || !gPlayhead) return;
    // the cursor sits on the note that is sounding, like a score would show it
    let x = null;
    for (const ev of L.events) {
      const sounding = ev.heads.some(h => pos >= h.t - 0.02 && pos < h.t + h.dur);
      if (sounding) { x = ev.x - 13; break; }
    }
    if (x === null) {
      const g = Math.floor((pos - L.start) / L.gridSec);
      for (const og of L.onsets) { if (og <= g) x = (L.xOf.get(og) || x) - 13; else break; }
    }
    if (x === null) x = SHEET.musicL - 13;
    gPlayhead.setAttribute("transform", `translate(${x.toFixed(2)} 0)`);
  }


  /* ---------- 6d. the player ---------- */
  const player = {
    notes: [], barTimes: [], glyphs: [], pps: 90, bpm: 120,
    duration: 0, playing: false, pos: 0, offset: 0, ctxStart: 0,
    nextIdx: 0, look: null, raf: 0, voices: new Set(), builtAt: -99, lit: new Set(),
    measureStart: 0, measureEnd: 0, timeSig: { num: 4, den: 4 }
  };

  const now2text = (t) => {
    t = Math.max(0, t || 0);
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return m + ":" + String(s).padStart(2, "0");
  };

  function positionNow() {
    return player.playing ? player.offset + (ctx.currentTime - player.ctxStart) : player.pos;
  }

  function scheduleAhead() {
    if (!player.playing || !ctx) return;
    const now = ctx.currentTime;
    const pos = positionNow();
    const horizon = pos + 0.25;
    while (player.nextIdx < player.notes.length && player.notes[player.nextIdx].t <= horizon) {
      const n = player.notes[player.nextIdx++];
      const when = player.ctxStart + (n.t - player.offset);
      const start=Math.max(now+.002,when), end=when+n.dur;
      if(end<=start+.002)continue;
      scheduleScoreNote(n,start,end);
    }
  }
  function scheduleScoreNote(n,start,end){
    const v=buildVoice(n.midi,Math.min(1,.42+(n.vel/127)*.62),start,true);
    if(v){journalScheduled(v,FILE_LANE,n.midi,n.vel,start,end);v.release(v.scoreRelease,end);player.voices.add(v);}
  }
  function retimbreRoll(){
    // Keep the clock, score position and held chord when the bank changes.
    const pos=positionNow(),t=ctx.currentTime+.004;let i=0;
    for(;i<player.notes.length && player.notes[i].t<pos;i++){
      const n=player.notes[i],end=n.t+n.dur;
      if(end>pos+.01)scheduleScoreNote(n,t,t+end-pos);
    }
    player.nextIdx=i;scheduleAhead();
  }
  function clearLit(){const old=player.lit;player.lit=new Set();old.forEach(m=>paint(m));scheduleScoreSync();}
  function killVoices(){player.voices.forEach(v=>v.cut(.04));player.voices.clear();clearLit();}

  function playRoll() {
    if (!ensureAudio() || !player.notes.length) return;
    if (player.playing) return;
    stopAudition();cancelAnimationFrame(player.raf);
    if (player.pos > player.duration - 0.08) player.pos = 0;
    player.offset = player.pos;
    player.ctxStart = ctx.currentTime + 0.09;
    player.nextIdx = player.notes.findIndex(n => n.t >= player.offset);
    if (player.nextIdx < 0) player.nextIdx = player.notes.length;
    player.playing = true;
    killVoices();
    player.look = setInterval(scheduleAhead, 25);
    scheduleAhead();
    document.getElementById("playBtn").innerHTML = "&#10074;&#10074;";
    document.getElementById("playBtn").classList.remove("main"); document.getElementById("playBtn").setAttribute("aria-label","Pause");
    frame();
  }

  function pauseRoll() {
    if (!player.playing) return;
    player.pos = positionNow();
    player.playing = false;
    clearInterval(player.look);cancelAnimationFrame(player.raf);
    killVoices();
    document.getElementById("playBtn").innerHTML = "&#9654;";
    document.getElementById("playBtn").classList.add("main"); document.getElementById("playBtn").setAttribute("aria-label","Play");
    updateTransport();
  }

  function stopRoll() {
    const was = player.playing;
    player.playing = false;
    clearInterval(player.look);cancelAnimationFrame(player.raf);
    killVoices();
    player.pos = 0;
    player.builtAt = -99;
    document.getElementById("playBtn").innerHTML = "&#9654;";
    document.getElementById("playBtn").classList.add("main"); document.getElementById("playBtn").setAttribute("aria-label","Play");
    if (gScroll) buildWindow(0);
    updateTransport();
  }

  function seekRoll(t) {
    const was = player.playing;
    if (was) { player.playing = false; clearInterval(player.look); cancelAnimationFrame(player.raf); killVoices(); }
    player.pos = Math.max(0, Math.min(player.duration, t));
    player.builtAt = -99;
    if (was) { player.offset = player.pos; player.ctxStart = ctx.currentTime + 0.06;
               player.nextIdx = player.notes.findIndex(n => n.t >= player.pos); if(player.nextIdx<0)player.nextIdx=player.notes.length;
               player.playing = true; player.look = setInterval(scheduleAhead, 25); scheduleAhead(); frame(); }
    else { if (gScroll) buildWindow(player.pos); }
    updateTransport();
  }

  function updateTransport() {
    const pos = player.playing ? positionNow() : player.pos;
    const pct = player.duration ? Math.min(100, (pos / player.duration) * 100) : 0;
    document.getElementById("tpFill").style.width = pct.toFixed(2) + "%";
    document.getElementById("tpTime").textContent = now2text(pos) + " / " + now2text(player.duration);
  }

  function frame() {
    if (!player.playing) { return; }
    player.pos = positionNow();
    const pos = player.pos;

    if (pos >= player.duration + 0.15) {
      player.playing = false;
      clearInterval(player.look);
      clearLit();
      player.pos = 0;
      player.builtAt = -99;
      document.getElementById("playBtn").innerHTML = "&#9654;";
      document.getElementById("playBtn").classList.add("main"); document.getElementById("playBtn").setAttribute("aria-label","Play");
      buildWindow(0);
      updateTransport();
      return;
    }

    if (measureIndexAt(pos) !== player.builtAt) buildWindow(pos);
    else updatePlayhead(pos);

    // highlight what is sounding right now
    const lit = new Set();
    if (player.beamEls) for (const b of player.beamEls) b.classList.remove("on");
    for (const gl of player.glyphs) {
      let on=false;
      for(const n of gl.notes){const active=pos>=n.t-.012 && pos<n.t+n.dur;
        if(active){lit.add(n.midi);on=true;} n.headEl?.classList.toggle('off',!active);}
      gl.el.classList.toggle('on',on);gl.el.classList.toggle('past',pos>=gl.t+gl.dur);
      if(on && gl.beams)for(const beam of gl.beams)beam.classList.add('on');
    }
    // diff the lit keys
    const previous=player.lit; player.lit=lit;
    let changed=lit.size!==previous.size;
    previous.forEach(m=>{if(!lit.has(m)){paint(m);changed=true;}});
    lit.forEach(m=>{if(!previous.has(m)){paint(m);changed=true;}});
    if(changed)scheduleScoreSync();

    updateTransport();
    player.raf = requestAnimationFrame(frame);
  }

  /* ---------- 6e. wiring ---------- */
  function loadMidiBuffer(buffer, fileName) {
    let data;
    try { data = parseSMF(buffer); }
    catch (err) { alert("Could not read that MIDI file — " + err.message + "."); return; }

    const fit = fitToRange(data.notes);
    if (!fit.notes.length) { alert("Every note in that file is outside this piano's 37-key range."); return; }

    stopRoll();
    player.notes = fit.notes;
    player.duration = player.notes.reduce((m, n) => Math.max(m, n.t + n.dur), 0) + 0.25;
    player.bpm = Math.max(30, Math.min(240, data.bpm || 120));
    player.pps = 44 * (player.bpm / 60);
    player.timeSig = data.timeSig || { num: 4, den: 4 };
    player.key = detectKey(player.notes);
    player.barTimes = data.barTimes;
    player.pos = 0;
    player.builtAt = -99;

    midiMode = true;
    sheetEl.classList.remove("idle");
    sheetEl.classList.add("midi");
    svgEl.setAttribute("viewBox", "0 0 640 300");
    buildGrandStaff();
    buildWindow(0);

    const bits = [];
    if (fit.shift) bits.push((fit.shift > 0 ? "+" : "") + fit.shift + " st");
    if (fit.dropped) bits.push(fit.dropped + " out of range");
    bits.push(Math.round(player.bpm) + " bpm");
    bits.push(player.notes.length + " notes");

    document.getElementById("tpName").textContent =
      (data.title || fileName || "midi").replace(/\.[^.]+$/, "") + "  ·  " + bits.join(" · ");
    document.getElementById("transport").classList.add("on");
    syncScore(true);updateTransport();
  }

  const midiFileInput = document.getElementById("midiFile");
  document.getElementById("midiBtn").addEventListener("click", () => midiFileInput.click());
  midiFileInput.addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) f.arrayBuffer().then(buf => loadMidiBuffer(buf, f.name)).catch((e) => { console.error(e); alert("Could not read that file."); });
    e.target.value = "";
  });

  document.getElementById("playBtn").addEventListener("click", () => {
    if (player.playing) pauseRoll(); else playRoll();
  });
  document.getElementById("stopBtn").addEventListener("click", stopRoll);
  document.getElementById("tpClose").addEventListener("click", () => {
    stopRoll();
    midiMode = false;
    sheetEl.classList.remove("midi");

    document.getElementById("transport").classList.remove("on");
    player.notes = [];player.barTimes = [];player.glyphs = [];player.beamEls = [];
    player.layout = null;player.duration = 0;player.pos = 0;player.builtAt = -99;
    if (gScroll) gScroll.innerHTML = "";
    updateTransport();
    syncScore(true);
  });
  document.getElementById("tpBar").addEventListener("click", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    seekRoll(((e.clientX - r.left) / r.width) * player.duration);
  });

  // drag & drop anywhere on the page
  ["dragenter", "dragover"].forEach(ev => window.addEventListener(ev, (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault(); document.body.classList.add("dragging");
    }
  }));
  ["dragleave", "drop"].forEach(ev => window.addEventListener(ev, (e) => {
    if (ev === "drop" && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      f.arrayBuffer().then(buf => loadMidiBuffer(buf, f.name)).catch((e) => { console.error(e); alert("Could not read that file."); });
    }
    if (ev === "drop" || e.target === document.documentElement) document.body.classList.remove("dragging");
  }));

  /* ── Patch selection + performance surface ─────────────────── */
  const get=id=>document.getElementById(id), two=n=>String(n).padStart(2,'0');
  const select=get('patchSelect');
  const fsSelect=get('fsPatchSelect');

  function populatePatchSelects() {
    for (const sel of [select, fsSelect]) {
      if (!sel) continue;
      sel.replaceChildren();
      for (const family of Object.keys(groups)) {
        const group = document.createElement('optgroup');
        group.label = family === 'Piano' ? 'Original instrument' : groups[family].label + ' · synth presets';
        BANK.forEach((p, i) => {
          if (p.group !== family) return;
          const o = document.createElement('option');
          o.value = i;
          o.textContent = two(i + 1) + '  ' + p.name;
          group.appendChild(o);
        });
        sel.appendChild(group);
      }
    }
  }

  for (const sel of [select, fsSelect]) {
    if (!sel) continue;
    let pointerSelect = false;
    sel.addEventListener('pointerdown', () => { pointerSelect = true; });
    sel.addEventListener('keydown', () => { pointerSelect = false; });
    sel.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === 'Escape') sel.blur(); });
    sel.addEventListener('change', () => { selectPatch(Number(sel.value)); if (pointerSelect) sel.blur(); });
  }

  function voicePrint(i) {
    const p=BANK[i], cycles=1.38+(i%5)*.33;
    if (!p) return;
    let paths='';
    // A program-specific, axonometric waveform study, drawn entirely inline.
    for(let row=0;row<29;row++) {
      const z=row/28; let d='';
      for(let step=0;step<=116;step++) {
        const u=step/116, x=12+u*222+z*35;
        const env=Math.sin(Math.PI*u)**1.28 * (.94+.06*Math.cos(z*6));
        const ph=u*cycles*2*Math.PI - z*1.8 + (i%7)*.51;
        const wave=Math.sin(ph)*.73 + Math.sin(ph*2.02+z*3.1+.4)*.23 + Math.sin(ph*(p.group==='Keys'?5:3.1)-z)*.17;
        const y=62+z*58-49*env*wave;
        d+=(step?'L':'M')+x.toFixed(2)+' '+y.toFixed(2);
      }
      paths+=`<path d="${d}" fill="none" stroke="currentColor" stroke-opacity="${(.27+.64*z).toFixed(2)}" stroke-width="${row%7===0?1.25:.76}"/>`;
    }
    get('voicePrint').innerHTML=paths;
  }
  function showPatch(){
    const p=BANK[patchIndex], g=p?groups[p.group]:null;
    if(!p || !g) return;
    select.value=patchIndex;
    if(fsSelect) fsSelect.value=patchIndex;
    if(get('fsPatchNo')) get('fsPatchNo').textContent=two(patchIndex+1);
    if(get('fsPatchName')) get('fsPatchName').textContent=p.name;
    get('patchName').textContent=p.name; get('patchDesc').textContent=p.desc;
    get('patchFamily').textContent=p.family; get('patchType').textContent=g.label;
    get('patchNo').textContent=two(patchIndex+1); get('figNo').textContent=two(patchIndex+1);
    if(get('patchTotal')) get('patchTotal').textContent=' / '+BANK.length;
    if(get('bankCount')) get('bankCount').textContent=BANK.length;
    get('patchPanel').style.setProperty('--patch-ink',g.ink); voicePrint(patchIndex);
    get('patchAnnounce').textContent=`Patch ${patchIndex+1} of ${BANK.length}: ${p.name}, ${p.family}.`;
    const panel=get('patchPanel'); panel.classList.remove('changed'); void panel.offsetWidth; panel.classList.add('changed');
    const fsHud=get('fsStageHud');
    if(fsHud && fsHud.classList.contains('is-idle')) get('fsChordName').textContent=p.name;
  }
  function selectPatch(i){
    if(!presetsReady || i===patchIndex || !Number.isInteger(i) || !BANK[i]) return;
    stopAudition();
    for(const v of sounding) v.cut(.032); // includes scheduled notes and release tails
    if(rack) rack.close();
    heldVoices.clear(); sustained.clear(); player.voices.clear();
    patchIndex=i; takePatchChange(); showPatch();
    for(const [m,k] of liveNotes) noteOn(m,k.velocity); // do not strand held keys on a patch change
    retimbreHardware();
    if(player.playing) retimbreRoll();
    syncScore();
  }
  get('patchPrev').addEventListener('click',e=>{if(!BANK.length)return; selectPatch((patchIndex+BANK.length-1)%BANK.length); if(e.detail)get('patchPrev').blur();});
  get('patchNext').addEventListener('click',e=>{if(!BANK.length)return; selectPatch((patchIndex+1)%BANK.length); if(e.detail)get('patchNext').blur();});
  get('fsPatchPrev')?.addEventListener('click',e=>{if(!BANK.length)return; selectPatch((patchIndex+BANK.length-1)%BANK.length); if(e.detail)get('fsPatchPrev').blur();});
  get('fsPatchNext')?.addEventListener('click',e=>{if(!BANK.length)return; selectPatch((patchIndex+1)%BANK.length); if(e.detail)get('fsPatchNext').blur();});

  async function loadPresets() {
    try {
      const res = await fetch(PRESETS_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      groups = data.groups || {};
      BANK = Array.isArray(data.presets) ? data.presets : [];
      demos = data.demos || {};
      presetsReady = BANK.length > 0;
      populatePatchSelects();
      showPatch();
    } catch (err) {
      console.error('Failed to load BHAR Keys presets JSON:', err);
      get('patchDesc').textContent = 'Could not load ../json/bhar-keys.json. Serve the BHAR Music folder over HTTP (e.g. python -m http.server).';
    }
  }
  loadPresets();
  function setAudition(on){
    audition.active=on;
    for(const [kind,id,caption,icon,label] of [['patch','auditionBtn','auditionLabel','auditionIcon','Audition'],['chord','chordDemo','exampleLabel','chordExampleIcon','Try C major']]){
      const active=on && audition.kind===kind;get(id).setAttribute('aria-pressed',String(active));
      get(caption).textContent=active?'Stop':label;get(icon).setAttribute('href',active?'#i-stop':'#i-play');
    }
  }
  function stopAudition(cut=true){
    ++audition.serial; clearTimeout(audition.timer); setAudition(false);
    if(cut){for(const v of audition.voices) v.cut(.034); audition.voices.clear();}
    const old=audition.lit; audition.lit=new Set(); old.forEach(m=>paint(m));
    scheduleScoreSync();
  }
  async function playAudition(kind='patch'){
    if(!presetsReady || !BANK[patchIndex]) return;
    if(audition.active && audition.kind===kind){stopAudition();return;}
    stopAudition();
    if(player.playing) pauseRoll();
    if(!ensureAudio()) return;
    const ticket=audition.serial; audition.kind=kind; setAudition(true);scheduleScoreSync();
    if(ctx.state!=='running') {try{await ctx.resume();}catch{if(ticket===audition.serial)stopAudition();return;}}
    if(ticket!==audition.serial) return;
    const seq=kind==='chord'?[[60,0,1.85,.79],[64,0,1.85,.74],[67,0,1.85,.76]]:demos[BANK[patchIndex].group], start=ctx.currentTime+.045;
    if(!Array.isArray(seq)||!seq.length){stopAudition();return;}
    let end=0, prev=null;
    for(const [m,delay,dur,vel] of seq){
      const t=start+delay, v=buildVoice(m,vel,t,true,prev);
      if(v){journalScheduled(v,PREVIEW_LANE,m,midiVelocity(vel),t,t+dur);v.release(v.scoreRelease,t+dur);audition.voices.add(v);}
      prev=m;end=Math.max(end,delay+dur);
    }
    // Wake on note boundaries, even when a sandboxed preview throttles rAF.
    // The audio clock, not the timer, decides which notes are actually held.
    const edges=[...new Set(seq.flatMap(n=>[n[1],n[1]+n[2]]).concat(end+.06))].sort((a,b)=>a-b);
    const tick=()=>{
      if(ticket!==audition.serial) return;
      const t=ctx.currentTime-start;
      if(t>=end+.06){stopAudition(false);return;}
      const live=seq.filter(n=>t>=n[1]&&t<n[1]+n[2]), ns=new Set(live.map(n=>n[0]));
      const old=audition.lit; audition.lit=ns; old.forEach(m=>{if(!ns.has(m))paint(m);}); ns.forEach(m=>{if(!old.has(m))paint(m);});
      if(old.size!==ns.size||[...ns].some(m=>!old.has(m)))scheduleScoreSync();
      const next=edges.find(e=>e>t)??end+.06;
      audition.timer=setTimeout(tick,Math.max(5,(next-t)*1000));
    }; tick();
  }
  get('auditionBtn').addEventListener('click',e=>{playAudition('patch');if(e.detail)get('auditionBtn').blur();});
  get('chordDemo').addEventListener('click',e=>{playAudition('chord');if(e.detail)get('chordDemo').blur();});

  let meterRAF=0; const meterBuffer=new Uint8Array(256);
  function updateAudioState(){
    const on=ctx && ctx.state==='running'; get('status').classList.toggle('online',!!on);
    get('audioText').textContent=!AudioCtx?'Audio unavailable':on?'Audio online':'Audio standby';
    if(on && sounding.size) wakeMeter();
  }
  function wakeMeter(){
    if(meterRAF || !meterTap) return;
    const tick=()=>{
      meterTap.getByteTimeDomainData(meterBuffer);
      let energy=0; for(const v of meterBuffer)energy+=((v-128)/128)**2;
      const db=10*Math.log10(energy/meterBuffer.length+1e-12), n=Math.max(0,Math.min(9,Math.round((db+52)/49*9)));
      const bars=get('meter').children; for(let i=0;i<bars.length;i++) bars[i].classList.toggle('lit',i<n);
      if(ctx.state==='running' && (sounding.size||n>0))meterRAF=requestAnimationFrame(tick);
      else{meterRAF=0;for(const b of bars)b.classList.remove('lit');}
    }; meterRAF=requestAnimationFrame(tick);
  }
  updateAudioState();drawStaff();
  if(window.ResizeObserver)new ResizeObserver(drawStaff).observe(liveSvg.parentElement);
  else window.addEventListener('resize',drawStaff);

  /* ── USB / Web MIDI input routing (standard channel messages only) ──
     Never request SysEx, open outputs, or prompt on page load. One input
     is open at a time so a controller's DAW port can't double its notes. */
  const usb={access:null,requesting:false,session:0,route:null,pin:null,channel:-1,scanTimer:0,monitorQueued:false,lampTimer:0,last:''};
  const jack=get('usbToggle'),dock=get('usbDock'),portBox=get('usbInput'),channelBox=get('usbChannel');
  function portName(p){
    const name=(p.name||'MIDI input').trim(),make=(p.manufacturer||'').trim();
    return make&&!name.toLowerCase().includes(make.toLowerCase())?`${make} ${name}`:name;
  }
  function portOrder(p){
    const s=portName(p);
    return (/mini\s*lab/i.test(s)?20:0)+(/\bmidi\b/i.test(s)?3:0)
      -(/\b(daw|ctrl|control|mcu|hui|mackie|din|thru|sync)\b|\b(?:midiin|port)\s*[2-9]\b/i.test(s)?80:0);
  }
  function setDock(open,returnFocus=false){dock.hidden=!open;jack.setAttribute('aria-expanded',String(open));if(open){get('usbEvent').textContent=usb.last||'—';}if(returnFocus)jack.focus({preventScroll:true});}
  function linkState(phase,badge,message,retry=''){
    jack.dataset.phase=phase;
    const name=phase==='online'?portName(usb.route.port):phase==='pending'?'Connecting…':phase==='waiting'?'MIDI waiting':phase==='issue'?'MIDI setup':'Connect MIDI';
    get('usbTriggerName').textContent=name;
    jack.title=phase==='online'?`${name} · MIDI input settings`:'Connect or configure a USB MIDI keyboard';
    jack.setAttribute('aria-label',phase==='online'?`MIDI input: ${name}. Show or hide settings.`:name);
    get('usbBadge').textContent=badge;get('usbMessage').textContent=message;
    get('usbRoute').hidden=!usb.access;channelBox.disabled=phase!=='online';
    get('usbDisconnect').hidden=!usb.access&&!usb.requesting;get('usbDisconnect').textContent=usb.requesting?'Cancel':'Disconnect';
    get('usbRetry').hidden=!retry;if(retry)get('usbRetry').textContent=retry;
    get('usbPanic').hidden=phase!=='online';
  }
  function resetMonitor(text='—'){
    clearTimeout(usb.lampTimer);usb.lampTimer=0;
    jack.classList.remove('receiving');get('usbEvent').textContent=text;usb.last=text;
  }
  function activity(text){
    // High-rate controllers (pitch bend, mod wheel, sustain) land here.
    // Coalesce to one monitor write per animation frame instead of one
    // DOM write per MIDI message — and do no DOM work at all while the
    // dock is collapsed, since nobody can see the monitor then.
    usb.last=text;
    if(usb.monitorQueued)return;
    usb.monitorQueued=true;
    requestAnimationFrame(()=>{
      usb.monitorQueued=false;
      if(dock.hidden)return;
      const ev=get('usbEvent');
      if(ev.textContent!==usb.last)ev.textContent=usb.last;
      jack.classList.add('receiving');
      clearTimeout(usb.lampTimer);usb.lampTimer=setTimeout(()=>jack.classList.remove('receiving'),135);
    });
  }
  function receiveMidi(message,route){
    if(usb.route!==route || route.phase!=='open' || document.hidden)return;
    const b=message.data;if(!b||!b.length)return;
    if(b[0]===0xff){silenceHardware();resetMonitor('System reset');return;}
    // Each Web MIDI event contains one complete message. Ignore clock,
    // active sensing, SysEx, DAW transport and unassigned controllers.
    const command=b[0]&0xf0,index=b[0]&15;
    if(![0x80,0x90,0xb0,0xe0].includes(command)||b.length!==3||(b[1]&128)||(b[2]&128))return;
    if(usb.channel!==-1 && usb.channel!==index)return;
    const ch=hwChannels[index],a=b[1],v=b[2],tag=` · ch ${index+1}`;
    if(command===0x90 && v){
      hwDown(ch,a,v/127);activity(`${noteName(a).replace('#','♯')} · vel ${v}${tag}`);
    }else if(command===0x80||command===0x90){
      hwUp(ch,a,true,command===0x80?v:0);activity(`${noteName(a).replace('#','♯')} off${tag}`);
    }else if(command===0xe0){
      perfMidi(index,0xe0,a,v,true);const signed=((v<<7)|a)-8192;ch.bend=signed/(signed<0?8192:8191);expressionChanged(ch);
      activity(`Bend ${(ch.bend*2).toFixed(2)} st${tag}`);
    }else if(a===64){hwPedal(ch,v>=64,v);activity(`Sustain ${v>=64?'on':'off'}${tag}`);}
    else if(a===1){perfMidi(index,0xb0,1,v,true);ch.mod=v/127;expressionChanged(ch);activity(`Mod ${v}${tag}`);}
    else if(a===120){silenceHardware([ch],false);activity(`All sound off${tag}`);}
    else if(a===123){for(const m of [...ch.down.keys()])hwUp(ch,m,false);scheduleScoreSync();activity(`All notes off${tag}`);}
    else if(a===121){perfMidi(index,0xe0,0,64);perfMidi(index,0xb0,1,0);ch.mod=ch.bend=0;expressionChanged(ch);hwPedal(ch,false);activity(`Controllers reset${tag}`);}
  }
  function closePort(p){try{const done=p.close?.();if(done?.catch)done.catch(()=>{});}catch{}}
  function dropRoute(){
    const r=usb.route;usb.route=null;
    if(r){if(r.port.onmidimessage===r.handler)r.port.onmidimessage=null;closePort(r.port);}
    silenceHardware();resetMonitor();
  }
  function fillPorts(ports,best,target){
    const options=document.createDocumentFragment();
    options.append(new Option(best?`Automatic · ${portName(best)}`:'Automatic · no inputs','auto'));
    if(usb.pin&&!target){const offline=new Option(`${usb.pin.name} (offline)`,'id:'+usb.pin.id);offline.disabled=true;options.append(offline);}
    for(const p of ports)options.append(new Option(portName(p),'id:'+p.id));
    portBox.replaceChildren(options);portBox.value=usb.pin?'id:'+usb.pin.id:'auto';portBox.disabled=!ports.length;
    if(!channelBox.options.length){channelBox.add(new Option('All channels','-1'));for(let i=0;i<16;i++)channelBox.add(new Option(`Channel ${i+1}`,String(i)));}
    channelBox.value=String(usb.channel);
  }
  function routeError(r,message){
    if(usb.route!==r)return;r.phase='error';if(r.port.onmidimessage===r.handler)r.port.onmidimessage=null;
    silenceHardware();resetMonitor();linkState('issue','Port unavailable',message,'Retry port');
  }
  async function openPort(port){
    const r={port,phase:'opening',handler:null};usb.route=r;
    linkState('pending','Opening input',`Opening ${portName(port)}…`);
    try{
      // open() can itself fire statechange. The route object is installed
      // first, and an obsolete open is never allowed to bind a handler.
      if(port.open)await port.open();
      if(usb.route!==r){if(usb.route?.port!==port)closePort(port);return;}
      if(port.state==='disconnected'){scanPorts();return;}
      r.phase='open';r.handler=e=>receiveMidi(e,r);port.onmidimessage=r.handler;
      resetMonitor('Play a key');
      linkState('online','Connected','Play your keyboard. Velocity, sustain (CC64), pitch bend (±2 semitones) and modulation (CC1) are active.');
    }catch{routeError(r,`Could not open ${portName(port)}. Close any app using the port, choose a different input, or retry.`);}
  }
  function scanPorts(){
    const access=usb.access;if(!access)return;
    const ports=Array.from(access.inputs.values()).filter(p=>p.state!=='disconnected')
      .sort((a,b)=>portOrder(b)-portOrder(a)||portName(a).localeCompare(portName(b)));
    const first=ports[0]||null,current=usb.route?.port;
    const best=current&&ports.includes(current)&&portOrder(current)===portOrder(first)?current:first;
    // Keep a manually chosen port pinned. Some OSes assign a different ID
    // after replugging; only fall back by name when it is unambiguous.
    const matches=usb.pin?ports.filter(p=>portName(p)===usb.pin.name):[];
    const target=usb.pin?(ports.find(p=>p.id===usb.pin.id)||(matches.length===1?matches[0]:null)):best;
    if(target&&usb.pin)usb.pin={id:target.id,name:portName(target)};
    fillPorts(ports,best,target);
    if(target && usb.route?.port===target)return;
    if(usb.route)dropRoute();
    if(target){openPort(target);return;}
    linkState('waiting',usb.pin?'Input offline':'No keyboard yet',usb.pin?`${usb.pin.name} is offline. Reconnect it or choose another input.`:'Plug in a USB MIDI keyboard with a data cable. It will appear automatically. For a MiniLab, use its main MIDI port, not the DAW port.','Rescan');
  }
  function portsChanged(e,access){
    if(access!==usb.access || e?.port?.type==='output')return;
    const r=usb.route;
    if(r && r.port.state==='disconnected')dropRoute();
    else if(r && e?.port===r.port && r.phase==='open' && r.port.connection==='closed')routeError(r,'The MIDI port closed. Retry it or choose a different input.');
    clearTimeout(usb.scanTimer);usb.scanTimer=setTimeout(()=>{if(usb.access===access)scanPorts();},0);
  }
  const standaloneHelp='Open bhar-keys.html in its own desktop Chrome or Edge tab on HTTPS or localhost (for example, http://localhost:8000/bhar-keys.html).';
  async function enableMidi(){
    if(usb.requesting)return;
    if(usb.access){if(usb.route?.phase==='error')dropRoute();scanPorts();return;}
    const embedded=window.self!==window.top,policy=document.permissionsPolicy||document.featurePolicy;
    if(window.isSecureContext===false){linkState('issue','Secure page needed',`Web MIDI needs a secure page. ${standaloneHelp}`);return;}
    if(typeof navigator.requestMIDIAccess!=='function'){linkState('issue','Unavailable here',`This browser or preview does not expose Web MIDI. ${standaloneHelp}`);return;}
    if((embedded && window.origin==='null') || (policy?.allowsFeature && !policy.allowsFeature('midi'))){
      linkState('issue','MIDI access blocked',`This page or embedded preview blocks MIDI hardware access. ${standaloneHelp}`);return;
    }
    const session=++usb.session;usb.requesting=true;
    linkState('pending','Permission','Allow MIDI access in the browser prompt. Only keyboard input is used; no SysEx permission is requested.');
    try{
      // Both MIDI permission and audio unlock originate in the same click.
      const pending=navigator.requestMIDIAccess({sysex:false});ensureAudio();const access=await pending;
      if(session!==usb.session)return;
      usb.requesting=false;usb.access=access;access.onstatechange=e=>portsChanged(e,access);scanPorts();
    }catch(err){
      if(session!==usb.session)return;usb.requesting=false;
      const no=err?.name==='NotAllowedError'||err?.name==='SecurityError';
      linkState('issue',no?'Permission needed':'MIDI unavailable',no?(embedded?`This preview did not get MIDI permission. ${standaloneHelp}`:'MIDI access was not granted. Allow MIDI in this site’s browser permissions, then try again.'):'Could not start MIDI input. Check the USB data cable and your system’s MIDI devices, then try again.','Try again');
    }
  }
  function disconnectMidi(){
    ++usb.session;usb.requesting=false;clearTimeout(usb.scanTimer);
    if(usb.access)usb.access.onstatechange=null;
    usb.access=null;usb.pin=null;dropRoute();portBox.replaceChildren();
    linkState('off','Offline','MIDI input is off. Your on-screen and computer keys are still ready to play.','Connect MIDI');
  }
  jack.addEventListener('click',()=>{
    const opening=dock.hidden;setDock(opening);if(opening&&!usb.access&&!usb.requesting)enableMidi();
  });
  get('usbHide').addEventListener('click',()=>setDock(false,true));
  dock.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();setDock(false,true);}});
  get('usbDisconnect').addEventListener('click',()=>{disconnectMidi();setDock(false,true);});
  get('usbRetry').addEventListener('click',enableMidi);
  get('usbPanic').addEventListener('click',()=>{silenceHardware();resetMonitor('Notes released');});
  portBox.addEventListener('change',()=>{
    if(!usb.access)return;const p=portBox.value==='auto'?null:usb.access.inputs.get(portBox.value.slice(3));
    usb.pin=p?{id:p.id,name:portName(p)}:null;scanPorts();
  });
  channelBox.addEventListener('change',()=>{silenceHardware();usb.channel=Number(channelBox.value);resetMonitor('Play a key');});
  document.addEventListener('visibilitychange',()=>{if(document.hidden && usb.access){silenceHardware();resetMonitor();}});
  window.addEventListener('pagehide',()=>{if(usb.access||usb.requesting)disconnectMidi();});

  /* ── Take journal → Standard MIDI File (type 1, 480 PPQ) ──────────
     All timestamps are on the same AudioContext clock as the PCM tap.
     USB channels 0..15 keep their channels. Local keys, the score and
     auditions get separate tracks and, where possible, unused channels. */
  const LOCAL_LANE=16,FILE_LANE=17,PREVIEW_LANE=18,PPQ=480;
  function loggingTake(){return ['count','recording'].includes(recorder.phase)?recorder.current:null;}
  const midiVelocity=v=>Math.max(1,Math.min(127,Math.round(v*127)));
  function putMidi(t,lane,op,a,b,at,gesture=false){t.events[lane].push({at,op,a,b,gesture,order:t.order++});}
  function perfMidi(lane,op,a,b,gesture=false){const t=loggingTake();if(t)putMidi(t,lane,op,a,b,ctx.currentTime,gesture);}
  function localPedalMidi(){
    perfMidi(LOCAL_LANE,0xb0,64,pedal?127:0,true);
    if(loggingTake())for(let i=0;i<16;i++)perfMidi(i,0xb0,64,pedal||hwChannels[i].pedal?127:0);
  }
  function takePatchChange(){
    const t=loggingTake();if(!t)return;
    t.patches.push({at:ctx.currentTime,name:BANK[patchIndex]?.name||'Studio Piano'});
    // A change of patch silences old damper tails, but not held keys.
    for(const lane of [LOCAL_LANE,...hwChannels.map((_,i)=>i)])if(pedal||hwChannels[lane]?.pedal){perfMidi(lane,0xb0,64,0);perfMidi(lane,0xb0,64,127);}
  }
  function journalScheduled(v,lane,m,vel,start,end){
    const gate=v.takeGate={lane,m,vel,start,end};
    // A lookahead event is not a played event if its voice is cancelled
    // before the onset (seek, stop, patch change, or interrupted preview).
    const cut=v.cut;v.cut=function(...args){gate.end=Math.min(gate.end,ctx.currentTime);return cut.apply(v,args);};
    const t=loggingTake();if(t)t.scheduled.push(gate);
  }
  function seedTake(t){
    const at=ctx.currentTime,put=(l,op,a,b)=>putMidi(t,l,op,a,b,at);
    // Fold these snapshots and the count-in events into the downbeat at
    // export. A key released entirely before that downbeat is not exported.
    if(pedal)put(LOCAL_LANE,0xb0,64,127);
    for(const [m,k] of liveNotes)put(LOCAL_LANE,0x90,m,midiVelocity(k.velocity));
    for(const [m,v] of sustained)if(!v.dead){put(LOCAL_LANE,0x90,m,midiVelocity(v.velocity));put(LOCAL_LANE,0x80,m,0);}
    hwChannels.forEach((ch,i)=>{
      if(ch.pedal||pedal)put(i,0xb0,64,127);
      if(ch.mod)put(i,0xb0,1,Math.round(ch.mod*127));
      if(ch.bend){const n=8192+Math.round(ch.bend*(ch.bend<0?8192:8191));put(i,0xe0,n&127,n>>7);}
      for(const [m,k] of ch.down)put(i,0x90,m,midiVelocity(k.velocity));
      for(const [m,k] of ch.damped){put(i,0x90,m,midiVelocity(k.velocity));put(i,0x80,m,0);}
    });
    for(const set of [player.voices,audition.voices])for(const v of set)if(v.takeGate && v.takeGate.end>at)t.scheduled.push(v.takeGate);
    t.patches.push({at,name:BANK[patchIndex]?.name||'Studio Piano'});
  }
  function exportSMF(t){
    const first=t.from/t.rate,last=t.to/t.rate;
    // Convert wall-clock performance to musical ticks with the exact tempo
    // segments heard during the take. Ignore not-yet-played boundary edits.
    const map=t.grid.filter((s,i)=>i===0||s.at<last).map(s=>({...s,ticks:0}));
    for(let i=1;i<map.length;i++){const p=map[i-1];map[i].ticks=p.ticks+(map[i].at-p.at)*PPQ*1e6/p.mpq;}
    const tick=sec=>{const s=map[sectionIndex(map,sec)];return Math.max(0,Math.round(s.ticks+(sec-s.at)*PPQ*1e6/s.mpq));};
    const endTick=Math.max(1,tick(last)),u8=xs=>Uint8Array.from(xs),text=s=>new TextEncoder().encode(s);
    const vlq=n=>{let bytes=[n&127];while((n=Math.floor(n/128))>0)bytes.unshift((n&127)|128);return bytes;};
    const meta=(type,s)=>{const b=text(s);return [255,type,...vlq(b.length),...b];};
    const word=n=>[(n>>>8)&255,n&255],long=n=>[(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];
    function track(items){
      // Stable tie order retains note-off / retrigger pairs and snapshots.
      items.sort((a,b)=>a[0]-b[0]);const data=[];let prev=0;
      for(const [tk,bytes] of items){data.push(...vlq(tk-prev),...bytes);prev=tk;}
      data.push(...vlq(Math.max(0,endTick-prev)),255,47,0);
      return new Blob([text('MTrk'),u8(long(data.length)),u8(data)]);
    }
    // Derive (don't append to) the journal, so encoding it again is safe.
    const logs=t.events.map(l=>l.slice());let order=t.order;
    for(const g of t.scheduled){
      const a=Math.max(first,g.start),b=Math.min(last,g.end);if(!(b>a))continue;
      logs[g.lane].push({at:a,op:0x90,a:g.m,b:g.vel,order:order++},{at:b,op:0x80,a:g.m,b:0,order:order++});
    }
    const conductor=[[0,meta(3,'BHAR Keys / Take '+t.number)]];
    map.forEach((s,i)=>{const at=tick(s.at),p=map[i-1];
      if(!p||p.mpq!==s.mpq)conductor.push([at,[255,81,3,s.mpq>>16,(s.mpq>>8)&255,s.mpq&255]]);
      if(!p||p.num!==s.num||p.den!==s.den)conductor.push([at,[255,88,4,s.num,Math.log2(s.den),96/s.den,8]]);
    });
    let initial=t.patches[0]?.name||'BHAR Keys';for(const p of t.patches)if(p.at<=first)initial=p.name;
    conductor.push([0,meta(6,'Patch: '+initial)]);
    for(const p of t.patches)if(p.at>first&&p.at<last)conductor.push([tick(p.at),meta(6,'Patch: '+p.name)]);
    const tracks=[track(conductor)],busy=new Set();let notes=0;
    for(let lane=0;lane<t.events.length;lane++){
      const log=logs[lane];if(!log.length)continue;
      log.sort((a,b)=>a.at-b.at||a.order-b.order);
      const down=new Map(),damped=new Map();let sustain=false,mod=0,bend=8192;
      function apply(e){
        if(e.op===0x90){const v=down.get(e.a)||[];v.push(e.b);down.set(e.a,v);damped.delete(e.a);}
        else if(e.op===0x80){const v=down.get(e.a);if(v?.length){const vel=v.shift();if(!v.length)down.delete(e.a);if(sustain)damped.set(e.a,vel);}}
        else if(e.op===0xe0)bend=e.a|(e.b<<7);
        else if(e.op===0xb0){if(e.a===64){sustain=e.b>=64;if(!sustain)damped.clear();}else if(e.a===1)mod=e.b;else if(e.a===120){down.clear();damped.clear();}}
      }
      let i=0;while(i<log.length&&log[i].at<first)apply(log[i++]);
      const pending=[];if(sustain)pending.push([0,0xb0,64,127]);if(mod)pending.push([0,0xb0,1,mod]);if(bend!==8192)pending.push([0,0xe0,bend&127,bend>>7]);
      for(const [m,vel] of damped)pending.push([0,0x90,m,vel],[0,0x80,m,0]);
      for(const [m,vels] of down)for(const vel of vels)pending.push([0,0x90,m,vel]);
      for(;i<log.length&&log[i].at<=last;i++){const e=log[i];pending.push([Math.min(endTick,tick(e.at)),e.op,e.a,e.b]);apply(e);}
      for(const [m,vels] of down)for(let j=0;j<vels.length;j++)pending.push([endTick,0x80,m,0]);
      if(sustain)pending.push([endTick,0xb0,64,0]);if(bend!==8192)pending.push([endTick,0xe0,0,64]);if(mod)pending.push([endTick,0xb0,1,0]);
      const count=pending.reduce((n,e)=>n+(e[1]===0x90?1:0),0);if(!count&&!log.some(e=>e.gesture&&e.at>=first&&e.at<=last))continue;notes+=count;
      const channel=lane<16?lane:([0,1,2,3,4,5,6,7,8,10,11,12,13,14,15].find(c=>!busy.has(c))??0);busy.add(channel);
      const name=lane<16?'USB MIDI / channel '+(lane+1):lane===LOCAL_LANE?'Performance keyboard':lane===FILE_LANE?'MIDI file playback':'Patch audition';
      const items=[[0,meta(3,name)],[0,meta(4,initial)]];
      for(const [tk,op,a,b] of pending)items.push([tk,[op|channel,a,b]]);
      tracks.push(track(items));
    }
    const file=new Blob([text('MThd'),u8([0,0,0,6,0,1,...word(tracks.length),...word(PPQ)]),...tracks],{type:'audio/midi'});
    return {file,notes};
  }

  /* Raw post-compressor stereo PCM. Neither backend asks for a microphone.
     The capture branch produces silence at its output: the existing monitor
     path remains untouched and the performance is never doubled. */
  const WAV_RATE=48000,MAX_TAKE_SECONDS=600;
  const captureModule=`class TakeCapture extends AudioWorkletProcessor {
    constructor(options){super();const p=options.processorOptions;this.start=p.from;this.until=p.until;this.pcm=new Int16Array(8192);this.used=0;this.dead=false;
      this.port.onmessage=({data})=>{if(data.cancel){this.dead=true;return;}if(Number.isFinite(data.until)){this.until=Math.min(this.until,data.until);if(currentFrame>=this.until)this.finish();}};}
    flush(){if(!this.used)return;const data=this.used===this.pcm.length?this.pcm:this.pcm.slice(0,this.used);this.port.postMessage({at:this.at,pcm:data},[data.buffer]);this.used=0;this.pcm=new Int16Array(8192);}
    finish(){if(this.dead)return;this.flush();this.dead=true;this.port.postMessage({done:true});}
    process(inputs,outputs){if(this.dead)return false;const size=outputs[0][0].length,channels=inputs[0],a=channels[0],b=channels[1]||a;
      const lo=Math.max(0,this.start-currentFrame),hi=Math.min(size,this.until-currentFrame);
      for(let i=lo;i<hi;i++){if(!this.used)this.at=currentFrame+i;const L=Math.max(-1,Math.min(1,a?a[i]:0)),R=Math.max(-1,Math.min(1,b?b[i]:0));this.pcm[this.used++]=Math.round(L*(L<0?32768:32767));this.pcm[this.used++]=Math.round(R*(R<0?32768:32767));if(this.used===this.pcm.length)this.flush();}
      if(currentFrame+size>=this.until)this.finish();return !this.dead;}
  }registerProcessor('bhar-stereo-take',TakeCapture);`;
  let takeModulePromise=null;
  async function workletReady(){
    if(!ctx.audioWorklet || !window.AudioWorkletNode)return false;
    if(!takeModulePromise)takeModulePromise=(async()=>{
      let url;try{url=URL.createObjectURL(new Blob([captureModule],{type:'text/javascript'}));await ctx.audioWorklet.addModule(url);return true;}catch{return false;}finally{if(url)URL.revokeObjectURL(url);}
    })();return takeModulePromise;
  }
  const as16=x=>Math.round(Math.max(-1,Math.min(1,x))*(x<0?32768:32767));
  function createCapture(t,useWorklet){
    const nodes=[],edges=[];let node,marker,until=t.limit,finished=false,disposed=false,err=null,resolve;
    const done=new Promise(r=>{resolve=r;});
    const nodeOf=n=>(nodes.push(n),n),join=(a,b,...ports)=>{a.connect(b,...ports);edges.push([a,b]);};
    function packet(at,data){if(!disposed && data.length && at<until)t.pcm.push({at,data});}
    function finish(error=null){
      if(finished||disposed)return;finished=true;err=error;resolve();
      if(recorder.current===t && recorder.phase!=='finishing')queueMicrotask(()=>{
        if(recorder.current!==t||recorder.phase==='finishing')return;
        if(ctx.currentTime*t.rate<t.from)cancelTake('Audio capture stopped. Please try again.');
        else finishTake(error?'Audio capture was interrupted.':'Take length limit reached.',error?null:t.limit);
      });
    }
    function dispose(){
      if(disposed)return;disposed=true;
      if(node?.port){node.port.onmessage=null;try{node.port.postMessage({cancel:true});node.port.close();}catch{}}
      if(node){node.onprocessorerror=null;if('onaudioprocess' in node)node.onaudioprocess=null;}
      if(marker){try{marker.stop();}catch{}}
      // Disconnect only our branch from the meter, not the audible output.
      for(const [a,b] of edges){try{a.disconnect(b);}catch{}}for(const n of nodes){try{n.disconnect();}catch{}}
      resolve();
    }
    try{
      if(useWorklet){
        node=nodeOf(new AudioWorkletNode(ctx,'bhar-stereo-take',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:2,channelCountMode:'explicit',processorOptions:{from:t.from,until:t.limit}}));
        node.port.onmessage=({data})=>{if(data.pcm)packet(data.at,data.pcm);if(data.done)finish();};
        node.onprocessorerror=()=>finish('The audio processor stopped.');join(meterTap,node);
      }else{
        // Fallback for local files / previews that cannot load worklets.
        // A third, inaudible sample-clock gate marks the exact interval in
        // each input buffer, independent of main-thread callback latency.
        const split=nodeOf(ctx.createChannelSplitter(2)),merger=nodeOf(ctx.createChannelMerger(3));
        marker=nodeOf(ctx.createConstantSource());marker.offset.value=1;
        node=nodeOf(ctx.createScriptProcessor(2048,3,1));join(meterTap,split);join(split,merger,0,0);join(split,merger,1,1);join(marker,merger,0,2);join(merger,node);
        let cursor=t.from,seen=false;
        node.onaudioprocess=e=>{
          e.outputBuffer.getChannelData(0).fill(0);if(disposed||finished)return;
          const gate=e.inputBuffer.getChannelData(2),L=e.inputBuffer.getChannelData(0),R=e.inputBuffer.getChannelData(1);
          let a=0;while(a<gate.length&&gate[a]<.5)a++;let b=a;while(b<gate.length&&gate[b]>=.5)b++;
          if(b>a){const block=new Int16Array(2*(b-a));for(let i=a,k=0;i<b;i++){block[k++]=as16(L[i]);block[k++]=as16(R[i]);}packet(cursor,block);cursor+=b-a;seen=true;}
          if(cursor>=until || (seen&&b<gate.length) || (seen&&a===gate.length&&ctx.currentTime*t.rate>=until))finish();
        };
        marker.start(t.from/t.rate);marker.stop(t.limit/t.rate);
      }
      const mute=nodeOf(ctx.createGain());mute.gain.value=0;join(node,mute);join(mute,ctx.destination);
    }catch(e){dispose();throw e;}
    return {dispose,async stop(frame){
      until=Math.min(until,frame);
      if(!finished){if(marker){try{marker.stop(until/t.rate);}catch{}}else node.port.postMessage({until});}
      // Preserve the last complete buffers even if a device disappears or
      // the context is suspended before the backend can acknowledge stop.
      let timeout;await Promise.race([done,new Promise(r=>{timeout=setTimeout(r,1100);})]);clearTimeout(timeout);
      return err;
    }};
  }
  function normalizedPCM(t){
    const length=t.to-t.from,parts=[];let cursor=0,missing=0,received=0;
    const add=data=>{if(data.length){parts.push({offset:cursor,data});cursor+=data.length/2;}};
    function gap(frames){missing+=frames;while(frames>0){const n=Math.min(16384,frames);add(new Int16Array(n*2));frames-=n;}}
    for(const p of t.pcm){const at=p.at-t.from,lo=Math.max(0,cursor-at,-at),hi=Math.min(p.data.length/2,length-at);if(hi<=lo)continue;
      if(at+lo>cursor)gap(at+lo-cursor);add(p.data.subarray(lo*2,hi*2));received+=hi-lo;}
    if(!received)throw new Error('No audio buffers arrived. Your MIDI performance is still available.');
    if(cursor<length)gap(length-cursor);
    return {parts,length,missing};
  }
  function riffHeader(frames){
    const b=new ArrayBuffer(44),v=new DataView(b),txt=(p,s)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
    txt(0,'RIFF');v.setUint32(4,36+frames*4,true);txt(8,'WAVE');txt(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,WAV_RATE,true);v.setUint32(28,WAV_RATE*4,true);v.setUint16(32,4,true);v.setUint16(34,16,true);txt(36,'data');v.setUint32(40,frames*4,true);return b;
  }
  const littleEndian=new Uint8Array(Uint16Array.of(1).buffer)[0]===1;
  function le16(a){if(littleEndian)return a;const b=new ArrayBuffer(a.byteLength),v=new DataView(b);for(let i=0;i<a.length;i++)v.setInt16(i*2,a[i],true);return b;}
  async function exportWave(t){
    const {parts,length,missing}=normalizedPCM(t),frames=Math.max(1,Math.round(length*WAV_RATE/t.rate));
    const output=[riffHeader(frames)];
    if(t.rate===WAV_RATE){for(const p of parts)output.push(le16(p.data));}
    else{
      // Real resampling for a device/browser that requires its native rate.
      // A windowed-sinc polyphase filter also suppresses aliasing on 96k→48k.
      // Work in bounded chunks rather than allocating another whole float mix.
      const ratio=t.rate/WAV_RATE,R=16,P=256,T=R*2,cut=.96*Math.min(1,1/ratio),weights=new Float64Array(P*T);
      for(let p=0;p<P;p++){let sum=0;for(let k=0;k<T;k++){
        const d=k-(R-1)-p/P,z=Math.PI*cut*d,w=(Math.abs(z)<1e-9?1:Math.sin(z)/z)*cut*(.5+.5*Math.cos(Math.PI*d/R));
        weights[p*T+k]=w;sum+=w;
      }for(let k=0;k<T;k++)weights[p*T+k]/=sum;}
      let pi=0,yieldAt=performance.now();
      for(let out=0;out<frames;out+=16384){
        const n=Math.min(16384,frames-out),lo=Math.floor(out*ratio)-R+1,hi=Math.floor((out+n-1)*ratio)+R+1;
        const input=new Int16Array((hi-lo)*2),pcm=new Int16Array(n*2);
        while(pi<parts.length && parts[pi].offset+parts[pi].data.length/2<=lo)pi++;
        for(let j=pi;j<parts.length&&parts[j].offset<hi;j++){
          const {data,offset}=parts[j],a=Math.max(lo,offset),b=Math.min(hi,offset+data.length/2);
          input.set(data.subarray((a-offset)*2,(b-offset)*2),(a-lo)*2);
        }
        for(let i=0;i<n;i++){
          const pos=(out+i)*ratio,base=Math.floor(pos),w=Math.min(P-1,Math.floor((pos-base)*P))*T;
          let L=0,S=0,k0=(base-R+1-lo)*2;for(let k=0;k<T;k++){L+=input[k0++]*weights[w+k];S+=input[k0++]*weights[w+k];}
          pcm[2*i]=Math.max(-32768,Math.min(32767,Math.round(L)));pcm[2*i+1]=Math.max(-32768,Math.min(32767,Math.round(S)));
        }
        output.push(le16(pcm));if(performance.now()-yieldAt>18){await new Promise(r=>setTimeout(r,0));yieldAt=performance.now();}
      }
    }
    return {file:new Blob(output,{type:'audio/wav'}),gap:missing/t.rate};
  }

  /* ── Recorder: arm → four counts → record → choose a file ── */
  const recorder={phase:'idle',current:null,last:null,epoch:0,number:0,timer:0,deferred:false};
  const takeDialog=get('takeDialog'),takeListen=get('takeListen'),recBtn=get('recordBtn'),recState=get('recState');
  const minuteClock=s=>{s=Math.max(0,Math.floor(s));return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};
  const changeText=(e,v)=>{if(e.textContent!==v)e.textContent=v;};
  const inPreview=window.self!==window.top;get('takePreviewTip').hidden=!inPreview;
  /* Monitor clock. BPM always means quarter notes per minute. The lower
     signature number is the value of each click; the upper is the number
     per bar. Absolute audio-clock times keep both count-in and take on grid. */
  const CLOCK_EPS=1e-7,REGULAR='metronome',TAP_RESET_MS=3100,TAP_WINDOW=8;
  const tempoBox=get('metroTempo'),beatsBox=get('metroBeats'),unitBox=get('metroUnit'),tapBtn=get('tapTempo'),metroBtn=get('metroToggle');
  const units={2:'half',4:'quarter',8:'eighth',16:'sixteenth'};
  function metric(bpm,num,den){const mpq=Math.round(60000000/bpm);return {bpm,num,den,mpq,step:mpq/1000000*4/den};}
  const metro={cfg:metric(60,4,4),wanted:false,waiting:false,serial:0,running:false,bus:null,voices:new Set(),grid:null,cursor:0,timer:0,paintKey:'',error:'',taps:[],tapTimer:0,hitTimer:0,tapNote:''};
  const sectionAt=(at,c,beat=0)=>({...c,at,beat});
  function sectionIndex(grid,time){let lo=0,hi=grid.length-1;while(lo<hi){const m=Math.ceil((lo+hi)/2);if(grid[m].at<=time+CLOCK_EPS)lo=m;else hi=m-1;}return lo;}
  function nextPulse(grid,after){
    const i=sectionIndex(grid,after),s=grid[i],k=Math.max(0,Math.ceil((after-s.at-CLOCK_EPS)/s.step)),at=s.at+k*s.step;
    const next=grid[i+1];return next&&next.at<=at+CLOCK_EPS?{at:next.at,beat:next.beat,s:next}:{at,beat:(s.beat+k)%s.num,s};
  }
  const tempoLocked=()=>['arming','count','finishing'].includes(recorder.phase);
  function paintMetro(){
    const now=ctx?.currentTime??0,grid=metro.grid,live=metro.running&&grid&&now+CLOCK_EPS>=grid[0].at;
    const s=live?grid[sectionIndex(grid,now)]:metro.cfg,n=s.num;
    const beat=live?(s.beat+Math.max(0,Math.floor((now-s.at+CLOCK_EPS)/s.step)))%n:-1;
    const lock=tempoLocked(),count=recorder.phase==='count',later=grid&&((live&&grid.length>1)||recorder.phase==='recording')&&grid.at(-1).at>now+CLOCK_EPS;
    const state=metro.wanted?(metro.waiting?'starting':live?'on':'armed'):'off';
    if(lock&&metro.taps.length)clearTapState();
    const key=[state,n,s.den,beat,lock,count,later,metro.error,metro.tapNote,metro.cfg.bpm].join('|');if(key===metro.paintKey)return;metro.paintKey=key;
    const strip=get('beatStrip');if(strip.children.length!==n)strip.replaceChildren(...Array.from({length:n},()=>document.createElement('i')));
    Array.from(strip.children).forEach((x,i)=>x.classList.toggle('is-beat',i===beat));
    get('metroPanel').dataset.clock=state;changeText(get('metroPosition'),count&&!live?'Count-in':`Beat ${beat<0?'—':beat+1} / ${n}`);
    metroBtn.setAttribute('aria-pressed',String(metro.wanted));metroBtn.setAttribute('aria-label',metro.wanted?'Stop metronome':'Start metronome');
    changeText(get('metroToggleText'),metro.wanted?'Stop click':'Start click');get('metroIcon').setAttribute('href',metro.wanted?'#i-stop':'#i-play');
    for(const e of [tempoBox,beatsBox,unitBox,tapBtn])e.disabled=lock;
    get('tempoDown').disabled=lock||metro.cfg.bpm<=20;get('tempoUp').disabled=lock||metro.cfg.bpm>=300;
    changeText(get('metroNote'),metro.error||(lock&&recorder.phase!=='finishing'?'Tempo and meter unlock after the four-count.':metro.tapNote||(later?'New settings start on the next beat.':`One click per ${units[s.den]} note. Beat 1 is accented.`)));

  }
  function monitorLane(){
    if(metro.bus?.context===ctx)return metro.bus;
    const bus=metro.bus=ctx.createGain();bus.gain.value=.52*Number(volEl.value)/100;
    // Join only at the final output guard, downstream of PCM capture.
    bus.connect(outputGuard);
    ctx.addEventListener('statechange',()=>{if(ctx.state!=='running'&&(metro.wanted||metro.running))turnClickOff();});return bus;
  }
  function monitorClick(at,strong,step,owner){
    // Real mechanical wooden metronome: dry escapement clack (band-passed noise)
    // + tight stationary hardwood box resonances (no electronic pitch chirp).
    const bus=monitorLane(),env=ctx.createGain();
    const bodyLen=Math.min(strong?.038:.026,step*.45);
    const overLen=Math.min(strong?.026:.014,bodyLen*.75);
    const clackLen=Math.min(.009,bodyLen*.4);

    const osc=ctx.createOscillator(),bg=ctx.createGain();
    osc.type='sine';osc.frequency.setValueAtTime(strong?1480:880,at);
    bg.gain.setValueAtTime(.0001,at);bg.gain.linearRampToValueAtTime(strong?.62:.52,at+.0008);
    bg.gain.exponentialRampToValueAtTime(.002,at+bodyLen);bg.gain.linearRampToValueAtTime(0,at+bodyLen+.002);

    const tick=ctx.createOscillator(),tg=ctx.createGain();
    tick.type='sine';tick.frequency.setValueAtTime(strong?2560:1620,at);
    tg.gain.setValueAtTime(.0001,at);tg.gain.linearRampToValueAtTime(strong?.38:.22,at+.0006);
    tg.gain.exponentialRampToValueAtTime(.001,at+overLen);tg.gain.linearRampToValueAtTime(0,at+overLen+.002);

    const clack=ctx.createBufferSource();clack.buffer=getNoise();
    const bpf=ctx.createBiquadFilter(),cg=ctx.createGain();
    bpf.type='bandpass';bpf.frequency.setValueAtTime(strong?2600:1900,at);bpf.Q.setValueAtTime(2.6,at);
    cg.gain.setValueAtTime(.0001,at);cg.gain.linearRampToValueAtTime(strong?.95:.78,at+.0005);
    cg.gain.exponentialRampToValueAtTime(.002,at+clackLen);cg.gain.linearRampToValueAtTime(0,at+clackLen+.002);

    const rec={at,owner,osc,tick,clack,env};
    osc.connect(bg);bg.connect(env);
    tick.connect(tg);tg.connect(env);
    clack.connect(bpf);bpf.connect(cg);cg.connect(env);
    env.connect(bus);metro.voices.add(rec);
    clack.onended=()=>{clack.disconnect();bpf.disconnect();cg.disconnect();};
    tick.onended=()=>{tick.disconnect();tg.disconnect();};
    osc.onended=()=>{osc.disconnect();bg.disconnect();env.disconnect();metro.voices.delete(rec);};
    osc.start(at);osc.stop(at+bodyLen+.004);
    tick.start(at);tick.stop(at+overLen+.004);
    clack.start(at,0,clackLen+.004);
  }
  function cancelClicks(owner,from=-Infinity){for(const v of [...metro.voices])if(v.owner===owner&&v.at>=from-CLOCK_EPS){if(v.cancelling)continue;v.cancelling=true;const t=ctx.currentTime;v.env.gain.setValueAtTime(v.at>t?0:1,t);v.env.gain.linearRampToValueAtTime(0,t+.009);try{v.osc.stop(t+.01);}catch{}try{v.tick.stop(t+.01);}catch{}try{v.clack?.stop(t+.01);}catch{}}}
  function haltGuide(from=-Infinity){clearTimeout(metro.timer);metro.timer=0;metro.running=false;cancelClicks(REGULAR,from);}
  function parkGuide(){haltGuide();metro.grid=null;paintMetro();}
  function pumpGuide(){
    clearTimeout(metro.timer);metro.timer=0;if(!metro.running||!metro.wanted||!metro.grid)return;
    if(ctx.state!=='running'||document.hidden){turnClickOff();return;}
    // Timers only replenish a look-ahead queue. The oscillators, visual beat
    // position and recorded metadata all refer to the same audio-clock grid.
    const now=ctx.currentTime,horizon=now+.16;metro.cursor=Math.max(metro.cursor,now+.001);
    for(let i=0;i<12;i++){const p=nextPulse(metro.grid,metro.cursor);if(p.at>horizon)break;
      monitorClick(p.at,p.beat===0,p.s.step,REGULAR);metro.cursor=p.at+.0001;
    }
    paintMetro();metro.timer=setTimeout(pumpGuide,25);
  }
  function runGuide(after){metro.cursor=after;metro.running=true;pumpGuide();}
  function enableGuideForMode(){
    if(!metro.wanted||metro.waiting||metro.running||!ctx||ctx.state!=='running'||document.hidden||takeDialog.open||recorder.phase==='finishing'){paintMetro();return;}
    const t=recorder.current;if(t&&['count','recording'].includes(recorder.phase))metro.grid=t.grid;
    else metro.grid=[sectionAt(ctx.currentTime+.05,metro.cfg)];
    runGuide(Math.max(metro.grid[0].at,ctx.currentTime+.018));
  }
  function turnClickOff(){++metro.serial;metro.wanted=false;metro.waiting=false;haltGuide();metro.error='';if(!recorder.current)metro.grid=null;paintMetro();}
  async function toggleGuide(){
    if(metro.wanted){turnClickOff();return;}commitFields();
    const ticket=++metro.serial;metro.wanted=true;metro.waiting=true;metro.error='';paintMetro();let timer;
    try{
      if(!ensureAudio())throw new Error('Web Audio is unavailable in this browser.');
      if(ctx.state!=='running')await Promise.race([ctx.resume(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Audio is paused. Try Start click in its own browser tab.')),3000);})]);
      if(ticket!==metro.serial)return;monitorLane();metro.waiting=false;enableGuideForMode();
    }catch(e){if(ticket===metro.serial){turnClickOff();metro.error=e.message||'Could not start the click.';paintMetro();}}finally{clearTimeout(timer);}
  }
  function clearTapState(){clearTimeout(metro.tapTimer);clearTimeout(metro.hitTimer);metro.tapTimer=metro.hitTimer=0;metro.taps.length=0;metro.tapNote='';tapBtn.classList.remove('is-tapping','is-hit');}
  function resetTap(){if(!metro.taps.length&&!metro.tapNote)return;clearTapState();paintMetro();}
  function setMetric(bpm,num,den,fromTap=false){
    if(tempoLocked())return;
    if(!fromTap)clearTapState();
    if(!Number.isFinite(bpm))bpm=metro.cfg.bpm;
    bpm=Math.max(20,Math.min(300,Math.round(bpm)));num=Math.max(1,Math.min(16,Math.round(num)||4));if(![2,4,8,16].includes(+den))den=4;
    const cfg=metric(bpm,num,+den),old=metro.cfg;tempoBox.value=String(bpm);beatsBox.value=String(num);unitBox.value=String(den);metro.error='';
    if(old.bpm===bpm&&old.num===num&&old.den===+den){paintMetro();return;}metro.cfg=cfg;
    const grid=metro.grid;
    if(grid&&ctx){
      const after=ctx.currentTime+.023;
      // Merge fast edits aimed at the same boundary. Preserve committed
      // sections for MIDI export even if the audible click was switched off.
      while(grid.length>1 && grid.at(-1).at>=after-CLOCK_EPS)grid.pop();
      const next=nextPulse(grid,after),s=next.s,sameMeter=s.num===num&&s.den===+den;
      const changeAt=fromTap&&!recorder.current&&next.at-after>cfg.step?after+cfg.step:next.at;
      cancelClicks(REGULAR,changeAt);
      if(grid.length===1&&grid[0].at>=after-CLOCK_EPS)grid[0]=sectionAt(grid[0].at,cfg);
      else if(!sameMeter||bpm!==s.bpm)grid.push(sectionAt(changeAt,cfg,sameMeter?next.beat:0));
      if(!recorder.current&&grid.length>8)grid.splice(0,sectionIndex(grid,ctx.currentTime));
      if(metro.running){metro.cursor=Math.min(metro.cursor,changeAt);pumpGuide();}
    }
    paintMetro();
  }
  function tapTempo(){
    if(tempoLocked())return;
    const now=performance.now(),taps=metro.taps,last=taps.at(-1);
    if(last!==undefined&&now-last<110)return;
    if(last===undefined||now-last>TAP_RESET_MS)taps.length=0;
    else if(taps.length>=3){const prev=(last-taps[0])/(taps.length-1),dt=now-last;if(dt>prev*1.85||dt<prev*.54)taps.splice(0,taps.length-1);}
    taps.push(now);if(taps.length>TAP_WINDOW)taps.shift();
    tapBtn.classList.add('is-tapping','is-hit');
    clearTimeout(metro.hitTimer);metro.hitTimer=setTimeout(()=>tapBtn.classList.remove('is-hit'),115);
    clearTimeout(metro.tapTimer);metro.tapTimer=setTimeout(resetTap,TAP_RESET_MS);
    metro.error='';
    if(taps.length<2){metro.tapNote='Tap again in rhythm to set tempo…';paintMetro();return;}
    const bpm=Math.max(20,Math.min(300,Math.round(60000/((now-taps[0])/(taps.length-1)))));
    metro.tapNote=`Tap tempo · ${bpm} BPM (${taps.length} taps)`;
    setMetric(bpm,metro.cfg.num,metro.cfg.den,true);
  }
  const commitFields=()=>setMetric(tempoBox.valueAsNumber,+beatsBox.value,+unitBox.value);
  for(let n=1;n<=16;n++)beatsBox.add(new Option(String(n),String(n)));beatsBox.value='4';
  for(const e of [tempoBox,beatsBox,unitBox])e.addEventListener('change',commitFields);
  tempoBox.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();commitFields();tempoBox.blur();}else if(e.key==='Escape'){tempoBox.value=String(metro.cfg.bpm);tempoBox.blur();}});
  for(const e of [beatsBox,unitBox]){let pointer=false;e.addEventListener('pointerdown',()=>{pointer=true;});e.addEventListener('keydown',()=>{pointer=false;});e.addEventListener('change',()=>{if(pointer)e.blur();});e.addEventListener('keyup',x=>{if(x.key==='Enter'||x.key==='Escape')e.blur();});}
  for(const [id,by] of [['tempoDown',-1],['tempoUp',1]])get(id).addEventListener('click',e=>{setMetric(metro.cfg.bpm+by,metro.cfg.num,metro.cfg.den);if(e.detail)get(id).blur();});
  {let ptr=false,kbd=false;
    tapBtn.addEventListener('pointerdown',e=>{if(tapBtn.disabled||(e.pointerType==='mouse'&&e.button!==0))return;ptr=true;kbd=false;tapTempo();window.addEventListener('pointerup',()=>setTimeout(()=>{ptr=false;},0),{once:true});window.addEventListener('pointercancel',()=>{ptr=false;},{once:true});});
    tapBtn.addEventListener('keydown',e=>{if(tapBtn.disabled||(e.key!=='Enter'&&e.code!=='Space'))return;e.preventDefault();ptr=false;if(!e.repeat){kbd=true;tapTempo();setTimeout(()=>{kbd=false;},0);}});
    tapBtn.addEventListener('keyup',e=>{if(e.code==='Space'||e.key==='Enter')kbd=false;});
    tapBtn.addEventListener('click',e=>{if(ptr){ptr=false;tapBtn.blur();return;}if(kbd){kbd=false;return;}tapTempo();if(e.detail)tapBtn.blur();});
  }
  metroBtn.addEventListener('click',e=>{toggleGuide();if(e.detail)metroBtn.blur();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){resetTap();turnClickOff();}});window.addEventListener('pagehide',()=>{resetTap();turnClickOff();});
  function firstCountAt(){const ready=ctx.currentTime+.06;return metro.running&&metro.grid?nextPulse(metro.grid,ready).at:ready;}
  function countClicks(t){
    const start=t.grid[0].at-4*t.beat;
    // Hand over on an existing beat. The pre-roll owns exactly four clicks;
    // the first regular click, if enabled, is the take's own bar-one downbeat.
    haltGuide(start-.0001);metro.grid=t.grid;
    for(let i=0;i<4;i++)monitorClick(start+i*t.beat,i===0,t.beat,t);
    if(metro.wanted&&!metro.waiting)runGuide(t.grid[0].at);else paintMetro();
  }
  function quietCount(t){if(t)cancelClicks(t);}
  paintMetro();

  function takeUI(phase,status){
    recorder.phase=phase;const strip=get('recStrip');if(strip)strip.dataset.state=phase;paintMetro();
    const label=phase==='arming'||phase==='count'?'Cancel':phase==='recording'?'Stop & save':phase==='finishing'?'Preparing…':'Record';
    changeText(get('recordLabel'),label);recBtn.disabled=phase==='finishing';
    recBtn.setAttribute('aria-label',phase==='idle'?'Record performance':phase==='count'||phase==='arming'?'Cancel count-in':phase==='recording'?'Stop recording and choose a file format':'Preparing take');
    recBtn.title=phase==='idle'?'Record after four clicks at the selected tempo and beat unit. No microphone. Up to 10 minutes, depending on sample rate.':recBtn.getAttribute('aria-label');
    changeText(recState,status);const last=get('lastTake');last.hidden=!recorder.last;last.disabled=phase!=='idle';
    if(phase!=='count')for(const lamp of get('countLamps').children)lamp.className='';
    if(phase==='idle')changeText(get('takeClock'),'00:00');
  }
  function releaseTap(t){if(!t)return;quietCount(t);t.tap?.dispose();if(t.stateListener)ctx.removeEventListener('statechange',t.stateListener);}
  function cancelTake(message='Count-in cancelled'){
    if(recorder.phase==='finishing')return;
    ++recorder.epoch;clearTimeout(recorder.timer);const t=recorder.current,owns=t&&metro.grid===t.grid;
    if(owns)parkGuide();recorder.current=null;releaseTap(t);takeUI('idle',message);if(owns)enableGuideForMode();
  }
  function updateTakeClock(t){
    if(recorder.current!==t||!['count','recording'].includes(recorder.phase))return;
    const frame=Math.round(ctx.currentTime*t.rate);
    if(frame>=t.limit || t.order+t.scheduled.length*2>500000){finishTake(frame>=t.limit?'Take length limit reached.':'MIDI event limit reached.',Math.min(frame,t.limit));return;}
    if(frame<t.from){
      const beatsLeft=(t.from-frame)/(t.rate*t.beat),n=Math.min(4,Math.max(1,Math.ceil(beatsLeft))),waiting=(beatsLeft-4)*t.beat>.075;
      changeText(recState,waiting?'Waiting for next beat…':'Count in · '+n);Array.from(get('countLamps').children).forEach((p,i)=>p.className=waiting?'':i<4-n?'past':i===4-n?'now':'');
    }else{
      if(recorder.phase!=='recording'){quietCount(t);takeUI('recording',t.midiOnly?'Recording · MIDI only':'Recording');}
      const clockTxt=minuteClock((frame-t.from)/t.rate);
      changeText(get('takeClock'),clockTxt);
    }
    paintMetro();recorder.timer=setTimeout(()=>updateTakeClock(t),Math.max(15,Math.min(55,t.beat*200)));
  }
  async function startTake(){
    if(recorder.phase!=='idle'||takeDialog.open)return;
    commitFields();const token=++recorder.epoch;takeUI('arming','Preparing recorder…');takeListen.pause();
    try{
      if(!ensureAudio())throw new Error('Web Audio is unavailable in this browser.');
      if(ctx.state!=='running'){
        let wait;try{await Promise.race([ctx.resume(),new Promise((_,reject)=>{wait=setTimeout(()=>reject(new Error('Audio is paused. Click Record in a standalone browser tab.')),3500);})]);}finally{clearTimeout(wait);}
      }
      let timer;const worklet=await Promise.race([workletReady(),new Promise(r=>{timer=setTimeout(()=>r(false),1800);})]);clearTimeout(timer);
      if(token!==recorder.epoch)return;
      const cfg=metro.cfg,rate=ctx.sampleRate,from=Math.ceil((firstCountAt()+4*cfg.step)*rate);
      const t=recorder.current={number:recorder.number+1,date:new Date(),rate,from,beat:cfg.step,grid:[sectionAt(from/rate,cfg)],to:0,limit:from+Math.floor(Math.min(rate,WAV_RATE)*MAX_TAKE_SECONDS),events:Array.from({length:19},()=>[]),scheduled:[],patches:[],order:0,pcm:[]};
      try{try{t.tap=createCapture(t,worklet);}catch(e){if(!worklet)throw e;t.tap=createCapture(t,false);}}
      catch{t.midiOnly=true;} // A browser without either PCM backend can still preserve the performance.
      get('takeClock').title=`Elapsed time · this device can hold up to ${minuteClock((t.limit-t.from)/rate)} per take`;
      t.stateListener=()=>{if(ctx.state==='running'||recorder.current!==t)return;if(recorder.phase==='recording')finishTake('Recording stopped because audio was interrupted.');else if(recorder.phase==='count')cancelTake('Count-in interrupted.');};ctx.addEventListener('statechange',t.stateListener);
      takeUI('count','Count in · 4');seedTake(t);countClicks(t);updateTakeClock(t);
    }catch(e){if(token===recorder.epoch)cancelTake(e.message||'Cannot start the recorder here. Try a standalone browser tab.');}
  }
  function freeExport(x){if(!x)return;for(const u of [x.wavUrl,x.midUrl])if(u)URL.revokeObjectURL(u);}
  function takeStem(t){const d=t.date,z=n=>String(n).padStart(2,'0');return `BHAR Keys - Take ${two(t.number)} - ${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`;}
  async function finishTake(reason='',exactFrame=null){
    const t=recorder.current;if(!t||recorder.phase==='finishing')return;
    t.to=Math.min(t.limit,exactFrame??Math.round(ctx.currentTime*t.rate));
    if(t.to<=t.from){cancelTake();return;}
    clearTimeout(recorder.timer);quietCount(t);parkGuide();takeUI('finishing','Preparing your take…');
    let wav=null,mid=null,notes=0;const notices=reason?[reason]:[];
    try{const error=await t.tap?.stop(t.to);if(error)notices.push(error);}catch{notices.push('Audio capture was interrupted.');}finally{releaseTap(t);}
    try{const x=exportSMF(t);mid=x.file;notes=x.notes;}catch{notices.push('MIDI could not be encoded.');}
    if(t.midiOnly)notices.push('This browser could not capture audio. The MIDI performance is available.');
    else try{const x=await exportWave(t);wav=x.file;if(x.gap>.07)notices.push(`${x.gap.toFixed(2)} s of unavailable audio was filled with silence.`);}catch(e){notices.push(e.message||'WAV could not be encoded.');}
    t.pcm.length=t.events.length=t.scheduled.length=t.patches.length=0;
    recorder.current=null;
    if(!wav&&!mid){takeUI('idle','Could not prepare this take. Please try again.');enableGuideForMode();return;}
    const saved={number:t.number,name:takeStem(t),seconds:(t.to-t.from)/t.rate,notes,wavUrl:wav?URL.createObjectURL(wav):'',midUrl:mid?URL.createObjectURL(mid):'',notice:notices.join(' ')};
    takeListen.pause();takeListen.removeAttribute('src');takeListen.load();freeExport(recorder.last);recorder.last=saved;recorder.number=t.number;
    takeUI('idle',`Take ${two(t.number)} ready`);if(document.hidden)recorder.deferred=true;else showSaveTake();
  }
  function downloadNames(){
    const t=recorder.last;if(!t)return;
    const stem=(get('takeFilename').value.trim().replace(/\.(wav|midi?)$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').replace(/[. ]+$/g,'')||`BHAR Keys - Take ${two(t.number)}`).slice(0,100);
    get('saveWav').download=stem+'.wav';get('saveMidi').download=stem+'.mid';return stem;
  }
  function showSaveTake(){
    const t=recorder.last;if(!t||recorder.phase!=='idle')return;
    parkGuide();recorder.deferred=false;get('exportIndex').textContent='/ '+two(t.number);
    get('exportStats').textContent=`${minuteClock(t.seconds)}.${Math.floor((t.seconds%1)*10)} · ${t.notes} note${t.notes===1?'':'s'}`;
    get('takeFilename').value=t.name;downloadNames();
    for(const [id,url] of [['saveWav',t.wavUrl],['saveMidi',t.midUrl]]){const a=get(id);if(url){a.href=url;a.removeAttribute('aria-disabled');a.tabIndex=0;}else{a.removeAttribute('href');a.setAttribute('aria-disabled','true');a.tabIndex=-1;}}
    takeListen.hidden=!t.wavUrl;if(t.wavUrl&&takeListen.getAttribute('src')!==t.wavUrl)takeListen.src=t.wavUrl;
    const notes=[];if(t.notice)notes.push(t.notice);if(!t.notes)notes.push('No note events were played during this take.');
    if(inPreview)notes.push('If this preview blocks downloads, use BHAR Keys in a standalone browser tab to record and save.');
    get('takeNotice').textContent=notes.join(' ');
    if(!takeDialog.open){if(typeof takeDialog.showModal==='function')takeDialog.showModal();else takeDialog.setAttribute('open','');}
    (t.wavUrl?get('saveWav'):get('saveMidi')).focus({preventScroll:true});
  }
  function closeSaveTake(){if(takeDialog.close)takeDialog.close();else{takeDialog.removeAttribute('open');takeListen.pause();enableGuideForMode();}get('lastTake').focus({preventScroll:true});}
  recBtn.addEventListener('click',e=>{
    if(recorder.phase==='idle')startTake();else if(recorder.phase==='arming')cancelTake('Recording cancelled');
    else if(recorder.phase==='count'&&ctx.currentTime*ctx.sampleRate<recorder.current.from)cancelTake();else if(recorder.phase!=='finishing')finishTake();
    if(e.detail)recBtn.blur();
  });
  get('lastTake').addEventListener('click',showSaveTake);get('takeDone').addEventListener('click',closeSaveTake);get('closeTake').addEventListener('click',closeSaveTake);
  takeDialog.addEventListener('close',()=>{takeListen.pause();enableGuideForMode();});
  get('takeFilename').addEventListener('input',()=>{if(recorder.last){recorder.last.name=get('takeFilename').value;downloadNames();}});
  for(const [id,format] of [['saveWav','WAV'],['saveMidi','MIDI']])get(id).addEventListener('click',e=>{
    const a=e.currentTarget;if(!a.hasAttribute('href')){e.preventDefault();return;}downloadNames();
    // A real, user-clicked Blob download, not a cross-origin picker or an
    // async synthetic click. Keep both files available if the user cancels.
    get('takeNotice').textContent=`${format} download requested. `+(inPreview?'Downloads depend on this preview’s permissions. ':'')+'You can also save the other format.';
  });
  takeListen.addEventListener('play',()=>{if(player.playing)pauseRoll();if(audition.active)stopAudition();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){if(recorder.phase==='recording')finishTake('Take stopped when the tab was hidden.');else if(['arming','count'].includes(recorder.phase))cancelTake('Count-in cancelled.');}
    else if(recorder.deferred)showSaveTake();
  });

  // Touch pointerdown may not carry activation on Android; pointerup does.
  // Keep listeners installed so a later gesture recovers from interruptions.
  ["pointerdown", "pointerup", "keydown", "touchend", "click"].forEach(ev =>
    window.addEventListener(ev, e => {if(e.isTrusted && (!ctx || ctx.state!=='running'))ensureAudio(true);}, {capture:true, passive:true})
  );
})();
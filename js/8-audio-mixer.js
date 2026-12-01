// BHAR 8-Track Mini DAW — Production Refresh (no mixer drawer)
// AudioEngine | TrackChannel | MarkerManager | UIManager + History + Keyboard UX
const CONFIG_URL = '../json/8-audio-mixer.json';
const pxPerBeat = 80;
let appConfig = null;

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const uid = () => Math.random().toString(36).slice(2,9);
const clamp = (v,a,b)=>Math.max(a,Math.min(b,v));
const mixHex=(a,b,t)=>{ const p=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)); const A=p(a),B=p(b); return '#'+A.map((v,i)=>Math.round(v+(B[i]-v)*t).toString(16).padStart(2,'0')).join(''); };
const gainToDb = g => g <= 0.0001 ? -Infinity : 20*Math.log10(g);
const formatDb = g => g<=0.001 ? '-∞ dB' : ((gainToDb(g)>0?'+':'')+gainToDb(g).toFixed(1)+' dB');
const toast = (msg, type='ok')=>{
  const stack=$('#toastStack');
  const el=document.createElement('div');
  el.className=`toast ${type}`;
  el.innerHTML=`<span>${type==='ok'?'✓':'⚠'}</span><span>${msg}</span>`;
  stack.appendChild(el);
  if(window.gsap) gsap.fromTo(el,{y:8, opacity:0},{y:0, opacity:1, duration:0.3, ease:'power3.out'});
  setTimeout(()=>{ if(window.gsap) gsap.to(el,{opacity:0, y:-6, duration:0.25, onComplete:()=>el.remove()}); else el.remove(); }, 2600);
};

// ---------- AudioEngine ----------
class AudioEngine {
  constructor(){
    this.ctx=null; this.masterGain=null; this.masterAnalyser=null;
    this.isPlaying=false; this.startTime=0; this.pauseTime=0; this.currentTime=0;
    this.bpm=120; this.timeSig='4/4'; this.beatsPerBar=4;
    this.loop=false; this.loopStart=0; this.loopEnd=8;
    this.metronomeOn=false; this.snap=true; this.gridDivision=1;
    this.raf=null; this.tracks=[]; this.masterVol=0.85; this.tickInterval=null;
  }
  async ensure(){
    if(!this.ctx){
      this.ctx=new (window.AudioContext||window.webkitAudioContext)({sampleRate:48000, latencyHint:'interactive'});
      this.masterGain=this.ctx.createGain(); this.masterGain.gain.value=this.masterVol;
      this.masterAnalyser=this.ctx.createAnalyser(); this.masterAnalyser.fftSize=256;
      this.masterGain.connect(this.masterAnalyser); this.masterAnalyser.connect(this.ctx.destination);
    }
    if(this.ctx.state==='suspended') await this.ctx.resume();
    return this.ctx;
  }
  getBeatDuration(){ return 60/this.bpm; }
  beatsToSec(b){ return b*this.getBeatDuration(); }
  secToBeats(s){ return s/this.getBeatDuration(); }
  formatBars(beats){
    const bpb=this.beatsPerBar;
    const bar=Math.floor(beats/bpb)+1;
    const beat=Math.floor(beats%bpb)+1;
    const tick=Math.floor((beats%1)*480);
    return `${String(bar).padStart(3,'0')}.${beat}.${String(tick).padStart(3,'0')}`;
  }
  play(){
    if(this.isPlaying) return;
    this.ensure().then(()=>{
      this.isPlaying=true;
      this.startTime=this.ctx.currentTime - this.pauseTime;
      this._startAllTracks();
      this._loopRaf();
      if(this.metronomeOn) this._startClick();
      $('#btnPlay').classList.add('playing');
      $('#btnPlay .icon-play').style.display='none';
      $('#btnPlay .icon-pause').style.display='block';
    });
  }
  pause(){
    if(!this.isPlaying) return;
    this.isPlaying=false;
    this.pauseTime=this.ctx.currentTime - this.startTime;
    this._stopAllTracks();
    cancelAnimationFrame(this.raf);
    this._stopClick();
    $('#btnPlay').classList.remove('playing');
    $('#btnPlay .icon-play').style.display='block';
    $('#btnPlay .icon-pause').style.display='none';
  }
  stop(){
    this.isPlaying=false;
    cancelAnimationFrame(this.raf);
    this._stopAllTracks(); this._stopClick();
    this.pauseTime=0; this.currentTime=0;
    $('#btnPlay').classList.remove('playing');
    $('#btnPlay .icon-play').style.display='block';
    $('#btnPlay .icon-pause').style.display='none';
    this._updateLCD(0); this._emitTime(0);
  }
  setMasterVol(v){ this.masterVol=v; if(this.masterGain) this.masterGain.gain.value=v; const el=$('#masterVolRead'); if(el) el.textContent=formatDb(v); }
  seek(sec){
    sec=Math.max(0,sec); this.currentTime=sec; this.pauseTime=sec;
    if(this.isPlaying){ this._stopAllTracks(); this.startTime=this.ctx.currentTime-sec; this._startAllTracks(); }
    else this._updateLCD(sec);
    this._emitTime(sec);
  }
  setBpm(v){
    const beats=this.secToBeats(this.isPlaying&&this.ctx? this.ctx.currentTime-this.startTime : this.pauseTime);
    this.bpm=clamp(v,40,240); this.seek(this.beatsToSec(beats));
  }
  _startAllTracks(){ const now=this.ctx.currentTime, off=this.pauseTime; this.tracks.forEach(t=>t.schedule(now, off)); }
  _stopAllTracks(){ this.tracks.forEach(t=>t.stopScheduled()); }
  _loopRaf(){
    const tick=()=>{
      if(!this.isPlaying) return;
      const cur=this.ctx.currentTime - this.startTime;
      this.currentTime=cur;
      if(this.loop && cur >= this.beatsToSec(this.loopEnd)){
        const loopLen=this.beatsToSec(this.loopEnd - this.loopStart);
        this.startTime += loopLen;
        this.pauseTime = this.loopStart * this.getBeatDuration();
        this.tracks.forEach(t=>{ t.stopScheduled(); t.schedule(this.ctx.currentTime, this.pauseTime); });
      }
      this._updateLCD(cur); this._emitTime(cur);
      this.raf=requestAnimationFrame(tick);
    };
    this.raf=requestAnimationFrame(tick);
  }
  _updateLCD(sec){
    const beats=this.secToBeats(sec);
    const bEl=$('#lcdBars'); if(bEl) bEl.textContent=String(Math.floor(beats/this.beatsPerBar)+1).padStart(3,'0');
    const m=Math.floor(sec/60), s=Math.floor(sec%60), ms=Math.floor((sec%1)*1000);
    const tEl=$('#lcdTime'); if(tEl) tEl.textContent=`${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${String(ms).padStart(3,'0')}`;
    const secPerBar=this.beatsPerBar*this.getBeatDuration();
    const bar=Math.floor(sec/secPerBar)+1;
    const posEl=$('#lcdPosInfo'); if(posEl) posEl.textContent=`Bar ${bar} • ${this.loop?'LOOP':'Free'} • ${this.bpm} BPM`;
  }
  _emitTime(sec){ document.dispatchEvent(new CustomEvent('daw:time', {detail:{sec}})); }
  _startClick(){
    if(this.tickInterval) clearInterval(this.tickInterval);
    const scheduleClick=(beat)=>{
      const osc=this.ctx.createOscillator(); const g=this.ctx.createGain();
      osc.frequency.value= beat%this.beatsPerBar===0 ? 1200 : 800;
      osc.connect(g); g.connect(this.masterGain);
      g.gain.setValueAtTime(0.5*(appConfig?.defaults?.metronomeVolume||0.4), this.ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime+0.08);
      osc.start(); osc.stop(this.ctx.currentTime+0.09);
    };
    const b0=this.secToBeats(this.isPlaying? this.ctx.currentTime-this.startTime : this.pauseTime);
    let last=b0<0.02? -1 : Math.floor(b0);
    this.tickInterval=setInterval(()=>{
      if(!this.isPlaying) return;
      const cb=Math.floor(this.secToBeats(this.ctx.currentTime - this.startTime)+0.001);
      if(cb!==last){ last=cb; scheduleClick(cb); }   // also fires when the loop wraps back
    }, 8);
  }
  _stopClick(){ if(this.tickInterval) clearInterval(this.tickInterval); this.tickInterval=null; }
  async bounce(durationSec=30){
    await this.ensure();
    const sr=48000, len=Math.ceil(durationSec*sr);
    const ctx=new OfflineAudioContext(2, len, sr);
    const master=ctx.createGain(); master.gain.value=this.masterVol; master.connect(ctx.destination);
    const anySolo=this.tracks.some(x=>x.solo);
    for(const tr of this.tracks){
      if(!tr.buffer || tr.muted || (anySolo && !tr.solo)) continue;
      const input=tr.buildOffline(ctx, master);
      for(const r of tr.regions){
        const when=engine.beatsToSec(r.startBeat); if(when>=durationSec) continue;
        const s=ctx.createBufferSource(); s.buffer=tr.buffer; s.connect(input);
        s.start(when, r.offsetSec||0, Math.min(r.durationSec||tr.buffer.duration, durationSec-when));
      }
    }
    return await ctx.startRendering();
  }
}
const engine=new AudioEngine();

// ---------- TrackChannel ----------
class TrackChannel {
  constructor(id,name,color){
    this.id=id; this.name=name; this.color=color;
    this.volume=0.82; this.pan=0; this.muted=false; this.solo=false;
    this.buffer=null; this.fileName=''; this.regions=[];
    this.fx={
      eq:{ hpFreq:30, hpQ:0.7, lowMidFreq:500, lowMidGain:0, lowMidQ:1, highMidFreq:2000, highMidGain:0, highMidQ:1, shelfFreq:8000, shelfGain:0, enabled:true },
      comp:{ enabled:false, threshold:-18, ratio:3, attack:0.012, release:0.12, knee:12, makeup:0 },
      drive:{ enabled:false, drive:0.4, tone:3500, mix:0.5 },
      delay:{ enabled:false, time:0.375, feedback:0.28, mix:0.22, highCut:6000, sync:'free' },
      reverb:{ enabled:false, preset:'Hall', decay:1.8, preDelay:0.02, mix:0.25 }
    };
    this.nodes={}; this.soloMuted=false; this.analyser=null;
  }
  async initNodes(){
    await engine.ensure();
    const ctx=engine.ctx;
    this.nodes.inputGain=ctx.createGain();
    this.nodes.faderGain=ctx.createGain(); this.nodes.faderGain.gain.value=this.volume;
    this.nodes.panner=ctx.createStereoPanner(); this.nodes.panner.pan.value=this.pan;
    this.nodes.hp=ctx.createBiquadFilter(); this.nodes.hp.type='highpass';
    this.nodes.lm=ctx.createBiquadFilter(); this.nodes.lm.type='peaking';
    this.nodes.hm=ctx.createBiquadFilter(); this.nodes.hm.type='peaking';
    this.nodes.hs=ctx.createBiquadFilter(); this.nodes.hs.type='highshelf';
    this.applyEq();
    this.nodes.comp=ctx.createDynamicsCompressor(); this.nodes.makeup=ctx.createGain(); this.applyComp();
    this.nodes.drive=ctx.createWaveShaper(); this.nodes.drive.curve=this._driveCurve(this.fx.drive.drive);
    this.nodes.driveTone=ctx.createBiquadFilter(); this.nodes.driveTone.type='lowpass'; this.nodes.driveTone.frequency.value=this.fx.drive.tone;
    this.nodes.driveDry=ctx.createGain(); this.nodes.driveWet=ctx.createGain();
    this.nodes.driveDry.gain.value=1-this.fx.drive.mix; this.nodes.driveWet.gain.value=this.fx.drive.mix;
    this.nodes.delay=ctx.createDelay(2.0); this.nodes.delay.delayTime.value=this.fx.delay.time;
    this.nodes.delayFb=ctx.createGain(); this.nodes.delayFb.gain.value=this.fx.delay.feedback;
    this.nodes.delayCut=ctx.createBiquadFilter(); this.nodes.delayCut.type='lowpass'; this.nodes.delayCut.frequency.value=this.fx.delay.highCut;
    this.nodes.delayMix=ctx.createGain(); this.nodes.delayMix.gain.value=this.fx.delay.mix;
    this.nodes.delayDry=ctx.createGain(); this.nodes.delayDry.gain.value=1-this.fx.delay.mix;
    this.nodes.reverb=ctx.createConvolver();
    this.nodes.reverbMix=ctx.createGain(); this.nodes.reverbMix.gain.value=this.fx.reverb.mix;
    this.nodes.reverbDry=ctx.createGain(); this.nodes.reverbDry.gain.value=1-this.fx.reverb.mix;
    this.nodes.preDelay=ctx.createDelay(1.0); this.nodes.preDelay.delayTime.value=this.fx.reverb.preDelay;
    this._genReverbIR(this.fx.reverb.preset);
    this.analyser=ctx.createAnalyser(); this.analyser.fftSize=256; this.analyser.smoothingTimeConstant=0.82;
    this._connectChain();
  }
  _connectChain(){
    const ctx=engine.ctx; if(!ctx) return;
    Object.values(this.nodes).forEach(n=>{try{n.disconnect()}catch{}});
    const chain=this.fx.eq.enabled!==false? [this.nodes.hp,this.nodes.lm,this.nodes.hm,this.nodes.hs] : [];
    chain.reduce((a,b)=>{a.connect(b); return b}, this.nodes.inputGain);
    let last=chain.length? chain[chain.length-1] : this.nodes.inputGain;
    if(this.fx.comp.enabled){ last.connect(this.nodes.comp); this.nodes.comp.connect(this.nodes.makeup); last=this.nodes.makeup; }
    if(this.fx.drive.enabled){
      const driveIn=ctx.createGain(); last.connect(driveIn);
      driveIn.connect(this.nodes.driveDry); driveIn.connect(this.nodes.drive);
      this.nodes.drive.connect(this.nodes.driveTone); this.nodes.driveTone.connect(this.nodes.driveWet);
      const driveOut=ctx.createGain(); this.nodes.driveDry.connect(driveOut); this.nodes.driveWet.connect(driveOut); last=driveOut;
    }
    if(this.fx.delay.enabled){
      const delIn=ctx.createGain(); last.connect(delIn);
      delIn.connect(this.nodes.delayDry); delIn.connect(this.nodes.delay);
      this.nodes.delay.connect(this.nodes.delayCut); this.nodes.delayCut.connect(this.nodes.delayFb); this.nodes.delayFb.connect(this.nodes.delay); this.nodes.delayCut.connect(this.nodes.delayMix);
      const delOut=ctx.createGain(); this.nodes.delayDry.connect(delOut); this.nodes.delayMix.connect(delOut); last=delOut;
    }
    if(this.fx.reverb.enabled){
      const revIn=ctx.createGain(); last.connect(revIn);
      revIn.connect(this.nodes.reverbDry); revIn.connect(this.nodes.preDelay);
      this.nodes.preDelay.connect(this.nodes.reverb); this.nodes.reverb.connect(this.nodes.reverbMix);
      const revOut=ctx.createGain(); this.nodes.reverbDry.connect(revOut); this.nodes.reverbMix.connect(revOut); last=revOut;
    }
    last.connect(this.nodes.panner); this.nodes.panner.connect(this.nodes.faderGain); this.nodes.faderGain.connect(this.analyser); this.analyser.connect(engine.masterGain);
  }
  applyEq(){ if(!this.nodes.hp) return; this.nodes.hp.frequency.value=this.fx.eq.hpFreq; this.nodes.hp.Q.value=this.fx.eq.hpQ; this.nodes.lm.frequency.value=this.fx.eq.lowMidFreq; this.nodes.lm.gain.value=this.fx.eq.lowMidGain; this.nodes.lm.Q.value=this.fx.eq.lowMidQ; this.nodes.hm.frequency.value=this.fx.eq.highMidFreq; this.nodes.hm.gain.value=this.fx.eq.highMidGain; this.nodes.hm.Q.value=this.fx.eq.highMidQ; this.nodes.hs.frequency.value=this.fx.eq.shelfFreq; this.nodes.hs.gain.value=this.fx.eq.shelfGain; }
  applyComp(){ if(!this.nodes.comp) return; this.nodes.comp.threshold.value=this.fx.comp.threshold; this.nodes.comp.ratio.value=this.fx.comp.ratio; this.nodes.comp.attack.value=this.fx.comp.attack; this.nodes.comp.release.value=this.fx.comp.release; this.nodes.comp.knee.value=this.fx.comp.knee; if(this.nodes.makeup) this.nodes.makeup.gain.value=Math.pow(10,(this.fx.comp.makeup||0)/20); }
  _driveCurve(a){ const n=1024, c=new Float32Array(n); for(let i=0;i<n;i++){ const x=(i/(n-1))*2-1; c[i]=Math.tanh(x*(1+a*8)); } return c; }
  updateDrive(){ if(!this.nodes.drive) return; this.nodes.drive.curve=this._driveCurve(this.fx.drive.drive); this.nodes.driveTone.frequency.value=this.fx.drive.tone; this.nodes.driveDry.gain.value=1-this.fx.drive.mix; this.nodes.driveWet.gain.value=this.fx.drive.mix; this._connectChain(); }
  updateDelay(){ if(!this.nodes.delay) return; let t=this.fx.delay.time; if(this.fx.delay.sync!=='free') t=engine.beatsToSec(parseFloat(this.fx.delay.sync)*4); this.nodes.delay.delayTime.value=t; this.nodes.delayFb.gain.value=this.fx.delay.feedback; this.nodes.delayCut.frequency.value=this.fx.delay.highCut; this.nodes.delayMix.gain.value=this.fx.delay.mix; this.nodes.delayDry.gain.value=1-this.fx.delay.mix; }
  _genReverbIR(presetName){
    const ctx=engine.ctx; if(!ctx) return;
    const presets=appConfig?.reverbPresets||{}; const p=presets[presetName]||{decay:2, damping:0.5, preDelay:0.02, mix:0.25};
    const dec=Math.max(0.1,this.fx.reverb.decay||p.decay), sr=ctx.sampleRate, len=Math.floor(sr*dec);
    const ir=ctx.createBuffer(2,len,sr); let seed=1337; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
    for(let ch=0;ch<2;ch++){ const d=ir.getChannelData(ch); for(let i=0;i<len;i++){ const t=i/sr; const env=Math.pow(1-t/dec,2)*Math.exp(-t*1.2); d[i]=(rnd()*2-1)*env*0.45; if(i>0) d[i]=d[i]*0.7 + d[i-1]*0.3*(p.damping||0.5); } }
    this.nodes.reverb.buffer=ir; this.nodes.preDelay.delayTime.value=this.fx.reverb.preDelay; this.nodes.reverbMix.gain.value=this.fx.reverb.mix; this.nodes.reverbDry.gain.value=1-this.fx.reverb.mix;
  }
  updateReverb(){ this._genReverbIR(this.fx.reverb.preset); this.nodes.reverbMix.gain.value=this.fx.reverb.mix; this.nodes.reverbDry.gain.value=1-this.fx.reverb.mix; this.nodes.preDelay.delayTime.value=this.fx.reverb.preDelay; this._connectChain(); }
  buildOffline(ctx, dest){
    const f=this.fx, g=v=>{ const n=ctx.createGain(); n.gain.value=v; return n; };
    const bq=(t,fr,ga,q)=>{ const b=ctx.createBiquadFilter(); b.type=t; b.frequency.value=fr; b.gain.value=ga; b.Q.value=q; return b; };
    const input=g(1); let last=input; const link=n=>{ last.connect(n); last=n; };
    if(f.eq.enabled!==false){ link(bq('highpass',f.eq.hpFreq,0,f.eq.hpQ)); link(bq('peaking',f.eq.lowMidFreq,f.eq.lowMidGain,f.eq.lowMidQ)); link(bq('peaking',f.eq.highMidFreq,f.eq.highMidGain,f.eq.highMidQ)); link(bq('highshelf',f.eq.shelfFreq,f.eq.shelfGain,1)); }
    if(f.comp.enabled){ const c=ctx.createDynamicsCompressor(); c.threshold.value=f.comp.threshold; c.ratio.value=f.comp.ratio; c.attack.value=f.comp.attack; c.release.value=f.comp.release; c.knee.value=f.comp.knee; link(c); link(g(Math.pow(10,(f.comp.makeup||0)/20))); }
    const wetDry=(mix,build)=>{ const dry=g(1-mix), wet=g(mix), out=g(1); last.connect(dry); dry.connect(out); build(wet); wet.connect(out); last=out; };
    if(f.drive.enabled){ const ws=ctx.createWaveShaper(); ws.curve=this._driveCurve(f.drive.drive); const lp=bq('lowpass',f.drive.tone,0,1); const src=last; wetDry(f.drive.mix, wet=>{ src.connect(ws); ws.connect(lp); lp.connect(wet); }); }
    if(f.delay.enabled){ const t=f.delay.sync!=='free'? engine.beatsToSec(parseFloat(f.delay.sync)*4) : f.delay.time; const d=ctx.createDelay(2); d.delayTime.value=Math.min(2,t); const fb=g(f.delay.feedback), cut=bq('lowpass',f.delay.highCut,0,1); const src=last; wetDry(f.delay.mix, wet=>{ src.connect(d); d.connect(cut); cut.connect(fb); fb.connect(d); cut.connect(wet); }); }
    if(f.reverb.enabled && this.nodes.reverb && this.nodes.reverb.buffer){ const cv=ctx.createConvolver(); cv.buffer=this.nodes.reverb.buffer; const pd=ctx.createDelay(1); pd.delayTime.value=f.reverb.preDelay; const src=last; wetDry(f.reverb.mix, wet=>{ src.connect(pd); pd.connect(cv); cv.connect(wet); }); }
    const pan=ctx.createStereoPanner(); pan.pan.value=this.pan; link(pan); link(g(this.volume)); last.connect(dest);
    return input;
  }
  setVolume(v){ this.volume=clamp(v,0,1.2); if(this.nodes.faderGain) this.nodes.faderGain.gain.value=(this.muted||this.soloMuted)?0:this.volume; }
  setPan(v){ this.pan=clamp(v,-1,1); if(this.nodes.panner) this.nodes.panner.pan.value=this.pan; }
  setMute(m){ this.muted=m; if(this.nodes.faderGain) this.nodes.faderGain.gain.value= m||this.soloMuted?0:this.volume; }
  setSolo(s){ this.solo=s; }
  applySoloMute(anySolo){ this.soloMuted=anySolo && !this.solo; const shouldMute=this.muted||this.soloMuted; if(this.nodes.faderGain) this.nodes.faderGain.gain.value=shouldMute?0:this.volume; }
  async loadBuffer(ab, fileName){
    await engine.ensure();
    const buf=await engine.ctx.decodeAudioData(ab.slice(0));
    this.buffer=buf; this.fileName=fileName||'audio';
    const durBeats=engine.secToBeats(buf.duration);
    this.regions=[{id:uid(), startBeat:0, durationBeats:durBeats, offsetSec:0, durationSec:buf.duration}];
    return buf;
  }
  _scheduled=[];
  schedule(ctxTime, offsetSec){
    if(!this.buffer) return;            // mute/solo are handled by the fader gain
    for(const r of this.regions){
      const rel=engine.beatsToSec(r.startBeat)-offsetSec, dur=r.durationSec||this.buffer.duration;
      if(rel>=0) this._playSource(ctxTime+rel, r, 0, dur);
      else if(-rel<dur) this._playSource(ctxTime, r, -rel, dur+rel);   // playhead is inside this region
    }
  }
  _playSource(when, region, skip=0, len){
    const src=engine.ctx.createBufferSource(); src.buffer=this.buffer; src.connect(this.nodes.inputGain);
    src.start(when, (region.offsetSec||0)+skip, len);
    this._scheduled.push(src);
    src.onended=()=>{ this._scheduled=this._scheduled.filter(s=>s!==src); try{src.disconnect()}catch{} };
  }
  stopScheduled(){ this._scheduled.forEach(s=>{try{s.stop()}catch{}}); this._scheduled=[]; }
  getPeak(){
    if(this._peakBuf!==this.buffer){ let p=0.0001; for(let c=0;c<this.buffer.numberOfChannels;c++){ const d=this.buffer.getChannelData(c); for(let i=0;i<d.length;i++){ const v=d[i]<0?-d[i]:d[i]; if(v>p) p=v; } } this._peak=p; this._peakBuf=this.buffer; }
    return this._peak;
  }
  getWaveformFull(cols, region){
    if(!this.buffer) return null;
    const sr=this.buffer.sampleRate, start=Math.floor((region.offsetSec||0)*sr), len=Math.max(1,Math.floor(region.durationSec*sr));
    const chs=[]; for(let c=0;c<Math.min(2,this.buffer.numberOfChannels);c++) chs.push(this.buffer.getChannelData(c));
    const per=len/cols, out=new Array(cols);
    for(let i=0;i<cols;i++){
      const a=start+Math.floor(i*per), b=start+Math.floor((i+1)*per), step=Math.max(1,Math.floor((b-a)/96));
      let mn=0, mx=0, sq=0, n=0;
      for(const d of chs) for(let k=a; k<=b && k<d.length; k+=step){ const v=d[k]; if(v<mn) mn=v; if(v>mx) mx=v; sq+=v*v; n++; }
      out[i]={min:mn, max:mx, rms:n? Math.sqrt(sq/n) : 0};
    }
    return out;
  }
}

class MarkerManager {
  constructor(){ this.markers=[]; }
  add(name, startBeat, durationBeats, color){ const m={id:uid(), name:name||'Marker', startBeat, durationBeats, color:color||appConfig.trackColors[Math.floor(Math.random()*8)]}; this.markers.push(m); this.sort(); return m; }
  sort(){ this.markers.sort((a,b)=>a.startBeat-b.startBeat); }
  remove(id){ this.markers=this.markers.filter(x=>x.id!==id); }
  load(arr){ this.markers=arr||[]; this.sort(); }
}

class UIManager {
  constructor(){
    this.tracks=[]; this.markerMgr=new MarkerManager();
    this.selectedTrackId=null; this.selectedRegionId=null;
    this.hZoom=1; this.playheadSec=0;
    this.history=[]; this.future=[]; this.clipboard=null;
  }
  async init(){
    const cfg=await fetch(CONFIG_URL).then(r=>r.json()).catch(()=>null);
    appConfig=cfg || { trackColors:["#00F0FF","#7C3AED","#F43F5E","#FACC15","#22C55E","#FB923C","#38BDF8","#E879F9"], eqPresets:{Flat:{hpFreq:20,hpQ:0.7,lowMidFreq:500,lowMidGain:0,lowMidQ:1,highMidFreq:2000,highMidGain:0,highMidQ:1,shelfFreq:8000,shelfGain:0}}, reverbPresets:{Hall:{decay:2.5, preDelay:0.02, damping:0.5, mix:0.25}}, markerTemplates:[{name:"Intro",duration:8,color:"#7C3AED"},{name:"Chorus",duration:16,color:"#F43F5E"}], defaults:{bpm:120, timeSignature:"4/4", metronomeVolume:0.4} };
    engine.bpm=appConfig.defaults?.bpm||120; engine.timeSig=appConfig.defaults?.timeSignature||'4/4';
    $('#bpmInput').value=engine.bpm; $('#timeSig').value=engine.timeSig;
    await this.addTrack();
    this.renderAll(); this.bindEvents(); this.startMeters(); this.updateRuler();
    (appConfig.markerTemplates||[]).slice(0,3).forEach((t,i)=> this.markerMgr.add(t.name, i*8, t.duration, t.color));
    this.renderMarkers(); this.animateEntrance(); this.pushHistory();
  }
  animateEntrance(){
    if(!window.gsap) return;
    gsap.from('#transportBar',{y:-10, opacity:0, duration:0.55, ease:'power3.out'});
    gsap.from('.marker-track',{y:8, opacity:0, duration:0.45, delay:0.12, ease:'power3.out'});
    gsap.from('.timeline-ruler-wrap',{y:8, opacity:0, duration:0.45, delay:0.22, ease:'power3.out'});
  }
  beatsToPx(b){ return b*pxPerBeat*this.hZoom; }
  pxToBeats(px){ return px/(pxPerBeat*this.hZoom); }

  // HISTORY
  snapshot(){ return JSON.stringify({ tracks:this.tracks.map(t=>({ name:t.name, color:t.color, volume:t.volume, pan:t.pan, muted:t.muted, solo:t.solo, fileName:t.fileName, regions:t.regions, fx:t.fx })), markers:this.markerMgr.markers, bpm:engine.bpm, timeSig:engine.timeSig }); }
  pushHistory(){ this.history.push(this.snapshot()); if(this.history.length>60) this.history.shift(); this.future=[]; }
  restoreSnapshot(str){
    const data=JSON.parse(str);
    engine.bpm=data.bpm; engine.timeSig=data.timeSig; engine.beatsPerBar=parseInt(data.timeSig.split('/')[0])||4;
    $('#bpmInput').value=engine.bpm; $('#timeSig').value=engine.timeSig;
    this.markerMgr.load(data.markers||[]);
    (async()=>{
      this.tracks=[]; engine.tracks=[];
      for(const td of data.tracks){
        const ch=new TrackChannel(uid(), td.name, td.color);
        await ch.initNodes();
        Object.assign(ch, { volume:td.volume, pan:td.pan, muted:td.muted, solo:td.solo, fileName:td.fileName, regions:td.regions, fx:td.fx });
        ch.setVolume(ch.volume); ch.setPan(ch.pan); ch.applyEq(); ch.applyComp(); ch.updateDrive(); ch.updateDelay(); ch.updateReverb();
        // buffer can't be serialized; keep if already? For history we lose audio buffers — that's okay for region ops that don't change buffer
        // try to preserve previous buffer if matching fileName
        const prev=engine.tracks.find(x=>x.fileName===td.fileName) || null;
        // Actually engine.tracks is empty now, so we need to find from old tracks before wipe — we stored previous before? For now we reuse if exists in old snapshot previous tracks array that had buffer
        this.tracks.push(ch); engine.tracks.push(ch);
      }
      // restore buffers from previous tracks where fileName matches
      // We'll keep a map from before restore
      this.renderAll();
    })();
  }
  undo(){
    if(this.history.length<=1){ toast('Nothing to undo','err'); return; }
    const cur=this.history.pop(); this.future.push(cur);
    this.restoreFromSnapshot(this.history[this.history.length-1]);
    toast('Undo');
  }
  redo(){
    if(!this.future.length){ toast('Nothing to redo','err'); return; }
    const nxt=this.future.pop(); this.history.push(nxt);
    this.restoreFromSnapshot(nxt);
    toast('Redo');
  }
  restoreFromSnapshot(str){
    try{
      const data=JSON.parse(str);
      // preserve buffers by fileName map
      const bufferMap=new Map();
      this.tracks.forEach(t=>{ if(t.buffer) bufferMap.set(t.fileName, t.buffer); });
      engine.bpm=data.bpm; engine.timeSig=data.timeSig; engine.beatsPerBar=parseInt(data.timeSig.split('/')[0])||4;
      $('#bpmInput').value=engine.bpm; $('#timeSig').value=engine.timeSig;
      this.markerMgr.load(data.markers||[]); this.renderMarkers(); this.updateRuler();
      const prevIds=this.tracks.map(t=>t.id);
      this.tracks=[]; engine.tracks=[];
      data.tracks.forEach(td=>{
        const ch=new TrackChannel(uid(), td.name, td.color);
        // init nodes sync-ish: we need async but we can do quick
        ch.volume=td.volume; ch.pan=td.pan; ch.muted=td.muted; ch.solo=td.solo; ch.fileName=td.fileName; ch.regions=td.regions; ch.fx=td.fx;
        if(bufferMap.has(td.fileName)) ch.buffer=bufferMap.get(td.fileName);
        // init nodes later
        this.tracks.push(ch); engine.tracks.push(ch);
      });
      (async()=>{
        for(const ch of this.tracks) await ch.initNodes().then(()=>{ ch.setVolume(ch.volume); ch.setPan(ch.pan); ch.applyEq(); ch.applyComp(); ch.updateDrive(); ch.updateDelay(); ch.updateReverb(); });
        // reapply solo mute
        const anySolo=this.tracks.some(t=>t.solo); this.tracks.forEach(t=>t.applySoloMute(anySolo));
        this.selectedRegionId=null; this.updateSelectionHint(); this.renderAll();
      })();
    }catch(e){ console.error(e); }
  }

  async addTrack(){
    if(this.tracks.length>=8){ toast('Maximum 8 tracks reached','err'); return; }
    const idx=this.tracks.length;
    const preset=appConfig.trackPresets?.[idx] || {name:`Track ${idx+1}`, color:appConfig.trackColors[idx%8]};
    const ch=new TrackChannel(uid(), preset.name, preset.color);
    await ch.initNodes(); engine.tracks.push(ch); this.tracks.push(ch);
    if(!this.selectedTrackId) this.selectedTrackId=ch.id;
    this.renderAll(); this.pushHistory();
    requestAnimationFrame(()=>{
      const row=document.querySelector(`[data-track="${ch.id}"]`);
      if(row && window.gsap) gsap.fromTo(row,{height:0, opacity:0},{height:140, opacity:1, duration:0.45, ease:'power3.out', clearProps:'height'});
    });
    this.updateTrackCount();
  }
  removeTrack(id){
    if(this.tracks.length<=1){ toast('Keep at least 1 track','err'); return; }
    if(!confirm('Delete track? This cannot be undone directly — use Undo after.')) return;
    const idx=this.tracks.findIndex(t=>t.id===id);
    const ch=this.tracks[idx]; ch.stopScheduled(); try{ch.analyser.disconnect()}catch{};
    this.tracks.splice(idx,1); engine.tracks=engine.tracks.filter(x=>x.id!==id);
    if(this.selectedTrackId===id) this.selectedTrackId=this.tracks[0]?.id||null;
    this.selectedRegionId=null; this.pushHistory(); this.renderAll();
  }
  updateTrackCount(){
    $('#trackCountLabel').textContent=`${this.tracks.length} / 8`;
    $('#trackCountBadge').textContent=`${this.tracks.length}/8`;
    const btn=$('#btnAddTrack'); btn.disabled=this.tracks.length>=8;
  }
  renderAll(){ this.renderTracks(); this.updateRuler(); this.updateSelectionHint(); }
  updateSelectionHint(){
    const hint=$('#selHint');
    if(this.selectedRegionId){
      const tr=this.tracks.find(t=> t.regions.some(r=>r.id===this.selectedRegionId));
      const reg=tr?.regions.find(r=>r.id===this.selectedRegionId);
      if(reg){ hint.textContent=`Selected: ${tr.fileName||tr.name} • ${reg.startBeat.toFixed(2)} → ${(reg.startBeat+reg.durationBeats).toFixed(2)}b • ⌫ delete`; hint.classList.add('has-sel'); return; }
    }
    hint.textContent='No selection • Drag to move • ⌫ to delete'; hint.classList.remove('has-sel');
  }
  renderTracks(){
    const cont=$('#tracksContainer'); const sl=cont.scrollLeft, st=cont.scrollTop; cont.innerHTML='';
    this.tracks.forEach(tr=>{
      const row=document.createElement('div');
      row.className='track-row';
      if(tr.id===this.selectedTrackId) row.classList.add('selected');
      if(tr.muted) row.classList.add('muted-track');
      row.dataset.track=tr.id;
      row.innerHTML=`
        <div class="track-header" style="--ch-color:${tr.color}">
          <div class="track-top">
            <label class="swatch" style="background:${tr.color}"><input type="color" value="${tr.color}" data-color="${tr.id}" title="Track color"></label>
            <input class="track-name-input" value="${tr.name}" data-edit-name="${tr.id}" autocomplete="off" spellcheck="false">
            <button class="hdr-btn" data-dup-track="${tr.id}" title="Duplicate track">⧉</button>
            <button class="hdr-btn danger" data-del-track="${tr.id}" title="Delete track">✕</button>
          </div>
          <div class="track-mix">
            <button class="mute-btn ${tr.muted?'active':''}" data-mute="${tr.id}" title="Mute">M</button>
            <button class="solo-btn ${tr.solo?'active':''}" data-solo="${tr.id}" title="Solo">S</button>
            <input type="range" min="0" max="1.2" step="0.01" value="${tr.volume}" data-vol="${tr.id}" title="Volume">
            <div class="pan" data-pan-knob="${tr.id}" title="Drag up/down to pan">${tr.pan===0?'C':(tr.pan>0?'R'+Math.round(tr.pan*100):'L'+Math.round(-tr.pan*100))}</div>
          </div>
          <div class="fx-row">
            <button class="fx-pill ${tr.fx.eq.enabled?'active':''}" data-fx="eq" data-track="${tr.id}">EQ</button>
            <button class="fx-pill ${tr.fx.comp.enabled?'active':''}" data-fx="comp" data-track="${tr.id}">CMP</button>
            <button class="fx-pill ${tr.fx.drive.enabled?'active':''}" data-fx="drive" data-track="${tr.id}">DRV</button>
            <button class="fx-pill ${tr.fx.delay.enabled?'active':''}" data-fx="delay" data-track="${tr.id}">DLY</button>
            <button class="fx-pill ${tr.fx.reverb.enabled?'active':''}" data-fx="reverb" data-track="${tr.id}">RVB</button>
          </div>
          <button class="import-btn ${tr.buffer?'filled':''}" data-import="${tr.id}">${tr.buffer?'↻ Replace Audio':'＋ Import Audio'}</button>
        </div>
        <div class="track-lane" data-lane="${tr.id}"></div>
      `;
      cont.appendChild(row);
      const lane=row.querySelector(`[data-lane="${tr.id}"]`);
      lane.style.backgroundSize=`${this.beatsToPx(1)}px 100%`; lane.style.width=this.beatsToPx(160)+'px'; lane.style.flex='none';
      this.renderRegionsForTrack(tr, lane);
      lane.addEventListener('dragover', e=>{ e.preventDefault(); lane.classList.add('drag-over'); });
      lane.addEventListener('dragleave', ()=> lane.classList.remove('drag-over'));
      lane.addEventListener('drop', e=> this.handleDrop(e,tr));
      lane.addEventListener('click', e=>{
        if(e.target.closest('.audio-region')) return;
        this.selectedTrackId=tr.id; this.clearRegionSelection(); this.renderTracks(); this.updateSelectionHint();
      });
      // clicking empty lane deselect region
      lane.addEventListener('mousedown', e=>{
        if(e.target===lane) this.clearRegionSelection();
      });
    });
    cont.scrollLeft=sl; cont.scrollTop=st; this.updateTrackCount();
  }
  syncRegionsToBpm(){
    this.tracks.forEach(t=>{ t.regions.forEach(r=>{ if(r.durationSec) r.durationBeats=engine.secToBeats(r.durationSec); }); if(t.fx.delay.sync!=='free') t.updateDelay(); });
    this.renderTracks();
  }
  clearRegionSelection(){
    this.selectedRegionId=null;
    $$('.audio-region').forEach(a=>a.classList.remove('selected'));
    this.updateSelectionHint();
  }
  selectRegion(trackId, regionId){
    this.selectedTrackId=trackId; this.selectedRegionId=regionId;
    $$('.audio-region').forEach(a=>{
      a.classList.toggle('selected', a.dataset.region===regionId && a.dataset.track===trackId);
    });
    this.updateSelectionHint();
    // focus for keyboard
    document.body.focus();
  }
  renderRegionsForTrack(tr, lane){
    if(!lane) lane=document.querySelector(`[data-lane="${tr.id}"]`);
    if(!lane) return;
    lane.querySelectorAll('.audio-region').forEach(n=>n.remove());
    lane.querySelectorAll('.empty-lane-hint').forEach(n=>n.remove());
    if(!tr.regions.length){
      const hint=document.createElement('div');
      hint.className='empty-lane-hint';
      hint.textContent='— Drop audio here —';
      lane.appendChild(hint);
    }
    tr.regions.forEach(reg=>{
      const el=document.createElement('div');
      el.className='audio-region';
      if(reg.id===this.selectedRegionId) el.classList.add('selected');
      el.dataset.region=reg.id; el.dataset.track=tr.id;
      const left=this.beatsToPx(reg.startBeat), width=this.beatsToPx(reg.durationBeats);
      el.style.left=left+'px'; el.style.width=Math.max(64,width)+'px';
      el.style.background=mixHex(tr.color,'#0b0d12',0.55);
      el.style.borderColor=mixHex(tr.color,'#ffffff',0.15)+'99'; el.style.setProperty('--rc', mixHex(tr.color,'#0b0d12',0.12));
      el.innerHTML=`
        <div class="region-header">
          <span>●</span><span class="rname">${tr.fileName? tr.fileName.replace(/\.[^/.]+$/,'') : tr.name} • ${reg.durationBeats.toFixed(2)}b</span>
          <span style="margin-left:auto; opacity:0.85">${engine.beatsToSec(reg.durationBeats).toFixed(2)}s</span>
        </div>
        <div class="region-body"><canvas width="420" height="60"></canvas>
          <div class="region-handle left" data-trim="left">◀</div>
          <div class="region-handle right" data-trim="right">▶</div>
          <div class="region-trim">${reg.startBeat.toFixed(2)} • ${reg.durationBeats.toFixed(1)}b</div>
        </div>
      `;
      lane.appendChild(el);
      const canvas=el.querySelector('canvas');
      this.drawWaveform(canvas, tr, reg);
      this.attachRegionDrag(el, tr, reg);
    });
  }
  drawWaveform(canvas, tr, reg){
    const dpr=window.devicePixelRatio||1, rect=canvas.getBoundingClientRect();
    const w=Math.max(1,rect.width||420), h=Math.max(1,rect.height||60);
    const cw=Math.min(8192,Math.round(w*dpr)), ch=Math.round(h*dpr);
    canvas.width=cw; canvas.height=ch; canvas.style.width=w+'px'; canvas.style.height=h+'px';
    const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,cw,ch);
    if(!tr.buffer){ ctx.fillStyle='rgba(255,255,255,0.08)'; for(let x=0;x<cw;x+=8*dpr) ctx.fillRect(x,ch*0.34,4*dpr,ch*0.32); return; }
    const data=tr.getWaveformFull(cw, reg); if(!data) return;
    const mid=ch/2, amp=mid*0.92, gain=Math.min(20,1/tr.getPeak()), Y=v=>mid-clamp(v*gain,-1,1)*amp, hair=0.6*dpr;
    // soft outer envelope (peaks)
    ctx.globalAlpha=0.88; ctx.fillStyle=mixHex(tr.color,'#ffffff',0.68); ctx.beginPath();
    for(let i=0;i<cw;i++){ const y=Math.min(Y(data[i].max),mid-hair); i? ctx.lineTo(i+0.5,y) : ctx.moveTo(0.5,y); }
    for(let i=cw-1;i>=0;i--) ctx.lineTo(i+0.5, Math.max(Y(data[i].min),mid+hair));
    ctx.closePath(); ctx.fill();
    // bright RMS core
    ctx.globalAlpha=0.96; ctx.fillStyle=mixHex(tr.color,'#ffffff',0.95); ctx.beginPath();
    const r=i=>Math.min(1,data[i].rms*gain*1.3)*amp;
    for(let i=0;i<cw;i++){ const y=Math.max(mid-r(i),Y(data[i].max)); i? ctx.lineTo(i+0.5,y) : ctx.moveTo(0.5,y); }
    for(let i=cw-1;i>=0;i--) ctx.lineTo(i+0.5, Math.min(mid+r(i),Y(data[i].min)));
    ctx.closePath(); ctx.fill();
    ctx.globalAlpha=0.22; ctx.fillStyle='#fff'; ctx.fillRect(0,mid-0.5*dpr,cw,dpr); ctx.globalAlpha=1;
  }
  attachRegionDrag(el, tr, reg){
    // select on mousedown
    el.addEventListener('mousedown', e=>{
      if(e.target.dataset.trim) return;
      if(e.button!==0) return;
      e.stopPropagation();
      this.selectRegion(tr.id, reg.id);
      const startX=e.clientX, startBeat=reg.startBeat;
      let hasMoved=false;
      const onMove=(ev)=>{
        const dx=ev.clientX-startX;
        if(Math.abs(dx)>1) hasMoved=true;
        let newBeats=startBeat + this.pxToBeats(dx);
        if(engine.snap){
          const grid=parseFloat($('#gridSelect').value)||0;
          if(grid>0) newBeats=Math.round(newBeats/grid)*grid;
        }
        newBeats=Math.max(0,newBeats);
        reg.startBeat=newBeats;
        el.style.left=this.beatsToPx(newBeats)+'px';
        el.querySelector('.region-trim').textContent=`${newBeats.toFixed(2)} • ${reg.durationBeats.toFixed(1)}b`;
      };
      const onUp=(ev)=>{
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if(hasMoved) this.pushHistory();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    // trim
    el.querySelectorAll('.region-handle').forEach(handle=>{
      handle.addEventListener('mousedown', e=>{
        e.stopPropagation();
        const dir=handle.dataset.trim;
        const startW=reg.durationBeats, startX=e.clientX, startBeat0=reg.startBeat, off0=reg.offsetSec||0;
        let moved=false;
        const onMove=(ev)=>{
          moved=true;
          const dx=ev.clientX-startX, dBeats=this.pxToBeats(dx);
          if(dir==='right'){
            let nb=Math.max(0.25, startW + dBeats);
            if(engine.snap){ const g=parseFloat($('#gridSelect').value)||0; if(g>0) nb=Math.round(nb/g)*g; }
            nb=Math.min(nb, engine.secToBeats((tr.buffer?tr.buffer.duration:1e9)-(reg.offsetSec||0))); reg.durationBeats=nb; reg.durationSec=engine.beatsToSec(nb); el.style.width=this.beatsToPx(nb)+'px';
          } else {
            let newStart=startBeat0 + dBeats, newDur=startW - dBeats;
            if(newDur<0.25){ newDur=0.25; newStart=startBeat0+startW-0.25; }
            if(engine.snap){ const g=parseFloat($('#gridSelect').value)||0; if(g>0){ newStart=Math.round(newStart/g)*g; newDur=startBeat0+startW - newStart; } }
            newStart=Math.max(0, startBeat0-engine.secToBeats(off0), newStart); newDur=startBeat0+startW-newStart; if(newDur<0.25){ newDur=0.25; newStart=startBeat0+startW-0.25; }
            reg.startBeat=newStart; reg.durationBeats=newDur; reg.offsetSec=Math.max(0, off0+engine.beatsToSec(newStart-startBeat0)); reg.durationSec=engine.beatsToSec(newDur);
            el.style.left=this.beatsToPx(newStart)+'px'; el.style.width=this.beatsToPx(newDur)+'px';
          }
          el.querySelector('.region-trim').textContent=`${reg.startBeat.toFixed(2)} • ${reg.durationBeats.toFixed(1)}b`;
        };
        const onUp=()=>{ window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); if(moved){ this.pushHistory(); this.renderTracks(); } };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    });
    el.addEventListener('contextmenu', e=>{
      e.preventDefault();
      this.showCtx(e.clientX, e.clientY, [
        {label:'Split at playhead (⌘J)', action:()=>this.splitRegion(tr, reg)},
        {label:'Duplicate (⌘D)', action:()=>this.dupRegion(tr, reg)},
        {label:'Delete (Del)', danger:true, action:()=>this.deleteRegion(tr, reg)},
      ]);
    });
    el.addEventListener('dblclick', e=>{ e.stopPropagation(); this.splitRegion(tr, reg); });
  }
  deleteRegion(tr, reg, silent=false){
    tr.regions=tr.regions.filter(x=>x.id!==reg.id);
    if(this.selectedRegionId===reg.id) this.selectedRegionId=null;
    this.renderTracks(); this.pushHistory();
    if(!silent) toast('Region deleted • Undo: ⌘Z');
  }
  deleteSelectedRegion(){
    if(!this.selectedRegionId) return false;
    for(const tr of this.tracks){
      const reg=tr.regions.find(r=>r.id===this.selectedRegionId);
      if(reg){ this.deleteRegion(tr, reg); return true; }
    }
    return false;
  }
  splitRegion(tr, reg){
    const playBeats=engine.secToBeats(this.playheadSec);
    let splitBeats=reg.startBeat + reg.durationBeats/2;
    if(playBeats>reg.startBeat && playBeats < reg.startBeat+reg.durationBeats) splitBeats=playBeats;
    const leftDur=splitBeats - reg.startBeat, rightDur=reg.durationBeats - leftDur;
    if(leftDur<0.12 || rightDur<0.12){ toast('Split too small','err'); return; }
    const leftRatio=leftDur/reg.durationBeats, rightRatio=rightDur/reg.durationBeats;
    const left={...reg, id:uid(), durationBeats:leftDur, durationSec:reg.durationSec*leftRatio};
    const right={id:uid(), startBeat:splitBeats, durationBeats:rightDur, offsetSec:reg.offsetSec + reg.durationSec*leftRatio, durationSec:reg.durationSec*rightRatio};
    const idx=tr.regions.indexOf(reg); tr.regions.splice(idx,1,left,right);
    this.renderTracks(); this.pushHistory(); toast('Region split');
    // select right part
    this.selectRegion(tr.id, right.id);
  }
  dupRegion(tr, reg){
    const nr={...reg, id:uid(), startBeat: reg.startBeat + reg.durationBeats + (engine.snap ? (parseFloat($('#gridSelect').value)||0.25) : 0.25)};
    tr.regions.push(nr); this.renderTracks(); this.pushHistory(); toast('Region duplicated');
    this.selectRegion(tr.id, nr.id);
  }
  nudgeSelected(dir){
    if(!this.selectedRegionId) return;
    for(const tr of this.tracks){
      const reg=tr.regions.find(r=>r.id===this.selectedRegionId);
      if(reg){
        const grid=engine.snap ? (parseFloat($('#gridSelect').value)||0.25) : 0.1;
        const delta= dir==='left' ? -grid : grid;
        const nv=Math.max(0, reg.startBeat + delta);
        reg.startBeat=nv;
        this.renderTracks(); this.selectRegion(tr.id, reg.id);
        this.pushHistory();
        break;
      }
    }
  }
  moveRegionToTrack(dir){
    if(!this.selectedRegionId) return;
    const curTrackIdx=this.tracks.findIndex(t=> t.regions.some(r=>r.id===this.selectedRegionId));
    if(curTrackIdx<0) return;
    const nextIdx= dir==='up' ? curTrackIdx-1 : curTrackIdx+1;
    if(nextIdx<0 || nextIdx>=this.tracks.length) return;
    const src=this.tracks[curTrackIdx], dst=this.tracks[nextIdx];
    const regIdx=src.regions.findIndex(r=>r.id===this.selectedRegionId);
    const reg=src.regions[regIdx];
    src.regions.splice(regIdx,1);
    // if dst has different buffer, we need to handle offset: for simplicity, keep same offset/duration but dst must have buffer or we clone buffer reference
    if(dst.buffer && src.buffer && dst.buffer!==src.buffer){
      // can't share buffer directly; keep region but it will use dst's buffer (mismatched). So duplicate buffer reference
      dst.buffer=src.buffer; dst.fileName=src.fileName;
    } else if(!dst.buffer && src.buffer){
      dst.buffer=src.buffer; dst.fileName=src.fileName;
    }
    dst.regions.push(reg);
    this.selectedTrackId=dst.id;
    this.renderTracks(); this.selectRegion(dst.id, reg.id); this.pushHistory(); toast(`Moved to ${dst.name}`);
  }

  // MARKERS & RULER
  renderMarkers(){
    const lane=$('#markerLane'); if(!lane) return;
    lane.querySelectorAll('.marker-block').forEach(n=>n.remove());
    this.markerMgr.markers.forEach(m=>{
      const el=document.createElement('div');
      el.className='marker-block'; el.style.left=this.beatsToPx(m.startBeat)+'px'; el.style.width=this.beatsToPx(m.durationBeats)+'px'; el.style.background=m.color; el.dataset.id=m.id;
      el.innerHTML=`<span class="handle left" data-handle="left"></span><span>${m.name}</span> <span class="mono" style="opacity:0.85">${m.durationBeats}b</span><button class="del">✕</button><span class="handle right" data-handle="right"></span>`;
      el.querySelector('.del').onclick=(e)=>{ e.stopPropagation(); this.markerMgr.remove(m.id); this.renderMarkers(); this.pushHistory(); };
      el.onclick=(e)=>{ if(e.target.classList.contains('handle')||e.target.classList.contains('del')) return; engine.seek(engine.beatsToSec(m.startBeat)); };
      el.ondblclick=()=>{ const nv=prompt('Marker name', m.name); if(nv){ m.name=nv; this.renderMarkers(); this.pushHistory(); } };
      el.addEventListener('mousedown', e=>{
        if(e.target.classList.contains('del')) return;
        const handle=e.target.dataset.handle;
        const startX=e.clientX, sBeat=m.startBeat, sDur=m.durationBeats;
        let moved=false;
        const onMove=(ev)=>{
          moved=true;
          const dx=ev.clientX-startX, dB=this.pxToBeats(dx);
          if(handle==='left'){ let ns=Math.max(0,sBeat+dB), nd=sDur-dB; if(nd<1) nd=1; m.startBeat=ns; m.durationBeats=nd; }
          else if(handle==='right'){ let nd=Math.max(1,sDur+dB); m.durationBeats=nd; }
          else { m.startBeat=Math.max(0,sBeat+dB); }
          el.style.left=this.beatsToPx(m.startBeat)+'px'; el.style.width=this.beatsToPx(m.durationBeats)+'px';
        };
        const onUp=()=>{ window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); if(moved){ this.markerMgr.sort(); this.updateRuler(); this.pushHistory(); } };
        window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
      });
      el.addEventListener('click', e=>{ if(e.altKey){ engine.loop=true; engine.loopStart=m.startBeat; engine.loopEnd=m.startBeat+m.durationBeats; $('#loopDisplay').style.display='block'; $('#loopDisplay').textContent=`LOOP ${engine.loopStart.toFixed(1)} → ${engine.loopEnd.toFixed(1)}`; $('#btnLoop').classList.add('active'); this.updateLoopRegion(); } });
      lane.appendChild(el);
    });
  }
  updateRuler(){
    const cvs=$('#rulerCanvas'); if(!cvs) return;
    const wrap=$('#rulerScroll'); const dpr=window.devicePixelRatio||1;
    const w=Math.max(wrap.clientWidth, this.beatsToPx(160)), h=38; const mr=$('#markerRuler'); if(mr) mr.style.width=w+'px';
    cvs.width=w*dpr; cvs.height=h*dpr; cvs.style.width=w+'px'; cvs.style.height=h+'px';
    const ctx=cvs.getContext('2d'); ctx.scale(dpr,dpr); ctx.clearRect(0,0,w,h); ctx.fillStyle='rgba(0,0,0,0.32)'; ctx.fillRect(0,0,w,h);
    const ppb=pxPerBeat*this.hZoom, total=w/ppb;
    for(let b=0;b<total;b++){
      const x=b*ppb, isBar=b%engine.beatsPerBar===0;
      if(isBar){
        ctx.strokeStyle='rgba(255,255,255,0.22)'; ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke();
        ctx.fillStyle='#F2F3F5'; ctx.font='10px Geist Mono'; ctx.fillText(`${Math.floor(b/engine.beatsPerBar)+1}`, x+6, 12);
        ctx.fillStyle='rgba(155,163,175,0.9)'; ctx.fillText(`·${(b%engine.beatsPerBar)+1}`, x+18, 12);
      } else {
        ctx.strokeStyle='rgba(255,255,255,0.10)'; ctx.beginPath(); ctx.moveTo(x, h*0.45); ctx.lineTo(x,h); ctx.stroke();
      }
    }
    ctx.fillStyle='rgba(110,117,133,0.9)';
    for(let b=0;b<total;b+=0.25){ const x=b*ppb; ctx.fillRect(x, h-6, 1, 4); }
  }
  updateLoopRegion(){
    const el=$('#loopRegion'), d=$('#loopDisplay');
    if(!engine.loop){ el.style.display='none'; d.style.display='none'; return; }
    const bpb=engine.beatsPerBar, f=b=>+(b/bpb+1).toFixed(2), len=+((engine.loopEnd-engine.loopStart)/bpb).toFixed(2);
    el.style.display='block'; el.style.left=this.beatsToPx(engine.loopStart)+'px'; el.style.width=this.beatsToPx(engine.loopEnd-engine.loopStart)+'px';
    d.style.display='block'; d.textContent=`LOOP ${f(engine.loopStart)} → ${f(engine.loopEnd)} • ${len} bar${len===1?'':'s'}`;
  }
  setZoom(z, clientX){
    z=clamp(z,0.3,6); if(Math.abs(z-this.hZoom)<0.001) return;
    const c=$('#tracksContainer'), ruler=$('#rulerScroll');
    const off=clientX==null? ruler.clientWidth/2 : Math.max(0, clientX-ruler.getBoundingClientRect().left);
    const beat=this.pxToBeats(c.scrollLeft+off);
    this.hZoom=z; this.updateRuler(); this.renderTracks(); this.renderMarkers(); this.updateLoopRegion();
    c.scrollLeft=Math.max(0, this.beatsToPx(beat)-off);
    ruler.scrollLeft=c.scrollLeft; $('#markerLane').scrollLeft=c.scrollLeft;
    $('#zoomFill').style.width=(z/6*100)+'%';
    document.dispatchEvent(new CustomEvent('daw:time',{detail:{sec:this.playheadSec}}));
  }
  bindZoom(){
    const shell=$('#arrangeShell');
    shell.addEventListener('wheel', e=>{
      if(!e.ctrlKey) return; e.preventDefault();   // trackpad pinch = wheel + ctrlKey
      this._zt=(this._zt||this.hZoom)*Math.exp(-e.deltaY*0.012); this._zx=e.clientX;
      if(!this._zr) this._zr=requestAnimationFrame(()=>{ this._zr=0; const z=this._zt; this._zt=null; this.setZoom(z,this._zx); });
    }, {passive:false});
    let gz=1; // Safari gesture events
    shell.addEventListener('gesturestart', e=>{ e.preventDefault(); gz=this.hZoom; });
    shell.addEventListener('gesturechange', e=>{ e.preventDefault(); this.setZoom(gz*e.scale, e.clientX); });
  }
  bindLoop(){
    const ruler=$('#rulerScroll'), reg=$('#loopRegion');
    const xBeat=cx=>{ let b=this.pxToBeats(cx-ruler.getBoundingClientRect().left+ruler.scrollLeft); const g=parseFloat($('#gridSelect').value)||0; if(engine.snap&&g>0) b=Math.round(b/g)*g; return Math.max(0,b); };
    const drag=fn=>{
      const mv=e=>{ fn(e); this.updateLoopRegion(); };
      const up=()=>{ window.removeEventListener('mousemove',mv); window.removeEventListener('mouseup',up); document.body.style.cursor=''; };
      window.addEventListener('mousemove',mv); window.addEventListener('mouseup',up);
    };
    const on=(sel,fn)=> reg.querySelector(sel).addEventListener('mousedown', e=>{ e.stopPropagation(); e.preventDefault(); fn(e); });
    on('.loop-handle.left', ()=>{ document.body.style.cursor='ew-resize'; drag(e=>{ engine.loopStart=Math.min(xBeat(e.clientX), engine.loopEnd-1); }); });
    on('.loop-handle.right', ()=>{ document.body.style.cursor='ew-resize'; drag(e=>{ engine.loopEnd=Math.max(xBeat(e.clientX), engine.loopStart+1); }); });
    on('.loop-bar', e=>{ const len=engine.loopEnd-engine.loopStart, off=xBeat(e.clientX)-engine.loopStart; document.body.style.cursor='grabbing'; drag(ev=>{ const s=Math.max(0, xBeat(ev.clientX)-off); engine.loopStart=s; engine.loopEnd=s+len; }); });
    // Shift + drag on the ruler draws a new loop
    ruler.addEventListener('mousedown', e=>{
      if(!e.shiftKey) return; e.preventDefault(); e.stopImmediatePropagation();
      const a=xBeat(e.clientX); engine.loop=true; $('#btnLoop').classList.add('active');
      drag(ev=>{ const b=xBeat(ev.clientX), s=Math.min(a,b); engine.loopStart=s; engine.loopEnd=Math.max(Math.max(a,b), s+1); });
    }, true);
  }

  bindEvents(){
    $('#btnPlay').onclick=()=> engine.isPlaying? engine.pause(): engine.play();
    $('#btnStop').onclick=()=> engine.stop();
    $('#btnReturn').onclick=()=> { engine.stop(); };
    $('#btnRewind').onclick=()=> engine.seek((engine.isPlaying? engine.currentTime : engine.pauseTime) - engine.beatsToSec(engine.beatsPerBar));
    $('#btnLoop').onclick=e=>{ engine.loop=!engine.loop; e.currentTarget.classList.toggle('active', engine.loop); this.updateLoopRegion(); };
    $('#btnClick').onclick=e=>{ engine.metronomeOn=!engine.metronomeOn; e.currentTarget.classList.toggle('active', engine.metronomeOn); if(engine.metronomeOn && engine.isPlaying) engine._startClick(); else engine._stopClick(); };
    $('#btnSnap').onclick=e=>{ engine.snap=!engine.snap; e.currentTarget.classList.toggle('active', engine.snap); $('#gridMode').textContent=`GRID: ${engine.snap? $('#gridSelect').value+'b' : 'OFF'}`; };
    $('#gridSelect').onchange=e=>{ engine.gridDivision=parseFloat(e.target.value); $('#gridMode').textContent=`GRID: ${e.target.options[e.target.selectedIndex].text}`; $$('.track-lane').forEach(l=> l.style.backgroundSize=`${this.beatsToPx(parseFloat(e.target.value)||1)}px 100%`); };
    $('#bpmInput').onchange=e=>{ const v=clamp(parseInt(e.target.value)||120,40,240); e.target.value=v; engine.setBpm(v); this.syncRegionsToBpm(); this.pushHistory(); };
    $('#timeSig').onchange=e=>{ engine.timeSig=e.target.value; engine.beatsPerBar=parseInt(e.target.value.split('/')[0]); this.updateRuler(); this.pushHistory(); };
    $('#masterVol').oninput=e=> engine.setMasterVol(parseFloat(e.target.value));
    $('#btnAddTrack').onclick=()=> this.addTrack();
    this.bindLoop(); this.bindZoom();
    $('#tracksContainer').addEventListener('scroll', e=>{ $('#rulerScroll').scrollLeft=e.target.scrollLeft; $('#markerLane').scrollLeft=e.target.scrollLeft; });
    $('#zoomInH').onclick=()=> this.setZoom(this.hZoom*1.25);
    $('#zoomOutH').onclick=()=> this.setZoom(this.hZoom/1.25);
    $('#btnAddMarker').onclick=()=>{ const beats=engine.secToBeats(this.playheadSec); this.markerMgr.add(`Marker ${this.markerMgr.markers.length+1}`, +beats.toFixed(4), 4, appConfig.trackColors[this.markerMgr.markers.length%8]); this.renderMarkers(); this.pushHistory(); toast('Marker added at playhead'); };
    // edit actions
    $('#btnSplit').onclick=()=>{
      if(!this.selectedRegionId){ toast('Select a region first','err'); return; }
      const tr=this.tracks.find(t=>t.regions.some(r=>r.id===this.selectedRegionId));
      const reg=tr.regions.find(r=>r.id===this.selectedRegionId);
      this.splitRegion(tr, reg);
    };
    $('#btnDup').onclick=()=>{
      if(!this.selectedRegionId){ toast('Select a region first','err'); return; }
      const tr=this.tracks.find(t=>t.regions.some(r=>r.id===this.selectedRegionId));
      const reg=tr.regions.find(r=>r.id===this.selectedRegionId);
      this.dupRegion(tr, reg);
    };
    $('#btnDelRegion').onclick=()=>{
      if(!this.deleteSelectedRegion()) toast('No region selected','err');
    };
    $('#btnUndo').onclick=()=> this.undo();
    $('#btnRedo').onclick=()=> this.redo();
    $('#btnShortcuts').onclick=()=> $('#shortcutsOverlay').style.display='grid';
    $('#btnCloseShortcuts').onclick=()=> $('#shortcutsOverlay').style.display='none';
    $('#shortcutsOverlay').addEventListener('click', e=>{ if(e.target===$('#shortcutsOverlay')) e.currentTarget.style.display='none'; });

    // ruler scrub
    const ruler=$('#rulerScroll'), playhead=$('#playhead');
    const seek=(clientX)=>{
      const rect=ruler.getBoundingClientRect();
      const x=clientX - rect.left + ruler.scrollLeft;
      let beats=this.pxToBeats(x); const g=parseFloat($('#gridSelect').value)||0; if(engine.snap&&g>0) beats=Math.round(beats/g)*g; beats=Math.max(0,beats);
      const sec=engine.beatsToSec(beats);
      this.playheadSec=sec; engine.seek(sec);
      const meta=$('#playheadMeta'); if(meta) meta.textContent=`${sec.toFixed(2)}s • ${engine.formatBars(beats)}`;
    };
    ruler.addEventListener('mousedown', e=>{
      if(e.target.closest('.loop-handle,.loop-bar')) return;
      seek(e.clientX);
      const onMove=ev=> seek(ev.clientX);
      const onUp=()=>{ window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
      window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    });
    ruler.addEventListener('dblclick', e=>{
      const rect=ruler.getBoundingClientRect(); const x=e.clientX - rect.left + ruler.scrollLeft; const beats=this.pxToBeats(x);
      this.markerMgr.add('New Marker', Math.max(0,Math.round(beats)), 4, '#7C3AED'); this.renderMarkers(); this.pushHistory();
    });
    document.addEventListener('daw:time', e=>{
      const sec=e.detail.sec; this.playheadSec=sec;
      const x=this.beatsToPx(engine.secToBeats(sec));
      playhead.style.left=x+'px';
    });

    // track delegation
    $('#tracksContainer').addEventListener('input', e=>{
      if(e.target.dataset.vol){
        const tr=this.tracks.find(x=>x.id===e.target.dataset.vol);
        tr.setVolume(parseFloat(e.target.value));
      }
      if(e.target.dataset.editName){
        const tr=this.tracks.find(x=>x.id===e.target.dataset.editName);
        tr.name=e.target.value;
        this.updateSelectionHint();
      }
      if(e.target.dataset.color){
        const tr=this.tracks.find(x=>x.id===e.target.dataset.color);
        tr.color=e.target.value; e.target.closest('.swatch').style.background=tr.color; e.target.closest('.track-header').style.setProperty('--ch-color',tr.color); this.renderRegionsForTrack(tr);
      }
    });
    // track controls delegation
    $('#tracksContainer').addEventListener('click', e=>{
      const mute=e.target.dataset.mute;
      const solo=e.target.dataset.solo;
      const imp=e.target.dataset.import;
      const delTrack=e.target.dataset.delTrack;
      const dupTrack=e.target.dataset.dupTrack;
      const menu=e.target.dataset.menu;
      const fx=e.target.dataset.fx;
      if(mute){
        const tr=this.tracks.find(x=>x.id===mute); tr.setMute(!tr.muted);
        this.renderTracks(); toast(tr.muted? `${tr.name} muted`:`${tr.name} unmuted`);
      }
      if(solo){
        const tr=this.tracks.find(x=>x.id===solo); tr.setSolo(!tr.solo);
        const anySolo=this.tracks.some(t=>t.solo); this.tracks.forEach(t=>t.applySoloMute(anySolo));
        this.renderTracks();
      }
      if(imp){ this.triggerImport(this.tracks.find(x=>x.id===imp)); }
      if(delTrack){ this.removeTrack(delTrack); }
      if(dupTrack){
        if(this.tracks.length>=8){ toast('Maximum 8 tracks reached','err'); return; }
        const src=this.tracks.find(x=>x.id===dupTrack);
        this.addTrack().then(()=>{
          const dst=this.tracks[this.tracks.length-1];
          dst.name=src.name+' Copy'; dst.color=src.color; dst.fx=JSON.parse(JSON.stringify(src.fx)); dst.volume=src.volume; dst.pan=src.pan; dst.setVolume(dst.volume); dst.setPan(dst.pan);
          if(src.buffer){ dst.buffer=src.buffer; dst.fileName=src.fileName; dst.regions=JSON.parse(JSON.stringify(src.regions)).map(r=>({...r,id:uid()})); }
          dst.applyEq(); dst.applyComp(); dst.updateDrive(); dst.updateDelay(); dst.updateReverb();
          this.renderAll(); this.pushHistory();
        });
      }
      if(menu){
        const tr=this.tracks.find(x=>x.id===menu);
        this.showCtx(e.clientX, e.clientY, [
          {label:'Rename', action:()=>{ const nv=prompt('Track name', tr.name); if(nv){ tr.name=nv; this.renderTracks(); this.pushHistory(); } }},
          {label:'Pick color', action:()=> document.querySelector(`[data-color="${tr.id}"]`).click()},
          {label:'Duplicate track', action:()=> document.querySelector(`[data-dup-track="${tr.id}"]`).click()},
          {label:'Delete track', danger:true, action:()=> this.removeTrack(tr.id)},
        ]);
      }
      if(fx){
        const tr=this.tracks.find(x=>x.id===e.target.dataset.track);
        if(e.shiftKey){ const f=tr.fx[fx]; f.enabled=f.enabled===false; tr._connectChain(); this.renderTracks(); toast(`${tr.name} ${fx.toUpperCase()} ${f.enabled?'on':'bypassed'}`); }
        else this.openPluginModal(tr, fx);
      }
    });
    // pan knobs
    $('#tracksContainer').addEventListener('mousedown', e=>{
      const panEl=e.target.closest('[data-pan-knob]');
      if(!panEl) return;
      const id=panEl.dataset.panKnob, tr=this.tracks.find(x=>x.id===id);
      let startY=e.clientY, startPan=tr.pan;
      const onMove=ev=>{
        let np=clamp(startPan + (startY-ev.clientY)*0.006, -1, 1);
        tr.setPan(np); panEl.textContent=np===0?'C':(np>0?'R'+Math.round(np*100):'L'+Math.round(-np*100));
      };
      const onUp=()=>{ window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); this.pushHistory(); };
      window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    });
    // global deselect on background click
    document.addEventListener('click', e=>{
      if(e.target.closest('.track-row') || e.target.closest('.audio-region') || e.target.closest('.marker-block') || e.target.closest('.track-header') || e.target.closest('.ctx-menu')) return;
      if(e.target.closest('#tracksContainer')) return;
      // clicking outside track rows clears selection
      if(!e.target.closest('.track-lane') && !e.target.closest('.ruler-toolbar')){
        this.clearRegionSelection();
      }
    });

    // file inputs
    const fileInput=$('#fileInput'); this.pendingImportTrack=null;
    fileInput.onchange=async e=>{
      const files=[...e.target.files];
      if(!files.length || !this.pendingImportTrack) return;
      for(const f of files){
        const buf=await f.arrayBuffer();
        await this.pendingImportTrack.loadBuffer(buf, f.name);
        toast(`Imported ${f.name} → ${this.pendingImportTrack.name}`);
      }
      this.renderTracks(); this.pushHistory(); e.target.value='';
    };
    $('#sessionInput').onchange=async e=>{
      const file=e.target.files[0]; if(!file) return;
      const text=await file.text(); this.loadSession(JSON.parse(text)); e.target.value='';
    };
    $('#btnSave').onclick=()=> this.saveSession();
    $('#btnLoad').onclick=()=> $('#sessionInput').click();
    $('#btnBounce').onclick=()=> this.bounce();
    $('#pluginPower').onclick=()=>{
      const {track,type}=this._plugin||{}; if(!track) return;
      const f=track.fx[type]; f.enabled=f.enabled===false; track._connectChain();
      this.renderTracks(); this.renderPluginBody(track,type); this.syncPower();
      toast(`${type.toUpperCase()} ${f.enabled?'on':'bypassed'}`);
    };
    $('#btnCloseModal').onclick=()=> $('#modalOverlay').style.display='none';
    $('#modalOverlay').addEventListener('click', e=>{ if(e.target===$('#modalOverlay')) e.currentTarget.style.display='none'; });

    // keyboard
    window.addEventListener('keydown', e=>{
      const isInput=e.target.tagName==='INPUT' || e.target.tagName==='SELECT' || e.target.tagName==='TEXTAREA' || e.target.isContentEditable;
      // Delete handling — priority
      if((e.key==='Delete' || e.key==='Backspace') && !isInput){
        if(this.selectedRegionId){
          e.preventDefault();
          this.deleteSelectedRegion();
          return;
        }
      }
      // when typing in input, don't handle other shortcuts
      if(isInput) return;
      if(e.code==='Space'){ e.preventDefault(); engine.isPlaying? engine.pause(): engine.play(); }
      if(e.key==='Escape'){ engine.stop(); this.clearRegionSelection(); }
      if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='z' && !e.shiftKey){ e.preventDefault(); this.undo(); }
      if(((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='z' && e.shiftKey) || ((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='y')){ e.preventDefault(); this.redo(); }
      if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='d'){ e.preventDefault(); if(this.selectedRegionId){ const tr=this.tracks.find(t=>t.regions.some(r=>r.id===this.selectedRegionId)); const reg=tr.regions.find(r=>r.id===this.selectedRegionId); this.dupRegion(tr, reg); } }
      if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='j'){ e.preventDefault(); if(this.selectedRegionId){ const tr=this.tracks.find(t=>t.regions.some(r=>r.id===this.selectedRegionId)); const reg=tr.regions.find(r=>r.id===this.selectedRegionId); this.splitRegion(tr, reg); } }
      if(e.key==='ArrowLeft'){ e.preventDefault(); this.nudgeSelected('left'); }
      if(e.key==='ArrowRight'){ e.preventDefault(); this.nudgeSelected('right'); }
      if(e.key==='ArrowUp'){ e.preventDefault(); this.moveRegionToTrack('up'); }
      if(e.key==='ArrowDown'){ e.preventDefault(); this.moveRegionToTrack('down'); }
      if(e.key==='x' || e.key==='X'){ /* mixer removed */ }
      if(e.key==='s' || e.key==='S'){ if(!e.metaKey && !e.ctrlKey){ $('#btnSnap').click(); } }
      if(e.key==='k' || e.key==='K'){ $('#btnClick').click(); }
      if(e.key==='c' || e.key==='C'){ $('#btnLoop').click(); }
      if(e.key==='?'){ $('#shortcutsOverlay').style.display='grid'; }
    });

    window.addEventListener('dragover', e=>e.preventDefault());
    window.addEventListener('drop', e=>e.preventDefault());
  }
  handleDrop(e, track){
    e.preventDefault(); e.currentTarget.classList.remove('drag-over');
    const files=[...e.dataTransfer.files].filter(f=>f.type.startsWith('audio/')|| /\.(wav|mp3|ogg|flac|m4a)$/i.test(f.name));
    if(!files.length){ toast('Unsupported file','err'); return; }
    (async()=>{
      for(const f of files){
        const buf=await f.arrayBuffer();
        await track.loadBuffer(buf, f.name);
        toast(`Dropped ${f.name} → ${track.name}`);
      }
      this.renderTracks(); this.pushHistory();
    })();
  }
  triggerImport(track){ this.pendingImportTrack=track; $('#fileInput').click(); }
  showCtx(x,y,items){
    const menu=$('#ctxMenu');
    menu.innerHTML=items.map(it=>`<div class="ctx-item ${it.danger?'danger':''}">${it.label}<span>${it.danger?'⚠':'›'}</span></div>`).join('');
    menu.style.left=x+'px'; menu.style.top=y+'px'; menu.style.display='block';
    menu.querySelectorAll('.ctx-item').forEach((el,i)=> el.onclick=()=>{ menu.style.display='none'; items[i].action(); });
    setTimeout(()=> window.addEventListener('click', function hide(){ menu.style.display='none'; window.removeEventListener('click', hide); }), 10);
  }

  // plugin modals (same as before but without mixer sync)
  openPluginModal(track, type){
    $('#modalOverlay').style.display='grid'; this._plugin={track,type}; this.syncPower();
    $('#pluginTitle').textContent=({eq:'Parametric EQ', comp:'Compressor', drive:'Overdrive', delay:'Stereo Delay', reverb:'Algorithmic Reverb'})[type];
    $('#pluginSub').textContent=`${track.name} • ${type.toUpperCase()}`;
    $('#pluginIcon').textContent=({eq:'EQ', comp:'CP', drive:'OD', delay:'DL', reverb:'RV'})[type];
    if(window.gsap) gsap.fromTo('#pluginModal',{scale:0.94, opacity:0},{scale:1, opacity:1, duration:0.38, ease:'back.out(1.4)'});
    this.renderPluginBody(track, type);
  }
  renderPluginBody(track, type){
    const body=$('#pluginBody'), presetSel=$('#pluginPresetSelect');
    body.innerHTML=''; presetSel.innerHTML='';
    if(type==='eq'){
      const presets=Object.keys(appConfig.eqPresets||{});
      presetSel.innerHTML=presets.map(k=>`<option>${k}</option>`).join('');
      presetSel.onchange=()=>{ Object.assign(track.fx.eq, appConfig.eqPresets[presetSel.value]); track.applyEq(); this.renderPluginBody(track,'eq'); };
      body.innerHTML=`
        <div class="eq-grid">
          <div class="eq-canvas-wrap"><canvas id="eqCanvas" width="640" height="280"></canvas><div style="display:flex; gap:8px; margin-top:8px"><button class="mini-btn" id="eqBypass">BYPASS</button><span class="mono muted" style="font-size:11px; align-self:center">Drag nodes • Scroll to adjust Q</span><span style="margin-left:auto" class="val-badge mono">4-BAND</span></div></div>
          <div class="eq-controls">
            ${[{key:'hp',label:'HIGH-PASS',f:'hpFreq',q:'hpQ',g:null,min:20,max:500},{key:'lm',label:'LOW-MID (Bell)',f:'lowMidFreq',q:'lowMidQ',g:'lowMidGain',min:80,max:2000},{key:'hm',label:'HIGH-MID (Bell)',f:'highMidFreq',q:'highMidQ',g:'highMidGain',min:800,max:8000},{key:'sh',label:'HIGH-SHELF',f:'shelfFreq',q:null,g:'shelfGain',min:1000,max:20000}].map(b=>`
              <div class="eq-band"><div class="eq-band-head"><span>${b.label}</span><span class="mono" style="color:${track.color}">●</span></div><div class="eq-band-grid">
                <div class="eq-field"><label>FREQ (Hz)</label><input type="range" data-eq="${b.f}" min="${b.min}" max="${b.max}" value="${track.fx.eq[b.f]}"><span class="val-badge mono">${Math.round(track.fx.eq[b.f])} Hz</span></div>
                ${b.g?`<div class="eq-field"><label>GAIN (dB)</label><input type="range" data-eq="${b.g}" min="-12" max="12" step="0.1" value="${track.fx.eq[b.g]}"><span class="val-badge mono">${track.fx.eq[b.g]} dB</span></div>`:''}
                ${b.q?`<div class="eq-field"><label>Q</label><input type="range" data-eq="${b.q}" min="0.3" max="5" step="0.1" value="${track.fx.eq[b.q]}"><span class="val-badge mono">${track.fx.eq[b.q]}</span></div>`:''}
              </div></div>`).join('')}
          </div>
        </div>`;
      this.initEqCanvas(track);
      body.querySelectorAll('[data-eq]').forEach(inp=> inp.addEventListener('input', e=>{ const k=e.target.dataset.eq; track.fx.eq[k]=parseFloat(e.target.value); e.target.nextElementSibling.textContent= k.includes('Gain')?`${track.fx.eq[k]} dB`:k.includes('Q')?`${track.fx.eq[k]}`:`${Math.round(track.fx.eq[k])} Hz`; track.applyEq(); this.drawEqCurve(track); }));
      $('#eqBypass').onclick=()=>{ track.fx.eq.enabled=!track.fx.eq.enabled; track._connectChain(); toast(track.fx.eq.enabled?'EQ on':'EQ bypassed'); };
    } else if(type==='comp'){
      const presets=Object.keys(appConfig.compressorPresets||{});
      presets.forEach(k=>{ const o=document.createElement('option'); o.textContent=k; presetSel.appendChild(o); });
      presetSel.onchange=()=>{ Object.assign(track.fx.comp, appConfig.compressorPresets[presetSel.value], {enabled:true}); track.applyComp(); this.renderPluginBody(track,'comp'); };
      body.innerHTML=`<div style="display:flex; gap:12px; align-items:center; margin-bottom:12px"><button class="toggle-chip ${track.fx.comp.enabled?'active':''}" id="compToggle">${track.fx.comp.enabled?'● COMP ON':'○ COMP OFF'}</button><div class="gr-meter" style="flex:1"><div class="gr-fill" id="grFill"></div></div><span class="mono muted" style="font-size:11px">Gain Reduction</span><span class="val-badge mono" id="grVal">0 dB</span></div>
        <div class="ctrl-grid">${[{k:'threshold',label:'THRESHOLD',min:-60,max:0,step:1,unit:'dB'},{k:'ratio',label:'RATIO',min:1,max:20,step:0.5,unit:':1'},{k:'attack',label:'ATTACK',min:0.001,max:1,step:0.001,unit:'s'},{k:'release',label:'RELEASE',min:0.01,max:1,step:0.01,unit:'s'},{k:'knee',label:'KNEE',min:0,max:30,step:1,unit:'dB'},{k:'makeup',label:'MAKEUP GAIN',min:0,max:12,step:0.5,unit:'dB'}].map(c=>`<div class="ctrl-card"><h4>${c.label}</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${(track.fx.comp[c.k]-c.min)/(c.max-c.min)*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-comp="${c.k}" min="${c.min}" max="${c.max}" step="${c.step}" value="${track.fx.comp[c.k]}"><span class="val-badge mono">${track.fx.comp[c.k]} ${c.unit}</span></div></div>`).join('')}</div>`;
      $('#compToggle').onclick=()=>{ track.fx.comp.enabled=!track.fx.comp.enabled; track._connectChain(); this.renderPluginBody(track,'comp'); };
      body.querySelectorAll('[data-comp]').forEach(inp=> inp.addEventListener('input', e=>{ const k=e.target.dataset.comp; track.fx.comp[k]=parseFloat(e.target.value); e.target.nextElementSibling.textContent=`${track.fx.comp[k]} ${k==='ratio'?':1':k==='threshold'||k==='knee'||k==='makeup'?'dB':'s'}`; track.applyComp(); }));
      const tick=()=>{ if(!document.body.contains($('#grFill'))) return; const lvl=track.fx.comp.enabled? Math.min(24,-(track.nodes.comp.reduction||0)) : 0; $('#grFill').style.width=(lvl/24*100)+'%'; $('#grVal').textContent=`-${lvl.toFixed(1)} dB`; this._grRaf=requestAnimationFrame(tick); }; cancelAnimationFrame(this._grRaf); tick();
    } else if(type==='drive'){
      body.innerHTML=`<div class="ctrl-grid"><div class="ctrl-card"><h4>DRIVE</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${track.fx.drive.drive*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-drive="drive" min="0" max="1" step="0.01" value="${track.fx.drive.drive}"><span class="val-badge mono">${Math.round(track.fx.drive.drive*100)}%</span></div></div><div class="ctrl-card"><h4>TONE (LPF)</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${(track.fx.drive.tone-500)/5500*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-drive="tone" min="500" max="6000" step="10" value="${track.fx.drive.tone}"><span class="val-badge mono">${track.fx.drive.tone} Hz</span></div></div><div class="ctrl-card"><h4>DRY / WET MIX</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${track.fx.drive.mix*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-drive="mix" min="0" max="1" step="0.01" value="${track.fx.drive.mix}"><span class="val-badge mono">${Math.round(track.fx.drive.mix*100)}%</span></div><button class="toggle-chip ${track.fx.drive.enabled?'active':''}" id="driveToggle" style="justify-content:center">${track.fx.drive.enabled?'● ON':'○ BYPASS'}</button></div></div><div style="margin-top:12px; background:#0A0E14; border-radius:12px; padding:12px; border:1px solid var(--border)"><div class="mono" style="font-size:10px; letter-spacing:0.08em; color:var(--muted)">TRANSFER CURVE</div><canvas id="driveCurve" width="900" height="120" style="width:100%; height:120px; margin-top:8px"></canvas></div>`;
      this.drawDriveCurve(track); $('#driveToggle').onclick=()=>{ track.fx.drive.enabled=!track.fx.drive.enabled; track._connectChain(); this.renderPluginBody(track,'drive'); };
      body.querySelectorAll('[data-drive]').forEach(inp=> inp.addEventListener('input', e=>{ const k=e.target.dataset.drive; track.fx.drive[k]=parseFloat(e.target.value); e.target.nextElementSibling.textContent= k==='tone'?`${track.fx.drive[k]} Hz`:`${Math.round(track.fx.drive[k]*100)}%`; track.updateDrive(); this.drawDriveCurve(track); }));
    } else if(type==='delay'){
      body.innerHTML=`<div class="ctrl-grid"><div class="ctrl-card"><h4>TIME</h4><div class="ctrl-row"><input class="slider" type="range" data-delay="time" min="0.02" max="1.5" step="0.01" value="${track.fx.delay.time}"><span class="val-badge mono">${(track.fx.delay.time*1000).toFixed(0)} ms</span></div><div class="toggle-row">${(appConfig.delaySyncOptions||[]).map(o=>`<button class="chip ${track.fx.delay.sync===String(o.value)?'active':''}" data-sync="${o.value}">${o.label}</button>`).join('')}</div></div><div class="ctrl-card"><h4>FEEDBACK</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${track.fx.delay.feedback*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-delay="feedback" min="0" max="0.9" step="0.01" value="${track.fx.delay.feedback}"><span class="val-badge mono">${Math.round(track.fx.delay.feedback*100)}%</span></div></div><div class="ctrl-card"><h4>HIGH-CUT & MIX</h4><div class="ctrl-row"><span class="mono muted" style="font-size:11px">CUT</span><input class="slider" type="range" data-delay="highCut" min="800" max="12000" step="50" value="${track.fx.delay.highCut}"><span class="val-badge mono">${track.fx.delay.highCut} Hz</span></div><div class="ctrl-row"><span class="mono muted" style="font-size:11px">MIX</span><input class="slider" type="range" data-delay="mix" min="0" max="1" step="0.01" value="${track.fx.delay.mix}"><span class="val-badge mono">${Math.round(track.fx.delay.mix*100)}%</span></div><button class="toggle-chip ${track.fx.delay.enabled?'active':''}" id="delayToggle">${track.fx.delay.enabled?'● ON':'○ BYPASS'}</button></div></div>`;
      $('#delayToggle').onclick=()=>{ track.fx.delay.enabled=!track.fx.delay.enabled; track._connectChain(); this.renderPluginBody(track,'delay'); };
      body.querySelectorAll('[data-delay]').forEach(inp=> inp.addEventListener('input', e=>{ const k=e.target.dataset.delay; track.fx.delay[k]=parseFloat(e.target.value); if(k==='time'){ track.fx.delay.sync='free'; body.querySelectorAll('[data-sync]').forEach(x=>x.classList.toggle('active',x.dataset.sync==='free')); } e.target.nextElementSibling.textContent= k==='time'?`${(track.fx.delay[k]*1000).toFixed(0)} ms`:k==='highCut'?`${track.fx.delay[k]} Hz`:`${Math.round(track.fx.delay[k]*100)}%`; track.updateDelay(); }));
      body.querySelectorAll('[data-sync]').forEach(b=> b.addEventListener('click', ()=>{ body.querySelectorAll('[data-sync]').forEach(x=>x.classList.remove('active')); b.classList.add('active'); track.fx.delay.sync=b.dataset.sync; if(b.dataset.sync!=='free') { track.fx.delay.time=Math.min(1.5,engine.beatsToSec(parseFloat(b.dataset.sync)*4)); const ts=body.querySelector('[data-delay="time"]'); ts.value=track.fx.delay.time; ts.nextElementSibling.textContent=`${(track.fx.delay.time*1000).toFixed(0)} ms`; } track.updateDelay(); }));
    } else if(type==='reverb'){
      const presets=Object.keys(appConfig.reverbPresets||{}); presets.forEach(k=>{ const o=document.createElement('option'); o.textContent=k; o.selected=k===track.fx.reverb.preset; presetSel.appendChild(o); });
      presetSel.onchange=()=>{ const p=appConfig.reverbPresets[presetSel.value]; track.fx.reverb.preset=presetSel.value; Object.assign(track.fx.reverb, {decay:p.decay, preDelay:p.preDelay, mix:p.mix}); track.updateReverb(); this.renderPluginBody(track,'reverb'); };
      body.innerHTML=`<div class="ctrl-grid"><div class="ctrl-card"><h4>DECAY TIME</h4><div class="knob-lg"><div class="nub" style="transform:translateX(-50%) rotate(${(track.fx.reverb.decay/5)*270-135}deg)"></div></div><div class="ctrl-row"><input class="slider" type="range" data-rev="decay" min="0.2" max="5" step="0.05" value="${track.fx.reverb.decay}"><span class="val-badge mono">${track.fx.reverb.decay.toFixed(2)} s</span></div><canvas id="irPreview" width="300" height="60" style="width:100%; height:60px; background:#0A0E14; border-radius:8px; margin-top:6px"></canvas></div><div class="ctrl-card"><h4>PRE-DELAY</h4><div class="ctrl-row"><input class="slider" type="range" data-rev="preDelay" min="0" max="0.08" step="0.001" value="${track.fx.reverb.preDelay}"><span class="val-badge mono">${(track.fx.reverb.preDelay*1000).toFixed(0)} ms</span></div><h4 style="margin-top:10px">MIX</h4><div class="ctrl-row"><input class="slider" type="range" data-rev="mix" min="0" max="1" step="0.01" value="${track.fx.reverb.mix}"><span class="val-badge mono">${Math.round(track.fx.reverb.mix*100)}%</span></div><button class="toggle-chip ${track.fx.reverb.enabled?'active':''}" id="revToggle" style="width:100%; justify-content:center; margin-top:8px">${track.fx.reverb.enabled?'● ON':'○ BYPASS'}</button></div><div class="ctrl-card"><h4>ROOM MODEL</h4><div class="mono muted" style="font-size:11px; line-height:1.6">Procedural IR • Hall adds diffusion. Chamber tight & warm. Plate bright & dense.</div><div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap">${presets.map(k=>`<button class="chip ${k===track.fx.reverb.preset?'active':''}" data-preset="${k}">${k}</button>`).join('')}</div></div></div>`;
      this.drawIrPreview(track); $('#revToggle').onclick=()=>{ track.fx.reverb.enabled=!track.fx.reverb.enabled; track._connectChain(); this.renderPluginBody(track,'reverb'); };
      body.querySelectorAll('[data-rev]').forEach(inp=> inp.addEventListener('input', e=>{ const k=e.target.dataset.rev; track.fx.reverb[k]=parseFloat(e.target.value); e.target.nextElementSibling.textContent= k==='decay'?`${track.fx.reverb[k].toFixed(2)} s`:k==='preDelay'?`${(track.fx.reverb[k]*1000).toFixed(0)} ms`:`${Math.round(track.fx.reverb[k]*100)}%`; track.updateReverb(); this.drawIrPreview(track); }));
      body.querySelectorAll('[data-preset]').forEach(b=> b.addEventListener('click', ()=>{ track.fx.reverb.preset=b.dataset.preset; const p=appConfig.reverbPresets[b.dataset.preset]; Object.assign(track.fx.reverb, {decay:p.decay, preDelay:p.preDelay, mix:p.mix}); track.updateReverb(); this.renderPluginBody(track,'reverb'); }));
    }
    this.bindKnobs(body);
  }
  syncPower(){ const {track,type}=this._plugin||{}; if(track) $('#pluginPower').classList.toggle('on', track.fx[type].enabled!==false); }
  bindKnobs(body){
    body.querySelectorAll('input[type=range]').forEach(inp=>{
      const card=inp.closest('.ctrl-card'); let k=card&&card.querySelector('.knob-lg');
      if(!k || card.querySelectorAll('input[type=range]').length>1){ k=document.createElement('div'); k.className='knob-lg knob-mini'; k.innerHTML='<div class="nub"></div>'; inp.before(k); }
      const nub=k.querySelector('.nub'), min=+inp.min, max=+inp.max, step=+inp.step||1, log=min>0 && max/min>=8;
      const toP=v=> clamp(log? Math.log(v/min)/Math.log(max/min) : (v-min)/(max-min), 0, 1);
      const fromP=p=>{ p=clamp(p,0,1); const v=log? min*Math.pow(max/min,p) : min+p*(max-min); return clamp(Math.round(v/step)*step,min,max); };
      const sync=()=>{ const p=toP(+inp.value); k.style.setProperty('--p',p); nub.style.transform=`translateX(-50%) rotate(${p*270-135}deg)`; };
      const set=v=>{ inp.value=v; inp.dispatchEvent(new Event('input',{bubbles:true})); };
      inp.addEventListener('input',sync); inp.addEventListener('knobsync',sync); sync();
      k.addEventListener('mousedown',e=>{
        e.preventDefault(); const y0=e.clientY, p0=toP(+inp.value);
        const mv=ev=> set(fromP(p0+(y0-ev.clientY)/170*(ev.shiftKey?0.2:1)));
        const up=()=>{ window.removeEventListener('mousemove',mv); window.removeEventListener('mouseup',up); document.body.style.cursor=''; };
        document.body.style.cursor='ns-resize'; window.addEventListener('mousemove',mv); window.addEventListener('mouseup',up);
      });
      k.addEventListener('wheel',e=>{ e.preventDefault(); set(fromP(toP(+inp.value)-Math.sign(e.deltaY)*0.02)); },{passive:false});
      k.addEventListener('dblclick',()=> set(+inp.defaultValue));
    });
  }
  syncEq(track){ $$('#pluginBody [data-eq]').forEach(i=>{ const k=i.dataset.eq, v=track.fx.eq[k]; i.value=v; i.dispatchEvent(new Event('knobsync')); i.nextElementSibling.textContent= k.includes('Gain')?`${(+v).toFixed(1)} dB`:k.includes('Q')?(+v).toFixed(1):`${Math.round(v)} Hz`; }); }
  initEqCanvas(track){
    const cvs=$('#eqCanvas'); const draw=()=> this.drawEqCurve(track); draw();
    let dragging=null;
    const getBand=(x,w)=>{ const freqs=[track.fx.eq.hpFreq, track.fx.eq.lowMidFreq, track.fx.eq.highMidFreq, track.fx.eq.shelfFreq]; const logX=f=> (Math.log10(f)-Math.log10(20))/(Math.log10(20000)-Math.log10(20))*w; let best=0,bestD=Infinity; freqs.forEach((f,i)=>{ const d=Math.abs(logX(f)-x); if(d<bestD){bestD=d; best=i;}}); return ['hp','lm','hm','hs'][best]; };
    cvs.addEventListener('mousedown', e=>{ const r=cvs.getBoundingClientRect(); const x=(e.clientX-r.left)*(cvs.width/r.width); dragging=getBand(x, cvs.width); });
    window.addEventListener('mousemove', e=>{ if(!dragging) return; const r=cvs.getBoundingClientRect(); const x=e.clientX-r.left, y=e.clientY-r.top, w=r.width,h=r.height; const logFreq=20*Math.pow(20000/20, x/w); const gain=((h/2 - y)/(h*0.35))*12; if(dragging==='hp') track.fx.eq.hpFreq=clamp(logFreq,20,500); if(dragging==='lm'){track.fx.eq.lowMidFreq=clamp(logFreq,80,2000); track.fx.eq.lowMidGain=clamp(gain,-12,12);} if(dragging==='hm'){track.fx.eq.highMidFreq=clamp(logFreq,800,8000); track.fx.eq.highMidGain=clamp(gain,-12,12);} if(dragging==='hs'){track.fx.eq.shelfFreq=clamp(logFreq,1000,20000); track.fx.eq.shelfGain=clamp(gain,-12,12);} track.applyEq(); draw(); this.syncEq(track); });
    window.addEventListener('mouseup', ()=> dragging=null);
    cvs.addEventListener('wheel', e=>{ e.preventDefault(); const band=getBand((e.clientX-cvs.getBoundingClientRect().left)*(cvs.width/cvs.getBoundingClientRect().width), cvs.width); const delta=e.deltaY>0?-0.1:0.1; if(band==='lm') track.fx.eq.lowMidQ=clamp(track.fx.eq.lowMidQ+delta,0.3,5); if(band==='hm') track.fx.eq.highMidQ=clamp(track.fx.eq.highMidQ+delta,0.3,5); track.applyEq(); draw(); }, {passive:false});
  }
  drawEqCurve(track){
    const cvs=$('#eqCanvas'); if(!cvs) return; const ctx=cvs.getContext('2d'), w=cvs.width, h=cvs.height;
    ctx.clearRect(0,0,w,h); ctx.fillStyle='#070A10'; ctx.fillRect(0,0,w,h);
    ctx.strokeStyle='rgba(255,255,255,0.06)'; for(let i=0;i<7;i++){ const y=h*0.15 + i*(h*0.7/6); ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(w,y); ctx.stroke(); }
    for(let f of [31,62,125,250,500,1000,2000,4000,8000,16000]){ const x=(Math.log10(f)-Math.log10(20))/(Math.log10(20000)-Math.log10(20))*w; ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke(); ctx.fillStyle='rgba(255,255,255,0.35)'; ctx.font='10px Geist Mono'; ctx.fillText(f>=1000?(f/1000+'k'):f, x+4, h-6); }
    const fr=new Float32Array(w), mg=new Float32Array(w), ph=new Float32Array(w), tot=new Float32Array(w);
    for(let x=0;x<w;x++) fr[x]=20*Math.pow(1000,x/w);
    if(track.fx.eq.enabled!==false) ['hp','lm','hm','hs'].forEach(k=>{ track.nodes[k].getFrequencyResponse(fr,mg,ph); for(let x=0;x<w;x++) tot[x]+=20*Math.log10(Math.max(mg[x],1e-5)); });
    ctx.strokeStyle=track.color; ctx.lineWidth=2; ctx.beginPath(); for(let x=0;x<w;x++){ const f=20*Math.pow(20000/20, x/w), mag=clamp(tot[x],-24,24), y=h/2 - mag/12*(h*0.35); if(x===0) ctx.moveTo(x,y); else ctx.lineTo(x,y); } ctx.stroke(); ctx.globalAlpha=0.18; ctx.lineTo(w,h/2); ctx.lineTo(0,h/2); ctx.closePath(); ctx.fillStyle=track.color; ctx.fill(); ctx.globalAlpha=1;
    [{f:track.fx.eq.hpFreq,g:0,c:'#9AA0AE'},{f:track.fx.eq.lowMidFreq,g:track.fx.eq.lowMidGain,c:'#00F0FF'},{f:track.fx.eq.highMidFreq,g:track.fx.eq.highMidGain,c:'#7C3AED'},{f:track.fx.eq.shelfFreq,g:track.fx.eq.shelfGain,c:'#FACC15'}].forEach(b=>{ const x=(Math.log10(b.f)-Math.log10(20))/(Math.log10(20000)-Math.log10(20))*w, y=h/2 - b.g/12*(h*0.35); ctx.fillStyle=b.c; ctx.beginPath(); ctx.arc(x,y,7,0,Math.PI*2); ctx.fill(); ctx.strokeStyle='#000'; ctx.lineWidth=2; ctx.stroke(); });
  }
  drawDriveCurve(track){ const cvs=$('#driveCurve'); if(!cvs) return; const ctx=cvs.getContext('2d'), w=cvs.width,h=cvs.height; ctx.clearRect(0,0,w,h); ctx.fillStyle='#070A10'; ctx.fillRect(0,0,w,h); ctx.strokeStyle='rgba(255,255,255,0.08)'; ctx.beginPath(); ctx.moveTo(0,h/2); ctx.lineTo(w,h/2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(w/2,0); ctx.lineTo(w/2,h); ctx.stroke(); const curve=track.nodes.drive?.curve; if(curve){ ctx.strokeStyle=track.color; ctx.lineWidth=2; ctx.beginPath(); for(let i=0;i<curve.length;i++){ const x=(i/curve.length)*w, y=h/2 - curve[i]*h*0.42; if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y); } ctx.stroke(); } }
  drawIrPreview(track){ const cvs=$('#irPreview'); if(!cvs) return; const ctx=cvs.getContext('2d'), w=cvs.width,h=cvs.height; ctx.clearRect(0,0,w,h); ctx.fillStyle='#070A10'; ctx.fillRect(0,0,w,h); const buf=track.nodes.reverb.buffer; if(!buf) return; const data=buf.getChannelData(0); ctx.strokeStyle=track.color; ctx.lineWidth=1; ctx.beginPath(); for(let x=0;x<w;x++){ const idx=Math.floor(x/w*data.length), v=data[idx]||0, y=h/2 - v*h*0.45; if(x===0) ctx.moveTo(x,y); else ctx.lineTo(x,y); } ctx.stroke(); }

  startMeters(){
    const canvas=$('#masterMeter'); if(!canvas) return; const mCtx=canvas.getContext('2d');
    const draw=()=>{
      requestAnimationFrame(draw);
      if(engine.masterAnalyser){
        const data=new Uint8Array(engine.masterAnalyser.fftSize); engine.masterAnalyser.getByteTimeDomainData(data);
        let pk=0; for(let i=0;i<data.length;i++) pk=Math.max(pk, Math.abs(data[i]-128)/128); this._pk=Math.max(pk,(this._pk||0)*0.92);
        const leftMax=this._pk, rightMax=this._pk;
        mCtx.clearRect(0,0,canvas.width,canvas.height); mCtx.fillStyle='#0a0a0a'; mCtx.fillRect(0,0,canvas.width,canvas.height);
        [[3,leftMax],[16,rightMax]].forEach(([x,val])=>{ const h=val*canvas.height; const grad=mCtx.createLinearGradient(0,canvas.height,0,0); grad.addColorStop(0,'#22C55E'); grad.addColorStop(0.6,'#FACC15'); grad.addColorStop(1,'#FF3B5C'); mCtx.fillStyle=grad; mCtx.fillRect(x, canvas.height-h, 7, h); });
        const db=gainToDb((leftMax+rightMax)/2); const dbEl=$('#masterDb'); if(dbEl){ dbEl.textContent= leftMax<0.01? '-∞ dB' : (db>0?'+':'')+db.toFixed(1)+' dB'; dbEl.style.color= leftMax>0.95? 'var(--red)' : leftMax>0.8? 'var(--yellow)' : 'var(--green)'; }
      }
    }; draw();
  }
  saveSession(){
    const data={ meta:{bpm:engine.bpm, timeSig:engine.timeSig, masterVol:engine.masterVol}, markers:this.markerMgr.markers, tracks:this.tracks.map(t=>({ name:t.name, color:t.color, volume:t.volume, pan:t.pan, muted:t.muted, solo:t.solo, fileName:t.fileName, regions:t.regions, fx:t.fx })) };
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}), url=URL.createObjectURL(blob), a=document.createElement('a'); a.href=url; a.download=`BHAR-8Track-${new Date().toISOString().slice(0,10)}.json`; a.click(); URL.revokeObjectURL(url);
    localStorage.setItem('bhar-8track-session', JSON.stringify(data)); toast('Session saved — JSON + localStorage');
  }
  loadSession(data){
    engine.bpm=data.meta?.bpm||120; engine.timeSig=data.meta?.timeSig||'4/4'; engine.masterVol=data.meta?.masterVol||0.85;
    $('#bpmInput').value=engine.bpm; $('#timeSig').value=engine.timeSig; $('#masterVol').value=engine.masterVol; engine.setMasterVol(engine.masterVol); engine.beatsPerBar=parseInt(engine.timeSig.split('/')[0])||4;
    this.markerMgr.load(data.markers||[]); this.renderMarkers();
    const bufferMap=new Map(); this.tracks.forEach(t=>{ if(t.buffer) bufferMap.set(t.fileName, t.buffer); });
    this.tracks=[]; engine.tracks=[];
    (async()=>{
      for(const td of data.tracks){
        const ch=new TrackChannel(uid(), td.name, td.color); await ch.initNodes();
        ch.volume=td.volume; ch.pan=td.pan; ch.muted=td.muted; ch.solo=td.solo; ch.fx=td.fx||ch.fx; ch.fileName=td.fileName||''; ch.regions=td.regions||[];
        if(bufferMap.has(td.fileName)) ch.buffer=bufferMap.get(td.fileName);
        ch.setVolume(ch.volume); ch.setPan(ch.pan); ch.applyEq(); ch.applyComp(); ch.updateDrive(); ch.updateDelay(); ch.updateReverb();
        this.tracks.push(ch); engine.tracks.push(ch);
      }
      if(!this.tracks.length) await this.addTrack();
      this.renderAll(); toast('Session loaded');
    })();
  }
  async bounce(){
    const btn=$('#btnBounce'), prev=btn.innerHTML; btn.textContent='⏳ Rendering...'; btn.disabled=true;
    let maxBeat=16; this.tracks.forEach(t=> t.regions.forEach(r=> maxBeat=Math.max(maxBeat, r.startBeat+r.durationBeats)));
    let maxSec=engine.beatsToSec(maxBeat)+2; maxSec=Math.min(90, Math.max(10, maxSec));
    toast(`Bouncing ${maxSec.toFixed(1)}s offline…`);
    try{ const rendered=await engine.bounce(maxSec); const wav=this.encodeWav(rendered), blob=new Blob([wav],{type:'audio/wav'}), url=URL.createObjectURL(blob), a=document.createElement('a'); a.href=url; a.download=`BHAR-Bounce-${Date.now()}.wav`; a.click(); URL.revokeObjectURL(url); toast(`Bounce done — ${maxSec.toFixed(1)}s • 48kHz WAV`); }
    catch(e){ console.error(e); toast('Bounce failed: '+e.message,'err'); }
    finally{ btn.innerHTML=prev; btn.disabled=false; }
  }
  encodeWav(audioBuffer){
    const numCh=2, sr=audioBuffer.sampleRate, len=audioBuffer.length, bytesPerSample=2, blockAlign=numCh*bytesPerSample, byteRate=sr*blockAlign, dataSize=len*blockAlign, buf=new ArrayBuffer(44+dataSize), view=new DataView(buf);
    const writeStr=(off,s)=>{ for(let i=0;i<s.length;i++) view.setUint8(off+i,s.charCodeAt(i)); };
    writeStr(0,'RIFF'); view.setUint32(4,36+dataSize,true); writeStr(8,'WAVE'); writeStr(12,'fmt '); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,numCh,true); view.setUint32(24,sr,true); view.setUint32(28,byteRate,true); view.setUint16(32,blockAlign,true); view.setUint16(34,16,true); writeStr(36,'data'); view.setUint32(40,dataSize,true);
    let off=44; for(let i=0;i<len;i++) for(let ch=0;ch<numCh;ch++){ const s=Math.max(-1,Math.min(1,audioBuffer.getChannelData(ch)[i]||0)); view.setInt16(off, s<0? s*0x8000 : s*0x7FFF, true); off+=2; }
    return buf;
  }
}
const ui=new UIManager(); ui.init();
window.bhar={engine, ui};
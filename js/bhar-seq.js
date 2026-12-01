'use strict';
const $=s=>document.querySelector(s),names=['Kick','Snare','Clap','Closed hat','Open hat','Rim','Tom','Percussion'],colors=['#85e9ff','#b3acff','#edb5ed','#80d6ce','#92b9ff','#b3a3dd','#e3b9ca','#accfe2'],genres=['All','Acoustic','Electronic','Hip-hop','Trap'];
let presets=[],preset,pattern=[],muted=Array(8).fill(false),loopLength=32,dirty=false,ctx,master,noise,playing=false,step=0,nextTime=0,timer,visual=[],raf,shown=-1,bus,activeHats=[];const cells=[],nums=[];
function el(tag,cls,txt){let e=document.createElement(tag);e.className=cls;if(txt!==undefined)e.textContent=txt;return e}
function format(n){return String(n).padStart(2,'0')}
function repaint(){cells.forEach((row,r)=>row.forEach((b,c)=>{b.classList.toggle('active',pattern[r][c]);b.setAttribute('aria-pressed',!!pattern[r][c])}));$('#preset').value=preset.id;$('#count').textContent=`${format(preset.id)} / ${presets.length}${dirty?' *':''}`}
function grid(){let g=$('#grid');g.append(el('div','barspacer'));g.append(el('div','barname','BAR 01'),el('div','barname second','BAR 02'),el('div','tracklabel','TRACK'));g.lastChild.style.cssText='grid-column:span 1;background:none;border:0;padding-left:0;font-size:8px';for(let j=0;j<8;j++){let group=el('div','gridnum'+(j>=4?' second':''));group.dataset.bank=Math.floor(j/2);for(let i=0;i<4;i++){let n=el('span','',format(j*4+i+1));nums.push(n);group.append(n)}g.append(group)}names.forEach((name,r)=>{cells[r]=[];let t=el('div','track'),a=el('button','sound',name),m=el('button','mute','M');t.style.setProperty('--c',colors[r]);a.title='Audition '+name;a.setAttribute('aria-label',a.title);a.dataset.short=['Kick','Snare','Clap','C. hat','O. hat','Rim','Tom','Perc'][r];a.onclick=()=>{audio();hit(r,ctx.currentTime+.01)};m.setAttribute('aria-label','Mute '+name);m.setAttribute('aria-pressed','false');m.onclick=()=>{muted[r]=!muted[r];m.classList.toggle('muted',muted[r]);m.setAttribute('aria-pressed',muted[r]);cells[r].forEach(b=>b.classList.toggle('dim',muted[r]))};t.append(a,m);g.append(t);for(let k=0;k<8;k++){let group=el('div','group '+(k%2?'alt':'')+(k>=4?' second':''));group.dataset.bank=Math.floor(k/2);group.style.setProperty('--c',colors[r]);for(let i=0;i<4;i++){let c=k*4+i,b=el('button','pad');b.setAttribute('aria-label',`${name}, step ${c+1}`);b.onclick=()=>{pattern[r][c]=+!pattern[r][c];dirty=true;repaint();if(!playing&&pattern[r][c]&&!muted[r]){audio();hit(r,ctx.currentTime+.01)}};group.append(b);cells[r].push(b)}g.append(group)}})}
let pageIndex=0,variation=0;
function setPage(index){pageIndex=index;document.querySelectorAll('[data-bank]').forEach(g=>g.classList.toggle('inpage',+g.dataset.bank===index));document.querySelectorAll('[data-page]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.page===index))}
for(const b of document.querySelectorAll('[data-page]'))b.onclick=()=>setPage(+b.dataset.page);
function randomise(){
 if(!preset)return;
 const style=preset.genre,trap=style==='Trap',house=style==='Electronic',live=style==='Acoustic',chance=p=>Math.random()<p,pick=a=>a[Math.floor(Math.random()*a.length)];
 const next=pattern.map(row=>row.slice());next.forEach(row=>row.fill(0,0,loopLength));
 const kicks=house?[0,4,8,12]:pick(trap?[[0,7,12],[0,5,14],[0,11,13]]:[[0,6,10],[0,3,8],[0,7,10],[0,9,14]]);
 const hatGap=trap||chance(.8)?2:4,offbeat=house&&chance(.6);
 for(let offset=0;offset<loopLength;offset+=16){const add=(r,i)=>{next[r][offset+i]=1};
  kicks.forEach(i=>add(0,i));if(chance(.72))add(0,pick([3,7,11,14,15]));
  for(const i of trap?[8]:[4,12]){add(1,i);if(chance(house||trap?.72:.23))add(2,i)}
  if(chance(.44))add(1,pick([3,11,15]));
  for(let i=0;i<16;i++)if((i%hatGap===0&&chance(.91))||(trap&&i>11&&chance(.62)))add(3,i);
  for(const i of offbeat?[2,6,10,14]:[pick([2,6,10,14,15])]){add(4,i);next[3][offset+i]=0}
  add(5,pick([2,3,6,7,10,11,14]));if(chance(.53))add(5,pick([1,5,9,15]));
  if(chance(live?.8:.42))add(6,pick([7,11,14,15]));add(7,pick([1,2,5,6,9,10,13,14]));
  if(offset+16===loopLength&&chance(.65))add(pick([1,3,6]),15);
 }
 if(next.every((row,r)=>row.every((v,c)=>v===pattern[r][c])))next[7][loopLength-1]^=1;
 pattern=next;dirty=true;repaint();variation++;$('#notice').textContent=`Variation ${variation} generated for ${loopLength} steps.`;
 $('#random').animate?.([{filter:'brightness(1.55)'},{filter:'brightness(1)'}],{duration:230});
}
$('#random').onclick=randomise;
function select(p){setPage(0);reset(true);preset=p;$('#kitname').textContent=kits[p.genre].name.toUpperCase()+'  /  KIT';pattern=p.tracks.map(s=>Array.from(s,Number));dirty=false;$('#bpm').value=p.bpm;$('#swing').value=p.swing;$('#swingout').textContent=p.swing+'%';repaint()}
function changeLength(length){
  if(length===loopLength)return;
  loopLength=length;step%=length;if(pageIndex*8>=length)setPage(0);
  if(shown>=length)highlight(-1);
  $('#grid').classList.toggle('onebar',length===16);
  document.querySelectorAll('[data-length]').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.length)===length));
}
for(const b of document.querySelectorAll('[data-length]'))b.onclick=()=>changeLength(Number(b.dataset.length));
function cycle(delta){if(!preset)return;select(presets[(presets.indexOf(preset)+delta+presets.length)%presets.length])}
$('#prev').onclick=()=>cycle(-1);$('#next').onclick=()=>cycle(1);
$('#preset').onchange=e=>select(presets.find(p=>p.id===Number(e.target.value)));
// Each kit uses its own drum tunings, envelopes, stick transients and room send.
const kits={
 'Hip-hop':{name:'Dust Room',root:51,decay:.40,shell:179,wire:2600,hat:6600,room:.12,drive:1.8},
 'Acoustic':{name:'Studio Birch',root:64,decay:.29,shell:214,wire:3650,hat:9000,room:.25,drive:1.12},
 'Electronic':{name:'Ion Circuit',root:52,decay:.39,shell:192,wire:4200,hat:8100,room:.15,drive:1.55},
 'Trap':{name:'Glacier 808',root:43.65,decay:.84,shell:238,wire:5150,hat:9900,room:.10,drive:1.4}
};
let analyser,room,saturation,previousKick;const library=new Map();
function newBus(){bus=ctx.createGain();bus.gain.value=.76;bus.connect(saturation);activeHats=[];previousKick=null}
function audio(){if(!ctx){const AC=window.AudioContext||window.webkitAudioContext;try{ctx=new AC({sampleRate:48000})}catch{ctx=new AC()}
 master=ctx.createDynamicsCompressor();master.threshold.value=-12;master.knee.value=9;master.ratio.value=3;master.attack.value=.012;master.release.value=.12;
 saturation=ctx.createWaveShaper();saturation.curve=Float32Array.from({length:4097},(_,i)=>Math.tanh((i/2048-1)*1.15)*.94);saturation.oversample='2x';saturation.connect(master);
 analyser=ctx.createAnalyser();analyser.fftSize=1024;master.connect(analyser);analyser.connect(ctx.destination);
 room=ctx.createConvolver();const ir=ctx.createBuffer(2,Math.ceil(ctx.sampleRate*.36),ctx.sampleRate);for(let ch=0;ch<2;ch++){let a=ir.getChannelData(ch);for(let i=0;i<a.length;i++){let t=i/ctx.sampleRate;a[i]=t<.011?0:(Math.random()*2-1)*Math.exp(-22*t)*.4}for(const [time,v] of [[.018,.9],[.031,.52],[.049,.37]])a[Math.round((time+ch*.0029)*ctx.sampleRate)]+=v}room.buffer=ir;room.connect(saturation);newBus()}if(ctx.state==='suspended')ctx.resume();prepareKit()}
function prepareKit(){let genre=preset.genre;if(library.has(genre))return;const k=kits[genre],ac=genre==='Acoustic',trap=genre==='Trap',dust=genre==='Hip-hop';let bank=[];library.set(genre,bank);
 const sr=ctx.sampleRate,tau=2*Math.PI,metal=[3481,4813,5741,6739,7907,9133];
 for(let r=0;r<8;r++) {let len=[k.decay*1.4,.32,.36,.12,.55,.12,.48,.21][r],buf=ctx.createBuffer(1,Math.ceil(len*sr),sr),a=buf.getChannelData(0),lp=0,band=0,sl=0,ph=0,energy=0;
 const cut=[1900,k.wire,1800,k.hat,k.hat*.79,2900,1800,5200][r],alpha=1-Math.exp(-tau*cut/sr),low=1-Math.exp(-tau*cut*.35/sr);let seed=(r+1)*143+Math.floor(k.root*39);
 for(let i=0;i<a.length;i++){let t=i/sr;seed=(Math.imul(seed,1664525)+1013904223)>>>0;let n=seed/2147483648-1;lp+=alpha*(n-lp);sl+=low*(lp-sl);band=lp-sl;let x=0;
 if(r===0){ph+=tau*(k.root+104*Math.exp(-t/.023)+56*Math.exp(-t/.004))/sr;let sub=Math.sin(ph)+.17*Math.sin(2*ph)*Math.exp(-t/.12);x=Math.tanh(sub*k.drive)*Math.exp(-t/(k.decay*.245))+band*Math.exp(-t/.007)*.68;if(ac)x+=.19*Math.sin(tau*121*t)*Math.exp(-t/.051)}
 if(r===1){let shell=Math.sin(tau*k.shell*t+2.2*(1-Math.exp(-t/.015)))*.6+.24*Math.sin(tau*k.shell*1.66*t);x=shell*Math.exp(-t/(ac?.052:.037))+(band*3.3+(n-lp)*.19)*Math.exp(-t/(dust?.056:.047))*(.85+.15*Math.cos(201*t))+lp*.4*Math.exp(-t/.004)}
 if(r===2){let burst=0;for(let d of [0,.009,.021,.034])if(t>=d)burst+=Math.exp(-(t-d)/(d===.034?.053:.006));x=band*3.25*burst+(n-lp)*.15*Math.exp(-t/.077)}
 if(r===3||r===4){let m=0;for(let f of metal)m+=Math.sin(tau*f*(ac?1.06:dust?.86:1)*t);let dur=r===4?(trap?.073:.10):(trap?.014:ac?.027:.020);x=((n-lp)*1.3+(lp-sl)*.68+.053*m*Math.exp(-t/.046))*Math.exp(-t/dur);x+=.09*Math.sin(tau*4300*t)*Math.exp(-t/.0025)}
 if(r===5)x=(.75*Math.sin(tau*829*t)+.55*Math.sin(tau*1324*t)+.22*Math.sin(tau*2063*t))*Math.exp(-t/.012)+band*.92*Math.exp(-t/.006);
 if(r===6){ph+=tau*(k.root*2.35+86*Math.exp(-t/.033))/sr;x=(Math.sin(ph)+.38*Math.sin(ph*1.54)*Math.exp(-t/.071))*Math.exp(-t/.096)+band*Math.exp(-t/.012)*.7}
 if(r===7){x=ac||dust?(n-sl)*Math.exp(-t/.039)*Math.min(1,t/.009)+.16*Math.sin(tau*920*t)*Math.exp(-t/.018):(.42*Math.sin(tau*548*t)+.36*Math.sin(tau*833*t))*Math.exp(-t/.037)+band*.8*Math.exp(-t/.012)}
 x*=Math.min(1,i/Math.max(1,sr*.0006),(a.length-i)/(sr*.004));a[i]=x;energy=Math.max(energy,Math.abs(x))}
 const level=[.96,.82,.69,.42,.46,.59,.78,.42][r]/Math.max(.1,energy);for(let i=0;i<a.length;i++)a[i]*=level;bank.push(buf)} }
function hit(r,t,vel=1){const k=kits[preset.genre];let s=ctx.createBufferSource(),g=ctx.createGain(),pan=ctx.createStereoPanner(),send=ctx.createGain();s.buffer=library.get(preset.genre)[r];s.detune.value=(preset.id%5-2)*(r===0?13:29)+(Math.random()-.5)*(r===0?3:22);g.gain.value=vel*(.96+Math.random()*.04);pan.pan.value=[0,-.04,.08,-.26,.3,-.29,.24,.37][r];send.gain.value=k.room*[.07,.86,1,.29,.48,.69,.60,.65][r];s.connect(g);g.connect(pan);pan.connect(bus);pan.connect(send);send.connect(room);
 if(r===3||r===4){for(const h of activeHats)h.gain.setTargetAtTime(.00001,t,.006);activeHats=[g]}
 if(r===0){if(previousKick)previousKick.gain.setTargetAtTime(.00001,t,.009);previousKick=g}
 s.onended=()=>{s.disconnect();g.disconnect();pan.disconnect();send.disconnect()};s.start(t)}
function highlight(n){if(shown>=0){nums[shown].classList.remove('now');cells.forEach(row=>row[shown].classList.remove('now'))}shown=n;if(n>=0){nums[n].classList.add('now');cells.forEach(row=>row[n].classList.add('now'))}}
function schedule(){while(nextTime<ctx.currentTime+.09){let d=60/(Math.max(40,Math.min(240,+$('#bpm').value||92))*4),sw=+$('#swing').value/100;pattern.forEach((row,r)=>{if(row[step]&&!muted[r])hit(r,nextTime,step%4===0?1:step%2?.77:.91)});visual.push({time:nextTime,step});nextTime+=2*d*(step%2?1-sw:sw);step=(step+1)%loopLength}}
function draw(){while(visual.length&&visual[0].time<=ctx.currentTime)highlight(visual.shift().step%loopLength);if(playing)raf=requestAnimationFrame(draw)}
function reset(rewind){playing=false;clearInterval(timer);cancelAnimationFrame(raf);if(bus&&ctx){bus.disconnect();newBus()}step=rewind?0:(visual[0]?.step??step)%loopLength;visual=[];if(rewind)highlight(-1);$('#play').innerHTML='<b>▶</b> Play';$('#status').textContent=rewind?'STANDBY':'PAUSED';$('.status').classList.remove('on')}
function toggle(){if(!preset)return;if(playing){reset(false);return}audio();playing=true;nextTime=ctx.currentTime+.035;$('#play').innerHTML='<b>Ⅱ</b> Pause';$('#status').textContent='PLAYING';$('.status').classList.add('on');schedule();timer=setInterval(schedule,22);draw()}
$('#play').onclick=toggle;$('#stop').onclick=()=>recordState==='recording'?stopTake():reset(true);$('#help').onclick=()=>$('#guide').showModal();$('#clear').onclick=()=>{if(preset)$('#confirm').showModal()};$('#cancel').onclick=()=>$('#confirm').close();$('#yes').onclick=()=>{reset(true);pattern.forEach(row=>row.fill(0));dirty=true;repaint();$('#confirm').close()};$('#swing').oninput=()=>{$('#swingout').textContent=$('#swing').value+'%';dirty=true;repaint()};$('#bpm').onchange=()=>{$('#bpm').value=Math.max(40,Math.min(240,Math.round(+$('#bpm').value||92)));dirty=true;repaint()};window.addEventListener('keydown',e=>{if(e.code==='Space'&&!e.repeat&&!document.querySelector('dialog[open]')&&!['INPUT','BUTTON','SELECT'].includes(e.target.tagName)){e.preventDefault();toggle()}});function init(data){presets=data;grid();for(const genre of genres.slice(1)){const g=document.createElement('optgroup');g.label=genre;for(const p of data.filter(p=>p.genre===genre)){g.append(new Option(`${format(p.id)} / ${p.name}`,p.id))}$('#preset').append(g)}select(presets[0])}
fetch('../json/bhar-seq.json').then(r=>{if(!r.ok)throw Error();return r.json()}).then(init).catch(()=>{$('#loadmsg').textContent='Open bhar-seq.json to load presets';let f=el('input','');f.type='file';f.accept='.json';$('.presetbox').append(f);f.onchange=async()=>{try{init(JSON.parse(await f.files[0].text()));f.remove();$('#loadmsg').textContent=''}catch{$('#loadmsg').textContent='Choose the supplied preset JSON file'}}});

// Capture the post-compressor stereo mix. No microphone or lossy codec is used.
class PCM48Writer {
 constructor(rate,emit){this.rate=rate;this.emit=emit;this.inputFrame=0;this.next=0;this.frames=0;this.l=0;this.r=0;this.allocate()}
 allocate(){this.bytes=new Uint8Array(4096*6);this.offset=0}
 flush(){if(this.offset){this.emit(this.bytes.slice(0,this.offset));this.allocate()}}
 write(x){let n=Math.round(Math.max(-1,Math.min(1,x))*(x<0?8388608:8388607));this.bytes[this.offset++]=n;this.bytes[this.offset++]=n>>8;this.bytes[this.offset++]=n>>16}
 push(left,right){for(let i=0;i<left.length;i++,this.inputFrame++){const a=left[i],b=right[i];while(this.next<=this.inputFrame){const u=this.inputFrame-this.next;this.write(a+(this.l-a)*u);this.write(b+(this.r-b)*u);this.frames++;this.next+=this.rate/48000;if(this.offset===this.bytes.length)this.flush();if(this.frames>=48000*180)return true}this.l=a;this.r=b}return false}
}
function wavHeader(n){const buffer=new ArrayBuffer(44),v=new DataView(buffer);function text(at,s){for(let i=0;i<s.length;i++)v.setUint8(at+i,s.charCodeAt(i))}text(0,'RIFF');v.setUint32(4,n+36,true);text(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,48000,true);v.setUint32(28,288000,true);v.setUint16(32,6,true);v.setUint16(34,24,true);text(36,'data');v.setUint32(40,n,true);return buffer}
let recordState='idle',tap,silent,parts=[],takeURL='',takeName='',started=0,workletReady=false,localWriter,clockID,takeNo=0;
const elapsed=s=>`${format(Math.floor(s/60))}:${format(Math.floor(s%60))}`;
const processorCode=`${PCM48Writer.toString()}\nclass Capture extends AudioWorkletProcessor{constructor(){super();this.done=false;this.w=new PCM48Writer(sampleRate,b=>this.port.postMessage({chunk:b},[b.buffer]));this.port.onmessage=e=>{if(e.data==='end')this.finish()}}finish(){if(this.done)return;this.done=true;this.w.flush();this.port.postMessage({done:true})}process(inputs){if(this.done)return false;const a=inputs[0];if(a?.[0]&&this.w.push(a[0],a[1]||a[0]))this.finish();return !this.done}}registerProcessor('bhar-master-capture',Capture);`;
function recorderLocks(b){for(const id of ['preset','prev','next','clear'])$('#'+id).disabled=b;$('#review').disabled=b||!takeURL}
function teardown(){if(tap){try{master.disconnect(tap)}catch{}tap.disconnect();if(tap.port)tap.port.close();else tap.onaudioprocess=null;tap=null}if(silent){silent.disconnect();silent=null}clearInterval(clockID);localWriter=null}
function finishTake(){if(recordState==='idle')return;teardown();reset(true);recordState='idle';$('#record').disabled=false;$('#record').innerHTML='<i></i>Rec';$('#record').setAttribute('aria-label','Record take');$('.machine').classList.remove('recording');let bytes=parts.reduce((x,b)=>x+b.byteLength,0);if(bytes){const blob=new Blob([wavHeader(bytes),...parts],{type:'audio/wav'});if(takeURL)URL.revokeObjectURL(takeURL);takeURL=URL.createObjectURL(blob);takeNo++;takeName=`BHAR-${preset.name.replace(/\s+/g,'-')}-take-${format(takeNo)}.wav`;$('#takemeta').textContent=`${preset.name} · Take ${format(takeNo)} · ${(bytes/288000).toFixed(1)} s · 48 kHz / 24-bit stereo`;$('#clock').textContent=elapsed(bytes/288000);$('#takeLabel').textContent='TAKE '+format(takeNo)+' READY';$('#player').src=takeURL;$('#save').disabled=true;$('#listenmsg').textContent='Play the preview to enable WAV download.';$('#preview').showModal()}else $('#recmsg').textContent='Take was too short. Record again to capture audio.';parts=[];recorderLocks(false)}
async function startTake(){if(!preset||recordState!=='idle')return;recordState='arming';recorderLocks(true);$('#record').disabled=true;$('#recmsg').textContent='';try{audio();await ctx.resume();if(ctx.audioWorklet&&!workletReady){const u=URL.createObjectURL(new Blob([processorCode],{type:'application/javascript'}));try{await ctx.audioWorklet.addModule(u);workletReady=true}catch{}finally{URL.revokeObjectURL(u)}}parts=[];if(workletReady){tap=new AudioWorkletNode(ctx,'bhar-master-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2],channelCount:2,channelCountMode:'explicit'});tap.port.onmessage=e=>{if(e.data.chunk)parts.push(e.data.chunk);if(e.data.done)finishTake()}}else{tap=ctx.createScriptProcessor(1024,2,2);localWriter=new PCM48Writer(ctx.sampleRate,b=>parts.push(b));tap.onaudioprocess=e=>{if(recordState==='recording'&&localWriter.push(e.inputBuffer.getChannelData(0),e.inputBuffer.getChannelData(1)))stopTake()}}
 silent=ctx.createGain();silent.gain.value=0;master.connect(tap);tap.connect(silent);silent.connect(ctx.destination);started=ctx.currentTime;recordState='recording';$('#record').innerHTML='<i></i>End';$('#record').setAttribute('aria-label','Stop recording and preview');$('#record').disabled=false;$('.machine').classList.add('recording');$('#takeLabel').textContent='RECORDING';$('#clock').textContent='00:00';clockID=setInterval(()=>$('#clock').textContent=elapsed(ctx.currentTime-started),180);if(!playing)toggle()
 }catch(err){teardown();recordState='idle';parts=[];recorderLocks(false);$('#record').disabled=false;$('#recmsg').textContent='Recording could not start. Open the sequencer in a browser with Web Audio support.'}}
function stopTake(){if(recordState!=='recording')return;recordState='finishing';$('#record').disabled=true;if(localWriter){localWriter.flush();finishTake()}else tap.port.postMessage('end')}
$('#record').onclick=()=>recordState==='recording'?stopTake():startTake();$('#play').onclick=()=>recordState==='recording'&&playing?stopTake():toggle();
$('#review').onclick=()=>{if(takeURL){reset(true);$('#preview').showModal()}};$('#back').onclick=()=>$('#preview').close();$('#preview').onclose=()=>$('#player').pause();$('#player').addEventListener('timeupdate',()=>{if($('#player').played.length&&$('#player').played.end(0)>0){$('#save').disabled=false;$('#listenmsg').textContent='Save this take, or return to the editor.'}});
$('#save').onclick=()=>{if($('#save').disabled||!takeURL)return;const a=document.createElement('a');a.href=takeURL;a.download=takeName;document.body.append(a);a.click();a.remove()};
// Layered auroral filaments, drawn locally (no external image assets).
for(let i=0;i<72;i++){let path=document.createElementNS('http://www.w3.org/2000/svg','path');let d='';for(let x=-40;x<=1640;x+=9){let y=118+67*Math.sin(x/209-.7)+38*Math.sin(x/151+1.8)+i*(.43+.45*Math.sin(x/178+i*.008))+6*Math.sin(x/104+i*.10);d+=`${x===-40?'M':'L'}${x} ${y.toFixed(1)} `}path.setAttribute('d',d);path.setAttribute('stroke-width','1');path.setAttribute('opacity',String(.035+.11*Math.sin(Math.PI*i/72)));$('#ribbons').append(path)}
const scope=$('#scope'),pen=scope.getContext('2d'),wave=new Uint8Array(1024);function monitor(){let w=scope.width,h=scope.height;pen.clearRect(0,0,w,h);pen.strokeStyle='#88c6f01e';pen.lineWidth=1;pen.beginPath();for(let x=0;x<w;x+=32){pen.moveTo(x,4);pen.lineTo(x,h-4)}pen.stroke();if(analyser)analyser.getByteTimeDomainData(wave);else wave.fill(128);pen.lineWidth=2;pen.strokeStyle=recordState==='recording'?'#f4abc7':'#7fdfef';pen.beginPath();for(let x=0;x<w;x++){let y=h/2+(wave[Math.floor(x/w*wave.length)]-128)/128*h*.8;if(!x)pen.moveTo(x,y);else pen.lineTo(x,y)}pen.stroke();requestAnimationFrame(monitor)}monitor();

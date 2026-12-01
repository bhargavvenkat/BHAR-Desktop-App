// ============================================================================
// NOTE PLAYER GAME - Ultra-Low Latency Version (Optimized for Low-End Android)
// ============================================================================

// 1. Tone.js Audio Engine (Minimal overhead, pre-warmed)
let pianoSynth, errorSynth, reverb;
let isAudioReady = false;
let audioInitPromise = null;

// MIDI Input Support
let midiAccess = null;
let midiInputs = new Map();
const MIDI_NOTE_MIN = 60; // C4
const MIDI_NOTE_MAX = 83; // B5

// Ultra-low polyphony for low-end devices (4 voices = minimal CPU)
const MAX_POLYPHONY = 4;

// Detect low-end device for adaptive quality
const isLowEndDevice = navigator.hardwareConcurrency <= 4 || 
  /Android.*Mobile/.test(navigator.userAgent) && navigator.deviceMemory <= 4;

// Apply low-end class to body for CSS optimizations
if (isLowEndDevice) {
  document.body.classList.add('low-end');
  // Reduce animation complexity
  document.documentElement.style.setProperty('--anim-duration', '0.1s');
}

async function initAudio() {
  if (isAudioReady) return;
  if (audioInitPromise) return audioInitPromise;

  audioInitPromise = (async () => {
    // Set latency hint for lowest possible latency
    Tone.context.latencyHint = 'interactive';
    await Tone.start();
    
    // Simple delay instead of reverb (much cheaper on CPU)
    reverb = new Tone.FeedbackDelay({
      delayTime: isLowEndDevice ? 0.08 : 0.12,
      feedback: 0.15,
      wet: 0.08
    }).toDestination();

    // Ultra-simple synth: basic AM synth (cheaper than FM)
    pianoSynth = new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 2,
      oscillator: { type: "sine" },
      envelope: {
        attack: 0.001,   // Near-instant attack
        decay: 0.2,
        sustain: 0.1,
        release: 0.5
      },
      modulation: { type: "square" },
      modulationEnvelope: {
        attack: 0.001,
        decay: 0.15,
        sustain: 0,
        release: 0.3
      }
    }, MAX_POLYPHONY).connect(reverb);
    
    pianoSynth.volume.value = -6;

    // Minimal error synth
    errorSynth = new Tone.Synth({
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.1, sustain: 0, release: 0.1 }
    }).connect(reverb);
    errorSynth.volume.value = -12;

    // Pre-warm by triggering a silent note
    const silentGain = new Tone.Gain(0).toDestination();
    const warmSynth = new Tone.Synth().connect(silentGain);
    warmSynth.triggerAttackRelease("C4", "64n");
    warmSynth.dispose();
    silentGain.dispose();

    isAudioReady = true;
  })();

  return audioInitPromise;
}

// Direct note trigger - no scheduling overhead for user input
function playNoteSound(noteName, duration = 0.25) {
  if (!isAudioReady) {
    initAudio().then(() => playNoteSound(noteName, duration));
    return;
  }
  pianoSynth.triggerAttackRelease(noteName, duration);
}

function playErrorSound() {
  if (!isAudioReady) return;
  errorSynth.triggerAttackRelease("C1", "32n");
}

// ============================================================================
// MIDI Input Handling (Web MIDI API)
// ============================================================================

// Convert MIDI note number to our note name (C4-B5 range)
function midiNoteToNoteName(midiNote) {
  // Clamp to our 24-key range
  const clamped = Math.max(MIDI_NOTE_MIN, Math.min(MIDI_NOTE_MAX, midiNote));
  const noteIndex = (clamped - MIDI_NOTE_MIN) % 12;
  const octave = 4 + Math.floor((clamped - MIDI_NOTE_MIN) / 12);
  return `${NOTE_NAMES[noteIndex]}${octave}`;
}

// Handle incoming MIDI messages
function onMIDIMessage(event) {
  const [status, note, velocity] = event.data;
  const command = status & 0xf0;
  const channel = status & 0x0f;
  
  // Note On (0x90) or Note Off (0x80)
  if (command === 0x90 || command === 0x80) {
    // Note Off can be sent as Note On with velocity 0
    const isNoteOn = command === 0x90 && velocity > 0;
    
    if (note >= MIDI_NOTE_MIN && note <= MIDI_NOTE_MAX) {
      const noteName = midiNoteToNoteName(note);
      if (isNoteOn) {
        handleMIDINoteOn(noteName, velocity);
      } else {
        handleMIDINoteOff(noteName);
      }
    }
  }
}

// Handle MIDI Note On from external keyboard
function handleMIDINoteOn(noteName, velocity) {
  // Delegate to handleNoteInput which handles all modes (free play, game, demo)
  handleNoteInput(noteName);
}

// Handle MIDI Note Off (optional - for visual feedback)
function handleMIDINoteOff(noteName) {
  const el = keyElements[noteName];
  if (el) {
    el.classList.remove('active');
  }
}

// Initialize Web MIDI API
async function initMIDI() {
  if (!navigator.requestMIDIAccess) {
    console.log('Web MIDI API not supported in this browser');
    updateMIDIStatus(false, 'Web MIDI not supported');
    return;
  }
  
  try {
    midiAccess = await navigator.requestMIDIAccess({ sysex: false });
    midiAccess.addEventListener('statechange', onMIDIStateChange);
    
    // Connect existing inputs
    for (const input of midiAccess.inputs.values()) {
      connectMIDIInput(input);
    }
    
    updateMIDIStatus(true, `Connected: ${midiAccess.inputs.size} device(s)`);
    console.log('MIDI initialized:', midiAccess.inputs.size, 'input(s)');
  } catch (err) {
    console.error('MIDI access denied or error:', err);
    updateMIDIStatus(false, 'MIDI access denied');
  }
}

// Handle MIDI device connection/disconnection
function onMIDIStateChange(event) {
  const port = event.port;
  
  if (port.state === 'connected') {
    if (port.type === 'input') {
      connectMIDIInput(port);
    }
  } else if (port.state === 'disconnected') {
    if (port.type === 'input') {
      disconnectMIDIInput(port);
    }
  }
  updateMIDIStatus(midiAccess.inputs.size > 0, 
    midiAccess.inputs.size > 0 ? `Connected: ${midiAccess.inputs.size} device(s)` : 'No MIDI devices');
}

function connectMIDIInput(input) {
  if (midiInputs.has(input.id)) return;
  input.addEventListener('midimessage', onMIDIMessage);
  midiInputs.set(input.id, input);
  console.log('MIDI input connected:', input.name, input.manufacturer);
}

function disconnectMIDIInput(input) {
  if (midiInputs.has(input.id)) {
    input.removeEventListener('midimessage', onMIDIMessage);
    midiInputs.delete(input.id);
    console.log('MIDI input disconnected:', input.name);
  }
}

// Update MIDI connection status in UI
function updateMIDIStatus(connected, message) {
  const midiBtn = document.getElementById('midi-status-btn');
  const midiIcon = document.getElementById('midi-icon');
  const midiLabel = document.getElementById('midi-label');
  
  if (midiBtn && midiIcon && midiLabel) {
    midiBtn.classList.toggle('connected', connected);
    midiIcon.textContent = connected ? '🎹' : '🎹';
    midiLabel.textContent = message;
  }
}

// 2. Song Loading & Management
let availableSongs = [];
let currentSongId = null;

async function loadSongs() {
  try {
    const response = await fetch('../../json/games/note-player-game.json');
    const data = await response.json();
    availableSongs = data.songs;
    currentSongId = data.defaultSong;
    renderSongDropdown();
    await loadSong(currentSongId);
  } catch (err) {
    console.error('Failed to load songs:', err);
    initFallbackSong();
  }
}

function initFallbackSong() {
  songChunks = [
    { notes: ['E4', 'D4', 'C4', 'D4'], timing: [0, 0.5, 1, 1.5] },
    { notes: ['E4', 'E4', 'E4'], timing: [0, 0.5, 1] },
    { notes: ['D4', 'D4', 'D4'], timing: [0, 0.5, 1] },
    { notes: ['E4', 'G4', 'G4'], timing: [0, 0.5, 1] },
    { notes: ['E4', 'D4', 'C4', 'D4'], timing: [0, 0.5, 1, 1.5] },
    { notes: ['E4', 'E4', 'E4', 'E4'], timing: [0, 0.5, 1, 1.5] },
    { notes: ['D4', 'D4', 'E4', 'D4'], timing: [0, 0.5, 1, 1.5] },
    { notes: ['C4'], timing: [0] }
  ];
  currentChunkIndex = 0;
  score = 0;
  streak = 0;
  isGameActive = false;
  replayBtn.disabled = true;
  updateHUD();
  songTitleEl.textContent = `Mary Had a Little Lamb (${songChunks.length} Bars)`;
  gsap.fromTo('#song-title', { scale: 0.85, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.4, ease: 'back.out(1.7)' });
}

function renderSongDropdown() {
  const select = document.getElementById('song-select');
  const meta = document.getElementById('song-meta');
  if (!select) return;
  
  // Build options
  select.innerHTML = '<option value="">Select a song...</option>' + availableSongs.map(song => `
    <option value="${song.id}" ${song.id === currentSongId ? 'selected' : ''}>
      ${song.title}
    </option>
  `).join('');
  
  // Update meta display for current song
  updateSongMeta(currentSongId);
  
  // Add change listener
  select.onchange = (e) => {
    const songId = e.target.value;
    if (songId) selectSong(songId);
  };
}

function updateSongMeta(songId) {
  const meta = document.getElementById('song-meta');
  if (!meta) return;
  
  const song = availableSongs.find(s => s.id === songId);
  if (!song) {
    meta.innerHTML = '';
    return;
  }
  
  meta.innerHTML = `
    <span class="song-meta-tag level ${song.level.toLowerCase()}">${song.level}</span>
    <span class="song-meta-tag bars">${song.bars} bars</span>
    ${song.key ? `<span class="song-meta-tag key">${song.key}</span>` : ''}
    ${song.timeSignature ? `<span class="song-meta-tag time">${song.timeSignature}</span>` : ''}
    ${song.composer ? `<span class="song-meta-tag">${song.composer}</span>` : ''}
  `;
}

async function selectSong(songId) {
  if (songId === currentSongId) return;
  currentSongId = songId;
  
  // Update dropdown selection
  const select = document.getElementById('song-select');
  if (select) select.value = songId;
  
  // Update meta display
  updateSongMeta(songId);
  
  await loadSong(songId);
}

// Enhanced MIDI parsing with proper rhythm/timing preservation
async function loadSong(songId) {
  const song = availableSongs.find(s => s.id === songId);
  if (!song) return;
  
  try {
    const response = await fetch(song.path);
    if (!response.ok) throw new Error('MIDI file not found');
    const arrayBuffer = await response.arrayBuffer();
    const midi = new Midi(arrayBuffer);
    
    parseMidiToChunksWithTiming(midi, song);
    
    // CRITICAL FIX: Update title immediately with correct song name
    songTitleEl.textContent = `${song.title} (${songChunks.length} Bars)`;
    updateHUD();
    
    // Animate title
    gsap.fromTo('#song-title', { scale: 0.85, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.4, ease: 'back.out(1.7)' });
  } catch (err) {
    console.error(err);
  }
}

function parseMidiToChunksWithTiming(midi, song) {
  const ppq = midi.header.ppq || 480;
  const timeSig = midi.header.timeSignatures[0]?.timeSignature || [4, 4];
  const [beatsPerBar, beatUnit] = timeSig;
  const ticksPerBeat = ppq * (4 / beatUnit);
  const ticksPerBar = ticksPerBeat * beatsPerBar;
  
  // Find melody track (most notes)
  let melodyTrack = midi.tracks.reduce((best, track) =>
    track.notes.length > (best ? best.notes.length : 0) ? track : best
  , null);
  
  if (!melodyTrack || melodyTrack.notes.length === 0) {
    initFallbackSong();
    return;
  }
  
  const sortedNotes = [...melodyTrack.notes].sort((a, b) => a.ticks - b.ticks);
  
  // Deduplicate simultaneous notes (within 30 ticks = ~6ms at 120bpm)
  const monophonicNotes = [];
  for (const note of sortedNotes) {
    const prev = monophonicNotes[monophonicNotes.length - 1];
    if (prev && Math.abs(note.ticks - prev.ticks) < 30) {
      if (note.midi > prev.midi) {
        monophonicNotes[monophonicNotes.length - 1] = note;
      }
    } else {
      monophonicNotes.push(note);
    }
  }
  
  // Group by bar, preserving exact timing within each bar
  // Split notes that span across bar boundaries
  const barsMap = new Map();
  for (const note of monophonicNotes) {
    const noteStartTick = note.ticks;
    const noteEndTick = note.ticks + note.durationTicks;
    const startBar = Math.floor(noteStartTick / ticksPerBar);
    const endBar = Math.floor((noteEndTick - 1) / ticksPerBar); // -1 so exact boundary stays in start bar
    
    const noteName = midiTo24KeyNote(note.midi);
    const durationBeats = note.durationTicks / ticksPerBeat;
    
    if (startBar === endBar) {
      // Note fits entirely in one bar
      const tickInBar = noteStartTick % ticksPerBar;
      const beatTime = tickInBar / ticksPerBeat;
      
      if (!barsMap.has(startBar)) barsMap.set(startBar, []);
      barsMap.get(startBar).push({
        note: noteName,
        time: beatTime,
        duration: durationBeats,
        ticks: noteStartTick
      });
    } else {
      // Note spans multiple bars - split it
      let remainingDuration = durationBeats;
      let currentTick = noteStartTick;
      
      for (let barIdx = startBar; barIdx <= endBar; barIdx++) {
        const barStartTick = barIdx * ticksPerBar;
        const barEndTick = (barIdx + 1) * ticksPerBar;
        const tickInBar = currentTick % ticksPerBar;
        const beatTime = tickInBar / ticksPerBeat;
        
        // Duration in this bar = min(remaining, time until bar end)
        const timeLeftInBar = (barEndTick - currentTick) / ticksPerBeat;
        const durationInBar = Math.min(remainingDuration, timeLeftInBar);
        
        if (!barsMap.has(barIdx)) barsMap.set(barIdx, []);
        barsMap.get(barIdx).push({
          note: noteName,
          time: beatTime,
          duration: durationInBar,
          ticks: currentTick,
          isContinued: barIdx > startBar, // Mark as continuation for visual handling
          isSustained: barIdx < endBar // Mark if continues to next bar
        });
        
        remainingDuration -= durationInBar;
        currentTick = barEndTick;
      }
    }
  }
  
  // Convert to game format: each bar has notes[] and timing[] arrays
  const parsedChunks = Array.from(barsMap.keys())
    .sort((a, b) => a - b)
    .map(barIdx => {
      const barNotes = barsMap.get(barIdx);
      // Sort by time within bar
      barNotes.sort((a, b) => a.time - b.time);
      return {
        notes: barNotes.map(n => n.note),
        timing: barNotes.map(n => n.time),
        durations: barNotes.map(n => n.duration)
      };
    })
    .filter(bar => bar.notes.length > 0);
  
  songChunks = parsedChunks.length > 0 ? parsedChunks : [
    { notes: ['E4', 'D4', 'C4', 'D4'], timing: [0, 0.5, 1, 1.5], durations: [0.5, 0.5, 0.5, 0.5] },
    { notes: ['E4', 'E4', 'E4'], timing: [0, 0.5, 1], durations: [0.5, 0.5, 0.5] },
    { notes: ['D4', 'D4', 'D4'], timing: [0, 0.5, 1], durations: [0.5, 0.5, 0.5] },
    { notes: ['E4', 'G4', 'G4'], timing: [0, 0.5, 1], durations: [0.5, 0.5, 0.5] },
    { notes: ['E4', 'D4', 'C4', 'D4'], timing: [0, 0.5, 1, 1.5], durations: [0.5, 0.5, 0.5, 0.5] },
    { notes: ['E4', 'E4', 'E4', 'E4'], timing: [0, 0.5, 1, 1.5], durations: [0.5, 0.5, 0.5, 0.5] },
    { notes: ['D4', 'D4', 'E4', 'D4'], timing: [0, 0.5, 1, 1.5], durations: [0.5, 0.5, 0.5, 0.5] },
    { notes: ['C4'], timing: [0], durations: [1] }
  ];
  
  currentChunkIndex = 0;
  score = 0;
  streak = 0;
  chunkMistakes = 0;
  isGameActive = false;
  replayBtn.disabled = true;
}

function midiTo24KeyNote(midiNum) {
  let normalized = midiNum;
  while (normalized < 60) normalized += 12;
  while (normalized > 83) normalized -= 12;
  const noteName = NOTE_NAMES[normalized % 12];
  const octave = Math.floor(normalized / 12) - 1;
  return `${noteName}${octave}`;
}

// 3. Custom MIDI File Upload
const midiUpload = document.getElementById('midi-upload');

midiUpload.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  
  try {
    const arrayBuffer = await file.arrayBuffer();
    const midi = new Midi(arrayBuffer);
    
    let melodyTrack = midi.tracks.reduce((best, track) =>
      track.notes.length > (best ? best.notes.length : 0) ? track : best
    , null);
    
    if (!melodyTrack || melodyTrack.notes.length === 0) {
      console.warn('No playable notes found in this MIDI file.');
      return;
    }
    
    const ppq = midi.header.ppq || 480;
    const timeSig = midi.header.timeSignatures[0]?.timeSignature || [4, 4];
    const [beatsPerBar, beatUnit] = timeSig;
    const ticksPerBeat = ppq * (4 / beatUnit);
    const ticksPerBar = ticksPerBeat * beatsPerBar;
    
    const barsMap = new Map();
    const sortedNotes = [...melodyTrack.notes].sort((a, b) => a.ticks - b.ticks);
    
    const monophonicNotes = [];
    for (const note of sortedNotes) {
      const prev = monophonicNotes[monophonicNotes.length - 1];
      if (prev && Math.abs(note.ticks - prev.ticks) < 30) {
        if (note.midi > prev.midi) {
          monophonicNotes[monophonicNotes.length - 1] = note;
        }
      } else {
        monophonicNotes.push(note);
      }
    }
    
    for (const note of monophonicNotes) {
      const noteStartTick = note.ticks;
      const noteEndTick = note.ticks + note.durationTicks;
      const startBar = Math.floor(noteStartTick / ticksPerBar);
      const endBar = Math.floor((noteEndTick - 1) / ticksPerBar);
      
      const noteName = midiTo24KeyNote(note.midi);
      const durationBeats = note.durationTicks / ticksPerBeat;
      
      if (startBar === endBar) {
        // Note fits entirely in one bar
        const tickInBar = noteStartTick % ticksPerBar;
        const beatTime = tickInBar / ticksPerBeat;
        
        if (!barsMap.has(startBar)) barsMap.set(startBar, []);
        barsMap.get(startBar).push({
          note: noteName,
          time: beatTime,
          duration: durationBeats
        });
      } else {
        // Note spans multiple bars - split it
        let remainingDuration = durationBeats;
        let currentTick = noteStartTick;
        
        for (let barIdx = startBar; barIdx <= endBar; barIdx++) {
          const barStartTick = barIdx * ticksPerBar;
          const barEndTick = (barIdx + 1) * ticksPerBar;
          const tickInBar = currentTick % ticksPerBar;
          const beatTime = tickInBar / ticksPerBeat;
          
          const timeLeftInBar = (barEndTick - currentTick) / ticksPerBeat;
          const durationInBar = Math.min(remainingDuration, timeLeftInBar);
          
          if (!barsMap.has(barIdx)) barsMap.set(barIdx, []);
          barsMap.get(barIdx).push({
            note: noteName,
            time: beatTime,
            duration: durationInBar,
            isContinued: barIdx > startBar,
            isSustained: barIdx < endBar
          });
          
          remainingDuration -= durationInBar;
          currentTick = barEndTick;
        }
      }
    }
    
    const parsedChunks = Array.from(barsMap.keys())
      .sort((a, b) => a - b)
      .map(barIdx => {
        const barNotes = barsMap.get(barIdx);
        barNotes.sort((a, b) => a.time - b.time);
        return {
          notes: barNotes.map(n => n.note),
          timing: barNotes.map(n => n.time),
          durations: barNotes.map(n => n.duration)
        };
      })
      .filter(bar => bar.notes.length > 0);
    
    if (parsedChunks.length === 0) return;
    
    songChunks = parsedChunks;
    currentChunkIndex = 0;
    score = 0;
    streak = 0;
    chunkMistakes = 0;
    isGameActive = false;
    replayBtn.disabled = true;
    
    const cleanName = file.name.replace(/\.mid(i)?$/i, '');
    // CRITICAL FIX: Update title with uploaded file name
    songTitleEl.textContent = `${cleanName} (${songChunks.length} Bars)`;
    updateHUD();
    
    gsap.fromTo('#song-title', { scale: 0.85, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.4, ease: 'back.out(1.7)' });
    
    // Reset dropdown to placeholder
    const select = document.getElementById('song-select');
    if (select) select.value = '';
    const meta = document.getElementById('song-meta');
    if (meta) meta.innerHTML = '';
    currentSongId = null;
    midiUpload.value = ''; // Reset for re-upload
  } catch (err) {
    console.error(err);
  }
});

// 4. Piano UI (24 Keys, C4-B5)
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// Carnatic (Sargam) mapping for 12 semitones:
// C=S, C#=R1, D=R2, D#=G1, E=G2, F=M1, F#=M2, G=P, G#=D1, A=D2, A#=N1, B=N2
const CARNATIC_NOTES = ['S', 'R1', 'R2', 'G1', 'G2', 'M1', 'M2', 'P', 'D1', 'D2', 'N1', 'N2'];
const KEYBOARD_MAP = [
  'z','s','x','d','c','v','g','b','h','n','j','m', // C4 - B4
  'q','2','w','3','e','r','5','t','6','y','7','u'  // C5 - B5
];

function cleanSwara(name) {
  const stripped = name.replace(/[45]$/, '');
  return CARNATIC_NOTES.includes(stripped) ? stripped : name;
}

let notationMode = 'western';

const pianoEl = document.getElementById('piano');
const keyElements = {};
const kbdToNote = {};

function getNoteLabel(noteName, isBlack) {
  const match = noteName.match(/^([A-G]#?)(\d)$/);
  if (!match) return noteName;
  const note = match[1];
  const noteIndex = NOTE_NAMES.indexOf(note);
  if (notationMode === 'carnatic') {
    return cleanSwara(CARNATIC_NOTES[noteIndex]);
  }
  return noteName;
}

function getKeyboardHint(noteName, kbdShortcut) {
  // If kbdShortcut provided (initial render), use it
  if (kbdShortcut) return kbdShortcut.toUpperCase();
  // Otherwise find all keys mapped to this note (for updates)
  const keys = Object.entries(kbdToNote)
    .filter(([, v]) => v === noteName)
    .map(([k]) => k.toUpperCase());
  return keys.join('/');
}

function getDisplayNoteName(noteName) {
  const match = noteName.match(/^([A-G]#?)(\d)$/);
  if (!match) return noteName;
  const note = match[1];
  const noteIndex = NOTE_NAMES.indexOf(note);
  if (notationMode === 'carnatic') {
    return cleanSwara(CARNATIC_NOTES[noteIndex]);
  }
  return noteName;
}

function updateAllKeyLabels() {
  Object.entries(keyElements).forEach(([noteName, keyDiv]) => {
    const isBlack = keyDiv.classList.contains('black');
    const noteLabel = keyDiv.querySelector('.note-label');
    const kbdHint = keyDiv.querySelector('.kbd-hint');
    noteLabel.textContent = getNoteLabel(noteName, isBlack);
    kbdHint.textContent = getKeyboardHint(noteName);
  });
  const notationBtn = document.getElementById('notation-btn');
  const notationLabel = document.getElementById('notation-label');
  if (notationBtn && notationLabel) {
    notationBtn.classList.toggle('carnatic', notationMode === 'carnatic');
    notationLabel.textContent = notationMode === 'carnatic' ? 'Carnatic' : 'Western';
  }
}

function toggleNotation() {
  notationMode = notationMode === 'western' ? 'carnatic' : 'western';
  updateAllKeyLabels();
}

function buildPiano() {
  let keyIndex = 0;
  for (let octave = 4; octave <= 5; octave++) {
    for (let i = 0; i < 12; i++) {
      const noteName = `${NOTE_NAMES[i]}${octave}`;
      const isBlack = NOTE_NAMES[i].includes('#');
      const kbdShortcut = KEYBOARD_MAP[keyIndex];
      kbdToNote[kbdShortcut] = noteName;
      
      const keyDiv = document.createElement('div');
      keyDiv.className = `key ${isBlack ? 'black' : 'white'}`;
      keyDiv.dataset.note = noteName;
      keyDiv.innerHTML = `
        <span class="note-label">${getNoteLabel(noteName, isBlack)}</span>
        <span class="kbd-hint">${getKeyboardHint(noteName, kbdShortcut)}</span>
      `;
      
      // Use passive listener for better scroll performance
      keyDiv.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handleNoteInput(noteName);
      }, { passive: false });
      
      pianoEl.appendChild(keyDiv);
      keyElements[noteName] = keyDiv;
      keyIndex++;
    }
  }
  
  // Add comma (,) as alternative key for C5 (higher octave C)
  kbdToNote[','] = 'C5';
  
  const notationBtn = document.getElementById('notation-btn');
  if (notationBtn) {
    notationBtn.addEventListener('click', toggleNotation);
  }
}

// 5. Ultra-Fast Key Trigger (Minimal overhead)
function triggerKey(noteName, duration = 0.25, isError = false) {
  const el = keyElements[noteName];
  if (!el) return;
  
  // Skip scroll animation on low-end devices
  if (!isLowEndDevice && pianoScroll) {
    if (window.innerWidth <= 768 && !pianoScroll.classList.contains('fit-all')) {
      const isOctave5 = noteName.endsWith('5');
      pianoScroll.scrollLeft = isOctave5 ? pianoScroll.scrollWidth / 2 : 0; // Instant, no animation
    }
  }
  
  if (isError) {
    playErrorSound();
    el.classList.add('error');
    if (!isLowEndDevice && glassPanel) {
      glassPanel.classList.add('shake');
    }
    setTimeout(() => {
      el.classList.remove('error');
      if (glassPanel) glassPanel.classList.remove('shake');
    }, isLowEndDevice ? 100 : 200);
  } else {
    playNoteSound(noteName, duration);
    el.classList.add('active');
    setTimeout(() => el.classList.remove('active'), Math.max(80, duration * 500));
  }
}

// 6. Game State & Logic
let songChunks = [];
let currentChunkIndex = 0;
let playerStep = 0;
let score = 0;
let streak = 0;
let chunkMistakes = 0;
let isPlayingDemo = false;
let isGameActive = false;
let isFreePlay = false;
let demoPlaybackId = null;

// Cached DOM elements for performance
const glassPanel = document.querySelector('.glass-panel');
const pianoScroll = document.getElementById('piano-scroll');

const startBtn = document.getElementById('start-btn');
const replayBtn = document.getElementById('replay-btn');
const freePlayBtn = document.getElementById('freeplay-btn');
const scoreEl = document.getElementById('score');
const streakEl = document.getElementById('streak');
const chunkEl = document.getElementById('chunk-display');

// Demo playback - ultra-lightweight scheduling for low-end devices
async function playCurrentBar() {
  if (!isGameActive) return;
  
  isPlayingDemo = true;
  replayBtn.disabled = true;
  playerStep = 0;
  
  const bar = songChunks[currentChunkIndex];
  const barNotes = bar.notes;
  const barTiming = bar.timing;
  const barDurations = bar.durations || bar.notes.map(() => 0.5);
  
  // Pre-warm audio (fast)
  await initAudio();
  await new Promise(r => setTimeout(r, 150));
  
  // Simple setTimeout scheduling (lighter than Tone.Transport)
  const tempo = 100;
  const beatMs = 60000 / tempo;
  const startDelay = 100;
  
  barNotes.forEach((note, i) => {
    const delay = startDelay + ((barTiming[i] || i * 0.5) * beatMs);
    const dur = Math.max(0.12, ((barDurations[i] || 0.5) * beatMs) / 1000);
    setTimeout(() => triggerKey(note, dur), delay);
  });
  
  // Calculate total bar time based on last note's END time (onset + duration)
  const lastNoteIdx = barNotes.length - 1;
  const lastNoteOnset = barTiming[lastNoteIdx] || lastNoteIdx * 0.5;
  const lastNoteDuration = barDurations[lastNoteIdx] || 0.5;
  const lastNoteEndTime = lastNoteOnset + lastNoteDuration;
  const totalBarTime = startDelay + (lastNoteEndTime + 0.5) * beatMs;
  
  demoPlaybackId = setTimeout(() => {
    isPlayingDemo = false;
    replayBtn.disabled = false;
  }, totalBarTime + 300);
}

function handleNoteInput(noteName) {
  if (isPlayingDemo) return;
  
  if (isFreePlay || !isGameActive) {
    triggerKey(noteName);
    return;
  }
  
  const targetBar = songChunks[currentChunkIndex];
  const expectedNote = targetBar.notes[playerStep];
  
  if (noteName === expectedNote) {
    triggerKey(noteName);
    streak++;
    score += 100 + (streak * 10);
    playerStep++;
    updateHUD(true);
    
    if (playerStep === targetBar.notes.length) {
      const perfectBonus = chunkMistakes === 0 ? 250 : 0;
      score += perfectBonus;
      updateHUD(true);
      
      if (currentChunkIndex < songChunks.length - 1) {
        currentChunkIndex++;
        chunkMistakes = 0;
        isPlayingDemo = true;
        setTimeout(playCurrentBar, 900);
      } else {
        isGameActive = false;
        replayBtn.disabled = true;
        startBtn.textContent = '▶ Play Again';
        // Show congrats prompt
        showCongratsPrompt(score);
        // Light celebration animation
        document.querySelectorAll('.hud-card').forEach((card, i) => {
          card.style.animation = `pop 0.3s ease ${i * 0.08}s`;
          setTimeout(() => card.style.animation = '', 500);
        });
      }
    }
  } else {
    triggerKey(noteName, 0.4, true);
    streak = 0;
    chunkMistakes++;
    score = Math.max(0, score - 50);
    playerStep = 0;
    updateHUD(false);
  }
}

function updateHUD(popScore = false) {
  scoreEl.textContent = score;
  streakEl.textContent = streak;
  chunkEl.textContent = `${currentChunkIndex + 1} / ${songChunks.length}`;
  if (popScore) {
    scoreEl.style.animation = 'pop 0.2s ease';
    setTimeout(() => scoreEl.style.animation = '', 200);
  }
}

// Congrats prompt on game completion
function showCongratsPrompt(finalScore) {
  // Create modal overlay
  const overlay = document.createElement('div');
  overlay.className = 'congrats-overlay';
  overlay.style.cssText = `
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.85);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
    opacity: 0;
    transition: opacity 0.3s ease;
    backdrop-filter: blur(4px);
  `;
  
  // Calculate performance rating
  const maxPossibleScore = songChunks.length * 100 * 1.5; // Rough estimate
  const percentage = Math.min(100, Math.round((finalScore / maxPossibleScore) * 100));
  let rating = 'Good Job!';
  let ratingClass = 'rating-good';
  if (percentage >= 90) { rating = 'Perfect! 🎹'; ratingClass = 'rating-perfect'; }
  else if (percentage >= 70) { rating = 'Great! 🎵'; ratingClass = 'rating-great'; }
  else if (percentage >= 50) { rating = 'Good! 🎶'; ratingClass = 'rating-good'; }
  else { rating = 'Keep Practicing! 💪'; ratingClass = 'rating-ok'; }
  
  const songTitle = document.getElementById('song-title')?.textContent || 'Song';
  
  overlay.innerHTML = `
    <div class="congrats-modal" style="
      background: linear-gradient(135deg, rgba(30, 30, 40, 0.95), rgba(20, 20, 30, 0.98));
      border: 1px solid rgba(255, 215, 0, 0.3);
      border-radius: 20px;
      padding: 40px 50px;
      text-align: center;
      max-width: 400px;
      width: 90%;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5), 0 0 40px rgba(255, 215, 0, 0.1);
      transform: scale(0.9);
      transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
    ">
      <div style="font-size: 60px; margin-bottom: 16px; animation: bounce 1s ease infinite;">🎉</div>
      <h2 style="
        margin: 0 0 8px;
        font-size: 28px;
        font-weight: 700;
        background: linear-gradient(135deg, #ffd700, #fff8dc, #ffd700);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
      ">Congratulations!</h2>
      <p style="
        margin: 0 0 24px;
        color: rgba(255, 255, 255, 0.8);
        font-size: 16px;
      ">You completed the song!</p>
      
      <div class="${ratingClass}" style="
        font-size: 24px;
        font-weight: 700;
        margin-bottom: 24px;
        padding: 12px 24px;
        border-radius: 12px;
        background: ${percentage >= 90 ? 'linear-gradient(135deg, #ffd700, #ffaa00)' : 
                      percentage >= 70 ? 'linear-gradient(135deg, #4ade80, #22c55e)' : 
                      percentage >= 50 ? 'linear-gradient(135deg, #60a5fa, #3b82f6)' : 
                      'linear-gradient(135deg, #f87171, #ef4444)'};
        color: ${percentage >= 50 ? '#000' : '#fff'};
        text-shadow: ${percentage >= 50 ? '0 1px 2px rgba(0,0,0,0.2)' : '0 1px 2px rgba(0,0,0,0.3)'};
        display: inline-block;
        animation: pulse 1.5s ease infinite;
      ">${rating}</div>
      
      <div style="
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 16px;
        margin-bottom: 28px;
        padding: 20px;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 12px;
        border: 1px solid rgba(255, 255, 255, 0.1);
      ">
        <div>
          <div style="font-size: 12px; color: rgba(255,255,255,0.5); text-transform: uppercase; letter-spacing: 1px;">Final Score</div>
          <div style="font-size: 32px; font-weight: 800; color: #ffd700; font-variant-numeric: tabular-nums;">${finalScore.toLocaleString()}</div>
        </div>
        <div>
          <div style="font-size: 12px; color: rgba(255,255,255,0.5); text-transform: uppercase; letter-spacing: 1px;">Best Streak</div>
          <div style="font-size: 32px; font-weight: 800; color: #4ade80; font-variant-numeric: tabular-nums;">${streak}</div>
        </div>
      </div>
      
      <button id="congrats-close" style="
        width: 100%;
        padding: 14px 28px;
        font-size: 16px;
        font-weight: 600;
        color: #1a1a2e;
        background: linear-gradient(135deg, #ffd700, #ffaa00);
        border: none;
        border-radius: 10px;
        cursor: pointer;
        transition: transform 0.15s ease, box-shadow 0.15s ease;
        box-shadow: 0 4px 16px rgba(255, 215, 0, 0.3);
      " onmouseover="this.style.transform='translateY(-2px)'; this.style.boxShadow='0 8px 24px rgba(255, 215, 0, 0.4)'" 
         onmouseout="this.style.transform=''; this.style.boxShadow='0 4px 16px rgba(255, 215, 0, 0.3)'"
         onmousedown="this.style.transform='scale(0.98)'" 
         onmouseup="this.style.transform='translateY(-2px)'">
        Play Again
      </button>
    </div>
  `;
  
  document.body.appendChild(overlay);
  
  // Animate in
  requestAnimationFrame(() => {
    overlay.style.opacity = '1';
    overlay.querySelector('.congrats-modal').style.transform = 'scale(1)';
  });
  
  // Add keyframe animations if not already added
  if (!document.getElementById('congrats-styles')) {
    const style = document.createElement('style');
    style.id = 'congrats-styles';
    style.textContent = `
      @keyframes bounce {
        0%, 20%, 50%, 80%, 100% { transform: translateY(0); }
        40% { transform: translateY(-10px); }
        60% { transform: translateY(-5px); }
      }
      @keyframes pulse {
        0%, 100% { box-shadow: 0 0 0 0 rgba(255, 215, 0, 0.4); }
        50% { box-shadow: 0 0 0 12px rgba(255, 215, 0, 0); }
      }
      @keyframes fadeInUp {
        from { opacity: 0; transform: translateY(20px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .congrats-modal > * { animation: fadeInUp 0.4s ease backwards; }
      .congrats-modal > *:nth-child(1) { animation-delay: 0.1s; }
      .congrats-modal > *:nth-child(2) { animation-delay: 0.15s; }
      .congrats-modal > *:nth-child(3) { animation-delay: 0.2s; }
      .congrats-modal > *:nth-child(4) { animation-delay: 0.25s; }
      .congrats-modal > *:nth-child(5) { animation-delay: 0.3s; }
      .congrats-modal > *:nth-child(6) { animation-delay: 0.35s; }
    `;
    document.head.appendChild(style);
  }
  
  // Close handler
  const closeBtn = overlay.querySelector('#congrats-close');
  const closeModal = () => {
    overlay.style.opacity = '0';
    overlay.querySelector('.congrats-modal').style.transform = 'scale(0.9)';
    setTimeout(() => overlay.remove(), 300);
  };
  
  closeBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  
  // Keyboard support
  const escHandler = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', escHandler);
    }
  };
  document.addEventListener('keydown', escHandler);
  
  // Focus the button for accessibility
  setTimeout(() => closeBtn.focus(), 350);
}

// 7. Controls
startBtn.addEventListener('click', () => {
  isFreePlay = false;
  freePlayBtn.textContent = 'Free Play: OFF';
  
  if (!isGameActive) {
    isGameActive = true;
    currentChunkIndex = 0;
    score = 0;
    streak = 0;
    chunkMistakes = 0;
    updateHUD();
    playCurrentBar();
    startBtn.textContent = '▶ Restart Song';
  } else {
    // Restart
    currentChunkIndex = 0;
    score = 0;
    streak = 0;
    chunkMistakes = 0;
    updateHUD();
    playCurrentBar();
  }
});

replayBtn.addEventListener('click', () => {
  if (!isPlayingDemo && isGameActive) {
    score = Math.max(0, score - 25);
    updateHUD();
    playCurrentBar();
  }
});

freePlayBtn.addEventListener('click', () => {
  isFreePlay = !isFreePlay;
  isGameActive = false;
  replayBtn.disabled = true;
  
  // Clear any pending demo
  if (demoPlaybackId) {
    clearTimeout(demoPlaybackId);
    demoPlaybackId = null;
  }
  isPlayingDemo = false;
  
  freePlayBtn.textContent = isFreePlay ? 'Free Play: ON' : 'Free Play: OFF';
});

// Mobile Octave Switching
document.querySelectorAll('.octave-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.octave-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const pianoScroll = document.getElementById('piano-scroll');
    const target = tab.dataset.target;
    if (target === 'all') {
      pianoScroll.classList.add('fit-all');
    } else {
      pianoScroll.classList.remove('fit-all');
      pianoScroll.scrollTo({ left: target === '5' ? pianoScroll.scrollWidth / 2 : 0, behavior: 'smooth' });
    }
  });
});

// Keyboard input
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (notationMode === 'carnatic' && e.key === '5') return; // '5' key reserved
  const noteName = kbdToNote[e.key.toLowerCase()];
  if (noteName) handleNoteInput(noteName);
});

// 8. Initialize
buildPiano();
// Start audio initialization immediately on load (user gesture will complete it)
document.body.addEventListener('pointerdown', initAudio, { once: true, passive: true });
document.body.addEventListener('keydown', initAudio, { once: true, passive: true });

loadSongs();

// Initialize MIDI after a short delay (requires user gesture in some browsers)
setTimeout(initMIDI, 1000);

// Entrance animations (GSAP only for initial load, not gameplay)
// Skip heavy animations on low-end devices
if (!isLowEndDevice) {
  gsap.from('.glass-panel', { y: 35, opacity: 0, duration: 0.7, ease: 'power3.out' });
  gsap.from('.key', { y: 20, opacity: 0, duration: 0.4, stagger: 0.015, ease: 'back.out(1.4)', delay: 0.2 });
  gsap.to('.orb-1', { x: 60, y: 40, duration: 7, repeat: -1, yoyo: true, ease: 'sine.inOut' });
  gsap.to('.orb-2', { x: -50, y: -45, duration: 8, repeat: -1, yoyo: true, ease: 'sine.inOut' });
  gsap.to('.orb-3', { scale: 1.25, duration: 6, repeat: -1, yoyo: true, ease: 'sine.inOut' });
} else {
  // Minimal instant-show for low-end
  gsap.set('.glass-panel, .key', { opacity: 1, y: 0 });
}
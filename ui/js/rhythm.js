// Updated rhythm.js with corrected slice radius for refined orb appearance

document.addEventListener('DOMContentLoaded', () => {
    const mainContent = document.querySelector('.aurora-container');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'grid'; // Use 'grid' for this layout
            initializeRhythmPage();
        } else {
            // User is not signed in, show access denied and redirect
            document.body.innerHTML = `<div style="text-align: center; padding: 5rem 1rem; font-family: sans-serif; color: white; background-color: #0D1117; height: 100vh; display: flex; flex-direction: column; justify-content: center; align-items: center;">
                                          <h1>Access Denied</h1>
                                          <p style="margin-bottom: 1rem;">You must be signed in to view this content.</p>
                                          <p>Redirecting to the homepage...</p>
                                       </div>`;
            setTimeout(() => {
                window.location.href = '../index.html';
            }, 3000);
        }
    });
});

function initializeRhythmPage() {
  const menuList = document.getElementById('menu-list');
  const lessonTitle = document.getElementById('lesson-title');
  const lessonNoteName = document.getElementById('lesson-note-name');
  const lessonDescription = document.getElementById('lesson-description');
  const orbContainer = document.getElementById('orb-container');
  const notationContainer = document.getElementById('staff-display');
  const playButton = document.getElementById('play-button');
  const tempoSlider = document.getElementById('tempo-slider');
  const tempoValueSpan = document.getElementById('tempo-value');
  // MODIFICATION: Removed metronomeToggle constant
  const playhead = document.getElementById('playhead');

  let rhythmData = [];
  let currentRhythmId = null;
  let audioContext;
  let isPlaying = false;
  let tempo = 100;
  let currentNoteIndex, playbackStartTime, nextNoteTime;
  let schedulerTimerId = null, animationFrameId = null;
  const scheduleAheadTime = 0.1;
  const schedulerInterval = 25;

  async function init() {
    await loadRhythmData();
    buildMenu();
    setupEventListeners();
    if (rhythmData.length > 0) updateView(rhythmData[0].id);
  }

  async function loadRhythmData() {
    try {
      const res = await fetch('../json/rhythm.json');
      if (!res.ok) throw new Error('Failed to load rhythm data');
      rhythmData = await res.json();
    } catch (err) {
      console.error(err);
      lessonDescription.textContent = 'Error loading rhythm lessons.';
    }
  }

  function buildMenu() {
    menuList.innerHTML = '';
    rhythmData.forEach(r => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '#';
      a.textContent = r.name;
      a.dataset.rhythmId = r.id;
      li.appendChild(a);
      menuList.appendChild(li);
    });
  }

  function setupEventListeners() {
    menuList.addEventListener('click', e => {
      e.preventDefault();
      if (e.target.tagName === 'A') {
        const newId = e.target.dataset.rhythmId;
        if (newId !== currentRhythmId) {
          if (isPlaying) stopRhythm();
          updateView(newId);
        }
      }
    });
    playButton.addEventListener('click', togglePlayback);
    tempoSlider.addEventListener('input', e => {
      tempo = parseInt(e.target.value, 10);
      tempoValueSpan.textContent = tempo;
    });
  }

  function updateView(rhythmId) {
    currentRhythmId = rhythmId;
    const rhythm = rhythmData.find(r => r.id === rhythmId);
    lessonTitle.textContent = rhythm.name;
    lessonNoteName.textContent = rhythm.noteName;
    lessonDescription.textContent = rhythm.description;
    document.querySelectorAll('#menu-list a').forEach(a => a.classList.toggle('active', a.dataset.rhythmId === rhythmId));
    drawRhythmOrb(rhythm.divisions);
    drawNotation(rhythm);
  }

  function drawRhythmOrb(divisions) {
    orbContainer.innerHTML = '';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 200 200');

    const defs = document.createElementNS(svgNS, 'defs');
    const gradient = document.createElementNS(svgNS, 'radialGradient');
    gradient.id = 'orb-gradient';
    gradient.setAttribute('cx', '50%');
    gradient.setAttribute('cy', '50%');
    gradient.setAttribute('r', '50%');

    const stop1 = document.createElementNS(svgNS, 'stop');
    stop1.setAttribute('offset', '0%');
    stop1.setAttribute('stop-color', '#3A305A');
    const stop2 = document.createElementNS(svgNS, 'stop');
    stop2.setAttribute('offset', '100%');
    stop2.setAttribute('stop-color', '#1e1a2e');

    gradient.appendChild(stop1);
    gradient.appendChild(stop2);
    defs.appendChild(gradient);
    svg.appendChild(defs);

    const crust = document.createElementNS(svgNS, 'circle');
    crust.setAttribute('cx', 100);
    crust.setAttribute('cy', 100);
    crust.setAttribute('r', 95);
    crust.classList.add('orb-crust');
    svg.appendChild(crust);

    const base = document.createElementNS(svgNS, 'circle');
    base.setAttribute('cx', 100);
    base.setAttribute('cy', 100);
    base.setAttribute('r', 85);
    base.classList.add('orb-cheese');
    svg.appendChild(base);

    const highlightRadius = 79; // Consistent radius for highlights

    if (divisions === 1) {
      const circle = document.createElementNS(svgNS, 'circle');
      circle.setAttribute('cx', 100);
      circle.setAttribute('cy', 100);
      circle.setAttribute('r', highlightRadius);
      circle.classList.add('orb-highlight-slice'); // Keep the same class name for styling
      circle.dataset.index = 0;
      svg.appendChild(circle);
    } else {
      const angleStep = (2 * Math.PI) / divisions;
      for (let i = 0; i < divisions; i++) {
        const startAngle = i * angleStep - Math.PI / 2;
        const endAngle = (i + 1) * angleStep - Math.PI / 2;
        const x1 = 100 + highlightRadius * Math.cos(startAngle);
        const y1 = 100 + highlightRadius * Math.sin(startAngle);
        const x2 = 100 + highlightRadius * Math.cos(endAngle);
        const y2 = 100 + highlightRadius * Math.sin(endAngle);
        const path = document.createElementNS(svgNS, 'path');
        const d = `M 100,100 L ${x1},${y1} A ${highlightRadius},${highlightRadius} 0 0,1 ${x2},${y2} Z`;
        path.setAttribute('d', d);
        path.classList.add('orb-highlight-slice');
        path.dataset.index = i;
        svg.appendChild(path);
      }
    }
    orbContainer.appendChild(svg);
  }

  function drawNotation(rhythm) {
    notationContainer.innerHTML = '';
    notationContainer.classList.toggle('is-dense', rhythm.divisions > 16);
    for (let i = 0; i < rhythm.divisions; i++) {
      const note = document.createElement('div');
      note.className = 'music-note';
      note.textContent = rhythm.noteGlyph;
      note.dataset.index = i;
      notationContainer.appendChild(note);
    }
  }

  function togglePlayback() {
    if (!audioContext) {
      try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
      } catch (e) {
        alert('Web Audio API not supported.');
        return;
      }
    }
    isPlaying ? stopRhythm() : playRhythm();
  }

  function playRhythm() {
    isPlaying = true;
    playButton.firstElementChild.textContent = 'STOP';
    playhead.style.transition = 'none';
    currentNoteIndex = 0;
    playbackStartTime = audioContext.currentTime + 0.1;
    nextNoteTime = playbackStartTime;
    schedulerTimerId = setInterval(scheduler, schedulerInterval);
    requestAnimationFrame(visualizePlayhead);
  }

  function stopRhythm() {
    isPlaying = false;
    playButton.firstElementChild.textContent = 'PLAY';
    clearInterval(schedulerTimerId);
    cancelAnimationFrame(animationFrameId);
    document.querySelectorAll('.is-active').forEach(el => el.classList.remove('is-active'));
    playhead.style.left = '0%';
    setTimeout(() => playhead.style.transition = 'left 0.05s linear', 20);
  }

  function scheduler() {
    const rhythm = rhythmData.find(r => r.id === currentRhythmId);
    const beatDuration = 60.0 / tempo;
    const barDuration = beatDuration * 4;
    const noteDuration = barDuration / rhythm.divisions;

    while (nextNoteTime < audioContext.currentTime + scheduleAheadTime) {
      scheduleNote(currentNoteIndex, nextNoteTime, noteDuration);
      // MODIFICATION: Metronome logic has been removed
      nextNoteTime += noteDuration;
      currentNoteIndex++;
      if (currentNoteIndex >= rhythm.divisions) {
        clearInterval(schedulerTimerId);
        const endOfBar = playbackStartTime + barDuration;
        const delay = (endOfBar - audioContext.currentTime) * 1000;
        setTimeout(stopRhythm, delay);
        break;
      }
    }
  }

  function scheduleNote(index, time, duration) {
    createSineWave(time, 0.1, 660);
    const delay = (time - audioContext.currentTime) * 1000;
    setTimeout(() => {
      const note = notationContainer.querySelector(`.music-note[data-index='${index}']`);
      const slice = orbContainer.querySelector(`.orb-highlight-slice[data-index='${index}']`);
      if (note) note.classList.add('is-active');
      if (slice) slice.classList.add('is-active');
      setTimeout(() => {
        if (note) note.classList.remove('is-active');
        if (slice) slice.classList.remove('is-active');
      }, duration * 1000 * 0.9);
    }, delay);
  }

  function createSineWave(time, duration, frequency) {
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(frequency, time);
    gain.gain.setValueAtTime(0.3, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.start(time);
    osc.stop(time + duration);
  }

  function visualizePlayhead() {
    if (!isPlaying) return;
    const beatDuration = 60.0 / tempo;
    const barDuration = beatDuration * 4;
    const elapsed = audioContext.currentTime - playbackStartTime;
    const progress = elapsed / barDuration;
    if (progress < 1) {
      playhead.style.left = `${progress * 100}%`;
      animationFrameId = requestAnimationFrame(visualizePlayhead);
    } else {
      playhead.style.left = '100%';
    }
  }

  init();
}
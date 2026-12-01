
document.addEventListener('DOMContentLoaded', () => {
    const mainContent = document.querySelector('main.dashboard');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'block';
            initializeChordPage();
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

function initializeChordPage() {
    const chordListContainer = document.getElementById('chord-list-container');
    const searchInput = document.getElementById('chord-search');
    const keySelectorDropdown = document.getElementById('key-selector-dropdown');
    const globalKeyboard = document.getElementById('global-keyboard-section');
    const selectedChordDisplay = document.getElementById('selected-chord-display');
    const selectedChordNameEl = document.getElementById('selected-chord-name');

    if (!chordListContainer) return;

    // --- State Variables ---
    let allChords = [];
    let activeKey = 'C';
    let selectedChord = null;
    let audioReady = false;
    
    // --- Constants ---
    const allNotes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const audioCtx = AudioContext ? new AudioContext() : null;
    const pianoSamples = {};
    
    const SAMPLES_PATH = '../assets/audio/midi-audio/'; 
    const SAMPLES_EXTENSION = '.mp3';

    // --- Core Functions ---

    async function loadPianoSamples() {
        if (!audioCtx) {
            console.warn("AudioContext not supported. Audio playback will be disabled.");
            return false;
        }
        const notesToLoad = [];
        for (const octave of [2, 3, 4]) {
            for (const note of allNotes) {
                notesToLoad.push(`${note}${octave}`);
            }
        }
        
        const promises = notesToLoad.map(async (noteToLoad) => {
            const fileName = encodeURIComponent(noteToLoad) + SAMPLES_EXTENSION;
            const filePath = SAMPLES_PATH + fileName;
            try {
                const response = await fetch(filePath);
                if (!response.ok) throw new Error(`Sample not found`);
                const arrayBuffer = await response.arrayBuffer();
                pianoSamples[noteToLoad] = await audioCtx.decodeAudioData(arrayBuffer);
            } catch (error) {
                 // Silently fail for individual notes
            }
        });

        await Promise.all(promises);

        if (Object.keys(pianoSamples).length > 0) {
            console.log("Piano samples loaded. Audio enabled.");
            return true;
        } else {
            console.warn("No piano samples found. Audio playback is disabled.");
            return false;
        }
    }

async function initializePage() {
    try {
        const [chordsResponse, audioStatus] = await Promise.all([
            fetch('../json/chord.json'), 
            loadPianoSamples()
        ]);

            if (!chordsResponse.ok) {
                throw new Error(`Could not load chords.json. Please check the file path and ensure it's valid JSON.`);
            }
            
            allChords = await chordsResponse.json();
            audioReady = audioStatus;
            
            populateKeySelector();

            renderChords();
            setupEventListeners();
            updateKeyboardHighlights();

        } catch (error) {
            console.error("Initialization Error:", error);
            chordListContainer.innerHTML = `<p class="card-placeholder" style="color:#ff8b8b;">${error.message}</p>`;
        }
    }

        function populateKeySelector() {
        let optionsHtml = '';
        allNotes.forEach(note => {
            optionsHtml += `<option value="${note}" ${note === 'C' ? 'selected' : ''}>${note}</option>`;
        });
        keySelectorDropdown.innerHTML = optionsHtml;
    }

    function renderChords() {
        const searchTerm = searchInput.value.toLowerCase().trim();
        const filteredChords = allChords.filter(chord => {
            return `${chord.name} ${chord.symbol}`.toLowerCase().includes(searchTerm);
        });

        if (filteredChords.length === 0) {
            chordListContainer.innerHTML = '<p class="card-placeholder">No chords found.</p>';
            return;
        }
        
        const cardsHtml = filteredChords.map(chord => {
            const transposedNotes = transposeChord(chord.intervals, activeKey);
            const chordSymbol = activeKey + (chord.symbol || '');
            const isActive = selectedChord && selectedChord.name === chord.name;
            const activeClass = isActive ? 'active' : '';

            return `
                <div class="card chord-card ${activeClass}" data-name="${chord.name}">
                    <div class="card-header">
                        <div class="card-title">
                            <h2>${chordSymbol}</h2>
                            <span class="chord-name">${chord.name}</span>
                        </div>
                    </div>
                    <div class="chord-info">
                        <h3>Notes</h3>
                        <p>${transposedNotes.join(' ')}</p>
                    </div>
                    
                </div>`;
        }).join('');
        chordListContainer.innerHTML = cardsHtml;
    }

    function updateSelectedChordDisplay() {
        if (selectedChord && selectedChordDisplay && selectedChordNameEl) {
            const chordDisplayName = `${activeKey} ${selectedChord.name}`;
            selectedChordNameEl.textContent = chordDisplayName;
            selectedChordDisplay.classList.add('visible');
        } else if (selectedChordDisplay) {
            selectedChordDisplay.classList.remove('visible');
        }
    }

    function updateKeyboardHighlights() {
        document.querySelectorAll('.key').forEach(k => {
            k.classList.remove('is-root', 'is-in-chord');
        });

        if (selectedChord) {
            const rootNoteName = activeKey;
            const rootKey = globalKeyboard.querySelector(`.key[data-note="${rootNoteName}3"]`);
            if (rootKey) rootKey.classList.add('is-root');

            const transposedNotes = transposeChord(selectedChord.intervals, rootNoteName);
            const rootNoteIndex = allNotes.indexOf(rootNoteName);

            transposedNotes.forEach(noteName => {
                const noteIndex = allNotes.indexOf(noteName);
                const octave = (noteIndex < rootNoteIndex) ? 4 : 3;
                const fullNoteName = `${noteName}${octave}`;
                
                const keyElement = globalKeyboard.querySelector(`.key[data-note="${fullNoteName}"]`);
                if (keyElement) {
                    keyElement.classList.add('is-in-chord');
                }
            });
        }
    }

    function setupEventListeners() {
        searchInput.addEventListener('input', renderChords);
        
                keySelectorDropdown.addEventListener('change', e => {
            activeKey = e.target.value; // Get the selected value from the dropdown
            renderChords();
            updateKeyboardHighlights();
            updateSelectedChordDisplay();
        });

        chordListContainer.addEventListener('click', e => {
            const card = e.target.closest('.chord-card');
            if (!card) return;

            const chordName = card.dataset.name;
            const chordObject = allChords.find(c => c.name === chordName);
            if (!chordObject) return;

            if (selectedChord?.name !== chordName) {
                selectedChord = chordObject;
                globalKeyboard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                selectedChord = null;
            }
            
            renderChords();
            updateKeyboardHighlights();
            updateSelectedChordDisplay();
        });

        globalKeyboard.addEventListener('click', e => {
            if (!audioReady) return;
            const key = e.target.closest('.key');

            if (key && key.dataset.note) {
                if (audioCtx.state === 'suspended') audioCtx.resume();
                playNote(key.dataset.note);
                key.classList.add('is-playing');
                setTimeout(() => key.classList.remove('is-playing'), 200);
            }
        });

        document.addEventListener('click', e => {
            if (!selectedChord) return;

            const isClickOnCard = e.target.closest('.chord-card');
            const isClickOnKeyboard = e.target.closest('#global-keyboard-section');
            const isClickOnKeySelector = e.target.closest('#key-selector-dropdown');

            if (!isClickOnCard && !isClickOnKeyboard && !isClickOnKeySelector) {
                selectedChord = null;
                renderChords();
                updateKeyboardHighlights();
                updateSelectedChordDisplay();
            }
        });

        // --- QWERTY KEYBOARD PLAYBACK ---
        document.addEventListener('keydown', e => {
            // If typing in an input, do nothing.
            if (e.target.tagName === 'INPUT') {
                return;
            }
            if (e.repeat) return; // Prevent repeated notes when holding a key

            const keyMap = {
                'a': 'C3', 'w': 'C#3', 's': 'D3', 'e': 'D#3', 'd': 'E3',
                'f': 'F3', 't': 'F#3', 'g': 'G3', 'y': 'G#3', 'h': 'A3',
                'u': 'A#3', 'j': 'B3',
                'k': 'C4', 'o': 'C#4', 'l': 'D4', 'p': 'D#4', ';': 'E4',
                "'": 'F4' // Added one more key for better range
            };

            const noteName = keyMap[e.key.toLowerCase()];
            if (noteName) {
                if (audioReady) {
                    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
                    
                    const keyElement = globalKeyboard.querySelector(`.key[data-note="${noteName}"]`);
                    if (keyElement) {
                        playNote(noteName);
                        keyElement.classList.add('is-playing');
                        setTimeout(() => keyElement.classList.remove('is-playing'), 200);
                    }
                }
            }
        });
    }

    function playNote(noteName) {
        if (!audioReady || !pianoSamples[noteName]) return;
        const source = audioCtx.createBufferSource();
        source.buffer = pianoSamples[noteName];
        source.connect(audioCtx.destination);
        source.start(0);
    }
    
    function playChord(intervals, rootKey) {
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
        const notesToPlay = transposeChord(intervals, rootKey, true);
        notesToPlay.forEach(note => playNote(note));
    }

    function transposeChord(intervals, targetKey, forPlayback = false) {
        const rootIndex = allNotes.indexOf(targetKey);
        if (rootIndex === -1) return [];

        return intervals.map(interval => {
            const noteIndex = (rootIndex + interval) % 12;
            const noteName = allNotes[noteIndex];
            if (forPlayback) {
                const octave = (rootIndex + interval >= 12) ? 4 : 3;
                return `${noteName}${octave}`;
            }
            return noteName;
        });
    }

    // --- Initialize ---
    initializePage();
}
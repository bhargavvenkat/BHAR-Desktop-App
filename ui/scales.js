document.addEventListener('DOMContentLoaded', () => {
    const mainContent = document.querySelector('main.dashboard');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'block';
            initializeScalesPage();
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

function initializeScalesPage() {
    const scaleListContainer = document.getElementById('scale-list-container');
    const searchInput = document.getElementById('scale-search');
    // Renamed from keySelector to keySelectorDropdown
    const keySelectorDropdown = document.getElementById('key-selector-dropdown'); // UPDATED LINE
    const globalKeyboard = document.getElementById('global-keyboard-section');
    const selectedScaleDisplay = document.getElementById('selected-scale-display');
    const selectedScaleNameEl = document.getElementById('selected-scale-name');


    if (!scaleListContainer) return;

    // --- State Variables ---
    let allScales = [];
    let activeKey = 'C';
    let selectedScale = null;
    let activeNotation = 'western'; // 'western' or 'carnatic'
    
  // --- Constants ---
    const allNotes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const noteAliasMap = { 'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#' };
    
    // --- Tamil swara support (12-note Carnatic system) ---
    let currentLang = 'en'; // set to 'ta' if you also drive Tamil from a language toggle
    const isTamilMode = () => activeNotation === 'carnatic' || currentLang === 'ta';

    // Semitones above Sa, for the western note names used in scales.json (C = Sa)
    const NOTE_INDEX = {
        'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5,
        'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11
    };

    const carnaticDisplayMap = ['S', 'R₁', 'R₂', 'G₁', 'G₂', 'M₁', 'M₂', 'P', 'D₁', 'D₂', 'N₁', 'N₂'];
    const tamilDisplayMap    = ['ஸ', 'ரி₁', 'ரி₂', 'க₁', 'க₂', 'ம₁', 'ம₂', 'ப', 'த₁', 'த₂', 'நி₁', 'நி₂'];

    // Fallback only: old 16-note labels that appear in some melakarta rows
    const LEGACY_LABELS = { R3: 'G1', D3: 'N1' };
    const TAMIL_SWARA_BASE = { S: 'ஸ', R: 'ரி', G: 'க', M: 'ம', P: 'ப', D: 'த', N: 'நி' };
    const SUBSCRIPTS = { 1: '₁', 2: '₂' };
    
    const carnaticKeyMap = {
        'C': '1', 'C#': '1½', 'D': '2', 'D#': '2½', 'E': '3', 'F': '4', 'F#': '4½',
        'G': '5', 'G#': '5½', 'A': '6', 'A#': '6½', 'B': '7'
    };
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const audioCtx = AudioContext ? new AudioContext() : null;
    const pianoSamples = {};
    const SAMPLES_PATH = '../assets/audio/midi-audio/';
    const SAMPLES_EXTENSION = '.mp3';

    // --- Core Functions ---

    async function loadPianoSamples() {
        if (!audioCtx) return;
        const notesToLoad = [];
        for (const octave of [3, 4]) {
            for (const note of allNotes) {
                notesToLoad.push(`${note}${octave}`);
            }
        }
        const promises = notesToLoad.map(async (noteToLoad) => {
            const fileName = encodeURIComponent(noteToLoad) + SAMPLES_EXTENSION;
            const filePath = SAMPLES_PATH + fileName;
            try {
                const response = await fetch(filePath);
                if (!response.ok) throw new Error(`Could not fetch sample: ${response.statusText}`);
                const arrayBuffer = await response.arrayBuffer();
                const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
                const baseNote = noteToLoad.slice(0, -1);
                const originalOctave = parseInt(noteToLoad.slice(-1), 10);
                const keyboardNote = `${baseNote}${originalOctave + 1}`;
                pianoSamples[keyboardNote] = audioBuffer;
            } catch (error) {
                console.warn(`Could not load or decode piano sample for ${noteToLoad} from ${filePath}:`, error);
            }
        });
        await Promise.all(promises);
    }

    // NEW FUNCTION: Populate the dropdown
    function populateKeySelectorDropdown() {
        keySelectorDropdown.innerHTML = ''; // Clear existing options

        allNotes.forEach(note => {
            const option = document.createElement('option');
            option.value = note;
            option.textContent = note; // Initial Western notation
            keySelectorDropdown.appendChild(option);
        });
        // Set initial selection based on activeKey
        keySelectorDropdown.value = activeKey;
        // Update display for initial notation mode
        updateKeySelectorDisplay();
    }

    async function initializePage() {
        try {
            const [scalesResponse] = await Promise.all([
                fetch('../json/scales.json'),
                loadPianoSamples()
            ]);

            if (!scalesResponse.ok) throw new Error(`HTTP error! status: ${scalesResponse.status}`);
            allScales = await scalesResponse.json();
            
            // Call new populate function here
            populateKeySelectorDropdown(); // UPDATED LINE
            
            renderScales();
            setupEventListeners();
            updateKeyboardDisplay();
            updateKeyboardHighlights();
            // updateKeySelectorDisplay(); // This call is now redundant here as it's handled by populateKeySelectorDropdown() and the notation switch.
        } catch (error) {
            console.error("Could not initialize page:", error);
            scaleListContainer.innerHTML = `<p class="card-placeholder" style="color:#ff8b8b;">Error: Could not load scale data.</p>`;
        }
    }

    // --- UI Rendering Functions ---

    function renderScales() {
        const searchTerm = searchInput.value.toLowerCase().trim();
        const filteredScales = allScales.filter(scale => {
            const ragaName = scale.raga === '-' ? scale.westernScale : scale.raga;
            // Search matches both English and Tamil names, whichever mode is active
            return `${scale.no} ${ragaName} ${scale.westernScale} ${scale.ragaTamil || ''} ${scale.westernScaleTamil || ''}`.toLowerCase().includes(searchTerm);
        });

        if (filteredScales.length === 0) {
            scaleListContainer.innerHTML = '<p class="card-placeholder">No scales found.</p>';
            return;
        }
        
        const tamil = isTamilMode();
        const ascLabel = tamil ? 'ஆரோகணம்' : 'Ascending';
        const descLabel = tamil ? 'அவரோகணம்' : 'Descending';

        const cardsHtml = filteredScales.map(scale => {
            const transposedAsc = transposeScale(scale.westernAsc.split(' '), activeKey);
            const transposedDesc = transposeScale(scale.westernDesc.split(' '), activeKey);
            const names = getDisplayNames(scale, tamil);
            const ragaName = names.title;
            const westernName = names.subtitle ? `<span class="scale-meta">${names.subtitle}</span>` : '';
            const ragaNumberHTML = parseInt(scale.no) <= 72 ? `<div class="raga-number">#${scale.no}</div>` : '';
            const tamilAsc = toTamilLine(scale.carnaticAsc, scale.westernAsc);
            const tamilDesc = toTamilLine(scale.carnaticDesc, scale.westernDesc);
            const buttonsHTML = generateButtonsHTML(scale);
            const isActive = selectedScale && selectedScale.no === scale.no;
            const activeClass = isActive ? 'active' : '';

            return `
                <div class="card scale-card ${activeClass}" data-no="${scale.no}">
                    <div class="card-header"><div class="card-title"><h2>${ragaName}</h2>${westernName}</div>${ragaNumberHTML}</div>
                    <div class="note-display-section">
                        <div class="scale-group">
                            <h3>${ascLabel}</h3>
                            <p class="carnatic-notation">${tamilAsc}</p>
                            <p class="western-notation">${transposedAsc.join(' ')}</p>
                        </div>
                        <div class="scale-group">
                            <h3>${descLabel}</h3>
                            <p class="carnatic-notation">${tamilDesc}</p>
                            <p class="western-notation">${transposedDesc.join(' ')}</p>
                        </div>
                    </div>
                    ${buttonsHTML}
                </div>`;
        }).join('');
        scaleListContainer.innerHTML = cardsHtml;
    }
    
    function generateButtonsHTML(scale) {
        if (scale.youtube_query) {
            const youtubeButtonHTML = `<a href="https://www.youtube.com/results?search_query=${encodeURIComponent(scale.youtube_query)}" target="_blank" class="listen-btn"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M10,15L15.19,12L10,9V15M21.56,7.17C21.69,7.64 21.78,8.27 21.84,9.07C21.91,9.87 21.94,10.56 21.94,11.16L22,12C22,14.19 21.84,15.8 21.56,16.83C21.31,17.73 20.73,18.31 19.83,18.56C19.36,18.69 18.73,18.78 17.93,18.84C17.13,18.91 16.44,18.94 15.84,18.94L15,19C12.81,19 11.2,18.84 10.17,18.56C9.27,18.31 8.69,17.73 8.44,16.83C8.31,16.36 8.22,15.73 8.16,14.93C8.09,14.13 8.06,13.44 8.06,12.84L8,12C8,9.81 8.16,8.2 8.44,7.17C8.69,6.27 9.27,5.69 10.17,5.44C11.2,5.16 12.81,5 15,5L15.84,5.06C16.44,5.06 17.13,5.09 17.93,5.16C18.73,5.22 19.36,5.31 19.83,5.44C20.73,5.69 21.31,6.27 21.56,7.17Z"/></svg><span>Listen</span></a>`;
            return `<div class="scale-button-container">${youtubeButtonHTML}</div>`;
        }
        return '';
    }

    function updateSelectedScaleDisplay() {
        if (selectedScale && selectedScaleDisplay && selectedScaleNameEl) {
            const names = getDisplayNames(selectedScale, isTamilMode());
            let displayName = names.title;
            if (names.subtitle && names.subtitle !== names.title) {
                displayName += ` / ${names.subtitle}`;
            }

            selectedScaleNameEl.textContent = displayName;
            selectedScaleDisplay.classList.add('visible');
        } else if (selectedScaleDisplay) {
            selectedScaleDisplay.classList.remove('visible');
        }
    }


    function updateKeyboardHighlights() {
        document.querySelectorAll('.key').forEach(k => {
            k.classList.remove('is-root', 'is-in-scale');
        });

        if (selectedScale) {
            const rootNoteName = activeKey;
            const rootKey = globalKeyboard.querySelector(`.key[data-note="${rootNoteName}4"]`);
            if (rootKey) {
                rootKey.classList.add('is-root');
            }

            const scaleNotesRaw = selectedScale.westernAsc.split(' ');
            const transposedNotes = transposeScale(scaleNotesRaw, rootNoteName);
            const rootNoteIndex = allNotes.indexOf(rootNoteName);

            transposedNotes.forEach(noteName => {
                const noteIndex = allNotes.indexOf(noteName);
                const octave = (noteIndex < rootNoteIndex) ? 5 : 4;
                const fullNoteName = `${noteName}${octave}`;
                
                const keyElement = globalKeyboard.querySelector(`.key[data-note="${fullNoteName}"]`);
                if (keyElement) {
                    keyElement.classList.add('is-in-scale');
                }
            });
        }
    }

    function updateKeyboardDisplay() {
        const rootIndex = allNotes.indexOf(activeKey);
        if (rootIndex === -1) return;

        const labels = isTamilMode() ? tamilDisplayMap : carnaticDisplayMap;
        const westernToCarnaticMap = {};
        allNotes.forEach((note, index) => {
            const interval = (index - rootIndex + 12) % 12;
            westernToCarnaticMap[note] = labels[interval];
        });

        document.querySelectorAll('.key').forEach(key => {
            const noteName = key.dataset.note.slice(0, -1);
            const span = key.querySelector('span');
            if (!span) return;

            if (activeNotation === 'carnatic') {
                span.textContent = westernToCarnaticMap[noteName];
            } else {
                span.textContent = noteName;
            }
        });
    }

    // UPDATED FUNCTION: Now updates dropdown options
    function updateKeySelectorDisplay() {
        Array.from(keySelectorDropdown.options).forEach(option => { // Iterate over options
            const key = option.value; // Get the actual note from option's value
            if (activeNotation === 'carnatic') {
                option.textContent = carnaticKeyMap[key] || key;
            } else { // 'western'
                option.textContent = key;
            }
        });
        // Ensure the dropdown's selected value matches activeKey
        keySelectorDropdown.value = activeKey;
    }

    // --- Event Handling ---

    function setupEventListeners() {
        const notationSwitch = document.getElementById('notation-checkbox');
        const notationSelector = document.getElementById('notation-selector');

        if (notationSwitch && notationSelector) {
            notationSelector.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (btn && !btn.classList.contains('active')) {
                    const newNotation = btn.dataset.notation;
                    notationSwitch.checked = (newNotation === 'carnatic');
                    notationSwitch.dispatchEvent(new Event('change'));
                }
            });
    
            notationSwitch.addEventListener('change', () => {
                activeNotation = notationSwitch.checked ? 'carnatic' : 'western';
                document.body.classList.toggle('carnatic-mode', notationSwitch.checked);
    
                if (notationSelector.querySelector('.active')) {
                    notationSelector.querySelector('.active').classList.remove('active');
                }
                notationSelector.querySelector(`[data-notation="${activeNotation}"]`).classList.add('active');
    
                updateKeyboardDisplay();
                renderScales();
                updateSelectedScaleDisplay(); // Selected scale name follows the language
                updateKeySelectorDisplay(); // Update key names on notation change
            });
        }

        searchInput.addEventListener('input', renderScales);
        
        // UPDATED EVENT LISTENER: For the new dropdown
        keySelectorDropdown.addEventListener('change', e => { // Changed to 'change' event
            activeKey = e.target.value; // Get value from the selected option
            renderScales();
            updateKeyboardDisplay();
            updateKeyboardHighlights();
            updateSelectedScaleDisplay();
        });

        scaleListContainer.addEventListener('click', e => {
            const card = e.target.closest('.scale-card');
            if (!card) return;

            if (e.target.closest('.listen-btn')) return;

            const scaleId = card.dataset.no;
            const clickedScale = allScales.find(s => s.no === scaleId);

            if (clickedScale) {
                if (selectedScale?.no !== scaleId) {
                    selectedScale = clickedScale;
                    renderScales();
                    updateKeyboardHighlights();
                    updateSelectedScaleDisplay();
                    
                    globalKeyboard.scrollIntoView({
                        behavior: 'smooth',
                        block: 'center'
                    });
                }
            }
        });

        globalKeyboard.addEventListener('click', e => {
            const key = e.target.closest('.key');
            if (key && key.dataset.note) {
                if (audioCtx && audioCtx.state === 'suspended') {
                    audioCtx.resume();
                }
                playNote(key.dataset.note);
                key.classList.add('is-playing');
                setTimeout(() => key.classList.remove('is-playing'), 200);
            }
        });

        document.addEventListener('click', e => {
            if (!selectedScale) return;

            const isClickOnCard = e.target.closest('.scale-card');
            const isClickOnKeyboard = e.target.closest('#global-keyboard-section');
            // Check if click is on the key selector dropdown
            const isClickOnKeySelector = e.target.closest('#key-selector-dropdown'); // UPDATED LINE

            if (isClickOnCard || isClickOnKeyboard || isClickOnKeySelector) {
                return;
            }

            selectedScale = null;
            renderScales();
            updateKeyboardHighlights();
            updateSelectedScaleDisplay();
        });

        // --- QWERTY KEYBOARD PLAYBACK ---
        document.addEventListener('keydown', e => {
            // If typing in an input, do nothing.
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') { // ADDED SELECT to prevent interference
                return;
            }
            if (e.repeat) return; // Prevent repeated notes when holding a key

            const keyMap = {
                'a': 'C4', 'w': 'C#4', 's': 'D4', 'e': 'D#4', 'd': 'E4',
                'f': 'F4', 't': 'F#4', 'g': 'G4', 'y': 'G#4', 'h': 'A4',
                'u': 'A#4', 'j': 'B4',
                'k': 'C5', 'o': 'C#5', 'l': 'D5', 'p': 'D#5', ';': 'E5',
                "'": 'F5' // Added one more key for better range
            };
            
            const noteName = keyMap[e.key.toLowerCase()];
            if (noteName) {
                if (audioCtx && audioCtx.state === 'suspended') {
                    audioCtx.resume();
                }
                
                const keyElement = globalKeyboard.querySelector(`.key[data-note="${noteName}"]`);
                if (keyElement) {
                    playNote(noteName);
                    keyElement.classList.add('is-playing');
                    setTimeout(() => keyElement.classList.remove('is-playing'), 200);
                }
            }
        });
    }

    // --- Utility Functions ---

    // Raga / western-scale names: Tamil in Carnatic mode, English otherwise
    function getDisplayNames(scale, tamil) {
        const hasRaga = scale.raga && scale.raga !== '-';
        const western = (tamil && scale.westernScaleTamil) ? scale.westernScaleTamil : scale.westernScale;
        const raga = (tamil && scale.ragaTamil) ? scale.ragaTamil : scale.raga;
        return {
            title: hasRaga ? raga : western,
            subtitle: hasRaga && western ? western : ''
        };
    }

    // Fallback when a row's swara and western note counts don't line up
    function toTamilFromLabel(label) {
        const l = LEGACY_LABELS[label.trim()] || label.trim();
        const m = /^([SRGMPDN])([12])?$/.exec(l);
        if (!m) return label;
        return TAMIL_SWARA_BASE[m[1]] + (m[2] ? SUBSCRIPTS[m[2]] : '');
    }

    // Uses the western note (stored relative to C = Sa) as the source of truth
    function toTamilLine(carnaticStr, westernStr) {
        const swaras = carnaticStr.trim().split(/\s+/);
        const notes = westernStr.trim().split(/\s+/);
        const aligned = swaras.length === notes.length;
        return swaras.map((s, i) => {
            const semitone = aligned ? NOTE_INDEX[notes[i]] : undefined;
            return semitone !== undefined ? tamilDisplayMap[semitone] : toTamilFromLabel(s);
        }).join(' ');
    }

    function playNote(noteName) {
        if (!audioCtx || !pianoSamples[noteName]) {
            console.warn(`Piano sample for ${noteName} not loaded or AudioContext not ready.`);
            return;
        }
        const source = audioCtx.createBufferSource();
        source.buffer = pianoSamples[noteName];
        source.connect(audioCtx.destination);
        source.start(0);
    }

    function transposeScale(notesArray, targetKey) {
        const targetKeyIndex = allNotes.indexOf(targetKey);
        if (targetKeyIndex === -1) return notesArray;
        return notesArray.map(note => {
            const normalizedNote = note.endsWith('b') ? noteAliasMap[note] : note;
            const originalIndex = allNotes.indexOf(normalizedNote.trim());
            if (originalIndex === -1) return note;
            const newIndex = (originalIndex + targetKeyIndex) % 12;
            return allNotes[newIndex];
        });
    }

    // --- Initialize ---
    initializePage();
}
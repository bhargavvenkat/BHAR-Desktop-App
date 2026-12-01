document.addEventListener('DOMContentLoaded', () => {
    const saraliGrid = document.getElementById('sarali-grid');
    const themeToggle = document.getElementById('theme-toggle');
    const langBtns = document.querySelectorAll('.lang-btn');
    const lessonType = document.body.dataset.lessonType || 'sarali';

    let exercisesData = [];
    let currentLang = localStorage.getItem('bhar_notation_lang') || 'en';

    const uiText = {
        sarali: {
            en: {
                title: 'Sarali Varisai',
                subtitle: 'Foundational Lessons in Carnatic Music',
                intro: 'Explore the 14 fundamental exercises that form the bedrock of Carnatic vocal and instrumental training. Practice in three speeds (Kālam) for pitch precision and rhythmic clarity.',
                exLabel: 'Exercise',
                arohLabel: 'Arohanam (Ascending)',
                avohLabel: 'Avarohanam (Descending)',
                tag: 'Māyā Mālava Goul̲a'
            },
            ta: {
                title: 'சரளி வரிசை',
                subtitle: 'கர்நாடக இசை அடிப்படைப் பயிற்சிகள்',
                intro: 'கர்நாடக வாய்ப்பாட்டு மற்றும் வாத்திய இசைக்கு அடித்தளமாக அமையும் 14 சரளி வரிசைப் பயிற்சிகள். சுருதி சுத்தத்திற்கும் தாள லயத்திற்கும் மூன்று காலங்களில் சாதகம் செய்யவும்.',
                exLabel: 'பயிற்சி',
                arohLabel: 'ஆரோஹணம்',
                avohLabel: 'அவரோஹணம்',
                tag: 'மாயாமாளவகௌளை'
            }
        },
        jantai: {
            en: {
                title: 'Jantai Varisai',
                subtitle: 'Double-Note Exercises in Carnatic Music',
                intro: 'Master twin-note articulation and rhythmic balance across all 9 progressive Jantai Varisai lessons. Emphasize the second note of each pair with subtle weight.',
                exLabel: 'Lesson',
                arohLabel: 'Arohanam (Ascending)',
                avohLabel: 'Avarohanam (Descending)',
                tag: 'Māyā Mālava Goul̲a'
            },
            ta: {
                title: 'ஜண்டை வரிசை',
                subtitle: 'இரட்டைச் சுரப் பயிற்சிகள்',
                intro: 'இரட்டைச் சுர அழுத்தத்தையும் தாள சமநிலையையும் மேம்படுத்தும் 9 ஜண்டை வரிசைப் பாடங்கள். ஒவ்வொரு ஜோடியின் இரண்டாவது சுரத்தை அழுத்தமாக இசைக்கவும்.',
                exLabel: 'பாடம்',
                arohLabel: 'ஆரோஹணம்',
                avohLabel: 'அவரோஹணம்',
                tag: 'மாயாமாளவகௌளை'
            }
        },
        dhatu: {
            en: {
                title: 'Dhatu Varisai',
                subtitle: 'Zig-Zag Note Patterns in Carnatic Music',
                intro: 'Practice the 2 Dhatu Varisai exercises, where short note groups shift step by step across the octave. Keep the beat steady and the swaras clean at every turn.',
                exLabel: 'Exercise',
                tag: 'Māyā Mālava Goul̲a'
            },
            ta: {
                title: 'தாது வரிசை',
                subtitle: 'சுரக் கோவைப் பயிற்சிகள்',
                intro: 'சுரக் குழுக்கள் படிப்படியாக நகரும் 2 தாது வரிசைப் பயிற்சிகள். தாளம் சீராகவும் சுரங்கள் தெளிவாகவும் இருக்கும்படி சாதகம் செய்யவும்.',
                exLabel: 'பயிற்சி',
                tag: 'மாயாமாளவகௌளை'
            }
        },
        'mel-stayi': {
            en: {
                title: 'Mel Sthayi Varisai',
                subtitle: 'Upper Octave Exercises in Carnatic Music',
                intro: 'Extend your range into the upper octave across 5 progressive exercises. Keep the upper Ṡ Ṙ Ġ Ṁ Ṗ swaras steady and in tune, and return to the middle octave smoothly.',
                exLabel: 'Exercise',
                tag: 'Māyā Mālava Goul̲a'
            },
            ta: {
                title: 'மேல் ஸ்தாயி வரிசை',
                subtitle: 'மேல் ஸ்தாயி சுரப் பயிற்சிகள்',
                intro: '5 படிப்படியான பயிற்சிகள் மூலம் மேல் ஸ்தாயி சுரங்களை சுருதி சுத்தமாக இசைக்கப் பழகவும். பின்னர் மத்திய ஸ்தாயிக்கு மென்மையாக இறங்கவும்.',
                exLabel: 'பயிற்சி',
                tag: 'மாயாமாளவகௌளை'
            }
        },
        alankaram: {
            en: {
                title: 'Sapta Tala Alankaram',
                subtitle: 'Seven Tala Exercises in Carnatic Music',
                intro: 'Learn the Sapta Tala through 8 alankarams, one for each of the seven basic talas plus Sankirna Jati Eka. Each one climbs the scale and returns. Practice in three speeds, and later in other ragas too.',
                exLabel: 'Alankaram',
                laghuLabel: 'Laghu',
                angasLabel: 'Angas',
                aksharasLabel: 'Aksharas',
                tag: 'Māyā Mālava Goul̲a'
            },
            ta: {
                title: 'சப்த தாள அலங்காரம்',
                subtitle: 'ஏழு தாளப் பயிற்சிகள்',
                intro: 'ஏழு அடிப்படைத் தாளங்களுடன் சங்கீர்ண ஜாதி ஏக தாளமும் சேர்ந்த 8 அலங்காரங்கள் வழியாக சப்த தாளங்களைக் கற்கவும். ஒவ்வொன்றும் ஏறி இறங்கும். மூன்று காலங்களிலும், பின்னர் பிற ராகங்களிலும் சாதகம் செய்யவும்.',
                exLabel: 'அலங்காரம்',
                laghuLabel: 'லகு',
                angasLabel: 'அங்கங்கள்',
                aksharasLabel: 'அட்சரங்கள்',
                tag: 'மாயாமாளவகௌளை'
            }
        },
    };

    // ---------- Audio engine ----------
    const SWARA_TO_NOTE = { 'S': 'C', 'R': 'C#', 'G': 'E', 'M': 'F', 'P': 'G', 'D': 'G#', 'N': 'B' };
    const BASE_FREQ = { 'C': 261.63, 'C#': 277.18, 'D': 293.66, 'D#': 311.13, 'E': 329.63, 'F': 349.23, 'F#': 369.99, 'G': 392.00, 'G#': 415.30, 'A': 440.00, 'A#': 466.16, 'B': 493.88 };
    let audioCtx = null;
    const pianoSamples = {};

    async function loadPianoSamples() {
        if (!audioCtx) return;
        const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
        const tasks = [];
        for (const octave of [3, 4]) {
            for (const note of notes) {
                const label = note + octave;
                const file = encodeURIComponent(label) + '.mp3';
                tasks.push((async () => {
                    try {
                        const res = await fetch('../assets/audio/midi-audio/' + file);
                        if (!res.ok) throw new Error(res.statusText);
                        const buf = await res.arrayBuffer();
                        const decoded = await audioCtx.decodeAudioData(buf);
                        pianoSamples[note + octave] = decoded;
                    } catch (e) {
                    }
                })());
            }
        }
        await Promise.all(tasks);
    }

    async function ensureAudio() {
        if (!audioCtx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            audioCtx = AC ? new AC() : null;
        }
        if (!audioCtx) return;
        if (Object.keys(pianoSamples).length === 0) {
            await loadPianoSamples();
        }
        if (audioCtx.state === 'suspended') {
            try { await audioCtx.resume(); } catch (e) {}
        }
    }

    function playSwara(swara, octave, duration) {
        if (!audioCtx) return;
        const noteName = SWARA_TO_NOTE[swara];
        if (!noteName) return;
        const now = audioCtx.currentTime;
        const baseKey = noteName + '4';
        const buffer = pianoSamples[baseKey];
        const rate = octave === 5 ? 2 : 1;
        if (buffer) {
            const src = audioCtx.createBufferSource();
            src.buffer = buffer;
            src.playbackRate.value = rate;
            const gain = audioCtx.createGain();
            gain.gain.setValueAtTime(0.8, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + Math.max(0.06, duration * 0.85));
            src.connect(gain);
            gain.connect(audioCtx.destination);
            src.start(now);
            src.stop(now + duration + 0.06);
        } else {
            const freq = (BASE_FREQ[noteName] || 261.63) * rate;
            const osc = audioCtx.createOscillator();
            osc.type = 'triangle';
            osc.frequency.value = freq;
            const gain = audioCtx.createGain();
            gain.gain.setValueAtTime(0.25, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + duration);
        }
    }

    // ---------- Notation helpers ----------
    function wrapNotes(seg) {
        return seg.split(/\s+/).filter(Boolean).map(tok =>
            tok.split(/([,;\-]+)/).filter(Boolean).map(piece => {
                const n = (piece.normalize('NFC').match(/\p{L}/gu) || []).length;
                return n ? '<span class="sw" style="--n:' + n + '">' + piece + '</span>' : piece;
            }).join('')
        ).join(' ');
    }

    function countAngas(notation) {
        let c = 0;
        notation.split('\n').forEach(line => {
            const parts = line.split(/\s*(\|\|?)\s*/);
            for (let i = 0; i < parts.length; i += 2) {
                const seg = (parts[i] || '').trim();
                const bar = parts[i + 1];
                if (!seg && !bar) continue;
                c++;
            }
        });
        return c;
    }

    function parseAngas(notation) {
        const angas = [];
        notation.split('\n').forEach(line => {
            const parts = line.split(/\s*(\|\|?)\s*/);
            for (let i = 0; i < parts.length; i += 2) {
                const seg = (parts[i] || '').trim();
                const bar = parts[i + 1];
                if (!seg && !bar) continue;
                const notes = [];
                // Walk the segment char by char so that commas (and hyphens that
                // accompany them) become explicit rests/pauses instead of being
                // silently dropped. A lone hyphen between two swaras (e.g. "R-S")
                // is treated as a glide and adds no pause, matching the other
                // lessons that already sound correct.
                const chars = seg.split('');
                for (let i = 0; i < chars.length; i++) {
                    const ch = chars[i];
                    if ('ṠṘĠṀṖ'.indexOf(ch) !== -1) {
                        notes.push(ch);
                    } else if ('SRGMPDN'.indexOf(ch) !== -1) {
                        notes.push(ch);
                    } else if (ch === ';' || ch === ',') {
                        notes.push(null);
                        if (ch === ',' && chars[i + 1] === '-') i++;
                    } else if (ch === '-') {
                        if (i > 0 && chars[i - 1] === ',') {
                            // rest already counted with the comma
                        } else if (i + 1 < chars.length && chars[i + 1] === ',') {
                            notes.push(null);
                            i++;
                        }
                        // lone hyphen: glide, no pause
                    }
                    // spaces and other chars ignored
                }
                angas.push({ seg: seg, bar: bar, notes: notes });
            }
        });
        return angas;
    }

    function buildPlayback(notation) {
        const angas = parseAngas(notation);
        const notes = [];
        angas.forEach((anga, ai) => {
            anga.notes.forEach(sw => {
                if (sw === null) {
                    notes.push({ angaIndex: ai, swara: null, octave: 4 });
                } else {
                    const base = sw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                    const upper = sw !== base;
                    notes.push({ angaIndex: ai, swara: base, octave: upper ? 5 : 4 });
                }
            });
        });
        return { angas: angas, notes: notes };
    }

    function formatSwaras(notation, startIndex, wrap) {
        if (startIndex === undefined) startIndex = 0;
        if (wrap === undefined) wrap = false;
        let angaIdx = startIndex;
        return notation.split('\n').map(line => {
            const parts = line.split(/\s*(\|\|?)\s*/);
            let html = '';
            for (let i = 0; i < parts.length; i += 2) {
                const seg = (parts[i] || '').trim();
                const bar = parts[i + 1];
                if (!seg && !bar) continue;
                const inner = wrap ? wrapNotes(seg) : seg;
                html += '<span class="anga" data-anga="' + angaIdx + '">' + inner + (bar ? ' <span class="tala-bar">' + bar + '</span>' : '') + '</span>';
                angaIdx++;
            }
            return '<div class="swara-line">' + html + '</div>';
        }).join('');
    }

    // ---------- Completion / progress ----------
    function completedKey() { return 'bhar_completed_' + lessonType; }
    function getCompleted() {
        try { return JSON.parse(localStorage.getItem(completedKey()) || '[]'); }
        catch (e) { return []; }
    }
    function setCompleted(list) {
        localStorage.setItem(completedKey(), JSON.stringify(list));
    }
    function markComplete(no) {
        const list = getCompleted();
        if (!list.includes(no)) {
            list.push(no);
            setCompleted(list);
        }
        updateProgress();
    }
    function toggleComplete(no, card) {
        const list = getCompleted();
        if (list.includes(no)) {
            setCompleted(list.filter(x => x !== no));
            card.classList.remove('is-completed');
        } else {
            list.push(no);
            setCompleted(list);
            card.classList.add('is-completed');
        }
        updateProgress();
    }
    function updateProgress() {
        const total = exercisesData.length || 1;
        const done = getCompleted().length;
        const fill = document.getElementById('progress-bar-fill');
        const text = document.getElementById('progress-text-header');
        if (fill) fill.style.width = ((done / total) * 100) + '%';
        if (text) text.textContent = done + ' / ' + total + ' completed';
    }

    // ---------- Header copy ----------
    function updateHeaderCopy() {
        const text = uiText[lessonType][currentLang];
        document.getElementById('page-title').textContent = text.title;
        document.getElementById('page-subtitle').textContent = text.subtitle;
        document.getElementById('page-intro').textContent = text.intro;
        document.body.setAttribute('data-current-lang', currentLang);
        langBtns.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.lang === currentLang);
        });
    }

    // ---------- Playback state ----------
    let globalStop = null;

    function setupCardPlayback(card, rawNotation, exerciseNo) {
        const pb = buildPlayback(rawNotation);
        const notes = pb.notes;
        const playBtn = card.querySelector('[data-action="play"]');
        const stopBtn = card.querySelector('[data-action="stop"]');
        const speedPills = card.querySelectorAll('.speed-pill');
        const progressText = card.querySelector('.progress-text');

        const durations = [0.42, 0.24, 0.14];
        let speedIndex = 0;
        let currentIndex = 0;
        let playing = false;
        let timeoutId = null;

        function setSpeed(idx) {
            speedIndex = idx;
            speedPills.forEach((p, i) => p.classList.toggle('active', i === idx));
        }
        speedPills.forEach((p, i) => p.addEventListener('click', () => setSpeed(i)));

        function highlightAnga(idx) {
            card.querySelectorAll('.anga.is-playing').forEach(e => e.classList.remove('is-playing'));
            if (idx == null) return;
            const el = card.querySelector('.anga[data-anga="' + idx + '"]');
            if (el) el.classList.add('is-playing');
        }

        function stop() {
            playing = false;
            if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
            highlightAnga(null);
            currentIndex = 0;
            if (playBtn) playBtn.textContent = 'Play';
            if (progressText) progressText.textContent = '0 / ' + notes.length + ' notes';
            if (globalStop === stop) globalStop = null;
        }

        function finish() {
            playing = false;
            if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
            highlightAnga(null);
            if (playBtn) playBtn.textContent = 'Play';
            if (progressText) progressText.textContent = notes.length + ' / ' + notes.length + ' notes';
            markComplete(exerciseNo);
            card.classList.add('is-completed');
            if (globalStop === stop) globalStop = null;
        }

        function tick() {
            if (!playing) return;
            if (currentIndex >= notes.length) { finish(); return; }
            const ev = notes[currentIndex];
            highlightAnga(ev.angaIndex);
            if (progressText) progressText.textContent = (currentIndex + 1) + ' / ' + notes.length + ' notes';
            const dur = durations[speedIndex];
            if (ev.swara) playSwara(ev.swara, ev.octave, dur);
            currentIndex++;
            timeoutId = setTimeout(tick, dur * 1000);
        }

        async function play() {
            if (globalStop && globalStop !== stop) {
                globalStop();
            }
            if (playing) {
                playing = false;
                if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
                if (playBtn) playBtn.textContent = 'Resume';
                if (globalStop === stop) globalStop = null;
                return;
            }
            if (currentIndex >= notes.length) currentIndex = 0;
            await ensureAudio();
            playing = true;
            globalStop = stop;
            if (playBtn) playBtn.textContent = 'Pause';
            tick();
        }

        if (playBtn) playBtn.addEventListener('click', play);
        if (stopBtn) stopBtn.addEventListener('click', stop);
    }

    // ---------- Render cards ----------
    function renderCards() {
        if (!exercisesData.length) return;
        const text = uiText[lessonType][currentLang];
        saraliGrid.innerHTML = '';
        const completed = getCompleted();

        exercisesData.forEach(exercise => {
            const card = document.createElement('div');
            card.classList.add('sarali-card');
            if (completed.includes(exercise.exerciseNo)) card.classList.add('is-completed');

            let displayRaw, playRaw;
            if (lessonType === 'mel-stayi' || lessonType === 'alankaram') {
                displayRaw = (currentLang === 'ta' && exercise.notationTamil) ? exercise.notationTamil : exercise.notation;
                playRaw = exercise.notation;
            } else {
                displayRaw = (currentLang === 'ta' && exercise.tamil) ? exercise.tamil : exercise.english;
                playRaw = exercise.english;
            }

            let extraHTML = '';
            if (lessonType === 'alankaram') {
                const name = (currentLang === 'ta' && exercise.nameTamil) ? exercise.nameTamil : exercise.name;
                extraHTML = `
                    <h3 class="tala-title">${name}</h3>
                    <div class="tala-meta">
                        <span class="meta-chip"><strong>${text.laghuLabel}:</strong> ${exercise.laghuAksharas}</span>
                        <span class="meta-chip"><strong>${text.angasLabel}:</strong> <span class="mono">${exercise.angas}</span></span>
                        <span class="meta-chip">${exercise.aksharas} ${text.aksharasLabel}</span>
                    </div>
                `;
            }

            const notationHTML = `
                <div class="notation-block">
                    <div class="swara-lines">${formatSwaras(displayRaw, 0, (lessonType === 'sarali' || lessonType === 'jantai'))}</div>
                </div>
            `;

            const noteCount = buildPlayback(playRaw).notes.length;
            card.innerHTML = `
                <div class="card-header">
                    <h2>${text.exLabel} ${exercise.exerciseNo}</h2>
                    <div class="card-header-actions">
                        <button class="complete-toggle" title="Mark complete" aria-label="Mark complete">✓</button>
                        <span class="lesson-tag">${text.tag}</span>
                    </div>
                </div>
                ${extraHTML}
                ${notationHTML}
                <div class="card-transport">
                    <button class="play-btn" data-action="play" aria-label="Play exercise">Play</button>
                    <button class="stop-btn" data-action="stop" aria-label="Stop exercise">Stop</button>
                    <div class="speed-group" role="group" aria-label="Playback speed">
                        <button class="speed-pill active" data-speed="0">1st Speed</button>
                        <button class="speed-pill" data-speed="1">2nd Speed</button>
                        <button class="speed-pill" data-speed="2">3rd Speed</button>
                    </div>
                    <span class="progress-text">0 / ${noteCount} notes</span>
                </div>
            `;
            saraliGrid.appendChild(card);

            const toggle = card.querySelector('.complete-toggle');
            if (toggle) {
                toggle.addEventListener('click', () => toggleComplete(exercise.exerciseNo, card));
            }

            setupCardPlayback(card, playRaw, exercise.exerciseNo);
        });

        updateProgress();
    }

    // ---------- Load exercises ----------
    async function loadExercises() {
        let jsonPath = '../json/sarali.json';
        if (lessonType === 'jantai') jsonPath = '../json/jantai.json';
        else if (lessonType === 'dhatu') jsonPath = '../json/dhatu-varisai.json';
        else if (lessonType === 'mel-stayi') jsonPath = '../json/mel-stayi.json';
        else if (lessonType === 'alankaram') jsonPath = '../json/alankaram.json';
        try {
            const response = await fetch(jsonPath);
            if (!response.ok) throw new Error('HTTP error! status: ' + response.status);
            exercisesData = await response.json();
            renderCards();
        } catch (error) {
            console.error('Failed to load exercises:', error);
            saraliGrid.innerHTML = '<p style="text-align:center; color:var(--text-muted);">Error loading exercises. Please verify the JSON file path.</p>';
        }
    }

    // ---------- Language switcher ----------
    langBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            if (globalStop) { try { globalStop(); } catch (e) {} globalStop = null; }
            currentLang = btn.dataset.lang;
            localStorage.setItem('bhar_notation_lang', currentLang);
            updateHeaderCopy();
            renderCards();
        });
    });

    // ---------- Theme ----------
    function applySavedTheme() {
        if (localStorage.getItem('theme') === 'light') {
            document.body.classList.add('light-mode');
        }
    }
    themeToggle.addEventListener('click', () => {
        document.body.classList.toggle('light-mode');
        localStorage.setItem('theme', document.body.classList.contains('light-mode') ? 'light' : 'dark');
    });

    // ---------- Init ----------
    applySavedTheme();
    updateHeaderCopy();
    loadExercises().then(() => updateProgress());
});

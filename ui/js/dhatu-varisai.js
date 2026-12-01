document.addEventListener('DOMContentLoaded', () => {
    const grid = document.getElementById('sarali-grid');
    const themeToggle = document.getElementById('theme-toggle');
    const langBtns = document.querySelectorAll('.lang-btn');

    let exercisesData = [];
    let currentLang = localStorage.getItem('bhar_notation_lang') || 'en';

    const uiText = {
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
    };

    // Wrap each swara in a cell whose width depends on how many notes it holds (--n),
    // so Tamil (proportional font) lines up in columns exactly like the English monospace.
    function wrapNotes(seg) {
        return seg.split(/\s+/).filter(Boolean).map(tok =>
            tok.split(/([,;\-]+)/).filter(Boolean).map(piece => {
                const n = (piece.normalize('NFC').match(/\p{L}/gu) || []).length;
                return n ? `<span class="sw" style="--n:${n}">${piece}</span>` : piece;
            }).join('')
        ).join(' ');
    }

    // Split each line into tala segments; the bar stays attached to the segment before it,
    // and each segment is unbreakable so wrapping only happens between segments.
    function formatSwaras(notation) {
        return notation.split('\n').map(line => {
            const parts = line.split(/\s*(\|\|?)\s*/);
            let html = '';
            for (let i = 0; i < parts.length; i += 2) {
                const seg = (parts[i] || '').trim();
                const bar = parts[i + 1];
                if (!seg && !bar) continue;
                html += `<span class="anga">${wrapNotes(seg)}${bar ? ` <span class="tala-bar">${bar}</span>` : ''}</span>`;
            }
            return `<div class="swara-line">${html}</div>`;
        }).join('');
    }

    function updateHeaderCopy() {
        const text = uiText[currentLang];
        document.getElementById('page-title').textContent = text.title;
        document.getElementById('page-subtitle').textContent = text.subtitle;
        document.getElementById('page-intro').textContent = text.intro;
        document.body.setAttribute('data-current-lang', currentLang);
        langBtns.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.lang === currentLang);
        });
    }

    function renderCards() {
        if (!exercisesData.length) return;
        const text = uiText[currentLang];
        grid.innerHTML = '';

        exercisesData.forEach(exercise => {
            const card = document.createElement('div');
            card.classList.add('sarali-card');

            // Combined format: one container per exercise, no aroh/avoh split
            const raw = currentLang === 'ta' && exercise.tamil ? exercise.tamil : exercise.english;

            card.innerHTML = `
                <div class="card-header">
                    <h2>${text.exLabel} ${exercise.exerciseNo}</h2>
                    <span class="lesson-tag">${text.tag}</span>
                </div>
                <div class="notation-block">
                    <div class="swara-lines">${formatSwaras(raw)}</div>
                </div>
            `;
            grid.appendChild(card);
        });
    }

    async function loadExercises() {
        try {
            const response = await fetch('../json/dhatu-varisai.json');
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            exercisesData = await response.json();
            renderCards();
        } catch (error) {
            console.error('Failed to load exercises:', error);
            grid.innerHTML = '<p style="text-align:center; color:var(--text-muted);">Error loading exercises. Please verify the JSON file path.</p>';
        }
    }

    langBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            currentLang = btn.dataset.lang;
            localStorage.setItem('bhar_notation_lang', currentLang);
            updateHeaderCopy();
            renderCards();
        });
    });

    function applySavedTheme() {
        if (localStorage.getItem('theme') === 'light') {
            document.body.classList.add('light-mode');
        }
    }

    themeToggle.addEventListener('click', () => {
        document.body.classList.toggle('light-mode');
        localStorage.setItem('theme', document.body.classList.contains('light-mode') ? 'light' : 'dark');
    });

    applySavedTheme();
    updateHeaderCopy();
    loadExercises();
});
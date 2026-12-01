document.addEventListener('DOMContentLoaded', () => {
    const grid = document.getElementById('sarali-grid');
    const themeToggle = document.getElementById('theme-toggle');
    const langBtns = document.querySelectorAll('.lang-btn');

    let exercisesData = [];
    let currentLang = localStorage.getItem('bhar_notation_lang') || 'en';

    const uiText = {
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
    };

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
                html += `<span class="anga">${seg}${bar ? ` <span class="tala-bar">${bar}</span>` : ''}</span>`;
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

            const name = currentLang === 'ta' && exercise.nameTamil ? exercise.nameTamil : exercise.name;
            const raw = currentLang === 'ta' && exercise.notationTamil ? exercise.notationTamil : exercise.notation;

            card.innerHTML = `
                <div class="card-header">
                    <h2>${text.exLabel} ${exercise.exerciseNo}</h2>
                    <span class="lesson-tag">${text.tag}</span>
                </div>
                <h3 class="tala-title">${name}</h3>
                <div class="tala-meta">
                    <span class="meta-chip"><strong>${text.laghuLabel}:</strong> ${exercise.laghuAksharas}</span>
                    <span class="meta-chip"><strong>${text.angasLabel}:</strong> <span class="mono">${exercise.angas}</span></span>
                    <span class="meta-chip">${exercise.aksharas} ${text.aksharasLabel}</span>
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
            const response = await fetch('../json/alankaram.json');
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
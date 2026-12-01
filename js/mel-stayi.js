document.addEventListener('DOMContentLoaded', () => {
    const grid = document.getElementById('sarali-grid');
    const themeToggle = document.getElementById('theme-toggle');
    const langBtns = document.querySelectorAll('.lang-btn');

    let exercisesData = [];
    let currentLang = localStorage.getItem('bhar_notation_lang') || 'en';

    const uiText = {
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

            const raw = currentLang === 'ta' && exercise.notationTamil ? exercise.notationTamil : exercise.notation;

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
            const response = await fetch('../json/mel-stayi.json');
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
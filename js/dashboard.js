document.addEventListener('DOMContentLoaded', function() {
    const mainContent = document.querySelector('main.dashboard');
    if (mainContent) mainContent.style.visibility = 'hidden';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            if (mainContent) mainContent.style.visibility = 'visible';
            initializeDashboard(user);
        } else {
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

async function initializeDashboard(user) {

    // --- Task Modal Injection ---
    try {
        const response = await fetch('task-modal.html');
        const modalHtml = await response.text();
        document.body.insertAdjacentHTML('beforeend', modalHtml);
        setupTaskModalListeners();
    } catch (error) {
        console.error("Failed to load task modal:", error);
    }

    // --- Hamburger Menu Logic ---
    const hamburgerBtn = document.getElementById('hamburger-menu-btn');
    const closeNavBtn = document.getElementById('close-nav-btn');
    const sideNavContainer = document.getElementById('side-nav-container');
    const navUserName = document.getElementById('nav-user-name');

    if(navUserName && user.email) {
        const userName = user.email.split('@')[0];
        navUserName.textContent = userName.charAt(0).toUpperCase() + userName.slice(1);
    }
    
    const openNav = () => sideNavContainer.classList.add('is-visible');
    const closeNav = () => sideNavContainer.classList.remove('is-visible');

    hamburgerBtn.addEventListener('click', openNav);
    closeNavBtn.addEventListener('click', closeNav);
    sideNavContainer.addEventListener('click', (e) => {
        if (e.target === sideNavContainer) {
            closeNav();
        }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });

    const heroBtn = document.getElementById('hero-open-menu');
    if (heroBtn) heroBtn.addEventListener('click', openNav);

    // --- Menu search: hides links and empty groups that don't match ---
    const menuSearch = document.getElementById('menu-search');
    const noResults = document.getElementById('menu-no-results');
    if (menuSearch) {
        menuSearch.addEventListener('input', () => {
            const q = menuSearch.value.trim().toLowerCase();
            let shown = 0;
            document.querySelectorAll('#side-nav .nav-group').forEach(group => {
                let groupHits = 0;
                group.querySelectorAll('li').forEach(li => {
                    const hit = !q || li.textContent.toLowerCase().includes(q);
                    li.hidden = !hit;
                    if (hit) groupHits++;
                });
                group.hidden = groupHits === 0;
                shown += groupHits;
            });
            document.querySelectorAll('#side-nav .nav-divider').forEach(d => { d.hidden = !!q; });
            if (noResults) noResults.hidden = shown > 0;
        });
    }

    // --- Task Modal Logic ---
    function setupTaskModalListeners() {
        const timerLink = document.querySelector('a[href="timer.html"]');
        const taskModalOverlay = document.getElementById('task-modal-overlay');
        const taskForm = document.getElementById('task-name-form');
        const taskInput = document.getElementById('task-name-input');
        const closeTaskModalBtn = document.getElementById('close-task-modal-btn');

        if (!timerLink || !taskModalOverlay || !taskForm) return;

        timerLink.addEventListener('click', (e) => {
            e.preventDefault();
            closeNav();
            setTimeout(() => {
                taskModalOverlay.classList.add('is-visible');
                taskInput.value = '';
                taskInput.focus();
            }, 400);
        });

        taskForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const taskName = taskInput.value.trim();
            if (taskName) {
                window.location.href = `timer.html?task=${encodeURIComponent(taskName)}`;
            } else {
                taskInput.style.borderColor = 'red';
                setTimeout(() => { taskInput.style.borderColor = ''; }, 1000);
            }
        });
        
        const hideModal = () => taskModalOverlay.classList.remove('is-visible');
        closeTaskModalBtn.addEventListener('click', hideModal);
        taskModalOverlay.addEventListener('click', (e) => {
            if (e.target === taskModalOverlay) {
                hideModal();
            }
        });
    }

    // === Photo Slider Logic ===
    const sliderContainer = document.getElementById('photo-slider-container');
    if (sliderContainer) {
        const sliderTrack = sliderContainer.querySelector('.slider-track');
        const countEl = document.getElementById('slide-count');
        const progressEl = document.getElementById('slide-progress');
        const numImages = 9;
        const slideInterval = 5000;
        
        // Must match the CSS transition duration (1.6s)
        const transitionSpeed = 1600;

        let currentIndex = 0;
        let slides = [];

        const pad = n => String(n).padStart(2, '0');
        const updateCounter = () => {
            if (countEl) countEl.textContent = `${pad(currentIndex + 1)} / ${pad(numImages)}`;
            if (progressEl) {
                // restart the 5s progress line
                progressEl.classList.add('restart');
                void progressEl.offsetWidth;
                progressEl.classList.remove('restart');
            }
        };

        // 1. Generate image paths and create slide elements
        for (let i = 1; i <= numImages; i++) {
            const slide = document.createElement('div');
            slide.className = 'slide';
            const img = document.createElement('img');
            img.src = `../assets/img/dashboard-img/dash-${i}.png`;
            img.className = 'slide-image';
            img.alt = `Dashboard image ${i}`;
            if (i > 1) img.loading = 'lazy'; // first cover loads immediately
            slide.appendChild(img);
            sliderTrack.appendChild(slide);
            slides.push(slide);
        }

        // 2. Function to change the slide
        const changeSlide = () => {
            if (slides.length === 0) return;
            const lastActiveSlide = slides[currentIndex];
            currentIndex = (currentIndex + 1) % slides.length;
            const newActiveSlide = slides[currentIndex];
            
            // The new slide starts below the screen and rises into view.
            newActiveSlide.classList.add('is-active');
            
            // The old slide is moved up and out of view.
            lastActiveSlide.classList.add('is-exiting');
            updateCounter();

            // Reset the old slide below the screen without animating it back
            setTimeout(() => {
                lastActiveSlide.style.transition = 'none';
                lastActiveSlide.classList.remove('is-active');
                lastActiveSlide.classList.remove('is-exiting');
                void lastActiveSlide.offsetWidth;
                lastActiveSlide.style.transition = '';
            }, transitionSpeed);
        };

        // 3. Start the slider
        if (slides.length > 0) {
            slides[0].classList.add('is-active');
            updateCounter();
            setInterval(changeSlide, slideInterval);
        }
    }
}
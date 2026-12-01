document.addEventListener('DOMContentLoaded', () => {
    // Standard auth guard
    const mainContent = document.querySelector('main.dashboard');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            if (mainContent) mainContent.style.display = 'block';
            initializeTimerPage();
        } else {
            document.body.innerHTML = `<div style="text-align: center; padding: 5rem 1rem; font-family: sans-serif; color: white; background-color: #0D1117; height: 100vh; display: flex; flex-direction: column; justify-content: center; align-items: center;">
                                          <h1>Access Denied</h1>
                                          <p style="margin-bottom: 1rem;">You must be signed in to view this content.</p>
                                          <p>Redirecting to the homepage...</p>
                                       </div>`;
            setTimeout(() => { window.location.href = '../index.html'; }, 3000);
        }
    });
});

function initializeTimerPage() {
    // --- DOM Elements ---
    const timeDisplay = document.getElementById('time-display');
    const startBtn = document.getElementById('start-btn');
    const pauseBtn = document.getElementById('pause-btn');
    const resetBtn = document.getElementById('reset-btn');
    const metronomeToggle = document.getElementById('metronome-toggle');
    const metronomeControls = document.getElementById('metronome-controls');
    const bpmSlider = document.getElementById('bpm-slider');
    const bpmDisplay = document.getElementById('bpm-display');
    const headerTooltip = document.getElementById('header-tooltip');
    const tooltipTrigger = document.querySelector('[data-tooltip-trigger="pomodoro-benefits"]');

    // --- State Variables ---
    // Removed: const urlParams = new URLSearchParams(window.location.search);
    // Removed: const practiceModeName = urlParams.get('task') || 'Practice';
    const PRACTICE_DURATION = 25 * 60;
    const REST_DURATION = 5 * 60;
    let currentMode = 'practice';
    let timeLeft = PRACTICE_DURATION;
    let isPaused = true;
    let timerInterval = null;
    let audioContext;
    let metronomeInterval = null;
    let currentBpm = parseInt(bpmSlider.value, 10);
    const alarmSound = new Audio('../assets/audio/timer-alarm.mp3');

    // High-precision audio scheduling variables
    let metronomeScheduler = null;
    let nextTickTime = 0.0;
    const SCHEDULE_AHEAD_TIME = 0.1; 
    const SCHEDULER_INTERVAL = 25.0;

    // --- Service Worker Communication ---
    const postToServiceWorker = (message) => {
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage(message);
        }
    };

    // --- Core Timer Functions ---
    const updateDisplay = () => {
        const minutes = Math.floor(timeLeft / 60);
        const seconds = timeLeft % 60;
        timeDisplay.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
        document.title = `${timeDisplay.textContent} - Pomodoro`; 
    };

    const startTimer = () => {
        if (!isPaused) return;
        isPaused = false;
        startBtn.textContent = 'Resume';

        // Modified: modeName is now a generic string as task naming is removed
        postToServiceWorker({ command: 'start', duration: timeLeft, modeName: 'Timer Session' });
        
        if (metronomeToggle.checked) {
            startMetronome();
        }

        timerInterval = setInterval(() => {
            timeLeft--;
            updateDisplay();
            if (timeLeft <= 0) {
                clearInterval(timerInterval);
                alarmSound.play();
                if ('vibrate' in navigator) navigator.vibrate([200, 100, 200]);
                switchMode();
            }
        }, 1000);
    };

    const pauseTimer = () => {
        if (isPaused) return;
        isPaused = true;
        clearInterval(timerInterval);
        stopMetronome();
        postToServiceWorker({ command: 'stop' });
    };

    const resetTimer = () => {
        clearInterval(timerInterval);
        isPaused = true;
        timeLeft = (currentMode === 'practice') ? PRACTICE_DURATION : REST_DURATION;
        startBtn.textContent = 'Start';
        updateDisplay();
        stopMetronome();
        postToServiceWorker({ command: 'stop' });
    };

    const switchMode = () => {
        currentMode = (currentMode === 'practice') ? 'rest' : 'practice';
        document.body.classList.toggle('rest-mode', currentMode === 'rest');
        document.body.classList.toggle('practice-mode', currentMode === 'practice');
        resetTimer();
    };

    // --- High-Precision Metronome Functions ---
    const scheduler = () => {
        const tickInterval = 60.0 / currentBpm;
        while (nextTickTime < audioContext.currentTime + SCHEDULE_AHEAD_TIME) {
            playTick(nextTickTime);
            nextTickTime += tickInterval;
        }
    };

    const playTick = (time) => {
        if (!audioContext) return;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(1000, time);
        gain.gain.setValueAtTime(1, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(time);
        oscillator.stop(time + 0.05);
    };

    const startMetronome = () => {
        if (metronomeScheduler) clearInterval(metronomeScheduler);
        if (!audioContext) audioContext = new (window.AudioContext || window.webkitAudioContext)();
        nextTickTime = audioContext.currentTime + 0.1;
        metronomeScheduler = setInterval(scheduler, SCHEDULER_INTERVAL);
    };

    const stopMetronome = () => {
        if (metronomeScheduler) clearInterval(metronomeScheduler);
        metronomeScheduler = null;
    };

    const handleMetronomeToggle = () => {
        if (metronomeToggle.checked) {
            metronomeControls.classList.add('visible');
            if (!isPaused) startMetronome();
        } else {
            metronomeControls.classList.remove('visible');
            stopMetronome();
        }
    };
    
    // --- Tooltip & Event Listeners Setup ---
    const showTooltip = () => {
        if (!tooltipTrigger || !headerTooltip) return;
        const triggerRect = tooltipTrigger.getBoundingClientRect();
        const top = triggerRect.bottom + window.scrollY + 8;
        const left = triggerRect.left + window.scrollX + (triggerRect.width / 2);
        headerTooltip.style.top = `${top}px`;
        headerTooltip.style.left = `${left}px`;
        headerTooltip.style.transform = 'translateX(-50%)'; 
        headerTooltip.classList.add('visible');
    };

    const hideTooltip = () => {
        if (headerTooltip) headerTooltip.classList.remove('visible');
    };

    startBtn.addEventListener('click', startTimer);
    pauseBtn.addEventListener('click', pauseTimer);
    resetBtn.addEventListener('click', resetTimer);
    metronomeToggle.addEventListener('change', handleMetronomeToggle);
    
    bpmSlider.addEventListener('input', (e) => {
        currentBpm = parseInt(e.target.value, 10);
        bpmDisplay.textContent = `${currentBpm} BPM`;
        if (!isPaused && metronomeToggle.checked) {
            startMetronome(); 
        }
    });

    if (tooltipTrigger) {
        tooltipTrigger.addEventListener('mouseenter', showTooltip);
        tooltipTrigger.addEventListener('mouseleave', hideTooltip);
    }

    // --- Initial Setup ---
    const init = async () => {
        // Register the service worker
        if ('serviceWorker' in navigator) {
            try {
                await navigator.serviceWorker.register('../js/service-worker.js');
                // Request notification permission on first interaction
                startBtn.addEventListener('click', () => {
                    if (Notification.permission === 'default') {
                        Notification.requestPermission();
                    }
                }, { once: true });
            } catch (error) {
                console.error('Service Worker registration failed:', error);
            }
        }
        
        document.body.classList.add('practice-mode');
        bpmDisplay.textContent = `${currentBpm} BPM`;
        updateDisplay();
    };

    init();
}
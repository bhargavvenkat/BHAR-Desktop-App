document.addEventListener('DOMContentLoaded', function() {
    const noteChart = document.querySelector('.note-chart-card');
    if (!noteChart) return;

    // Web Audio API setup
    let audioContext;
    let currentOscillator = null;
    let playingElement = null;

    // Function to initialize the AudioContext on the first user interaction
    const initAudioContext = () => {
        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
    };
    
    // Function to stop the currently playing sound and remove visual feedback
    const stopSound = () => {
        if (currentOscillator) {
            currentOscillator.stop();
            currentOscillator.disconnect();
            currentOscillator = null;
        }
        if (playingElement) {
            playingElement.classList.remove('playing');
            playingElement = null;
        }
    };

    // Function to play a frequency
    const playFrequency = (frequency, element) => {
        // Stop any sound that is currently playing
        stopSound();

        if (!audioContext) return;

        // Create an oscillator
        const oscillator = audioContext.createOscillator();
        oscillator.type = 'sine'; // Sine wave is a pure tone
        oscillator.frequency.setValueAtTime(frequency, audioContext.currentTime);

        // Create a gain node to control volume and prevent clipping
        const gainNode = audioContext.createGain();
        gainNode.gain.setValueAtTime(0.5, audioContext.currentTime); // Start at 50% volume
        gainNode.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 1); // Fade out over 1 second

        // Connect the nodes: oscillator -> gain -> destination (speakers)
        oscillator.connect(gainNode);
        gainNode.connect(audioContext.destination);

        // Start and stop the sound
        oscillator.start();
        oscillator.stop(audioContext.currentTime + 1); // Play for 1 second

        // Store the new oscillator and element
        currentOscillator = oscillator;
        playingElement = element;
        playingElement.classList.add('playing');

        // Clean up visual effect after sound stops
        oscillator.onended = () => {
            if (playingElement === element) {
                playingElement.classList.remove('playing');
                playingElement = null;
            }
        };
    };

    // Add click event listeners to all frequency cells (<td>) in the table
    const frequencyCells = noteChart.querySelectorAll('tbody td');
    frequencyCells.forEach(cell => {
        cell.addEventListener('click', () => {
            // Initialize AudioContext on first click (required by browsers)
            initAudioContext();

            // Extract the frequency number from the cell's text content
            const frequency = parseFloat(cell.textContent);

            if (!isNaN(frequency) && frequency > 0) {
                playFrequency(frequency, cell);
            }
        });
    });
});
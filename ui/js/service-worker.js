

let timerId = null;

// Listen for messages from the main page
self.addEventListener('message', (event) => {
  const { command, duration, modeName } = event.data;

  // Clear any existing timer when a new command comes in
  if (timerId) {
    clearTimeout(timerId);
    timerId = null;
  }

  if (command === 'start' && duration > 0) {
    // Set a timeout that will fire after the duration has passed
    timerId = setTimeout(() => {
      // Define the notification content based on the mode
      const title = "Time's Up!";
      const body = modeName === 'Rest'
        ? 'Your break is over. Time to get back to it!'
        : `Your session for "${modeName}" has ended. Time for a break!`;

      // Show a system notification
      self.registration.showNotification(title, {
        body: body,
        icon: '../assets/img/logo-icon.png', // Path to your icon
        vibrate: [200, 100, 200, 100, 200, 100, 200], // A vibration pattern
        tag: 'pomodoro-timer-notification', // Groups notifications
      });
    }, duration * 1000); // Convert seconds to milliseconds
  }
  // The 'stop' command is handled by the clearTimeout above.
});

// Basic service worker lifecycle event to ensure it activates
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
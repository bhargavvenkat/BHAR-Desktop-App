// js/firebase-init.js
// Initializes Firebase using config from window.APP_CONFIG (loaded via config.js)

if (!window.APP_CONFIG || !window.APP_CONFIG.firebase) {
  console.error('Firebase config not found. Ensure config.js loads before firebase-init.js');
}

const firebaseConfig = window.APP_CONFIG?.firebase || {};

// Initialize Firebase
const app = firebase.initializeApp(firebaseConfig);
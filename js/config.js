// js/config.js - Frontend Configuration
// ⚠️ SECURITY: Firebase config is PUBLIC by design for client-side SDKs.
// You MUST restrict this API key in Firebase Console:
// 1. Go to Firebase Console > Project Settings > API Keys
// 2. Click the key > "Add HTTP referrer restrictions"
// 3. Add your domains: localhost:5500, yourdomain.com, etc.
// 4. Enable "API restrictions" > Select only needed APIs (Auth, Firestore, etc.)

const CONFIG = {
  firebase: {
    apiKey: "AIzaSyATDd49cFDBKZx0SMnQW0_3Pk2RcYr0jRs",
    authDomain: "music-research-dashboard.firebaseapp.com",
    projectId: "music-research-dashboard",
    storageBucket: "music-research-dashboard.firebasestorage.app",
    messagingSenderId: "613489865271",
    appId: "1:613489865271:web:e1e370e050723a343d45b2",
    measurementId: "G-WHQH2P2RMQ"
  },
  apiBaseUrl: ''
};

window.APP_CONFIG = CONFIG;
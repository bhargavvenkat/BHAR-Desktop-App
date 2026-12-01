const CACHE_NAME = 'bhar-music-v59';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/pages/scales.html',
  '/css/style.css',
  '/css/index.css',
  '/css/scales.css',
  '/js/script.js',
  '/js/scales.js',
  '/json/scales.json',
  '/assets/img/logo.png',
  '/assets/img/logo-icon-192.png',
  '/assets/img/logo-icon-512.png',
  '/favicon.ico'
];

// Install Event - Pre-cache core assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Service Worker] Caching core assets');
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  self.skipWaiting();
});

// Activate Event - Clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

// Fetch Event - Cache First for static assets, Network First for dynamic APIs
self.addEventListener('fetch', (event) => {
  const requestUrl = new URL(event.request.url);

  // Skip caching Firebase API / Auth traffic
  if (requestUrl.hostname.includes('firebase') || requestUrl.hostname.includes('googleapis')) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        // Cache audio samples and static resources dynamically on first load
        if (event.request.method === 'GET' && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return networkResponse;
      });
    })
  );
});
const CACHE_NAME = 'sensory-toolholder-v3';

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './favicon.svg',
  './logo.svg',
  './icons.svg'
];

// Install: precache the core shell assets and activate immediately
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[PWA SW] Pre-caching offline application shell');
      return cache.addAll(PRECACHE_URLS);
    }).then(() => self.skipWaiting())
  );
});

// Activate: clean up outdated cache versions
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            console.log('[PWA SW] Purging obsolete cache:', name);
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch: offline-first strategy with dynamic caching
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Ignore non-GET requests and non-HTTP(S) schemes (WebSocket, browser extensions, etc.)
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!url.protocol.startsWith('http')) return;

  // Navigation requests (HTML page loads / reloads):
  // If user is connected to ESP32 without internet, serve cached index.html immediately!
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkResp) => {
          if (networkResp && networkResp.status === 200) {
            const clone = networkResp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkResp;
        })
        .catch(() => {
          console.log('[PWA SW] Offline mode: Serving cached index.html for navigation');
          return caches.match('./index.html').then((cached) => cached || caches.match('./'));
        })
    );
    return;
  }

  // Asset requests (JS, CSS, images, fonts):
  // Check cache first. If found, serve from cache. If not, fetch from network and cache for offline use!
  event.respondWith(
    caches.match(req).then((cachedResp) => {
      if (cachedResp) {
        // Return cached asset immediately
        return cachedResp;
      }

      return fetch(req).then((networkResp) => {
        // Only cache valid successful responses
        if (networkResp && networkResp.status === 200) {
          const clone = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(req, clone);
          });
        }
        return networkResp;
      }).catch((err) => {
        console.warn('[PWA SW] Failed to fetch asset offline:', req.url);
        // If image fails offline, try fallback to favicon or logo if available
        if (req.destination === 'image') {
          return caches.match('./favicon.svg');
        }
        throw err;
      });
    })
  );
});

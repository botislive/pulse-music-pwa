/**
 * sw.js — Service Worker for Pulse PWA
 * Caches app shell, intercepts fetches, never caches streaming audio URLs
 */

const CACHE_NAME = 'pulse-v2';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './db.js',
  './api.js',
  './player.js',
  './ui.js',
  './app.js',
  './manifest.json',
];

// ── Install: cache app shell ──────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// ── Activate: clean old caches ────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// ── Fetch: network-first for API, cache-first for shell ──
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never cache:
  // - Audio streams (m4a, mp4, aac media)
  // - API requests (they expire quickly)
  // - Non-GET requests
  const isAudioStream = /\.(m4a|mp3|mp4|aac|ogg|opus|flac|wav)(\?|$)/i.test(url.pathname);
  const isAPI = url.pathname.startsWith('/api/') || url.searchParams.has('query');
  const isGoogleFonts = url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com');

  if (event.request.method !== 'GET' || isAudioStream || isAPI) {
    // Passthrough
    return;
  }

  // Google Fonts: network first with cache fallback
  if (isGoogleFonts) {
    event.respondWith(
      fetch(event.request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // App shell: cache first, network fallback
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(res => {
        // Cache successful responses for local JS/CSS/HTML
        if (res.ok && res.type !== 'opaque') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
        }
        return res;
      }).catch(() => {
        // Offline fallback: return index.html for navigation requests
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
      });
    })
  );
});

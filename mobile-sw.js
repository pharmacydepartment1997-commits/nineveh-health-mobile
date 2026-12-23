/* Service Worker — Nineveh Health Read-Only Mobile PWA (v2.22.0) */
const CACHE_NAME = 'nh-mobile-20261223-090637';
const IS_STANDALONE = true;
const SCOPE_URL = new URL('./', self.location.href);

const NETWORK_FIRST_ASSETS = IS_STANDALONE
  ? ['./', './index.html', './mobile.html', './mobile.js', './mobile-config.json']
  : ['./mobile.html', './mobile.js'];

const STATIC_ASSETS = [
  './mobile-manifest.json',
  './assets/logo.svg',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

const PRECACHE_URLS = NETWORK_FIRST_ASSETS
  .filter((p) => p !== './mobile-config.json')
  .concat(STATIC_ASSETS)
  .map((p) => new URL(p, SCOPE_URL).pathname);

const NETWORK_FIRST_PATHS = new Set(
  NETWORK_FIRST_ASSETS.map((p) => new URL(p, SCOPE_URL).pathname)
);
const STATIC_PATHS = new Set(
  STATIC_ASSETS.map((p) => new URL(p, SCOPE_URL).pathname)
);
const STANDALONE_INDEX_PATH = new URL('./index.html', SCOPE_URL).pathname;
const OPTIONAL_PRECACHE = IS_STANDALONE ? [new URL('./mobile-config.json', SCOPE_URL).pathname] : [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).then(() => Promise.allSettled(
        OPTIONAL_PRECACHE.map((u) => fetch(u, { cache: 'no-cache' }).then((r) => (r && r.ok ? cache.put(u, r) : undefined)))
      )))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('nh-mobile-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // Network-first for API endpoints and external hosts (e.g. Supabase REST)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req).catch(() => caches.match(req))
    );
    return;
  }

  const isStandaloneNav = IS_STANDALONE && req.mode === 'navigate' && url.pathname.startsWith(SCOPE_URL.pathname);
  if (NETWORK_FIRST_PATHS.has(url.pathname) || isStandaloneNav) {
    event.respondWith(
      fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          const cacheKey = isStandaloneNav ? STANDALONE_INDEX_PATH : url.pathname;
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)).catch(() => {});
        }
        return resp;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((cached) => (
        cached || (isStandaloneNav ? caches.match(STANDALONE_INDEX_PATH, { ignoreSearch: true }) : undefined)
      )))
    );
    return;
  }

  // Cache-first with background revalidation for static shell assets (ignore query strings offline)
  if (STATIC_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        const netFetch = fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, copy)).catch(() => {});
          }
          return resp;
        }).catch(() => cached);
        return cached || netFetch;
      })
    );
  }
});

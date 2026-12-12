/* global self, caches, fetch, Response, URL */
// Hand-written service worker: makes the app shell open without a network. It caches only this app's own
// files — sync requests (another origin, and POST/authorized GETs) always go to the network, because the
// SDK keeps data in IndexedDB and must see real network failures.
//
// Strategy:
//   install  → precache every built file listed in precache-manifest.json (written by vite.config.ts)
//   navigate → network first (fresh deploys win), cached index.html when offline
//   assets   → cache first (file names are content-hashed)
const VERSION = 'v1';
const CACHE = `offlinesync-example-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch('./precache-manifest.json', { cache: 'no-store' });
      const { files } = await res.json();
      const cache = await caches.open(CACHE);
      await cache.addAll(files);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) (await caches.open(CACHE)).put('./', res.clone());
          return res;
        } catch {
          const cached = await caches.match('./', { ignoreVary: true });
          return cached ?? new Response('Offline and not cached yet', { status: 503 });
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      // ignoreVary: servers often send `Vary: Origin`, and module scripts are requested with an Origin
      // header that the precache requests did not have. Asset names are content-hashed, so any cached
      // copy of the URL is the right one.
      const cached = await caches.match(req, { ignoreVary: true });
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    })(),
  );
});

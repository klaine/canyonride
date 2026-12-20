/*
 * Canyon Ride service worker: makes the installed game start and play without a network.
 *
 * This file is a template. `vite build` fills in the three placeholders below (see `serviceWorker()` in
 * vite.config.ts) and writes the result to dist/sw.js. It is never loaded by the dev server.
 */

/** Changes whenever any shipped file changes, so each deploy gets its own cache. */
const VERSION = '__SW_VERSION__';
/** Page, scripts, styles, manifest and icons: the game cannot start without these. */
const SHELL = __SW_SHELL__;
/** Textures: fetched in the background; a failed one is simply fetched again when the game asks for it. */
const EXTRAS = __SW_EXTRAS__;

const PREFIX = 'canyonride-';
const BUILD_CACHE = `${PREFIX}build-${VERSION}`;
/** Things picked up while playing that are not part of the build: web fonts. Kept across deploys. */
const RUNTIME_CACHE = `${PREFIX}runtime`;
const PAGE = './index.html';
/** A page request that has not answered by now (ms) is on a dead connection: use the cached page. */
const PAGE_TIMEOUT = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(BUILD_CACHE);
      await cache.addAll(SHELL);
      await Promise.allSettled(EXTRAS.map((url) => cache.add(url)));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(PREFIX) && name !== BUILD_CACHE && name !== RUNTIME_CACHE)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

/** The page itself: the network's copy when it answers in time (so a new deploy shows at once), else the cached one. */
async function page(request) {
  const cached = await caches.match(PAGE, { cacheName: BUILD_CACHE, ignoreVary: true });
  try {
    const fresh = await new Promise((resolve, reject) => {
      const timer = cached ? setTimeout(() => reject(new Error('timeout')), PAGE_TIMEOUT) : 0;
      fetch(request).then(
        (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
    if (fresh.ok || !cached) return fresh;
    return cached;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

/** Files of this build: straight from the cache. Query strings and Vary headers (a host may send Vary: Origin) are ignored; no shipped file varies by either. */
async function buildFile(request) {
  const cached = await caches.match(request, { cacheName: BUILD_CACHE, ignoreSearch: true, ignoreVary: true });
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    const cache = await caches.open(BUILD_CACHE);
    cache.put(request, res.clone()).catch(() => undefined);
  }
  return res;
}

/** Web fonts: the cached copy at once, refreshed in the background for next time. */
async function font(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((res) => {
      if (res.ok || res.type === 'opaque') cache.put(request, res.clone()).catch(() => undefined);
      return res;
    })
    .catch(() => undefined);
  return cached ?? (await refresh) ?? Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(page(request));
  } else if (url.origin === self.location.origin) {
    // Range requests (none today) must not be answered from a whole cached file
    if (request.headers.has('range')) return;
    event.respondWith(buildFile(request));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(font(request));
  }
});

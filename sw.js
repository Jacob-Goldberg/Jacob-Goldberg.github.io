// Offline support for the trip planner.
//
// - The page: network first (so updates arrive), the saved copy when offline.
// - Map and drag-and-drop libraries: saved on first use.
// - Map tiles: each tile already viewed is saved, up to MAX_TILES, so the
//   areas you've looked at still draw without a connection.
// Everything else (the shared-plan sync, place search, opening hours) goes
// straight to the network and is never cached.

const VERSION = 'mtp-v1';
const PAGE_CACHE = VERSION + '-page';
const ASSET_CACHE = VERSION + '-assets';
const TILE_CACHE = 'mtp-tiles-v1';
const MAX_TILES = 3000;
const PAGE_TIMEOUT_MS = 6000;
const ASSETS = [
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/Sortable/1.15.2/Sortable.min.js',
];
const TILE_HOSTS = /(^|\.)tile\.openstreetmap\.org$|^server\.arcgisonline\.com$/;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const assets = await caches.open(ASSET_CACHE);
    await Promise.all(ASSETS.map(url => assets.add(url).catch(() => {})));
    const page = await caches.open(PAGE_CACHE);
    await page.add(new URL('./', self.registration.scope).href).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = new Set([PAGE_CACHE, ASSET_CACHE, TILE_CACHE]);
    for (const name of await caches.keys()) if (!keep.has(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(pageFirstFromNetwork(req, url));
  } else if (url.hostname === 'cdnjs.cloudflare.com') {
    event.respondWith(fromCacheFirst(req, ASSET_CACHE));
  } else if (TILE_HOSTS.test(url.hostname)) {
    event.respondWith(tile(req, url));
  }
});

async function pageFirstFromNetwork(req, url) {
  const cache = await caches.open(PAGE_CACHE);
  const key = url.origin + url.pathname;
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), PAGE_TIMEOUT_MS)),
    ]);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch (e) {
    const saved = (await cache.match(key)) || (await cache.match(new URL('./', self.registration.scope).href));
    if (saved) return saved;
    throw e;
  }
}

async function fromCacheFirst(req, name) {
  const cache = await caches.open(name);
  const saved = await cache.match(req.url);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req.url, res.clone());
  return res;
}

let tilesSinceTrim = 0;
async function tile(req, url) {
  const cache = await caches.open(TILE_CACHE);
  const saved = await cache.match(url.href);
  if (saved) return saved;
  let res;
  try {
    // A CORS request gives a normal response, which is much cheaper to store than an opaque one.
    res = await fetch(url.href, { mode: 'cors', credentials: 'omit' });
  } catch (e) {
    return fetch(req);
  }
  if (res.ok) {
    await cache.put(url.href, res.clone());
    if (++tilesSinceTrim >= 100) { tilesSinceTrim = 0; trimTiles(cache); }
  }
  return res;
}

async function trimTiles(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_TILES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]);
}

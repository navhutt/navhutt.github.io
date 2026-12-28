/* Keeps a copy of the app's own files, so it opens in a dead zone. Trip data, photos and sign-in are never stored here. */
const CACHE = 'road-trip-1';
const PAGE = './';
const FILES = [PAGE, './app.css', './app.mjs', './demo.mjs', './map.mjs', './starters.mjs', './states.mjs', './trip.mjs', './fonts/overpass.woff2', './icons/icon-192.png'];
const PATIENCE = 3000;
const addresses = new Set(FILES.map(file => new URL(file, self.location).pathname));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith('road-trip-') && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

/* Newest first, so there is no version to remember. One weak bar of signal counts as none after three seconds. */
async function respond(request) {
  const cache = await caches.open(CACHE);
  const key = new URL(request.url).pathname;
  const fresh = fetch(request).then(async response => {
    if (response.ok && !response.redirected) await cache.put(key, response.clone());
    return response;
  });
  const saved = await cache.match(key);
  if (!saved) return fresh;
  const late = new Promise(resolve => setTimeout(resolve, PATIENCE, saved));
  return Promise.race([fresh.catch(() => saved), late]);
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method === 'GET' && url.origin === self.location.origin && addresses.has(url.pathname)) event.respondWith(respond(event.request));
});

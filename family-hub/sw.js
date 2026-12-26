/* Offline support for the app's own files. Google and weather requests are never handled or stored here. */
const CACHE = 'family-hub-v0.10';
const PAGE = './index.html';
const FILES = [PAGE, './themes.css?v=2', './weather-themes.css?v=1', './atmosphere.css?v=2', './app.css?v=2', './pebble.css?v=1', './pebble.js?v=1', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith('family-hub-') && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

/* Network first, so a new release shows up on the next open; the saved copy is used only when offline. */
async function respond(request) {
  const cache = await caches.open(CACHE);
  // One fixed key for the page: its address can briefly carry a Google sign-in answer, which must not be stored.
  const page = request.mode === 'navigate';
  const path = new URL(request.url).pathname;
  const isApp = path.endsWith('/') || path.endsWith('/index.html');
  const key = page ? PAGE : request;
  try {
    const response = await fetch(request);
    if (response.ok && (!page || isApp)) await cache.put(key, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(key);
    if (saved) return saved;
    throw error;
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // On the private household server these carry family data or sign-in answers, so they are never stored.
  if (/^\/(api|auth)\//.test(url.pathname)) return;
  event.respondWith(respond(event.request));
});

/* Keeps a copy of the app's own files, so it opens at once, even offline. Google and weather requests are never handled or stored here. */
// Named after the files' contents. After changing any of them, run `npm run stamp` in family-hub-server, or phones keep the old copy.
const CACHE = 'family-hub-9c1ecb329012';
const PAGE = './index.html';
const FILES = [PAGE, './themes.css?v=3', './weather-themes.css?v=2', './atmosphere.css?v=3', './app.css?v=2', './pebble.css?v=2', './skies.css?v=1', './polish.css?v=3', './skies.js?v=2', './pebble.js?v=2', './fonts/instrument-serif.woff2', './fonts/instrument-serif-italic.woff2', './manifest.webmanifest', './icons/icon-192.png', './scenes/snow.jpg', './scenes/rockies.jpg', './scenes/yellowstone.jpg', './scenes/fire.jpg', './scenes/flight.jpg', './scenes/aurora.jpg', './scenes/thumbs/flight.jpg', './scenes/thumbs/aurora.jpg', './scenes/thumbs/rockies.jpg', './scenes/thumbs/snow.jpg', './scenes/thumbs/yellowstone.jpg', './scenes/thumbs/fire.jpg'];

self.addEventListener('install', event => {
  // "reload" skips the browser's own cache, which could still hold files from the previous release.
  const fresh = FILES.map(file => new Request(file, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith('family-hub-') && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

/* Saved copy first, so opening never waits for the network. The browser checks this file for changes on each open,
   and a new release is saved in the background for the open after that. */
async function respond(request) {
  const cache = await caches.open(CACHE);
  const page = request.mode === 'navigate';
  const path = new URL(request.url).pathname;
  const isApp = path.endsWith('/') || path.endsWith('/index.html');
  if (!page || isApp) {
    // One fixed key for the page: its address can briefly carry a Google sign-in answer, which must not be stored.
    const saved = await cache.match(page ? PAGE : request);
    if (saved) return saved;
  }
  try {
    const response = await fetch(request);
    // Signing out removes the saved page. Put it back once the server gives it out again.
    if (page && isApp && response.ok) await cache.put(PAGE, response.clone());
    return response;
  } catch (error) {
    const saved = page && await cache.match(PAGE);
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

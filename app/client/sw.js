// Monet service worker.
//  - Hashed assets: cache-first (their names change with every build).
//  - The app shell: network-first, the installed copy when offline, so the app opens without a connection.
//  - Thumbnails /media/:id/s and /m (and faces): cache-first with a cap, a picture never changes.
//  - Large copies (l) and originals (o) go straight to the network. The API is never cached here.
const V = "monet-__VERSION__";
const THUMBS = "monet-thumbs";
const ASSETS = __ASSETS__;
const MAX_THUMBS = 4000;

self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("monet-") && k !== V && k !== THUMBS).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

let puts = 0;
async function store(cache, request, response, thumbnail) {
  await cache.put(request, response);
  // Now and then drop the oldest thumbnails (keys come back in insertion order).
  if (thumbnail && ++puts % 40 === 0) {
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_THUMBS))) await cache.delete(key);
  }
}

async function cached(event, thumbnail) {
  const request = event.request;
  // Retain the handle across fetch. A response arriving after sign-out must not
  // recreate the thumbnail cache that the page just removed.
  const cache = await caches.open(thumbnail ? THUMBS : V).catch(() => null);
  const hit = await cache?.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (cache && response.ok) event.waitUntil(store(cache, request, response.clone(), thumbnail).catch(() => {}));
  return response;
}

self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || e.request.headers.has("range")) return;
  if (u.pathname.startsWith("/assets/") || ASSETS.includes(u.pathname) && u.pathname !== "/") {
    e.respondWith(cached(e, false));
  } else if (e.request.destination === "image" && /^\/media\/(\d+\/[sm]|face\/\d+)$/.test(u.pathname)) {
    e.respondWith(cached(e, true));
  } else if (e.request.mode === "navigate" && !/^\/(api|bearbeiten|media|models|vendor|geo|healthz)(\/|$)/.test(u.pathname)) {
    // The install already captured the shell that matches this version's assets.
    // Never let a document, original or API response replace it.
    e.respondWith(fetch(e.request).catch(async () => (await caches.open(V)).match("/")));
  }
});

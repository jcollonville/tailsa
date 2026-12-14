// Tailsa service worker, served as /sw.js with scope /.
//
// It makes the app installable and open at once, online or not: the HTML shell, the entry files
// of the build and the icons are precached, and the shell is served from the cache first and
// refreshed behind it (so the app paints without waiting for the network). API responses
// (/api/…) and map tiles are never cached, so nothing private is kept by this worker: what the app
// shows from its last session lives in IndexedDB (src/lib/cache-store.ts), not here.
// The cache name below is replaced at build time with a name that changes every build, and the
// precache list with the files of the build (vite.config.ts).

const CACHE = "__TAILSA_CACHE__";
const SHELL = "/";
const PRECACHE = [SHELL, "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", ...(/*__TAILSA_PRECACHE__*/ [])];
/**
 * The car renders (`/api/v1/vehicles/{id}/car.png`, and the wheel previews `?wheel=`): the one
 * server route kept on the device, so the car shows offline. Cache first, refreshed behind.
 * They live in their own cache, `CAR_CACHE`, which the page empties on sign-out and when another
 * account signs in (src/app/car-images.ts). Not private in the way positions are, but tied to the
 * account all the same.
 */
const CAR_IMAGE = /^\/api\/v1\/vehicles\/\d+\/car\.png$/;
const CAR_CACHE = "tailsa-car-images";
/** Server routes, never handled here: the API, OAuth, map tiles, exports and images. */
const SERVER = /^\/(api|auth|tiles|\.well-known)(\/|$)|\.(csv|png|json|pem)$|^\/system\/backup$/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // "reload": a new release must not be precached from a stale HTTP cache.
      .then((cache) => cache.addAll(PRECACHE.map((path) => new Request(path, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("tailsa-") && name !== CACHE && name !== CAR_CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

/** The cached shell now; the network one is stored behind it for the next open. */
async function openShell(event) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(SHELL);
  const fresh = fetch(SHELL, { cache: "no-cache" })
    .then((response) => {
      if (!response.ok) return undefined;
      return cache.put(SHELL, response.clone()).then(() => response);
    })
    .catch(() => undefined);
  // Keeps the worker alive until the refresh is stored.
  event.waitUntil(fresh);
  if (cached !== undefined) return cached;
  return (await fresh) ?? Response.error();
}

async function carImage(event, request) {
  const cache = await caches.open(CAR_CACHE);
  // The key ignores nothing: the URL carries the car and the version of its look.
  const cached = await cache.match(request, { ignoreVary: true });
  const fresh = fetch(request)
    .then((response) => {
      // Only a real image is kept: an error page or a login redirect must not replace the picture.
      if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) return response;
      return cache.put(request, response.clone()).then(() => response);
    })
    .catch(() => undefined);
  event.waitUntil(fresh);
  if (cached !== undefined) return cached;
  return (await fresh) ?? Response.error();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (CAR_IMAGE.test(url.pathname)) {
    event.respondWith(carImage(event, request));
    return;
  }
  if (SERVER.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(openShell(event));
    return;
  }

  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    // Hashed or static files: cache first.
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

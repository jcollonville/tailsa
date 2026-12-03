// Tailsa service worker, served as /sw.js with scope /.
//
// It only makes the app shell installable and usable offline: the HTML shell,
// the hashed build assets and the icons. API responses (/api/…) and map tiles are
// never cached, so nothing private is kept on the device.
// __TAILSA_CACHE__ is replaced at build time with a name that changes every build.

const CACHE = "__TAILSA_CACHE__";
const SHELL = "/";
const PRECACHE = [SHELL, "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];
/** Server routes, never handled here: the API, OAuth, map tiles, exports and images. */
const SERVER = /^\/(api|auth|tiles|\.well-known)(\/|$)|\.(csv|png|json|pem)$|^\/system\/backup$/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("tailsa-") && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || SERVER.test(url.pathname)) return;

  if (request.mode === "navigate") {
    // Network first so a new release shows at once; the cached shell when offline.
    event.respondWith(
      fetch(request).catch(() => caches.match(SHELL).then((cached) => cached ?? Response.error())),
    );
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

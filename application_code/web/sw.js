const CACHE_NAME = "ql-portal-shell-v37";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/styles.css?v=37",
  "/js/core.js?v=37",
  "/js/auth.js?v=31",
  "/js/student.js?v=37",
  "/js/faculty.js?v=37",
  "/js/hr.js?v=34",
  "/js/admin.js?v=37",
  "/js/curriculum.js?v=37",
  "/js/pwa_geo.js?v=35",
  "/js/boot.js?v=35",
  "/logo.png",
  "/icon-192.png",
  "/icon-512.png",
  "/manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Always hit network directly for API calls and non-GET requests (online-only mode)
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/")) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Cache-first ONLY for ?v= versioned assets & static icons (0ms repeat mobile load, safe on deploy!)
  const isVersionedAsset = url.searchParams.has("v") || /\.(png|jpg|svg|webp|woff2?)$/i.test(url.pathname);
  if (isVersionedAsset) {
    event.respondWith(
      caches.match(event.request).then((hit) => {
        if (hit) return hit;
        return fetch(event.request).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Network-first for HTML shell so deploys land immediately
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

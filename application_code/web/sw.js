const CACHE_NAME = "ql-portal-shell-v28";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/styles.css?v=28",
  "/js/core.js?v=27",
  "/js/auth.js?v=27",
  "/js/student.js?v=24",
  "/js/faculty.js?v=27",
  "/js/hr.js?v=24",
  "/js/admin.js?v=27",
  "/js/curriculum.js?v=27",
  "/js/pwa_geo.js?v=27",
  "/js/boot.js?v=27",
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
  // Network-first for HTML/CSS/JS so portal updates land immediately
  if (url.origin === self.location.origin) {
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
  }
});

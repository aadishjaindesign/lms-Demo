// Minimal service worker: makes the app installable and gives an offline fallback.
// API calls (other origin) and non-GET requests are never touched.
const CACHE = "jains-lms-v1";
// In development only push notifications are wanted: cached files would be stale after every edit
const PUSH_ONLY = new URL(self.location.href).searchParams.has("push-only");
const PRECACHE = ["/icon-192.png", "/icon-512.png", "/logo-white@2x.png"];

self.addEventListener("install", (e) => {
  if (PUSH_ONLY) return self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (PUSH_ONLY) return;
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  // Pages: network first, fall back to cache when offline
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match("/student/courses/")))
    );
    return;
  }

  // Static assets: cache first (Next hashes file names under /_next/static)
  if (url.pathname.startsWith("/_next/static/") || /\.(png|jpg|svg|woff2?|ico)$/.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
            return res;
          })
      )
    );
  }
});

// ---------------------------------------------------------------------------
// Push notifications (sent by backend/src/services/pushService.js)
// ---------------------------------------------------------------------------
self.addEventListener("push", (e) => {
  const data = e.data ? e.data.json() : {};
  e.waitUntil(
    self.registration.showNotification(data.title || "Jains LMS", {
      body: data.body || "",
      icon: "/icon-192.png",
      data: { url: data.url || "/student/courses/" },
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data.url, self.location.origin).href;
  e.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).pathname.startsWith("/student"));
      if (open) {
        try {
          await open.focus();
          await open.navigate(url);
          return;
        } catch (err) {
          // this window can't be reused: open a new one
        }
      }
      await self.clients.openWindow(url);
    })()
  );
});

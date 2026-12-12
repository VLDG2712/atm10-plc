// atm10-plc service worker: app shell offline, cached hashed assets, alarm notifications.
// Live data (/api, /ws) is never cached: a control room must not show stale values as current.
const CACHE = "atp-shell-v2";
const SHELL = ["/", "/manifest.webmanifest", "/favicon.svg", "/theme-init.js", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/") || url.pathname === "/healthz") return;
  if (url.pathname.startsWith("/assets/")) {
    // file names carry a content hash: cache forever
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  if (req.mode === "navigate") {
    // network first, so a new version shows up at once; the cached shell when offline
    e.respondWith(fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put("/", copy));
      return res;
    }).catch(() => caches.match("/")));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data && e.data.text() }; }
  const critical = d.sev === "critical" && d.event !== "cleared";
  e.waitUntil(self.registration.showNotification(d.title || "atm10-plc", {
    body: d.body || "",
    tag: d.tag || "atm10",
    renotify: true,
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    timestamp: d.ts ? d.ts * 1000 : Date.now(),
    requireInteraction: critical,
    vibrate: critical ? [220, 90, 220, 90, 420] : [140],
    data: { url: d.url || "/alarms" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if ("focus" in w) {
        if ("navigate" in w) { try { await w.navigate(url); } catch (_) { /* cross-origin */ } }
        return w.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});

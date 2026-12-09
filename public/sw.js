// The service worker: a small script the iPhone keeps running in the background
// for this app. It is what receives a push from the server and shows it as a
// notification, even when the app is closed.

const CACHE = 'planner-v2';
const SHELL = ['/', '/app.js', '/styles.css', '/manifest.json', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  // Keep a copy of the app's files so it still opens without signal.
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

// Network first, cached copy if offline. The API is never cached: your data is always fresh.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/auth/')) return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && !res.redirected) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('/'))),
  );
});

// A notification arrived from the server.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    data = { title: 'School Planner', body: event.data?.text() };
  }
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'School Planner', {
      body: data.body || '',
      tag: data.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url || '/' },
    }),
    setBadge(data.badge),
  ]));
});

// The number on the Home Screen icon (iPhone: iOS 16.4+, with notifications allowed).
function setBadge(count) {
  if (typeof count !== 'number' || !('setAppBadge' in self.navigator)) return Promise.resolve();
  return (count > 0 ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge()).catch(() => {});
}

// You tapped a notification: open the app at the right screen.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const win of windows) {
      if ('focus' in win) {
        await win.focus();
        win.postMessage({ type: 'navigate', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

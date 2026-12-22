// Keeps the guard screen available with no network. Only the shell is cached; data calls always go to the server.
// Sign-out deletes this cache (the page holds a per-session token).
const CACHE = 'gatebay-gate-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const keep = (req, res) => {
  if (res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
};

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/'))
    return;
  if (e.request.mode === 'navigate' && u.pathname === '/gate') {
    e.respondWith(
      fetch(e.request)
        .then((r) => keep('/gate', r))
        .catch(() => caches.match('/gate')),
    );
    return;
  }
  if (u.pathname.startsWith('/_next/static/')) {
    e.respondWith(
      caches.match(e.request).then((m) => m || fetch(e.request).then((r) => keep(e.request, r))),
    );
  }
});

// Keeps the guard screen available with no network, or with one too weak to be of use. Only the page and its files are
// kept; data calls always go to the server. Sign-out deletes this cache (the page holds a per-session token).
const CACHE = 'gatebay-gate-v2';
const STATIC = '/_next/static/';
/** How long a guard waits for the page on a weak signal before the kept one is shown. */
const PATIENCE_MS = 4000;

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

/**
 * Keeps the guard page as the server gives it now, with every file it names, and drops the files of older versions.
 * The page is stored last: whatever is kept can always be opened, even when the network goes away half way.
 */
async function keepGate() {
  const res = await fetch('/gate', { redirect: 'manual', cache: 'no-store' });
  if (!res.ok) return;
  const cache = await caches.open(CACHE);
  // Script and style tags, and the paths inside the page's own data. A backslash ends a path quoted in a script.
  const named = new Set((await res.clone().text()).match(/\/_next\/static\/[^"'\\\s<>()]+/g));
  // A page that names none of our files is not the guard page: a Wi-Fi sign-in page answers 200 as well.
  if (named.size === 0) return;
  const wanted = new Set([...named].map((p) => new URL(p, location.origin).href));
  for (const url of [...wanted]) {
    let file = await cache.match(url);
    if (!file) {
      file = await fetch(url);
      if (!file.ok) return;
      await cache.put(url, file.clone());
    }
    // Fonts are named by the style sheets. They are fetched as they are needed; here they only count as in use.
    if (new URL(url).pathname.endsWith('.css'))
      for (const [, u] of (await file.text()).matchAll(/url\(["']?([^"')]+)/g))
        wanted.add(new URL(u, url).href);
  }
  await cache.put('/gate', res);
  for (const old of await cache.keys())
    if (new URL(old.url).pathname.startsWith(STATIC) && !wanted.has(old.url))
      await cache.delete(old);
}

// The page asks for this once it is on the screen: after signing in it was never loaded as a page of its own.
self.addEventListener('message', (e) => {
  if (e.data === 'keep-gate') e.waitUntil(keepGate().catch(() => undefined));
});

/**
 * The page from the server, or the kept one when there is no answer in time or the answer is that something is broken
 * (a proxy's 502 is no more use than no network). With nothing kept, it goes on waiting.
 */
async function openGate(req) {
  const fresh = fetch(req);
  const kept = await caches.match('/gate');
  if (!kept) return fresh;
  const late = new Promise((ok) => setTimeout(() => ok(kept), PATIENCE_MS));
  const answered = fresh.then(
    (res) => (res.status >= 500 ? kept : res),
    () => kept,
  );
  return Promise.race([answered, late]);
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate' && u.pathname === '/gate') {
    e.respondWith(openGate(e.request));
    return;
  }
  if (u.pathname.startsWith(STATIC))
    e.respondWith(
      caches.match(e.request).then(
        (kept) =>
          kept ||
          fetch(e.request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)));
            }
            return res;
          }),
      ),
    );
});

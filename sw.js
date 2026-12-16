'use strict';
// The page itself is kept so the site opens without a connection; a column's music is kept
// when the listener saves it, and then played from here, a part at a time as the player asks.
const SHELL = 'jingting-shell-v6';
// The music keeps its first name: the page opens it by that name, and the listener's saved columns are in it.
const AUDIO = 'audio-v1';
// Other sites share this origin and so its caches; only this site's own outdated page caches are removed, known by
// name: the unprefixed ones it used before, and earlier 'jingting-shell-' versions. The music is never among them.
const OLD = ['shell-v1', 'shell-v2', 'shell-v3', 'shell-v4', 'shell-v5'];
const outdated = (k) => k !== SHELL && (OLD.includes(k) || k.startsWith('jingting-shell-'));
// How long a page file waits for the network before the kept copy is given instead.
const WAIT_MS = 3000;
const SHELL_FILES = [
  './', 'index.html', 'styles.css', 'app.js', 'credits.html', 'data/catalog.json',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL)
    .then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter(outdated).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Other sites (the cast library from gstatic) are left to the browser: neither answered from here nor kept.
  if (url.origin !== location.origin) return;
  if (url.pathname.includes('/audio/')) { e.respondWith(audio(req)); return; }
  e.respondWith(shell(e, req));
});

// The page: the latest when the network answers well within a few seconds, the kept copy when it does not, so that a
// connection that barely works, or a passing error from the server, does not leave the listener a blank page.
// Without a kept copy the network's answer is all there is.
async function shell(e, req) {
  const fresh = fetch(req);
  // The copy is kept under its address without the query, where the lookups find it, so variants do not pile up.
  // An answer that comes after the kept copy was given still refreshes it. waitUntil is asked before the first
  // await, while the event still allows it.
  e.waitUntil(fresh.then((res) => {
    if (!res.ok) return;
    const copy = res.clone();
    return caches.open(SHELL).then((c) => c.put(req.url.split('?')[0], copy));
  }).catch(() => {}));
  const quick = await Promise.race([fresh.catch(() => null), new Promise((done) => setTimeout(done, WAIT_MS))]);
  if (quick && quick.status < 400) return quick;
  const kept = await caches.match(req, { ignoreSearch: true });
  return kept || fresh.catch(() => caches.match('index.html'));
}

async function audio(req) {
  const cache = await caches.open(AUDIO);
  const hit = await cache.match(req.url);
  if (!hit) return fetch(req);
  const range = req.headers.get('range');
  if (!range) {
    const headers = new Headers(hit.headers);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'audio/mp4');
    if (!headers.has('Accept-Ranges')) headers.set('Accept-Ranges', 'bytes');
    return new Response(hit.body, { status: 200, headers });
  }
  // A player asks for the file a part at a time; the kept copy is whole, so the part is cut from it.
  const body = await hit.blob();
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m || (!m[1] && !m[2])) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + body.size } });
  }
  let start = m[1] ? Number(m[1]) : 0;
  let end = m[2] ? Number(m[2]) : body.size - 1;
  if (!m[1] && m[2]) { start = Math.max(0, body.size - Number(m[2])); end = body.size - 1; }
  end = Math.min(end, body.size - 1);
  if (start >= body.size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + body.size } });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'audio/mp4',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + body.size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

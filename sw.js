'use strict';
// The page itself is kept so the site opens without a connection; a column's music is kept
// when the listener saves it, and then played from here, a part at a time as the player asks.
const SHELL = 'shell-v3';
const AUDIO = 'audio-v1';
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
    .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== AUDIO).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Other sites (the cast library from gstatic) are left to the browser: neither answered from here nor kept.
  if (url.origin !== location.origin) return;
  if (url.pathname.includes('/audio/')) { e.respondWith(audio(req)); return; }
  // The page: the latest when there is a connection, the kept copy when there is none.
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))));
});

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

'use strict';
// The page itself is kept so the site opens without a connection; a column's music is kept
// when the listener saves it, and then played from here, a part at a time as the player asks.
// The page's files are kept as one version, so that a page opened from the kept copy has the script, styles and
// catalogue written for it. They are written only all together: at install, and by a renewal some seconds after a
// page is opened, which asks the server for every file afresh and keeps them only when all came back. A deploy that
// changes a page file therefore needs no new SHELL name: the first visit after it renews the copy. Taking a file out
// of SHELL_FILES does need one, or the old copy of that file would stay and still be given.
const SHELL = 'jingting-shell-v6';
// The music keeps its first name: the page opens it by that name, and the listener's saved columns are in it.
const AUDIO = 'audio-v1';
// Other sites share this origin and so its caches; only this site's own outdated page caches are removed, known by
// name: the unprefixed ones it used before, and earlier 'jingting-shell-' versions. The music is never among them.
const OLD = ['shell-v1', 'shell-v2', 'shell-v3', 'shell-v4', 'shell-v5'];
const outdated = (k) => k !== SHELL && (OLD.includes(k) || k.startsWith('jingting-shell-'));
// How long a page waits for the network before the kept copy is given instead.
const WAIT_MS = 3000;
// How long after a page is answered the kept copy is renewed: by then a page given the copy has asked for its files.
const RENEW_MS = 10000;
// How long a renewal may wait for its files before it is given up.
const GIVE_UP_MS = 30000;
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
  if (req.mode !== 'navigate') { e.respondWith(file(e.clientId, req)); return; }
  // A page is being opened: the renewal is put off, and one already asking for its files is stopped, so that no
  // request of the page waits in the browser's cache behind a renewal's request for the same file.
  const over = hold();
  const answer = shell(e, req);
  e.respondWith(answer);
  // Each page opened renews the kept copy a while after it is answered. waitUntil is asked now, while the event still
  // allows it, and keeps the worker alive until the renewal is over.
  e.waitUntil(answer.catch(() => {}).then(() => over).then(renewSoon));
});

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
// Only this site's own kept copy is looked in: other sites on this origin keep caches of their own. It holds each file
// under its address without a query, so a query is ignored.
const kept = (req) => caches.open(SHELL).then((c) => c.match(req, { ignoreSearch: true }));

// The page: the latest when the network answers well within a few seconds, the kept copy when it does not, so that a
// connection that barely works, or a passing error from the server, does not leave the listener a blank page.
// A page given the kept copy is remembered by its client id, and its files are given from the same copy. Without an
// id it could not be remembered, so it waits for the network as long as that takes, as the site did before the limit.
// Without a kept copy the network's answer is all there is; when the network fails, the kept index.html is.
async function shell(e, req) {
  const id = e.resultingClientId;
  const fresh = fetch(req);
  const net = fresh.catch(() => null);
  const quick = await (id ? Promise.race([net, pause(WAIT_MS)]) : net);
  if (quick && quick.status < 400) return quick;
  const hit = await given(req, id);
  return hit || fresh.catch(() => given('index.html', id));
}

// A file of the page. A page given the kept copy has its files from the same copy, and from the network only those the
// copy does not hold. Any other page has them from the network however long it takes, so that they match the page,
// and from the kept copy only when the network fails or answers with an error.
async function file(id, req) {
  if (remembered.has(id)) {
    const hit = await kept(req);
    if (hit) return hit;
  }
  const res = await fetch(req).catch(() => null);
  if (res && res.status < 400) return res;
  return (await kept(req)) || res || kept('index.html');
}

// Pages given the kept copy, by client id. A page asks for its files as it opens, so the latest twenty are enough.
const remembered = new Set();
function remember(id) {
  remembered.add(id);
  if (remembered.size > 20) remembered.delete(remembered.values().next().value);
}

// Before a page is given the kept copy, a renewal under way is stopped and waited for, and the next one put off, so
// that the copy does not change while the page asks for its files; the page is remembered by the id its requests will
// carry.
async function given(req, id) {
  await hold();
  const hit = await kept(req);
  if (hit && id) remember(id);
  return hit;
}

// The renewal waiting or under way, the time it may start, and the means to stop its requests.
let renewal = null;
let due = 0;
let stop = null;

// One renewal at a time: a page opened while one waits joins it and puts it off, so it starts RENEW_MS after the last.
function renewSoon() {
  due = Date.now() + RENEW_MS;
  if (!renewal) renewal = renew().catch(() => {}).then(() => { renewal = null; stop = null; });
  return renewal;
}

// Every file is asked of the server afresh ('no-cache' has the browser check what it holds), and addAll writes them in
// one go only when all came back ok. A renewal that fails, is stopped or given up, or whose worker is stopped, leaves
// the copy whole as it was, and a page opened after it tries again.
async function renew() {
  while (Date.now() < due) await pause(due - Date.now());
  const ask = new AbortController();
  stop = ask;
  const c = await caches.open(SHELL);
  const all = c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'no-cache', signal: ask.signal })));
  all.catch(() => {});   // its failure is met below, or comes after the renewal was given up
  // A request that neither ends nor fails would keep every later renewal waiting behind this one. After a while the
  // renewal is given up: its requests are stopped where the browser lets them be, and it is over either way.
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => done(true), GIVE_UP_MS); });
  try {
    if (await Promise.race([all, late])) ask.abort();
  } finally {
    clearTimeout(timer);
  }
}

// Puts the renewal off and stops one under way. Stopped while its files are coming, it writes nothing and ends at
// once. One that has them all may be writing already, which cannot be stopped, so what is returned waits for it to
// end, and a page given the kept copy after that reads it as written. The wait is bounded for a browser that lets
// addAll run on after the stop; the page then has the copy as it stands.
function hold() {
  due = Date.now() + RENEW_MS;
  if (!stop) return null;
  stop.abort();
  return Promise.race([renewal, pause(WAIT_MS)]);
}

async function audio(req) {
  const cache = await caches.open(AUDIO);
  const hit = await cache.match(req.url);
  // Not kept: the network's answer, and its failure as a failure of the request rather than a fault of the worker's.
  if (!hit) return fetch(req).catch(() => Response.error());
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

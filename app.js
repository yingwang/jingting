'use strict';

// The columns: four moods the classical music is chosen for, then Chinese music, nature and close, quiet sounds.
const MOODS = [
  { key: 'focus', name: '专注', line: '平稳地流着，不抢你的注意力。' },
  { key: 'unwind', name: '放空', line: '温和的旋律，让绷着的神经松下来。' },
  { key: 'sleep', name: '入睡', line: '很慢、很轻，听着听着就睡了。' },
  { key: 'morning', name: '清晨', line: '安静里带一点亮，慢慢醒过来。' },
  { key: 'chinese', name: '国乐', line: '一张琴，几支古曲，弹得不紧不慢。' },
  { key: 'nature', name: '自然声', line: '雨、溪水和风，没有旋律也能静下来。' },
  { key: 'asmr', name: 'ASMR', line: '炉火、钟声、翻动的纸，近在耳边的细响。' },
];
const LOOPS = [
  { key: 'list', label: '整栏循环' },
  { key: 'one', label: '单曲循环' },
  { key: 'once', label: '放完即停' },
];
const SLEEPS = [0, 15, 30, 45, 60];
const AUDIO_CACHE = 'audio-v1';
const FADE_S = 20;

const $ = (id) => document.getElementById(id);
const audio = $('audio');
let tracks = [];
let mood = keep('mood') || 'focus';
let loop = keep('loop') || 'list';
let current = null;           // the track playing or last played
let note = '';                // why the piece in the bar stopped, when it could not be loaded; '' otherwise
let sleepAt = 0;              // when the music stops by itself, ms since epoch; 0 when it does not
let sleepIndex = 0;
// Whether the music is wanted is kept here rather than read from the element, which a browser may pause by itself as
// a load fails. It is held once stopped by the listener, the timer or the page, or paused by the system (for a call,
// say), but not in the pause between two pieces; a start lets go of it (see go and the play listener).
let held = true;
let lapsed = false;           // the timer ran out while held: a start the listener did not make is stopped
let dir = 1;                  // the way the latest change of piece went: -1 after a step back, 1 after anything else
// A piece that had begun to play when its connection broke: at, the place it had got to, where it is taken up again;
// tries, the times the page has loaded it again by itself; back, set once a new load is at that place. Null until
// then, and again once it has played on from there or another piece is chosen. A piece remembered from an earlier
// visit is held here too, to be taken up where it was (remembered, see start).
let broke = null;
const AGAIN_MS = [300, 1500, 4000];   // the waits before those loads
const PLACE_MS = 5000;        // how often the place in a piece is kept while it plays
let placeSaid = '', placeAt = 0;   // the place this page last wrote, and when
// The columns being saved, each with the number of the piece it is fetching. Each column is saved on its own, so the
// button stays live on another column meanwhile and speaks for that one.
const saving = {};
// The columns whose last save stopped short: 'full' when the browser had no room left, 'failed' when pieces could not
// be fetched or kept. The button says so until the column is saved again.
const stopped = {};
// The columns whose saved copies are being removed; and while a press offers to remove them, the offer: the column,
// when it was made, its timer. A second press no sooner than ASK_MS_MIN and within ASK_MS removes them (see saveMood).
const removing = {};
let asking = null;            // { mood, at, timer } or null
const ASK_MS = 3000, ASK_MS_MIN = 500;
// Recordings the listener removed in this visit and has not saved again: a new copy fetched meanwhile by renew is not
// kept (see renew).
const unsaved = new Set();
let marks = 0;                // markSaved calls so far: only the latest writes to the page

// Casting to a Chromecast, or a Google speaker or display. While a speaker is connected (remote.on) every control on
// the page is sent to it and the phone stays silent; remote.at is where the speaker is, or was when it last said.
const SITE_ROOT = 'https://yingwang.github.io/jingting/';
// The speaker fetches the site's files from jsDelivr's mirror of the repository. Some speakers do not trust the
// certificate chain GitHub Pages serves (Let's Encrypt YR2, Root YR): an LG WK7 failed every load from the site and
// played the same file from the mirror at once (13 December 2026). jsDelivr serves files up to 20 MB.
const CAST_ROOT = 'https://cdn.jsdelivr.net/gh/yingwang/jingting@main/';
const CAST_SDK = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
const REPLAN_MS = 1500;
const remote = {
  on: false,
  session: null,      // the connection to the speaker (cast.framework.CastSession)
  device: '',         // the connected speaker's friendly name, when reported
  at: null,           // { id, time }
  dur: 0,
  playing: false,
  loading: false,     // a queue was sent and not yet answered: until it is, the speaker still reports the piece before
  seq: 0,             // the number of the latest queue sent; answers to earlier ones are passed over
  plan: null,         // the loop and timer the speaker's queue was made for (castPlanKey)
  replan: 0,
  recheck: false,     // joined again after a reload: see whether the speaker's queue still fits the timer
  lost: false,        // the connection dropped but the speaker was not stopped: it may still be playing
  seekTo: null,       // a seek was sent and not yet answered: the bar keeps to it rather than jump back
  seenId: null,       // the piece the speaker last reported, to notice when it goes on to the next by itself
  topId: -1,          // the newest media session seen; an older one still listed has ended without saying so
  dragging: false,
  fadeFrom: null,     // the speaker's stream volume before the sleep timer began to lower it, to be put back
  sent: null,
  noFade: false,
  failedId: null,     // the media session the speaker could not load and was told to stop (numbered anew at each connection)
  hold: false,        // pause was pressed while a queue was on its way: it is paused once it answers
  shown: null,
  timer: 0,
  watched: new WeakSet(),
};
const castUi = {
  sdk: false,
  sdkBroken: false,
  sdkConnecting: false,
  remoteApi: false,
  remoteAvail: null,
  remoteState: 'disconnected',
  airplayApi: false,
  airplayAvail: null,
  airplayOn: false,
  // asks: requests for a session made so far; picked: the number of the latest request during which the library said
  // it was connecting to a chosen speaker; missed: the last such attempt failed (the bar says so); remoteTried: Remote
  // Playback said connecting and has not connected since.
  asks: 0,
  picked: 0,
  missed: false,
  remoteTried: false,
};

function keep(name, value) {
  try {
    if (value === undefined) return localStorage.getItem('jt.' + name);
    localStorage.setItem('jt.' + name, value);
  } catch (e) { /* private window: nothing is remembered */ }
  return null;
}

function clock(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
}

// A time as a screen reader is to say it: "3:20" on its own is read as a time of day.
function spoken(s) {
  const p = clock(s).split(':').map(Number);
  return p.map((v, i) => v + ' ' + ['小时', '分', '秒'][i + 3 - p.length]).join(' ');
}

function inMood() { return tracks.filter((t) => t.mood === mood); }

// The tabs are made once and after that only marked, so that a tab pressed keeps the focus.
function renderMoods() {
  const nav = document.querySelector('.moods');
  if (!nav.children.length) {
    for (const m of MOODS) {
      const b = document.createElement('button');
      b.className = 'mood';
      b.type = 'button';
      b.role = 'tab';
      b.textContent = m.name;
      b.dataset.mood = m.key;
      b.onclick = () => { mood = m.key; keep('mood', mood); renderMoods(); renderTracks(); };
      nav.appendChild(b);
    }
  }
  for (const b of nav.children) b.setAttribute('aria-selected', String(b.dataset.mood === mood));
  // The strip scrolls sideways with its scroll bar hidden, and on a phone the last columns start out of sight: the
  // chosen one is brought inside its padding, where a focus ring shows. Only the strip moves, never the page.
  const r = nav.querySelector('[aria-selected="true"]').getBoundingClientRect(), box = nav.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(nav).paddingLeft) || 0;
  if (r.left < box.left + pad) nav.scrollLeft -= box.left + pad - r.left;
  else if (r.right > box.right - pad) nav.scrollLeft += r.right - (box.right - pad);
  $('moodLine').textContent = MOODS.find((m) => m.key === mood).line;
}

// The list is made anew only for another column or catalogue. A change of piece moves the mark alone (markCurrent),
// so that a button pressed, or reached by a screen reader, stays where it is while the music goes on.
function renderTracks() {
  const list = $('tracks');
  list.innerHTML = '';
  inMood().forEach((t, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'track';
    b.dataset.id = t.id;
    b.innerHTML = '<span class="n"></span><span class="t"><span class="title"></span><span class="sub"></span></span><span class="kept" aria-hidden="true"></span><span class="d"></span>';
    b.querySelector('.n').textContent = i + 1;
    b.querySelector('.title').textContent = t.title_zh;
    b.querySelector('.sub').textContent = t.composer_zh + ' · ' + t.title;
    b.querySelector('.d').textContent = clock(t.duration_s);
    b.onclick = () => play(t);
    li.appendChild(b);
    list.appendChild(li);
  });
  markCurrent();
  markSaved();
}

function markCurrent() {
  for (const b of $('tracks').querySelectorAll('.track')) {
    const on = !!current && b.dataset.id === current.id;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  }
}

async function markSaved() {
  const button = $('saveMood');
  const here = inMood();
  if (!('caches' in window)) { button.hidden = true; return; }
  // A call for the column left a moment ago, or from before a piece was saved, can finish after a later one; only the
  // latest writes, so the marks and the button are those of the column on screen.
  const seq = ++marks;
  const old = [];
  let kept = 0;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    for (const t of here) {
      const url = new URL(t.file, location.href).href;
      const hit = await cache.match(url);
      if (seq !== marks) return;
      const row = document.querySelector('.track[data-id="' + t.id + '"]');
      if (row) row.classList.toggle('saved', !!hit);
      if (hit) kept++;
      if (hit && remade(hit, t.bytes)) old.push({ url, bytes: t.bytes });
    }
  } catch (e) {
    // The browser keeps nothing for this site: storage turned off for it, or a private window that refuses it.
    kept = -1;
  }
  if (seq !== marks) return;
  if (old.length && kept >= 0) renew(old);
  const n = here.length, at = saving[mood], why = stopped[mood];
  const mb = Math.round(here.reduce((a, t) => a + (t.bytes || 0), 0) / 1048576);
  const all = !at && kept === n && n > 0;
  if (asking && (asking.mood !== mood || !all)) { clearTimeout(asking.timer); asking = null; }
  button.disabled = !!at;
  button.dataset.all = String(all);
  button.dataset.mood = mood;
  if (at) button.textContent = '正在保存 ' + at + ' / ' + n;
  else if (kept < 0) button.textContent = '无法离线保存';
  else if (all) button.textContent = asking ? askText(mood) : '已离线保存';
  else if (why === 'full') button.textContent = '空间不足，已保存 ' + kept + ' / ' + n;
  else if (why) button.textContent = '已保存 ' + kept + ' / ' + n + '，点此继续';
  else button.textContent = '离线保存这一栏（' + mb + ' MB）';
}

async function saveMood() {
  const m = mood, here = inMood();
  if (saving[m] || removing[m] || !('caches' in window)) return;
  const button = $('saveMood');
  if (asking && asking.mood === m) {
    if (Date.now() - asking.at < ASK_MS_MIN) return;    // the second half of a double click
    clearTimeout(asking.timer);
    asking = null;
    unsave(m);
    return;
  }
  if (button.dataset.all === 'true') {
    if (button.dataset.mood !== m) return;              // the button still shows the column left a moment ago
    asking = { mood: m, at: Date.now(), timer: setTimeout(() => { asking = null; markSaved(); }, ASK_MS) };
    button.textContent = askText(m);
    return;
  }
  saving[m] = 1;
  delete stopped[m];
  button.disabled = true;
  let failed = 0, full = false;
  try {
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
    const cache = await caches.open(AUDIO_CACHE);
    for (let i = 0; i < here.length; i++) {
      const url = new URL(here[i].file, location.href).href;
      if (await cache.match(url)) continue;
      saving[m] = i + 1;
      if (mood === m) button.textContent = '正在保存 ' + (i + 1) + ' / ' + here.length;
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok && res.status === 200) { unsaved.delete(url); await cache.put(url, res); }
        else failed++;
      } catch (e) {
        // With no room left every further piece would be fetched whole only to be thrown away, so the save stops.
        // Other failures, offline or a dropped connection, leave the rest to be tried: they fail at once or come through.
        if (e && e.name === 'QuotaExceededError') { full = true; break; }
        failed++;
      }
      markSaved();
    }
  } catch (e) {
    failed++;   // the cache could not be opened or read
  } finally {
    delete saving[m];
  }
  if (full) stopped[m] = 'full';
  else if (failed) stopped[m] = 'failed';
  markSaved();
}

// Removes the listener's saved copies of a column: only this site's audio/ in its own audio cache (other sites share
// the origin and its caches), and not a recording another column lists. The piece in the player goes too: online it
// plays on from the network; offline it stops where its copy ran out, as an unsaved piece does. A delete that fails
// leaves that copy, and the column shows as saved in part.
async function unsave(m) {
  const own = new URL('audio/', location.href).href;
  const urls = removable(tracks, m).map((t) => new URL(t.file, location.href).href).filter((u) => u.startsWith(own));
  urls.forEach((u) => unsaved.add(u));                // before any await: see renew
  removing[m] = true;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    await Promise.all(urls.map((u) => cache.delete(u).catch(() => false)));
  } catch (e) { /* the cache could not be opened: nothing was removed */ }
  delete removing[m];
  delete stopped[m];   // what an earlier save ran into no longer holds
  markSaved();
}

// A saved copy of another length than the catalogue gives its file: the recording has been made again since. A copy
// or a catalogue that gives no length says nothing.
function remade(hit, bytes) {
  const n = Number(hit.headers.get('Content-Length'));
  return Number.isInteger(bytes) && bytes > 0 && Number.isInteger(n) && n > 0 && n !== bytes;
}

// The pieces whose saved copies go when column m is removed: its own, less any recording another column also lists,
// which that column still needs. And their size in MB, as the save button gives a column's.
function removable(list, m) {
  const elsewhere = new Set(list.filter((t) => t.mood !== m).map((t) => t.file));
  return list.filter((t) => t.mood === m && !elsewhere.has(t.file));
}
function mbOf(list) { return Math.round(list.reduce((a, t) => a + (t.bytes || 0), 0) / 1048576); }
function askText(m) { return '移除离线（' + mbOf(removable(tracks, m)) + ' MB）？'; }

// A recording made again keeps its name, so the copy saved before would go on being played, with a connection or
// without, and nothing would show that it is the old one. Such a copy is replaced once the new file has arrived whole
// and is of the length the catalogue gives; until then the old one stays, for it is the listener's and still plays
// with no connection. Each is tried once in a visit. Not over a connection that is paid for by the megabyte or that
// the browser was asked to spare, and not the piece in the player, which may be playing from the copy: those wait.
const renewed = new Set();
let renewing = false;
async function renew(old) {
  const net = navigator.connection;
  if (renewing || !navigator.onLine || (net && (net.saveData || net.type === 'cellular'))) return;
  renewing = true;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    for (const { url, bytes } of old) {
      if (renewed.has(url) || audio.src === url) continue;
      renewed.add(url);
      // The query takes the request past the copy kept here, and past a copy of the old file held on the way.
      const res = await fetch(url + '?b=' + bytes, { cache: 'no-store' });
      if (!res.ok || res.status !== 200 || Number(res.headers.get('Content-Length')) !== bytes) {
        if (res.body) res.body.cancel().catch(() => {});
        continue;
      }
      const body = await res.blob();
      if (body.size !== bytes || audio.src === url) continue;
      if (unsaved.has(url)) continue;                       // removed by the listener meanwhile
      await cache.put(url, new Response(body, { headers: res.headers }));
      if (unsaved.has(url)) await cache.delete(url);        // removed while it was being written
    }
  } catch (e) {
    // What was not replaced stays as it was, to be tried again at a later look or visit.
  } finally {
    renewing = false;
  }
}

// Pieces taken out of the catalogue stay among the listener's saved music, taking room, until they are removed here.
// The music is the listener's, so a piece goes only when a catalogue fetched from the network in this visit leaves it
// out, as well as the one the page opened with: a copy kept from an earlier visit may be older than what was saved.
// Other sites on this origin may keep a cache of the same name; only this site's own audio/ is looked at.
async function tidy() {
  if (!('caches' in window) || !navigator.onLine) return;
  try {
    if (!(await caches.has(AUDIO_CACHE))) return;
    const cache = await caches.open(AUDIO_CACHE);
    const own = new URL('audio/', location.href).href;
    const listed = (list) => new Set(list.map((t) => new URL(t.file, location.href).href));
    const known = listed(tracks);
    let gone = (await cache.keys()).filter((r) => r.url.startsWith(own) && !known.has(r.url));
    if (!gone.length) return;
    // The query is this visit's own. A page opened from the service worker's kept copy, or one whose request fails or
    // meets an error, is given the kept catalogue, which still carries the address it was first fetched by; an answer
    // under this address came from the network.
    const url = new URL('data/catalog.json?fresh=' + Date.now(), location.href).href;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok || res.url !== url) return;
    const fresh = await res.json();
    if (!Array.isArray(fresh) || !fresh.length || !fresh.every((t) => t && typeof t.file === 'string')) return;
    const still = listed(fresh);
    gone = gone.filter((r) => !still.has(r.url));
    for (const r of gone) await cache.delete(r);
  } catch (e) { /* nothing more is removed; the next visit looks again */ }
}

function play(t, way) {
  current = t;
  dir = way < 0 ? -1 : 1;
  broke = null;
  keepTrack(t, 0);
  if (remote.on) castLoad(t, 0);
  else { remote.lost = false; audio.preload = 'metadata'; audio.src = castUrl(t.file); go(); }
  castUi.missed = false;
  showNow();
  markCurrent();
}

// The page starts the element here and nowhere else, letting go of the hold first, so that a start made while the
// music is still held is known to be the system's (see the play listener). A start from here while held is the
// listener playing again, and a timer that ran out meanwhile is over.
function go() {
  sleepLapse();
  held = false;
  lapsed = false;
  audio.play().catch(() => {});
}

// Play the piece in the bar. After a failed load the element does not fetch the same address again by itself, so it
// is loaded afresh: the connection may be back. It starts from the beginning, or where its connection broke if it
// had begun, or where it was left at an earlier visit (see the loadedmetadata listener).
function resume() {
  if (audio.error) audio.load();
  go();
}

function showNow() {
  if (!current) return;
  $('player').hidden = false;
  $('nowTitle').textContent = current.title_zh;
  const status = castConnected() ? castStatusText() : '';
  // Why the piece stopped comes first, where a long list of performers cannot push it out of sight. While casting,
  // that is the speaker's newest media session having failed to load and been stopped; otherwise a speaker chosen
  // that could not be reached (see castMissed) comes before a load that failed here.
  const why = remote.on ? (remote.failedId === remote.topId ? '投放设备没能载入' : '') : castUi.missed ? '没能连上投放设备' : audio.error ? note : '';
  $('nowSub').textContent = (why ? why + ' · ' : '') + current.composer_zh + ' · ' + current.performer + (status ? ' · ' + status : '');
  // The introduction shows one line until pressed; a new piece starts folded again.
  const intro = $('nowIntro');
  if (intro.dataset.id !== current.id) {
    intro.dataset.id = current.id;
    intro.textContent = current.intro_zh || '';
    intro.hidden = !current.intro_zh;
    intro.setAttribute('aria-expanded', 'false');
  }
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: current.title_zh,
      artist: current.composer_zh,
      album: '静听 · ' + MOODS.find((m) => m.key === current.mood).name,
      artwork: [{ src: castUrl('icons/icon-512.png'), sizes: '512x512', type: 'image/png' }],
    });
  }
}

function step(by) {
  if (!current) return;
  const here = tracks.filter((t) => t.mood === current.mood);
  const i = here.findIndex((t) => t.id === current.id);
  const n = i + by;
  // A press goes round the column at either end, whatever the loop: the loop decides only what follows a piece that
  // ends by itself, and the end of a piece comes here past the last one only with 整栏循环.
  if (n >= here.length) { play(here[0], by); return; }
  if (n < 0) { play(here[here.length - 1], by); return; }
  play(here[n], by);
}

audio.addEventListener('ended', () => {
  broke = null;   // it got through: a connection that broke on the way is behind it
  // Stopped already as the piece ran out, by the timer in its last instant or by a pause at its very end: nothing
  // follows. (The pause a browser reports at the end of a piece is not held.)
  if (held) return;
  if (sleepIndex === SLEEPS.length) { held = true; stopSleep(); return; }   // "to the end of this piece"
  if (loop === 'one') { audio.currentTime = 0; go(); return; }
  if (loop === 'once') {
    const here = tracks.filter((t) => t.mood === current.mood);
    if (here[here.length - 1].id === current.id) { held = true; return; }
  }
  step(1);
});
audio.addEventListener('play', () => {
  if (remote.on) { audio.pause(); return; }   // while casting the phone never plays
  // Started while held, so not by the page: the system resuming it by itself, when a call ends, say. If the timer ran
  // out meanwhile (noticed only now if the page's clock was asleep) it is stopped at once. Played on a speaker through
  // the element (Remote Playback, AirPlay), it is the listener pressing play there.
  if (held) {
    sleepLapse();
    if (lapsed && !castConnected()) { audio.pause(); return; }
    held = false;
    lapsed = false;
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';   // a failed load had declared it paused
  castMissClear();
  showPlaying(true);
});
// A pause the page did not make holds the music too: the system's, for a call, during which a failed load must not
// start the next piece. Not the pause at the end of a piece (the next follows, and a timer that ran out meanwhile
// still stops it), nor one that comes with a failed load (the error listener decides), nor one reported only after the
// element was started again.
audio.addEventListener('pause', () => {
  if (!audio.paused) return;
  if (!audio.ended && !audio.error) held = true;
  if (!remote.on) showPlaying(false);
  keepPlace(true);
});
// A piece that cannot be loaded or decoded is left silent at 0:00 with nothing to follow it. Chrome pauses the element
// as it reports this, where the standard leaves it playing, so whether to go on is read from held. Offline, a piece
// that was never saved gives way to the next saved one in the column, the way the listener was going and once round
// at most (forwards only to the end with 放完即停), so that a column saved before newer pieces were added still plays
// through and previous still gets past it. Otherwise it is paused, here and on the lock screen, and the bar says why.
audio.addEventListener('error', async () => {
  if (remote.on) return;
  const err = audio.error, t = current;
  const begun = audio.currentTime > 0;
  if (begun) broke = err.code === 2 ? { at: audio.currentTime, tries: broke ? broke.tries : 0, back: false } : null;   // 2: the network
  if (held) return;   // not asked to play: the play button loads it afresh
  // A piece that had begun to play was not reached just now: whichever way the listener came, what follows it lies
  // ahead. And where a failed load leaves the element playing, a pause during the waits below is seen by this.
  const way = begun || broke ? 1 : dir, going = !audio.paused;
  // Its connection broke part of the way through. A browser takes a broken connection up again by itself, but not when
  // the answer came through the service worker, as every piece's does here; so the page loads the piece again where it
  // stopped, a few times, before it gives up. Not while offline, where a saved piece can follow at once, and not on a
  // speaker reached through the element.
  if (broke && navigator.onLine && !castConnected() && broke.tries < AGAIN_MS.length) {
    const b = broke, ms = AGAIN_MS[b.tries++], from = Date.now();
    await new Promise((done) => setTimeout(done, ms));
    if (audio.error !== err || current !== t || remote.on || held || broke !== b) return;   // something else was pressed meanwhile
    // Not into a call (a pause during the wait was the system's), and not when the wait ended long after it should
    // have, the page having been put to sleep: music starting by itself then would come from nowhere.
    if (!(going && audio.paused) && Date.now() - from < ms + 3000) {
      sleepTick();   // the timer may have run out during the wait, and stops the music here
      if (held) return;
      audio.load();
      go();
      return;
    }
  }
  let why = '没能载入', next = null;
  if (t && !navigator.onLine && 'caches' in window) {
    try {
      const cache = await caches.open(AUDIO_CACHE);
      const kept = async (x) => !!(await cache.match(castUrl(x.file)));
      if (!(await kept(t))) {
        why = '未离线保存';
        const here = tracks.filter((x) => x.mood === t.mood);
        const i = here.indexOf(t);
        for (let k = 1; k < here.length && !next; k++) {
          if (way > 0 && loop === 'once' && i + k >= here.length) break;
          const x = here[(i + way * k + here.length) % here.length];
          if (await kept(x)) next = x;
        }
      }
    } catch (e) { /* no cache to look in: it stops here */ }
  }
  if (audio.error !== err || current !== t || remote.on || held) return;   // something else was pressed meanwhile
  // A pause that came during the search was not the page's, which holds as it pauses: it was the system's, for a
  // call, and no piece is started into that.
  if (going && audio.paused) next = null;
  if (next) { play(next, way); return; }
  held = true;
  audio.pause();
  showPlaying(false);   // a browser that paused it as the load failed may not have said so
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  note = why;
  showNow();
  if (broke) showTime(broke.at, audio.duration || t.duration_s);   // where the play button takes it up
});
// A piece loaded again after its connection broke, or remembered from an earlier visit, goes on from where it had got
// to.
audio.addEventListener('loadedmetadata', () => {
  if (!broke || remote.on) return;
  // A place remembered from an earlier visit is of the recording then: in the last two seconds of this one, it
  // starts over. (A place where the connection broke is always taken up.)
  if (broke.remembered && startOver(broke.at, audio.duration)) { broke = null; showTime(0, audio.duration); return; }
  audio.currentTime = broke.at;
  broke.back = true;
});
// A new load, of this piece or another, starts afresh: what stopped the last one no longer holds.
audio.addEventListener('loadstart', () => { if (note) { note = ''; showNow(); } });
audio.addEventListener('seeked', () => keepPlace(true));
audio.addEventListener('timeupdate', () => {
  if (remote.on) return;
  // Played on well past the place where the connection broke: that break is over, and another is met afresh.
  if (broke && broke.back && audio.currentTime > broke.at + 10) broke = null;
  // While a piece is being loaded again the bar keeps the place it will go on from, not the element's 0:00.
  if (!broke || broke.back) {
    const all = audio.duration || (current && current.duration_s);
    $('timeNow').textContent = clock(audio.currentTime);
    $('timeAll').textContent = clock(all);
    if (audio.duration) $('seek').value = String(Math.round(1000 * audio.currentTime / audio.duration));
    $('seek').setAttribute('aria-valuetext', spoken(audio.currentTime) + '，共 ' + spoken(all));
  }
  sleepTick();
  keepPlace(false);
});
$('seek').addEventListener('input', (e) => {
  if (remote.on) { castDrag(Number(e.target.value) / 1000); return; }
  // Dragged while the piece waits to be loaded again: the place it will go on from moves.
  if (broke && !broke.back) {
    const all = audio.duration || current.duration_s;
    broke.at = all * Number(e.target.value) / 1000;
    showTime(broke.at, all);
    return;
  }
  if (audio.duration) audio.currentTime = audio.duration * Number(e.target.value) / 1000;
});
// While casting, a seek is sent once, when the thumb is let go.
$('seek').addEventListener('change', (e) => { if (remote.on) castSeek(remote.dur * Number(e.target.value) / 1000); });
$('play').onclick = () => {
  if (!current) { const first = inMood()[0]; if (first) play(first); return; }
  if (remote.on) { if (remote.playing) castPause(); else castPlay(); return; }
  if (!audio.paused) { held = true; audio.pause(); }
  else if (!castRejoin()) resume();
};
// Where the listener is in the piece. One waiting to be loaded again after its connection broke, or remembered from an
// earlier visit, is at the place it will go on from, which the bar shows, until the new load has reached it: the
// element meanwhile reads the place it failed at, or 0:00 once the load is on its way, and a drag of the bar moves
// neither.
function pos() { return broke && !broke.back ? broke.at : audio.currentTime; }
// Where a piece remembered from an earlier visit is taken up: the place kept with it, in whole seconds, unless that is
// not of this piece, not a time, or in its last two seconds, when it starts over (the same rule as the Android apps).
function resumeAt(saved, t) {
  if (!t || typeof saved !== 'string') return 0;
  const i = saved.lastIndexOf(' ');
  if (i <= 0 || saved.slice(0, i) !== t.id) return 0;
  const s = Number(saved.slice(i + 1));
  return !isFinite(s) || s <= 0 || startOver(s, t.duration_s) ? 0 : Math.floor(s);
}
// A place this close to the end of a piece of this length starts the piece over instead. An unknown length keeps it.
function startOver(s, end) { return isFinite(end) && end > 0 && s >= end - 2; }
// Keeps where the listener is in the piece in the bar, for a page opened again to go on from. Not while the element
// does not yet know where it is (a piece just loaded, a takeover from a speaker waiting for the piece's length): the
// place kept stays. At most every PLACE_MS unless forced, and not when it is the text this page wrote last.
function keepPlace(force) {
  if (!current) return;
  let at;
  if (remote.on) { if (!remote.at || remote.at.id !== current.id) return; at = remote.at.time; }
  else if (broke && !broke.back) at = broke.at;
  else if (audio.readyState >= 1 && audio.src === castUrl(current.file)) at = audio.currentTime;
  else return;
  const said = current.id + ' ' + Math.floor(Math.max(0, at));
  if (said === placeSaid || (!force && Date.now() - placeAt < PLACE_MS)) return;
  placeSaid = said;
  placeAt = Date.now();
  keep('place', said);
}
// A new piece in the bar, remembered with its place.
function keepTrack(t, at) {
  keep('track', t.id);
  placeSaid = t.id + ' ' + Math.floor(Math.max(0, at || 0));
  placeAt = Date.now();
  keep('place', placeSaid);
}
// Previous, on the page and on the lock screen alike: past the first five seconds, back to the start of the piece.
function prev() {
  if (remote.on) { if (castTime() > 5) castSeek(0); else step(-1); return; }
  if (pos() <= 5) { step(-1); return; }
  // The bar keeps the place a piece waiting to be loaded again was to go on from, and nothing from the element moves
  // it before the piece plays, so it is put at the start here, and so is the place kept for the next visit: with the
  // element not yet loaded, setting its time below raises no seeked to write it.
  if (broke && !broke.back) { showTime(0, audio.duration || current.duration_s); keepTrack(current, 0); }
  broke = null;
  // A piece whose load failed stays silent until it is loaded again: now, if the music is wanted, which also ends a
  // wait to load it where it broke; otherwise the play button does it.
  if (audio.error && !held) resume();
  else audio.currentTime = 0;
}
$('prev').onclick = prev;
$('next').onclick = () => step(1);
$('nowIntro').onclick = (e) => {
  const b = e.currentTarget;
  b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
};
// The player grows when its introduction is opened; keep the end of the page, with the credits link, clear of it.
// A track reached with the keyboard is scrolled clear of it too: to the browser, one behind the bar is already in view.
if ('ResizeObserver' in window) {
  new ResizeObserver(() => {
    const p = $('player');
    const pad = p.hidden ? '' : Math.ceil(p.getBoundingClientRect().height) + 12 + 'px';
    document.body.style.paddingBottom = pad;
    document.documentElement.style.scrollPaddingBottom = pad;
  }).observe($('player'));
}

// The play button shows pause while the music plays, and is named for what a press does.
function showPlaying(on) {
  $('player').classList.toggle('playing', on);
  $('play').setAttribute('aria-label', on ? '暂停' : '播放');
}

// The loop and timer buttons are named for what they are as well as what they show, which alone would read as a bare
// phrase ("本曲放完") to someone who cannot see where it sits.
function showLoop() {
  const label = LOOPS.find((l) => l.key === loop).label;
  $('loop').textContent = label;
  $('loop').setAttribute('aria-label', '循环方式：' + label);
}
$('loop').onclick = () => {
  const i = LOOPS.findIndex((l) => l.key === loop);
  loop = LOOPS[(i + 1) % LOOPS.length].key;
  keep('loop', loop);
  showLoop();
  if (remote.on) castReplan(REPLAN_MS);
};

// The sleep timer: 15, 30, 45 or 60 minutes, or to the end of this piece; the last seconds fade out. It is
// remembered with when it runs out, so that a page reloaded while a speaker plays can take it up again.
function setSleep(i, at) {
  sleepIndex = i;
  sleepAt = at;
  keep('sleep', i + ' ' + (i === SLEEPS.length ? Date.now() + 3600000 : at));
  showSleep();
}
function showSleep() {
  const b = $('sleep');
  b.classList.toggle('on', sleepIndex > 0);
  if (sleepIndex === 0) b.textContent = '定时关闭';
  else if (sleepIndex === SLEEPS.length) b.textContent = '本曲放完';
  else b.textContent = Math.max(0, Math.ceil((sleepAt - Date.now()) / 60000)) + ' 分后关';   // rounded up: the last minute reads 1, not 0
  b.setAttribute('aria-label', sleepIndex === 0 ? '定时关闭' : '定时关闭：' + b.textContent);
}
$('sleep').onclick = () => {
  const i = (sleepIndex + 1) % (SLEEPS.length + 1);
  setSleep(i, i > 0 && i < SLEEPS.length ? Date.now() + SLEEPS[i] * 60000 : 0);
  lapsed = false;
  audio.volume = 1;
  if (remote.on) { castUnfade(); castReplan(REPLAN_MS); }
};
function sleepTick() {
  if (!sleepAt) return;
  const left = (sleepAt - Date.now()) / 1000;
  if (left <= 0) { stopSleep(); return; }
  audio.volume = left < FADE_S ? Math.max(0, left / FADE_S) : 1;
  showSleep();
}
function stopSleep() {
  setSleep(0, 0);       // cleared first: pausing the speaker looks at the timer again
  if (remote.on) castPause(); else { held = true; audio.pause(); }
  audio.volume = 1;
}
// A timer that ran out while the music was held is over: playing again is without it, at full volume. Until the
// listener plays again or sets a timer, the music is not to start by itself either (see the play listener).
function sleepLapse() {
  if (held && sleepAt && sleepAt <= Date.now()) { setSleep(0, 0); audio.volume = 1; lapsed = true; }
}
setInterval(() => { if (sleepAt && !remote.on) { if (audio.paused) { sleepLapse(); showSleep(); } else sleepTick(); } }, 1000);

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => (remote.on ? castPlay() : castRejoin() || resume()));
  navigator.mediaSession.setActionHandler('pause', () => {
    if (remote.on) castPause(); else { held = true; audio.pause(); }
  });
  navigator.mediaSession.setActionHandler('previoustrack', () => prev());
  navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
}

// --- Casting ---------------------------------------------------------------------------------------------------
// Three casting mechanisms share one pair of buttons (in .top and in .player) without interfering:
// 1. Google Cast Web Sender SDK (cast.framework.CastContext) on desktop Chrome, Chromium, Edge, and Cast-enabled
//    Chromium browsers, driving the speaker's full column queue, repeat mode, and sleep timer directly.
// 2. W3C Remote Playback API (audio.remote) as automatic fallback on Android Chrome and mobile PWAs when the Cast
//    Web Sender SDK is absent or unavailable, routing the <audio> element itself to the remote speaker.
// 3. Safari AirPlay (webkitShowPlaybackTargetPicker) on iOS and macOS Safari.
function castConnected() {
  return remote.on || castUi.remoteState === 'connected' || castUi.airplayOn;
}
const MISS_LATE_MS = 2000;
// Whether a refused request for a session was a chosen speaker that could not be reached: a failure code, and either
// the library said it was connecting during the request, or a session_error came too late to be a refusal at once
// while the library listed a speaker (closed with none listed, desktop Chrome's picker answers session_error too).
// Never for the picker closed (cancel), a second press (invalid_parameter) or a missing library.
function castMissed(code, picked, ms, listed) {
  if (!['session_error', 'timeout', 'receiver_unavailable', 'channel_error'].includes(code)) return false;
  return picked || (code === 'session_error' && ms >= MISS_LATE_MS && listed);
}
// Whether the library lists a speaker it could connect to. A library that cannot say lists none.
function castListed(context) {
  try { return context.getCastState() !== cast.framework.CastState.NO_DEVICES_AVAILABLE; } catch (e) { return false; }
}
function castMiss() { if (!current || remote.on) return; castUi.missed = true; showNow(); }
function castMissClear() { if (!castUi.missed) return; castUi.missed = false; showNow(); }
function castConnecting() {
  return !castConnected() && (castUi.sdkConnecting || castUi.remoteState === 'connecting');
}
function castVisible() {
  if (castConnected() || castConnecting()) return true;
  if (castUi.sdk && !castUi.sdkBroken) return true;
  if (castUi.airplayApi) return true;
  if (castUi.remoteApi) return castUi.remoteAvail !== false;
  return false;
}
function castStatusText() {
  if (remote.on) return remote.device ? '正在投放到 ' + remote.device : '正在投放';
  if (castUi.airplayOn) return '正在隔空播放';
  if (castUi.remoteState === 'connected') return '正在投放';
  if (castConnecting()) return '正在连接投放设备';
  return '';
}
function updateCastButtons() {
  const show = castVisible();
  const on = castConnected();
  const busy = castConnecting();
  const status = castStatusText();
  // The state is in the name alone: a press opens the speaker dialog rather than turning anything on or off, so the
  // button is not marked pressed.
  const label = on ? status + '，点击管理或断开' : busy ? status : '投放';
  for (const id of ['castTop', 'castBar']) {
    const b = $(id);
    if (!b) continue;
    b.hidden = !show;
    b.classList.toggle('on', on);
    b.classList.toggle('connecting', busy);
    b.setAttribute('aria-label', label);
  }
}

function prepareAudioForCast() {
  if (!current) {
    const first = inMood()[0] || tracks[0];
    if (!first) return false;
    current = first;
    keepTrack(first, 0);
    showNow();
    markCurrent();
  }
  audio.preload = 'metadata';
  const url = castUrl(current.file);
  if (audio.src !== url) audio.src = url;
  return true;
}

function remotePrompt() {
  if (!castUi.remoteApi || !prepareAudioForCast()) return;
  audio.remote.prompt().catch(() => {});
}

function airplayPrompt() {
  if (!castUi.airplayApi || !prepareAudioForCast()) return;
  try { audio.webkitShowPlaybackTargetPicker(); } catch (e) {}
}

function onCastClick() {
  castMissClear();
  if (castUi.remoteApi && castUi.remoteState !== 'disconnected') {
    remotePrompt();
    return;
  }
  if (castUi.sdk && !castUi.sdkBroken) {
    try {
      const context = cast.framework.CastContext.getInstance();
      const wasOn = remote.on;
      const listedAtPress = castListed(context);
      const mark = ++castUi.asks, asked = Date.now();
      context.requestSession().catch((err) => {
        const code = err && typeof err === 'object' ? err.code : err;
        // A press while the dialog or the connection of an earlier press is still open is refused at once; that
        // request goes on, and it alone decides what happens.
        if (code === 'invalid_parameter') return;
        // The library reports a failed start only for a request made while it had a speaker listed as ready. Made
        // before one was found, a speaker chosen that then fails to start would leave the buttons connecting for good.
        if (castUi.sdkConnecting && !remote.on) { castUi.sdkConnecting = false; updateCastButtons(); }
        if (code === 'cancel') return;
        if (wasOn) {
          try { context.endCurrentSession(true); } catch (e) {}
          return;
        }
        // A speaker was chosen and could not be reached: the bar says so, and no second picker follows, which would
        // list the same speakers through the same browser.
        if (castMissed(code, castUi.picked >= mark, Date.now() - asked, listedAtPress || castListed(context))) { castMiss(); return; }
        if (code === 'extension_missing') {
          castUi.sdkBroken = true;
          updateCastButtons();
        }
        // Remote Playback's picker opens only while the press still counts as one: a speaker chosen that fails to
        // start answers seconds later, too late for it.
        const pressed = !navigator.userActivation || navigator.userActivation.isActive;
        if (castUi.remoteApi && pressed && (castUi.sdkBroken || castUi.remoteAvail !== false)) remotePrompt();
      });
      return;
    } catch (e) {
      castUi.sdkBroken = true;
      updateCastButtons();
    }
  }
  if (castUi.airplayApi) {
    airplayPrompt();
    return;
  }
  if (castUi.remoteApi) remotePrompt();
}

function initCast() {
  try { audio.disableRemotePlayback = false; } catch (e) {}
  $('castTop').onclick = onCastClick;
  $('castBar').onclick = onCastClick;

  if ('WebKitPlaybackTargetAvailabilityEvent' in window || typeof audio.webkitShowPlaybackTargetPicker === 'function') {
    castUi.airplayApi = typeof audio.webkitShowPlaybackTargetPicker === 'function';
    castUi.airplayOn = !!audio.webkitCurrentPlaybackTargetIsWireless;
    audio.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
      castUi.airplayAvail = !!(e && e.availability === 'available');
      updateCastButtons();
    });
    audio.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      castUi.airplayOn = !!audio.webkitCurrentPlaybackTargetIsWireless;
      updateCastButtons();
      showNow();
    });
  }

  if (!castUi.airplayApi && audio.remote && typeof audio.remote.prompt === 'function') {
    castUi.remoteApi = true;
    castUi.remoteState = audio.remote.state || 'disconnected';
    const syncRemote = () => {
      castUi.remoteState = audio.remote.state || 'disconnected';
      updateCastButtons();
      showNow();
    };
    // A speaker chosen here that could not be reached said connecting, then disconnected without connecting. One that
    // fails before the connection exists only rejects prompt(), as closing the picker does, and is not told apart.
    audio.remote.addEventListener('connecting', () => { castUi.remoteTried = true; castUi.missed = false; syncRemote(); });
    audio.remote.addEventListener('connect', () => { castUi.remoteTried = false; syncRemote(); });
    audio.remote.addEventListener('disconnect', () => {
      if (castUi.remoteTried && current) castUi.missed = true;
      castUi.remoteTried = false;
      syncRemote();
    });
    if (typeof audio.remote.watchAvailability === 'function') {
      audio.remote.watchAvailability((avail) => {
        castUi.remoteAvail = !!avail;
        updateCastButtons();
      }).catch(() => {
        castUi.remoteAvail = null;
        updateCastButtons();
      });
    }
  }

  updateCastButtons();
  castLoadSdk();
}

function castLoadSdk() {
  if (!window.isSecureContext || !navigator.presentation || /; wv\)/.test(navigator.userAgent)) return;
  if (!navigator.onLine) { window.addEventListener('online', castLoadSdk, { once: true }); return; }
  window.__onGCastApiAvailable = (ok) => { if (ok) castReady(); };
  const s = document.createElement('script');
  s.src = CAST_SDK;
  s.async = true;
  document.head.appendChild(s);
}

function castReady() {
  // The loader answers true once both its halves have been tried, even when one of them failed, so look for both.
  if (!(window.cast && window.cast.framework && window.chrome && chrome.cast && chrome.cast.media)) return;
  const fw = window.cast.framework;
  try {
    const context = fw.CastContext.getInstance();
    context.addEventListener(fw.CastContextEventType.SESSION_STATE_CHANGED, (e) => {
      const S = fw.SessionState;
      if (e.sessionState === S.SESSION_STARTED || e.sessionState === S.SESSION_RESUMED) castBegin(e.session, e.sessionState === S.SESSION_RESUMED);
      else if (e.sessionState === S.SESSION_ENDED) castEnd();
    });
    context.addEventListener(fw.CastContextEventType.CAST_STATE_CHANGED, (e) => {
      castUi.sdkConnecting = e.castState === fw.CastState.CONNECTING;
      // Connecting to a speaker chosen during the latest request. Ending a session says connecting too, while still on.
      if (castUi.sdkConnecting && !remote.on) castUi.picked = castUi.asks;
      updateCastButtons();
    });
    // ORIGIN_SCOPED: after a reload, or in another tab of this site, the page joins the speaker already playing.
    context.setOptions({
      receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    castUi.sdk = true;
    castUi.sdkBroken = false;
    castUi.sdkConnecting = context.getCastState() === fw.CastState.CONNECTING;
    updateCastButtons();
  } catch (e) { /* not the library expected: casting falls back to Remote Playback or stays out */ }
}

// Connected. If the phone was playing, it stops and the speaker takes over the column from this piece and this
// moment. If it was paused, nothing is sent until play is pressed. Joining a speaker already playing from this site
// (after a reload, say), the page follows the speaker instead, and takes up the sleep timer it was given.
function castBegin(session, resumed) {
  if (remote.on) return;
  const wasPlaying = !audio.paused;
  let device = '';
  try { device = (session.getCastDevice() && session.getCastDevice().friendlyName) || ''; } catch (e) {}
  Object.assign(remote, {
    on: true, session, device, loading: false, seq: remote.seq + 1, seekTo: null, seenId: null, topId: -1,
    dragging: false, fadeFrom: resumed ? remote.fadeFrom : null, sent: null, noFade: false, shown: null,
    playing: false, plan: keep('plan'), recheck: resumed, lost: false, failedId: null, hold: false,
    at: current ? { id: current.id, time: pos() || 0 } : null,
  });
  castUi.sdkConnecting = false;
  castUi.missed = false;
  if (resumed && !sleepIndex) {
    const [i, until] = (keep('sleep') || '').split(' ').map(Number);
    if (i > 0 && i <= SLEEPS.length && until > Date.now()) setSleep(i, i === SLEEPS.length ? 0 : until);
  }
  held = true;
  broke = null;
  audio.pause();
  audio.volume = 1;
  updateCastButtons();
  showNow();
  try { session.getSessionObj().addMediaListener((m) => { castWatch(m); castSync(); }); } catch (e) {}
  if (!resumed && wasPlaying && current) castLoad(current, remote.at.time);
  remote.timer = setInterval(castSync, 500);
  castSync();
}

// Disconnected. The phone takes up the piece and the moment where the speaker stopped, paused, so it makes no sound
// until asked. When only the connection was lost (the phone left the network, say) and the speaker was not stopped,
// it may still be playing; the library joins it again once it can, and until then play offers the speaker first.
function castEnd() {
  if (!remote.on) return;
  let status = null;
  try { status = remote.session.getSessionObj().status; } catch (e) {}
  remote.lost = status === chrome.cast.SessionStatus.DISCONNECTED;
  remote.on = false;
  remote.session = null;
  remote.device = '';
  castUi.sdkConnecting = false;
  clearInterval(remote.timer);
  clearTimeout(remote.replan);
  const at = remote.at;
  const t = at && tracks.find((x) => x.id === at.id);
  if (t) {
    current = t;
    keepTrack(t, at.time);
    const url = castUrl(t.file);
    if (audio.src !== url) audio.src = url;
    // With the piece's length not known yet, the place is set once it is. That may come only after another piece has
    // been chosen (a first visit loads nothing until asked, and with the connection gone nothing may load), and that
    // piece keeps its own start.
    if (audio.readyState >= 1) audio.currentTime = at.time;
    else audio.addEventListener('loadedmetadata', () => { if (audio.src === url) audio.currentTime = at.time; }, { once: true });
    showTime(at.time, remote.dur || t.duration_s);
  }
  showPlaying(false);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
  updateCastButtons();
  showNow();
  markCurrent();
}

// Play pressed while the connection is lost: if a speaker can be seen, the cast dialog opens to connect again rather
// than the phone sounding alongside it. With none in reach, or at the next press, the phone plays.
function castRejoin() {
  if (!remote.lost) return false;
  remote.lost = false;
  try {
    const context = cast.framework.CastContext.getInstance();
    if (context.getCastState() === cast.framework.CastState.NO_DEVICES_AVAILABLE) return false;
    const mark = ++castUi.asks, asked = Date.now();
    context.requestSession().catch((err) => {
      const code = err && typeof err === 'object' ? err.code : err;
      if (castMissed(code, castUi.picked >= mark, Date.now() - asked, true)) castMiss();   // asked only with one listed
    });
    return true;
  } catch (e) { return false; }
}

function castUrl(file) { return new URL(file, location.href).href; }
function castRemoteUrl(file) {
  const u = new URL(file, location.href);
  const href = (u.protocol === 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1')
    ? u.href : new URL(file.replace(/^\.?\//, ''), SITE_ROOT).href;
  return href.startsWith(SITE_ROOT) ? CAST_ROOT + href.slice(SITE_ROOT.length) : href;
}
function castTrack(m) {
  if (!m || !m.media) return null;
  const id = m.media.contentId;
  return tracks.find((x) => castRemoteUrl(x.file) === id || castUrl(x.file) === id
    || new URL(x.file.replace(/^\.?\//, ''), SITE_ROOT).href === id) || null;
}
function castTime() { return remote.at ? remote.at.time : 0; }

// The speaker's media session for this connection. Each load starts a new one with a higher id; an older one can
// stay listed until it reports its end, so only the newest counts, and none once the newest has ended.
function castMedia() {
  const s = remote.session && remote.session.getSessionObj();
  if (!s || !s.media) return null;
  for (const m of s.media) {
    castWatch(m);
    if (m.mediaSessionId > remote.topId) remote.topId = m.mediaSessionId;
  }
  return s.media.find((m) => m.mediaSessionId === remote.topId) || null;
}

function castWatch(m) {
  if (!m || remote.watched.has(m)) return;
  remote.watched.add(m);
  m.addUpdateListener(() => castSync());
}

// Bring the page into line with the speaker: the piece, playing or not, the bar. Called twice a second while
// connected, and whenever the speaker reports a change (in a background tab the timer slows; the reports do not).
function castSync() {
  if (!remote.on) return;
  const P = chrome.cast.media.PlayerState;
  const m = castMedia();
  const t = castTrack(m);
  if (!remote.loading) {
    if (t) {
      const movedOn = remote.seenId !== null && remote.seenId !== t.id;
      remote.seenId = t.id;
      remote.at = { id: t.id, time: remote.seekTo !== null ? remote.seekTo : m.getEstimatedTime() };
      remote.dur = m.media.duration || t.duration_s;
      remote.playing = m.playerState === P.PLAYING || m.playerState === P.BUFFERING || m.loadingItemId != null;
      if (!current || current.id !== t.id) { current = t; dir = 1; keepTrack(t, remote.at.time); showNow(); markCurrent(); }
      if (m.playerState === P.IDLE && m.idleReason === chrome.cast.media.IdleReason.ERROR) {
        // The speaker could not load the piece. With "repeat one" it tries again some twenty times a second for as
        // long as it is left, and the bar sits at 0:00; stop it once, and the page shows the piece paused, and why.
        remote.playing = false;
        if (remote.failedId !== m.mediaSessionId) {
          remote.failedId = m.mediaSessionId;
          m.stop(new chrome.cast.media.StopRequest(), () => {}, () => {});
          showNow();
        }
      }
      if (m.playerState === P.IDLE && m.loadingItemId == null) {
        // The queue came to its end; this is the last report before the library drops it. The volume the timer
        // lowered goes back now, while there is still something to set it on, and "to the end of this piece" is done.
        castUnfade(m);
        if (sleepIndex === SLEEPS.length && m.idleReason === chrome.cast.media.IdleReason.FINISHED) stopSleep();
      }
      // The speaker went on to the next piece by itself: with "to the end of this piece" it should have stopped.
      if (movedOn && sleepIndex === SLEEPS.length) stopSleep();
      if (remote.recheck) { remote.recheck = false; castReplan(); }
    } else {
      remote.playing = false;   // nothing loaded, the column played to its end, or not from this site
      remote.dur = current ? current.duration_s : 0;
    }
  }
  castSleep(m);
  showPlaying(remote.playing);
  if (!remote.dragging) showTime(castTime(), remote.dur);
  if ('mediaSession' in navigator && remote.shown !== remote.playing) {
    remote.shown = remote.playing;
    navigator.mediaSession.playbackState = remote.playing ? 'playing' : 'paused';
  }
  keepPlace(!remote.playing);
}

function showTime(time, dur) {
  $('timeNow').textContent = clock(time);
  $('timeAll').textContent = clock(dur);
  if (dur) $('seek').value = String(Math.round(1000 * time / dur));
  $('seek').setAttribute('aria-valuetext', spoken(time) + '，共 ' + spoken(dur));
}

// Give the speaker the column as a queue, from this piece at this moment. With no timer, the loop setting becomes the
// queue's repeat, and the start is the request's currentTime, which holds once: a QueueItem's startTime would hold
// every time the queue came round to that piece again. With a timer, see castRun.
function castLoad(t, from) {
  if (sleepAt && sleepAt <= Date.now()) setSleep(0, 0);   // the timer has run out: playing again is without it
  const plan = castPlanKey();
  const run = castRun(t, from);
  let request = castRequest(t, from, run);
  // Too long for one message (a long timer over a short piece): the whole column, and the page's timer alone.
  if (run && JSON.stringify(request).length > 30000) request = castRequest(t, from, null);
  const seq = ++remote.seq;
  Object.assign(remote, { loading: true, seekTo: null, seenId: null, sent: null, playing: true, at: { id: t.id, time: from }, dur: t.duration_s });
  remote.failedId = null;   // a new queue: the bar no longer says the last one failed
  remote.hold = false;
  const done = (m) => {
    castWatch(m);
    if (seq !== remote.seq) return;   // a later queue was sent meanwhile: only its answer counts
    remote.loading = false;
    remote.plan = plan;
    keep('plan', plan);
    // Should a speaker not take the start from the request, it is sent as a seek.
    if (from > 3 && m && m.currentTime < 1) castSeekTo(m, from);
    // A queue starts playing as soon as it is loaded, whatever was pressed while it was on its way.
    if (remote.hold) { remote.hold = false; castPause(); }
    if (!castFading()) castUnfade(m);   // a volume the timer lowered and that could not be put back before
    castSync();
    castReplan(REPLAN_MS);              // the loop or the timer was changed while this was on its way
  };
  const failed = () => { if (seq === remote.seq) { remote.loading = false; remote.playing = false; castSync(); } };
  try { remote.session.getSessionObj().queueLoad(request, done, failed); } catch (e) { failed(); return; }
  castSync();
}

// With a timer on, the speaker is given only what it is to play before the time, with no repeat and the last piece
// cut off at the time, so that it stops by itself even when this page is closed, reloaded or asleep in the
// background: the column from this piece on, round again for 整栏循环, or this piece over and over for 单曲循环.
// The page still fades out and pauses at the time when it can. "To the end of this piece" is this piece alone.
// Each entry is [piece, start, seconds to play or null for all of it].
function castRun(t, from) {
  if (sleepIndex === SLEEPS.length) return [[t, from, null]];
  if (!sleepAt) return null;
  const here = tracks.filter((x) => x.mood === t.mood);
  const i = here.indexOf(t);
  const run = [];
  let left = (sleepAt - Date.now()) / 1000;
  for (let k = 0; left > 0 && k < 200; k++) {
    if (loop === 'once' && i + k >= here.length) break;
    const x = loop === 'one' ? t : here[(i + k) % here.length];
    const start = k ? 0 : from;
    // Durations are to the second: each is counted half a second short, so the speaker stops late rather than early.
    const length = x.duration_s - 0.5 - start;
    run.push([x, start, length > left ? Math.ceil(left) : null]);
    left -= length;
  }
  return run;
}

function castRequest(t, from, run) {
  const here = tracks.filter((x) => x.mood === t.mood);
  const art = castRemoteUrl('icons/icon-512.png');
  const album = '静听 · ' + MOODS.find((m) => m.key === t.mood).name;
  const items = (run || here.map((x) => [x, 0, null])).map(([x, start, length]) => {
    const meta = new chrome.cast.media.MusicTrackMediaMetadata();
    meta.title = x.title_zh;
    meta.composer = x.composer_zh;
    meta.artist = x.performer;
    meta.albumName = album;
    meta.trackNumber = here.indexOf(x) + 1;
    meta.images = [lean(new chrome.cast.Image(art))];
    const info = lean(new chrome.cast.media.MediaInfo(castRemoteUrl(x.file), 'audio/mp4'));
    info.metadata = meta;
    const item = lean(new chrome.cast.media.QueueItem(info));
    item.startTime = start;
    if (length) item.playbackDuration = length;
    return item;
  });
  const request = new chrome.cast.media.QueueLoadRequest(items);
  if (run) request.repeatMode = chrome.cast.media.RepeatMode.OFF;   // from the first item, at its startTime
  else {
    request.startIndex = here.indexOf(t);
    request.repeatMode = castRepeatMode();
    if (from > 0) request.currentTime = from;
  }
  return request;
}

// Empty fields are left out of what is sent: a message has a size limit, and a long timer makes a long queue.
function lean(o) {
  for (const k of Object.keys(o)) if (o[k] === null) delete o[k];
  return o;
}

function castRepeatMode() {
  const R = chrome.cast.media.RepeatMode;
  return loop === 'list' ? R.ALL : loop === 'one' ? R.SINGLE : R.OFF;
}

// What the speaker's queue has to be made for: the loop and the timer.
function castPlanKey() {
  return sleepIndex === SLEEPS.length ? 'end' : sleepAt ? 'at ' + sleepAt + ' ' + loop : 'free ' + loop;
}
function castFading() { return sleepAt > 0 && sleepAt - Date.now() < FADE_S * 1000; }

// Bring the speaker's queue into line with the loop and the timer. A change of loop with no timer, before or after,
// is sent as the queue's repeat. Anything else sends the queue again from where the speaker is, if it is playing
// (if paused, play sends it), and only a moment after the last press, so that stepping through the timer's choices
// does not restart the music at each one.
function castReplan(wait) {
  clearTimeout(remote.replan);
  const m = castMedia();
  const t = castTrack(m);
  if (!remote.on || remote.loading || !t || m.playerState === chrome.cast.media.PlayerState.IDLE) return;
  const want = castPlanKey();
  if (want === remote.plan) return;
  if (/^free/.test(want) && /^free/.test(remote.plan || '')) {
    m.queueSetRepeatMode(castRepeatMode(), () => { remote.plan = want; keep('plan', want); }, () => {});
    return;
  }
  if (!remote.playing) return;
  if (wait) { remote.replan = setTimeout(castReplan, wait); return; }
  castLoad(t, m.getEstimatedTime());
}
// The screen locked straight after a press: what is waiting is sent before the page is put to sleep.
document.addEventListener('visibilitychange', () => { if (document.hidden && remote.on) castReplan(); });
// The page may be put away for good from here on (closed, or discarded while in the background): the place is kept.
document.addEventListener('visibilitychange', () => { if (document.hidden) keepPlace(true); });
window.onpagehide = () => keepPlace(true);

// Play: carry on if the speaker holds a piece from here, queued for the loop and timer as they are now. Otherwise
// (nothing sent yet, the column played out, the loop or timer changed while paused, or a timer, which counts from
// now) send the column again from where the bar is.
function castPlay() {
  const m = castMedia();
  remote.hold = false;
  if (castTrack(m) && m.playerState !== chrome.cast.media.PlayerState.IDLE && remote.plan === castPlanKey() && !sleepAt) {
    remote.playing = true;
    m.play(new chrome.cast.media.PlayRequest(), () => {}, () => {});
    castSync();
    return;
  }
  const t = current || inMood()[0];
  if (!t) return;
  const at = remote.at;
  current = t;
  castLoad(t, at && at.id === t.id && at.time < t.duration_s - 2 ? at.time : 0);
  showNow();
  markCurrent();
}

// Pause, and put back the volume if the sleep timer had lowered it (only after the pause, so there is no swell).
function castPause() {
  const m = castMedia();
  remote.playing = false;
  if (remote.loading) remote.hold = true;   // the pause below reaches only the queue before the one on its way
  if (!castTrack(m)) { castUnfade(null); castSync(); return; }
  const back = () => castUnfade(m);
  m.pause(new chrome.cast.media.PauseRequest(), back, back);
  castSync();
}

function castDrag(part) {
  remote.dragging = true;
  $('timeNow').textContent = clock(remote.dur * part);
}

// A seek while a timer runs sends the queue again from there, so that the speaker's own stop keeps to the time.
function castSeek(time) {
  remote.dragging = false;
  if (current) remote.at = { id: current.id, time };
  const m = castMedia();
  const t = castTrack(m);
  if (t && m.playerState !== chrome.cast.media.PlayerState.IDLE) {
    if (sleepAt && remote.playing && !remote.loading) { castLoad(t, time); return; }
    castSeekTo(m, time);
  }
  castSync();
}

function castSeekTo(m, time) {
  const request = new chrome.cast.media.SeekRequest();
  request.currentTime = time;
  remote.seekTo = time;
  const done = () => { remote.seekTo = null; castSync(); };
  m.seek(request, done, done);
}

// The sleep timer while casting. The page's clock decides, as it does on the phone, and the speaker is told to
// pause. In the last 20 seconds its stream volume (that of this music only, not the speaker's own setting) is
// lowered a step each half second, then put back after the pause; a speaker that cannot set it just pauses at the
// time. "To the end of this piece" pauses in the last half second of it.
function castSleep(m) {
  if (sleepIndex === SLEEPS.length) {
    if (remote.playing && castTrack(m) && remote.dur && remote.dur - castTime() <= 0.6) stopSleep();
    return;
  }
  if (!sleepAt) return;
  const left = (sleepAt - Date.now()) / 1000;
  if (left <= 0) { stopSleep(); return; }
  if (left < FADE_S && remote.playing && castTrack(m)) castFade(m, left / FADE_S);
  else if (left >= FADE_S) castUnfade();
  showSleep();
}

function castFade(m, part) {
  if (remote.noFade || !m.supportsCommand(chrome.cast.media.MediaCommand.STREAM_VOLUME)) return;
  if (remote.fadeFrom === null) remote.fadeFrom = m.volume && m.volume.level != null ? m.volume.level : 1;
  const level = Math.round(remote.fadeFrom * part * 50) / 50;
  if (level === remote.sent) return;
  remote.sent = level;
  m.setVolume(new chrome.cast.media.VolumeRequest(new chrome.cast.Volume(level)), () => {}, () => { remote.noFade = true; });
}

// Put back the volume the timer lowered. With nothing to set it on (the queue has ended), or if the speaker will not
// take it, it is kept and put back on the next queue sent.
function castUnfade(m) {
  if (remote.fadeFrom === null) return;
  m = m || castMedia();
  if (!castTrack(m)) return;
  const level = remote.fadeFrom;
  remote.fadeFrom = null;
  remote.sent = null;
  const kept = () => { if (remote.fadeFrom === null) remote.fadeFrom = level; };
  m.setVolume(new chrome.cast.media.VolumeRequest(new chrome.cast.Volume(level)), () => {}, kept);
}

$('saveMood').onclick = saveMood;
// A held key presses once: a repeat would confirm a removal the listener did not choose.
$('saveMood').addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });

async function start() {
  try {
    const res = await fetch('data/catalog.json');
    tracks = await res.json();
  } catch (e) {
    $('tracks').innerHTML = '<li class="foot">曲目没能载入，请稍后再试。</li>';
    return;
  }
  if (!MOODS.some((m) => m.key === mood)) mood = 'focus';
  if (!LOOPS.some((l) => l.key === loop)) loop = 'list';
  renderMoods();
  showLoop();
  showSleep();
  const last = tracks.find((t) => t.id === keep('track'));
  // The piece is taken up where it was left (see resumeAt and the loadedmetadata listener). The bar shows that place
  // and the piece's length at once: timeupdate, which otherwise fills them in, waits for play.
  if (last) {
    current = last;
    const at = resumeAt(keep('place'), last);
    placeSaid = last.id + ' ' + at;   // an idle page put away does not write it again over another tab's
    if (at > 0) broke = { at, tries: 0, back: false, remembered: true };
    audio.src = castUrl(last.file);
    showNow();
    showTime(at, last.duration_s);
  }
  else if (inMood()[0]) {
    if (!('WebKitPlaybackTargetAvailabilityEvent' in window)) audio.preload = 'none';
    audio.src = castUrl(inMood()[0].file);
  }
  renderTracks();
  initCast();
  tidy();
}
start();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

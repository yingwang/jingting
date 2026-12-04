'use strict';

// The four columns, each a mood the music is chosen for.
const MOODS = [
  { key: 'focus', name: '专注', line: '平稳地流着，不抢你的注意力。' },
  { key: 'unwind', name: '放空', line: '温和的旋律，让绷着的神经松下来。' },
  { key: 'sleep', name: '入睡', line: '很慢、很轻，听着听着就睡了。' },
  { key: 'morning', name: '清晨', line: '安静里带一点亮，慢慢醒过来。' },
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
let sleepAt = 0;              // when the music stops by itself, ms since epoch; 0 when it does not
let sleepIndex = 0;
let saving = false;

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

function inMood() { return tracks.filter((t) => t.mood === mood); }

function renderMoods() {
  const nav = document.querySelector('.moods');
  nav.innerHTML = '';
  for (const m of MOODS) {
    const b = document.createElement('button');
    b.className = 'mood';
    b.type = 'button';
    b.role = 'tab';
    b.textContent = m.name;
    b.setAttribute('aria-selected', String(m.key === mood));
    b.onclick = () => { mood = m.key; keep('mood', mood); renderMoods(); renderTracks(); };
    nav.appendChild(b);
  }
  $('moodLine').textContent = MOODS.find((m) => m.key === mood).line;
}

function renderTracks() {
  const list = $('tracks');
  list.innerHTML = '';
  inMood().forEach((t, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'track' + (current && current.id === t.id ? ' on' : '');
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
  markSaved();
}

async function markSaved() {
  const button = $('saveMood');
  const here = inMood();
  if (!('caches' in window)) { button.hidden = true; return; }
  const cache = await caches.open(AUDIO_CACHE);
  let kept = 0;
  for (const t of here) {
    const hit = await cache.match(new URL(t.file, location.href).href);
    const row = document.querySelector('.track[data-id="' + t.id + '"]');
    if (row) row.classList.toggle('saved', !!hit);
    if (hit) kept++;
  }
  if (saving) return;
  const mb = Math.round(here.reduce((a, t) => a + (t.bytes || 0), 0) / 1048576);
  button.disabled = false;
  button.textContent = kept === here.length && here.length ? '已离线保存' : '离线保存这一栏（' + mb + ' MB）';
  button.dataset.all = String(kept === here.length && here.length > 0);
}

async function saveMood() {
  if (saving || !('caches' in window)) return;
  const button = $('saveMood');
  if (button.dataset.all === 'true') return;
  saving = true;
  button.disabled = true;
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
  const cache = await caches.open(AUDIO_CACHE);
  const here = inMood();
  let done = 0;
  for (const t of here) {
    const url = new URL(t.file, location.href).href;
    if (!(await cache.match(url))) {
      button.textContent = '正在保存 ' + (done + 1) + ' / ' + here.length;
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok && res.status === 200) await cache.put(url, res);
      } catch (e) { /* offline or full: the rest stay unsaved, and can be saved later */ }
    }
    done++;
    markSaved();
  }
  saving = false;
  markSaved();
}

function play(t) {
  current = t;
  keep('track', t.id);
  audio.src = t.file;
  audio.play().catch(() => {});
  showNow();
  renderTracks();
}

function showNow() {
  if (!current) return;
  $('player').hidden = false;
  $('nowTitle').textContent = current.title_zh;
  $('nowSub').textContent = current.composer_zh + ' · ' + current.performer;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: current.title_zh,
      artist: current.composer_zh,
      album: '静听 · ' + MOODS.find((m) => m.key === current.mood).name,
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
}

function step(by) {
  if (!current) return;
  const here = tracks.filter((t) => t.mood === current.mood);
  const i = here.findIndex((t) => t.id === current.id);
  const n = i + by;
  if (n >= here.length) { if (loop === 'list') play(here[0]); return; }
  if (n < 0) { play(here[here.length - 1]); return; }
  play(here[n]);
}

audio.addEventListener('ended', () => {
  if (sleepIndex === SLEEPS.length) { stopSleep(); return; }   // "to the end of this piece"
  if (loop === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (loop === 'once') {
    const here = tracks.filter((t) => t.mood === current.mood);
    if (here[here.length - 1].id === current.id) return;
  }
  step(1);
});
audio.addEventListener('play', () => $('player').classList.add('playing'));
audio.addEventListener('pause', () => $('player').classList.remove('playing'));
audio.addEventListener('timeupdate', () => {
  $('timeNow').textContent = clock(audio.currentTime);
  $('timeAll').textContent = clock(audio.duration || (current && current.duration_s));
  if (audio.duration) $('seek').value = String(Math.round(1000 * audio.currentTime / audio.duration));
  sleepTick();
});
$('seek').addEventListener('input', (e) => {
  if (audio.duration) audio.currentTime = audio.duration * Number(e.target.value) / 1000;
});
$('play').onclick = () => {
  if (!current) { const first = inMood()[0]; if (first) play(first); return; }
  if (audio.paused) audio.play(); else audio.pause();
};
$('prev').onclick = () => { if (audio.currentTime > 5) audio.currentTime = 0; else step(-1); };
$('next').onclick = () => step(1);

function showLoop() { $('loop').textContent = LOOPS.find((l) => l.key === loop).label; }
$('loop').onclick = () => {
  const i = LOOPS.findIndex((l) => l.key === loop);
  loop = LOOPS[(i + 1) % LOOPS.length].key;
  keep('loop', loop);
  showLoop();
};

// The sleep timer: 15, 30, 45 or 60 minutes, or to the end of this piece; the last seconds fade out.
function showSleep() {
  const b = $('sleep');
  b.classList.toggle('on', sleepIndex > 0);
  if (sleepIndex === 0) b.textContent = '定时关闭';
  else if (sleepIndex === SLEEPS.length) b.textContent = '本曲放完';
  else b.textContent = clock(Math.max(0, (sleepAt - Date.now()) / 1000)).replace(/:\d\d$/, '') + ' 分后关';
}
$('sleep').onclick = () => {
  sleepIndex = (sleepIndex + 1) % (SLEEPS.length + 1);
  sleepAt = sleepIndex > 0 && sleepIndex < SLEEPS.length ? Date.now() + SLEEPS[sleepIndex] * 60000 : 0;
  audio.volume = 1;
  showSleep();
};
function sleepTick() {
  if (!sleepAt) return;
  const left = (sleepAt - Date.now()) / 1000;
  if (left <= 0) { stopSleep(); return; }
  audio.volume = left < FADE_S ? Math.max(0, left / FADE_S) : 1;
  showSleep();
}
function stopSleep() {
  audio.pause();
  audio.volume = 1;
  sleepAt = 0;
  sleepIndex = 0;
  showSleep();
}
setInterval(() => { if (sleepAt && audio.paused) showSleep(); }, 30000);

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
  navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
}

$('saveMood').onclick = saveMood;

async function start() {
  try {
    const res = await fetch('data/catalog.json');
    tracks = await res.json();
  } catch (e) {
    $('tracks').innerHTML = '<li class="foot">曲目没能载入，请稍后再试。</li>';
    return;
  }
  if (!MOODS.some((m) => m.key === mood)) mood = 'focus';
  renderMoods();
  showLoop();
  showSleep();
  const last = tracks.find((t) => t.id === keep('track'));
  if (last) { current = last; audio.src = last.file; showNow(); }
  renderTracks();
}
start();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

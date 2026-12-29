// The story page: one picture is built up from a single line while the reader
// scrolls, and then the whole animation plays.

import { loadPack, decodeFrame, contentIndex } from './webgl2/pack.js';
import { TraceRenderer } from './webgl2/renderer.js';
import { drawnOf, edgeAt, mixPicture, ranked } from './ingredients.js';
import { cropFrame } from './stages.js';
import { loadFootage } from './footage.js';
import { loud, busy } from './story/loudness.js';
import { items, addItem, updateItem, removeItem, percent, amount, changes } from './loading.js';

const FPS = 60000 / 1001, LAST = 539;
const HERO = 421;                                // the picture that is built up: web/data/hero.bin
const LINES = 685;                               // in that picture
const TRACED = 8;                                // the first lines, counted from 0, that are shown being traced
const PAGES = 45;                                // pictures that the reader turns by scrolling, before they run by themselves
const EASE_MS = 90;                              // how far the picture lags behind the scroll, so that a mouse wheel doesn't make it jump
const INTRO_MS = 2200;                           // the first line draws itself
const SLOW_MS = 24, VERY_SLOW_MS = 32;           // draw smaller when ticks take longer than this on average, twice in a row or once,
const SAMPLE_MS = 700, WARM_UP = 5;              // measured over this long, after this many ticks at a new size
const $ = (id) => document.getElementById(id);
const one = (q, el = document) => el.querySelector(q);
const forced = +new URLSearchParams(location.search).get('scale');   // ?scale=1..4 for pictures of the page: always draw at this scale
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
/** The part of p between a and b, as 0..1. */
const part = (p, a, b) => clamp01((p - a) / (b - a));

let canvas = $('c');
const stage = $('stage'), pictures = document.querySelectorAll('.picture'), button = $('play'), listen = $('listen'), sound = $('sound');
const track = one('.track'), pane = one('.pane'), clipScreen = one('.screen'), besides = one('.before', pane);
const video = $('video'), moving = $('moving'), points = $('points'), dots = points.firstElementChild, close = $('close'), closeUps = [...close.children];
const edge = $('edge'), reel = $('reel'), playhead = one('i', reel), recipe = $('recipe');

// ---- the camera. Each step looks at a place (x, y in 960x540 px) from some distance, and puts it `at`
// this share of the screen's height. Zoom 1 covers the screen; 'fit' shows the picture's whole width.
const WIDE = {
  line: [1.15, 480, 262], video: [1, 480, 262], blur: [4.8, 562, 246], trace: [2, 545, 245], lines: [1, 480, 262], width: [1.7, 590, 245], light: [1.7, 590, 245],
  jagged: [4.8, 562, 246], soft: [4.8, 562, 246], crisp: [4.8, 562, 246], colour: [1.15, 480, 255], red: [1.15, 480, 255],
  haze: [1.7, 420, 225], sharp: [4.8, 562, 246], motion: [1, 480, 262], sound: [1, 480, 262], window: [2.2, 480, 262], end: [1, 480, 262],
};
const TALL = {
  line: [1, 480, 262], video: ['fit', 480, 262], blur: [3.6, 545, 225, 0.32], trace: [1.2, 552, 245], lines: [1, 480, 262], width: [1.25, 562, 245], light: [1.25, 562, 245],
  jagged: [3.6, 545, 225, 0.29], soft: [3.6, 545, 225, 0.29], crisp: [3.6, 545, 225, 0.29], colour: [1, 510, 250], red: [1, 510, 250],
  haze: [1, 430, 225], sharp: [3.6, 545, 225, 0.32], motion: [1, 480, 262], sound: [1, 480, 262], window: [1.5, 480, 262], end: ['fit', 480, 262, 0.32],
};
const LIVE_ZOOM = 1.6;                           // the canvas is drawn sharp enough for this

/** The steps in the order of the page, each with where it begins and ends on it. */
const steps = [...document.querySelectorAll('[data-step]')].map((el) => ({ el, name: el.dataset.step, cap: one('.cap', el), from: 0, to: 1 }));
const indexOf = (name) => steps.findIndex((s) => s.name === name);
let width = 1, height = 1, cover = 1, tall = false;

function measure() {
  width = stage.clientWidth;
  height = stage.clientHeight;
  cover = Math.max(width / 960, height / 540);   // screen px per px of the 960x540 picture at zoom 1
  tall = width < height;
  const h = innerHeight;
  for (const s of steps) {
    const top = s.el.offsetTop, tallness = s.el.offsetHeight;
    s.top = top;
    s.bottom = top + tallness;
    // From when its text comes to rest until it leaves.
    s.from = top - 0.4 * h;
    s.to = top + tallness - h - 0.05 * h;
    if (s.name === 'end') s.to = s.from + 0.8 * h;
  }
  clipScreen.style.width = `${width}px`;
  paneWidth = pane.offsetWidth;
  paneTags = besides.offsetWidth + 24;
}
let paneWidth = 0, paneTags = 0;

/** Progress through a step at scroll position y: 0 before it, 1 after it. */
function progress(name, y) {
  const s = steps[indexOf(name)];
  return s ? part(y, s.from, s.to) : 0;
}

function cameraAt(y) {
  const set = tall ? TALL : WIDE;
  const place = (name) => {
    const [zoom, x, py, at = tall ? 0.4 : 0.44] = set[name];
    return { zoom: zoom === 'fit' ? width / 960 / cover : zoom, x, y: py, at };
  };
  let cam = place('line');
  for (const s of steps.slice(1)) {
    const p = part(y, s.from, s.from + (s.to - s.from) * 0.34);
    if (p <= 0) break;
    const next = place(s.name), t = calm ? 1 : smooth(p);
    cam = { zoom: cam.zoom * (next.zoom / cam.zoom) ** t, x: mix(cam.x, next.x, t), y: mix(cam.y, next.y, t), at: mix(cam.at, next.at, t) };
  }
  return cam;
}

// ---- what is on screen
const off = new Set();                           // ingredients that the reader has switched off at the end
let hero = null, pack = null, heroPoints = [];
let intro = calm ? 1 : 0, eased = scrollY, view = null, playingAllowed = !calm, clipReady = false;
let clock = contentIndex(HERO) * 1000 / FPS, frame = HERO, playing = false;

/** Everything that follows from the scroll position. */
function lookAt(y) {
  const at = (name) => progress(name, y), sweep = (name) => part(at(name), 0.36, 0.92);
  const cam = cameraAt(y), scale = cover * cam.zoom;
  const shown = [cam.x - width / 2 / scale, cam.x + width / 2 / scale];
  const lines = at('lines'), trace = at('trace');
  const mixed = {
    lines: lines >= 0.9 ? Infinity : trace > 0 ? mix(1 + (TRACED - 1) * part(trace, 0.36, 0.9), LINES, part(lines, 0.05, 0.9) ** 2.6) : 1,
    width: sweep('width'), light: sweep('light'), colour: sweep('colour'), haze: sweep('haze'), first: trace > 0 ? part(lines, 0, 0.3) : smooth(intro) * (1 - part(at('video'), 0.05, 0.3)),
  };
  const atEnd = at('end') > 0.3;
  if (atEnd && off.size) {
    if (off.has('lines')) mixed.lines = 1;
    for (const k of ['width', 'light', 'colour', 'haze']) if (off.has(k)) mixed[k] = 0;
  }
  const motion = at('motion'), turned = part(motion, 0.12, 0.6);
  return { y, cam, scale, shown, mixed, atEnd, at, sweep, turned, runs: motion > 0.62 && !(atEnd && off.has('motion')) };
}

/** Place all that isn't drawn by WebGL. */
function arrange() {
  const { cam, scale, shown, mixed, at, sweep, turned } = view;
  const move = `translate(-50%, -50%) translate(${(480 - cam.x) * scale}px, ${(cam.at - 0.5) * height + (270 - cam.y) * scale}px) scale(${cam.zoom})`;
  for (const p of pictures) p.style.transform = move;

  // The video that the line was traced from, and the points on the line.
  const trace = at('trace'), lines = at('lines'), film = at('video'), blur = at('blur');
  // It runs, and then stands still at the picture that will be built up.
  const runs = film > 0.12 && film < 0.98 && !calm;
  moving.style.opacity = runs ? part(film, 0.12, 0.35) : 0;
  if (runs && moving.paused) moving.play().catch(() => {});   // a phone that saves power may not: then the still does
  else if (!runs && !moving.paused) moving.pause();
  const still = calm || (moving.paused && moving.readyState < 2) ? part(film, 0.12, 0.35) : part(film, 0.8, 0.95);
  video.style.opacity = still * mix(1, 0.6, part(trace, 0.15, 0.4)) * (1 - part(lines, 0.05, 0.4));
  video.classList.toggle('under', trace > 0.1 && lines < 1);
  // Once more at the end of the building, for the comparison.
  const last = at('sharp');
  if (lines >= 1) video.style.opacity = last < 0.92 ? part(last, 0.1, 0.3) : 0;
  // As many points of each line as mixPicture() draws of it.
  const some = heroPoints.map((line, i) => line.slice(0, Math.ceil(line.length * drawnOf(i + 1, Math.min(TRACED, mixed.lines))))), count = some.reduce((n, line) => n + line.length, 0);
  if (dots.dataset.count !== `${count}`) {
    dots.dataset.count = count;
    dots.setAttribute('d', some.flat().map(([x, y]) => `M${x} ${y}h0`).join(''));
    if (heroPoints.length && lines < 0.3) write($('point-count'), count);
  }
  dots.style.strokeWidth = (tall ? 4.5 : 5) / scale;
  points.style.opacity = 1 - part(lines, 0.02, 0.2);
  write($('line-count'), Math.min(LINES, Math.floor(mixed.lines === Infinity || off.size ? LINES : mixed.lines)));

  // The close-up: three versions, one over the other.
  const left = 460, right = 740, names = ['jagged', 'soft', 'crisp', 'sharp'], again = at('haze') > 0.5, leaving = part(at(again ? 'motion' : 'colour'), 0, 0.06);
  close.style.visibility = at(again ? 'sharp' : 'jagged') > 0.3 && leaving < 1 ? 'visible' : 'hidden';
  close.style.opacity = 1 - leaving;
  closeUps.forEach((img, i) => {
    const x = Math.min(right, Math.max(left, edgeAt(sweep(names[i]), shown)));
    img.style.visibility = again === (names[i] === 'sharp') ? '' : 'hidden';
    img.style.clipPath = `inset(0 ${100 * (right - x) / (right - left)}% 0 0)`;
  });

  // The edge along which the current step comes in.
  const LABELS = { width: ['Thick and faint', 'All alike'], light: ['Light', 'No light'], jagged: ['First try', ''], soft: ['Smooth', 'Jagged'], crisp: ['Crisp', 'Too soft'], colour: ['Green', 'Grey'], haze: ['Haze', 'No haze'], sharp: ['Redrawn', 'The video'] };
  const sweeping = Object.keys(LABELS).find((name) => { const s = sweep(name); return s > 0 && s < 1; });
  edge.style.visibility = sweeping ? 'visible' : 'hidden';
  if (sweeping) {
    edge.style.transform = `translateX(${Math.round(sweep(sweeping) * width)}px)`;
    LABELS[sweeping].forEach((text, i) => { if (edge.children[i].textContent !== text) edge.children[i].textContent = text; });
  }

  // The compression test, over a darker picture.
  const red = at('red'), haze = at('haze');
  stage.style.opacity = 1 - 0.8 * part(red, 0.02, 0.15) * (1 - part(haze, 0, 0.12));
  document.querySelectorAll('.test li').forEach((li, i) => li.classList.toggle('in', red > 0.12 + 0.22 * i));

  // The strip of 270 pictures.
  const motion = at('motion'), heard = part(at('sound'), 0.1, 0.45) * (1 - part(at('window'), 0, 0.1));
  reel.style.opacity = motion > 0.05 && at('window') < 0.06 ? 1 : 0;
  reel.classList.toggle('heard', heard > 0.5);
  for (const path of reel.querySelectorAll('path')) path.style.transform = `scaleY(${mix(0.08, 1, heard)})`;

  // The window onto the original clip.
  const share = part(at('window'), 0.3, 1), outside = paneWidth + paneTags;
  track.style.visibility = clipReady ? 'visible' : '';   // from then on it waits outside the screen, which is smoother than appearing
  const x = Math.round(-outside + (width + outside + paneTags) * share);
  pane.style.transform = `translateX(${x}px)`;
  clipScreen.style.transform = `translateX(${-x}px)`;

  // Texts give way to each other.
  const h = innerHeight;
  for (const { cap, top, bottom } of steps) {
    if (!cap) continue;
    const show = part(top - scrollY, 0.3 * h, 0.04 * h) * part(bottom - h - scrollY, -0.28 * h, -0.02 * h);
    cap.style.opacity = show;
    cap.style.visibility = show ? 'visible' : 'hidden';
  }
  const has = { lines: mixed.lines > 1, width: mixed.width > 0, light: mixed.light > 0, colour: mixed.colour > 0, haze: mixed.haze > 0, motion: turned > 0, sound: !sound.paused };
  for (const li of recipe.children) li.classList.toggle('in', !!has[li.dataset.name]);
  recipe.style.opacity = at('end') > 0.6 ? 0 : 1;
  button.hidden = !pack || motion < 0.62;
}
function write(el, text) {
  if (el.textContent === `${text}`) return;
  el.textContent = text;
  el.dataset.text = text;
}
function movePlayhead() { playhead.style.transform = `translateX(${100 * (contentIndex(frame) - 1) / 540}%)`; }

const NAMES = { lines: 'Lines', width: 'Width', light: 'Light', colour: 'Colour', haze: 'Haze', motion: 'Motion', sound: 'Sound' };
recipe.append(...Object.entries(NAMES).map(([name, text]) => Object.assign(document.createElement('li'), { textContent: text })).map((li, i) => { li.dataset.name = Object.keys(NAMES)[i]; return li; }));
one('.loud', reel).setAttribute('d', loud.map((v, i) => `M${2 * i + 1} 50v${-(4 + v * 0.45).toFixed(1)}`).join(''));
one('.busy', reel).setAttribute('d', busy.map((v, i) => `M${2 * i + 1} 50v${(4 + v * 0.45).toFixed(1)}`).join(''));

// ---- what is loading
const loading = $('loading'), downloads = $('downloads');
/** One line per download: its name, how much has arrived, and a bar. */
function listItems() {
  $('items').replaceChildren(...items.map((item) => {
    const line = document.createElement('li'), size = document.createElement('span'), bar = document.createElement('i');
    size.textContent = amount(item);
    const share = item.state === 'done' ? 1 : item.total ? item.loaded / item.total : 0;
    bar.style.setProperty('--share', `${100 * share}%`);
    line.append(item.name, size, bar);
    return line;
  }));
}
/** Once all is loaded, only a list that is open stays, until it is closed. */
const tidy = () => { downloads.hidden = percent() === 100 && !downloads.open; };
downloads.addEventListener('toggle', tidy);
changes.addEventListener('change', () => {
  const text = `Loading ${percent()}%`;
  if (loading.textContent !== text) loading.textContent = text;
  listItems();
  tidy();
});
const traces = addItem('Waveform lines'), original = addItem('Original clip', 2_910_644);   // web/original.mp4: added now, so that the percentage doesn't drop later

// ---- drawing
let renderer = null, footage = null, near = false;
let shown = null, ready = null;                  // pictures, see wanted(): on screen, and prepared for the next change
const most = { whole: matchMedia('(pointer: coarse)').matches ? 2 : 4, slice: 4 };   // largest scales to draw at
const settled = {};                              // parts that a smaller size doesn't speed up
let first = null, scale = 0, cut = 'whole';      // first: { scale, ms } when it was first too slow
let ticks = -WARM_UP, spent = 0, slow = 0;

const has = (i) => pack && pack.has(contentIndex(Math.min(LAST, i)));
const decode = (c) => (c === HERO ? hero : decodeFrame(pack, c));

/** The picture to draw for content c in the current view. `best`: at the full size, however long it takes. */
function wanted(c, best = false) {
  // A phone held upright shows a slice of the picture, so it can draw that in 4K.
  const slice = Math.min(960, 2 * (Math.ceil(width / 2 / cover / 20) * 20 + 40));
  const { cam, scale: s, shown: [left, right], mixed } = view;
  const sliced = cam.zoom >= 1 && slice < 720, cut = sliced ? 'slice' : 'whole';
  const fitting = Math.min(4, Math.ceil(960 * cover * devicePixelRatio * (cam.zoom < 1 ? cam.zoom : LIVE_ZOOM) / 1100));
  const half = sliced ? slice / 2 : Math.min(480, Math.ceil((Math.abs(cam.x - 480) + width / 2 / s) / 40) * 40 + 40);
  // Only a sweep depends on how much is on screen.
  const sweeps = ['width', 'light', 'colour', 'haze'].some((k) => mixed[k] > 0 && mixed[k] < 1);
  return { c, cut, width: sliced ? slice : 960, scale: forced || Math.min(best ? (cut === 'whole' && most.coarse ? 2 : 4) : most[cut], fitting), half,
    mix: JSON.stringify(mixed) + (sweeps ? `${left.toFixed(1)} ${right.toFixed(1)}` : '') };
}
most.coarse = matchMedia('(pointer: coarse)').matches;
/** Whether p is good enough for what is wanted: the same, except that it may be wider. */
const serves = (p, q) => p && p.c === q.c && p.mix === q.mix && p.width === q.width && p.scale === q.scale && p.half >= q.half;

function prepare(p) {
  renderer.setScale(p.scale, p.width);
  renderer.prepare(cropFrame(mixPicture(decode(p.c), view.mixed, view.shown), 480 - p.half - 1, 480 + p.half + 1));
  ready = p;
}
function present() {
  const p = ready;
  ready = null;
  if (!shown || p.scale !== shown.scale || p.width !== shown.width) {
    canvas.style.width = `${p.width / 9.6}%`;
    if (p.cut !== cut) { first = null; slow = 0; }
    cut = p.cut;
    scale = p.scale;
    restartTiming();
  }
  renderer.present();
  if (!shown) { document.body.classList.add('drawn'); performance.mark('first picture'); renderer.warmUp(); renderer.splitLight(); }
  shown = p;
  showClip();
}
/**
 * Draw the current picture, if it isn't on screen yet. While playing, a picture stays for two
 * screen updates and drawing one can take longer than one update, so the first half of the
 * work on the next one is done an update early, when there is nothing else to draw.
 */
function draw(best) {
  if (!renderer || !hero) return;
  const p = wanted(contentIndex(frame), best);
  if (p.c !== HERO && !has(frame)) return;
  if (serves(shown, p)) {
    if (!playing || ready) return;
    const next = contentIndex(following());
    if (next === HERO || has(next)) prepare(wanted(next));
    return;
  }
  if (!serves(ready, p)) prepare(p);
  present();
}
const following = () => (frame + 2 > LAST ? 0 : frame + 2);
function restartTiming() { ticks = -WARM_UP; spent = 0; }
/** Draw smaller while ticks are slow. */
function adjust(ms) {
  slow = ms > SLOW_MS ? slow + 1 : 0;
  if (settled[cut] || !slow || (slow < 2 && ms <= VERY_SLOW_MS)) return;   // one hiccup isn't a slow phone
  slow = 0;
  first ??= { scale, ms };
  if (scale > 1) most[cut] = scale - 1;
  else if (first.scale > 1 && ms > 0.8 * first.ms) {
    // Size made no difference, as when a phone saves power at 30 ticks a second.
    most[cut] = first.scale;
    settled[cut] = true;
  }
}
// The window onto the original clip shows the drawing's own picture, whenever
// that changes. Content c is drawing (c - 1) / 2 of the clip (reference/README.md).
function showClip() {
  if (footage && near && shown) footage.show((shown.c - 1) / 2);
}

// ---- the clock of it all: runs while something moves
let running = false, last = 0, rest = 0, wasRunning = false;
function wake() {
  if (running) return;
  running = true;
  clearTimeout(rest);
  last = performance.now();
  restartTiming();
  requestAnimationFrame(tick);
}
function tick(now) {
  const dt = Math.max(0, now - last);
  last = now;
  const gap = scrollY - eased;
  eased = calm || Math.abs(gap) < 0.5 || Math.abs(gap) > 4 * innerHeight ? scrollY : eased + gap * (1 - Math.exp(-dt / EASE_MS));
  if (hero && renderer && intro < 1) intro = Math.min(1, intro + Math.min(dt, 50) / INTRO_MS);
  view = lookAt(eased);
  playing = view.runs && playingAllowed && !!pack;
  if (playing) {
    if (!sound.paused && sound.currentTime > 0) {
      // Player frame i starts one frame after the clip's (reference/README.md).
      const heard = sound.currentTime * 1000 + 1000 / FPS;
      clock = Math.abs(clock + dt - heard) > 60 ? heard : clock + dt + (heard - clock - dt) * 0.05;
    } else clock += Math.min(dt, 1000);
    clock %= (LAST + 1) / FPS * 1000;
    const next = Math.floor(clock * FPS / 1000);
    if (has(next)) frame = next;                 // still downloading: hold the picture
    if (!wasRunning) performance.mark('playing');   // read by tests/phone
  } else if (!view.runs) {
    // Turned by the scroll, from the picture that was built up; at the end that one stands still again.
    const c = view.atEnd ? HERO : HERO + 2 * Math.round(PAGES * view.turned);
    if (c === HERO || has(c)) frame = c;
    clock = frame * 1000 / FPS;
  }
  wasRunning = playing;
  arrange();
  movePlayhead();
  if (++ticks > 0) spent += dt;
  if (spent > SAMPLE_MS && ticks >= 5) { adjust(spent / ticks); restartTiming(); }
  if (playing || eased !== scrollY || (intro < 1 && hero && renderer)) requestAnimationFrame(tick);
  else {
    running = false;
  }
  draw();
  // Standing still, there is time for the full size.
  if (!running && shown && wanted(contentIndex(frame), true).scale !== shown.scale) rest = setTimeout(() => { if (!running) draw(true); }, 250);
}
addEventListener('scroll', wake, { passive: true });
addEventListener('resize', () => { measure(); wake(); });
document.addEventListener('visibilitychange', () => {
  last = performance.now();
  restartTiming();
  if (document.hidden && !sound.paused) sound.pause();
});
new ResizeObserver(() => { measure(); wake(); }).observe(one('main'));   // fonts arriving
measure();
eased = scrollY;
view = lookAt(eased);
arrange();

// ---- controls
function label() {
  button.textContent = playingAllowed ? 'Pause' : 'Play';
  listen.textContent = sound.paused ? 'Turn the sound on' : 'Turn the sound off';
  for (const b of $('switches').children) b.setAttribute('aria-pressed', b.dataset.name === 'sound' ? !sound.paused : !off.has(b.dataset.name));
}
function toggleSound() {
  if (!sound.paused) { sound.pause(); return; }
  playingAllowed = true;
  off.delete('motion');
  sound.currentTime = Math.max(0, clock / 1000 - 1 / FPS);
  sound.play().catch(() => label());
}
// The committed clip with its sound is next to the page once built, and one folder up in the repository.
sound.addEventListener('error', () => { sound.src = '../reference/teaser-waveform-audio.mp4'; toggleSound(); }, { once: true });
for (const name of ['play', 'pause']) sound.addEventListener(name, () => { label(); wake(); });
listen.onclick = toggleSound;
button.onclick = () => { playingAllowed = !playingAllowed; if (!playingAllowed) sound.pause(); label(); wake(); };
$('switches').append(...Object.entries(NAMES).map(([name, text]) => {
  const b = document.createElement('button');
  b.textContent = text;
  b.dataset.name = name;
  b.onclick = () => {
    if (name === 'sound') return toggleSound();
    if (!off.delete(name)) off.add(name);
    if (name === 'motion' && off.has(name)) sound.pause();
    label();
    wake();
  };
  return b;
}));
label();

async function start() {
  renderer = new TraceRenderer(canvas);
  // Phones can take the graphics context away when memory runs short. Carry on
  // at a lower resolution with a new canvas, since the old one may never recover.
  let losses = 0;
  function onLost() {
    renderer = null;
    const fresh = canvas.cloneNode();
    canvas.replaceWith(fresh);
    canvas = fresh;
    setTimeout(() => {
      try {
        if (++losses > 3) throw new Error('graphics context lost too often');
        for (const p of ['whole', 'slice']) most[p] = Math.max(1, Math.min(most[p], scale) - 1);
        renderer = new TraceRenderer(canvas);
        canvas.addEventListener('webglcontextlost', onLost, { once: true });
        shown = ready = null;
        wake();
      } catch (e) { showStill(e); }
    }, 300);
  }
  canvas.addEventListener('webglcontextlost', onLost, { once: true });

  const small = await loadPack(window.heroResponse, () => {}, window.heroWorker);
  await small.whole;
  const picture = decodeFrame(small, HERO), { n, x, y } = small.byC.get(HERO).data;
  heroPoints = ranked(picture).slice(1, TRACED).map(({ k }) => {
    const from = n.slice(0, k).reduce((a, v) => a + v, 0);
    return Array.from({ length: n[k] }, (_, i) => [x[from + i], y[from + i]].map((v) => +(v / small.meta.q_scale - small.meta.q_off).toFixed(2)));
  });
  hero = picture;
  wake();

  const whole = await loadPack(window.tracesResponse, (p) => {
    pack = p;
    updateItem(traces, { state: 'loading', loaded: Math.round(p.progress * p.size), total: p.size });
  }, window.tracesWorker);
  await whole.whole;
  updateItem(traces, { state: 'done' });
  wake();
  if (indexOf('window') < 0) return;
  // Only now, so that the clip doesn't hold up the page's own download.
  try {
    new IntersectionObserver(([e]) => { near = e.isIntersecting; showClip(); }, { rootMargin: '60% 0px' }).observe(steps[indexOf('window')].el);
    footage = await loadFootage('original.mp4', $('clip'), {
      onProgress: (loaded) => updateItem(original, { state: 'loading', loaded }),
      onFirst: () => { clipReady = true; arrange(); },
      onFail: leaveOutClip,
    });
    updateItem(original, { state: 'done' });
    // Start the decoder now, and not when the window comes in.
    footage.show((contentIndex(frame) - 1) / 2);
  } catch (e) { console.error(e); leaveOutClip(); }
}

/** Leave out the window onto the clip. */
function leaveOutClip() {
  const i = indexOf('window');
  if (i >= 0) steps.splice(i, 1)[0].el.remove();
  track.remove();
  removeItem(original);
  measure();
  wake();
}
if (!('VideoDecoder' in window)) leaveOutClip();

// Without WebGL2 or the traces, the story still reads over a still picture.
function showStill(e) {
  console.error(e);
  renderer = null;
  updateItem(traces, { state: 'failed' });
  document.body.classList.remove('drawn');
  document.body.classList.add('still');
  leaveOutClip();                                // nothing to compare the original with
}
start().catch(showStill);

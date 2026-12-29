// "Find the ghost": the page's scroll drives one picture that stays put. KEYS says what it
// shows at each place in the story; everything between two keys is blended.
import { loadPack, decodeFrame, contentIndex } from './webgl2/pack.js';
import { TraceRenderer } from './webgl2/renderer.js';
import { stageFrame, cropFrame } from './stages.js';
import { loadFootage } from './footage.js';
import { ghostX, loadShares, dimOthers, traceStrands } from './ghost.js';
import { items, addItem, updateItem, removeItem, percent, amount, changes } from './loading.js';

const FPS = 30000 / 1001, LAST = 269;            // drawings a second, last drawing
const FIRST = 15;                                // drawings to download before playing starts
const SLOW_MS = 24, SAMPLE_MS = 700, WARM_UP = 5;   // draw smaller when ticks take longer than this, on average over that long, twice
const REST = 0.72;                               // a beat starts when its top is this far down the screen, about where its caption comes to rest
const REWIND = 5;                                // most drawings per tick that a scrubbed picture moves
const HELD = 210;                                // the drawing that the making-of is about
const $ = (id) => document.getElementById(id);
const stage = $('stage'), picture = $('picture'), button = $('play'), find = $('find');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
let canvas = $('c');

// d       drawing, or loop: [from, to] to play at its own speed
// units   height of the picture that fills the screen, in px of 960x540; 0 for the opening's view
// x, y    middle of the view; x null follows the ghost
// others  brightness of all that isn't the ghost
// trace, glow   how far the curves are traced and lit
// clip, jagged, soft   [from, to]: what is laid over the drawing between those shares of the screen's width
const HEAD = { x: 392, y: 190, units: 250 }, FOOT = { x: 385, y: 372, units: 250 }, BODY = { x: null, y: 330, units: 560 };
const MUSH = 40, MUSH_AT = [402, 183];              // the drawing and the place that show how coarse the video is
const BASE = { d: HELD, x: 480, y: 270, units: 0, others: 1, trace: 1, glow: 1, clip: [0, 0], jagged: [0, 0], soft: [0, 0], blur: 0, shade: 0, dim: 1 };
const ALL = [0, 1];
const PASS = [146, 246], WHOLE = [0, LAST];
// [beat, place in it from 0 to 1, what changes from the key before]
const KEYS = [
  ['top', 0, { loop: WHOLE }],
  ['raw', -0.25, {}],
  ['raw', -0.24, { loop: null, d: MUSH, blur: 1, clip: ALL }, 'cut'],
  ['raw', 0, {}],
  ['raw', 0.55, { units: 60, x: MUSH_AT[0], y: MUSH_AT[1], shade: 1 }],
  ['raw', 0.8, {}],
  ['redraw', -0.05, { units: 190, y: 215 }],
  ['redraw', 0.4, { clip: [1, 1], blur: 0 }],
  ['redraw', 0.9, { units: 0, x: 480, y: 270, shade: 0, clip: [0, 0] }],
  ['miss', -0.2, { loop: PASS }],
  ['miss', 0.75, {}],
  ['slow', -0.05, { loop: null, d: 176, x: 614, others: 1 }],
  ['slow', 0.45, { d: 186, others: 0.5, ...BODY, units: 640 }],
  ['there', -0.05, { d: 200, others: 0.05, units: 520, y: 310 }],
  ['there', 0.7, {}],
  // It flares in drawings 200, 210, 221 and 231, so the walk lingers there.
  ['walk', 0, { ...BODY }],
  ['walk', 0.16, { d: 209 }],
  ['walk', 0.28, { d: 211 }],
  ['walk', 0.44, { d: 220 }],
  ['walk', 0.56, { d: 222 }],
  ['walk', 0.7, { d: 230 }],
  ['walk', 0.8, { d: 232 }],
  ['walk', 0.93, { d: 236 }],
  ['tangle', 0, { d: HELD, blur: 1, others: 0.02, units: 420, x: 392, y: 262, shade: 1 }],
  ['tangle', 0.25, {}],
  ['tangle', 0.65, { others: 1 }],
  ['tangle', 0.92, { ...HEAD }],
  ['trace', 0, { clip: ALL, trace: 0, glow: 0, blur: 0 }, 'cut'],
  ['trace', 0.1, {}],
  ['trace', 0.85, { trace: 1, veil: 0.22 }],
  ['light', 0, { veil: 0 }],
  ['light', 0.75, { glow: 1 }],
  ['sharp', 0, { veil: 1, clip: [1, 1] }, 'cut'],
  ['sharp', 0.25, { units: 150, x: 400, y: 160, clip: [0.5, 1] }],
  ['sharp', 0.6, {}],
  ['sharp', 0.9, { ...HEAD, clip: [1, 1] }],
  ['first', -0.12, { clip: [0, 0] }, 'cut'],
  ['first', 0.15, { jagged: ALL }],
  ['first', 0.8, {}],
  ['second', 0.1, { soft: ALL }],
  ['second', 0.8, { jagged: [0, 0] }, 'cut'],
  ['foot', 0, { ...FOOT, shade: 0 }],
  ['foot', 0.35, {}],
  ['foot', 0.6, { soft: [1, 1] }],
  ['foot', 0.95, {}],
  ['unsee', 0.05, { x: 480, y: 270, units: 0, soft: [0, 0], loop: PASS }],
  ['unsee', 0.95, {}],
  ['end', 0, { dim: 0.35, loop: WHOLE }],
];
let hasClip = 'VideoDecoder' in window, keys = [], shares = null, revealed = 0;
let state = { ...BASE, loop: WHOLE, veil: 1 };

/** Where each key is on the page, in px of scroll. */
function layOut() {
  const h = stage.clientHeight, top = scrollY;
  let now = { ...BASE, veil: 1, loop: null };
  keys = [];
  for (const [beat, at, change, how] of KEYS) {
    const el = beat === 'top' ? null : beat === 'end' ? document.querySelector('footer') : $(beat);
    if (el && !el.offsetHeight) continue;         // a beat that was left out
    now = { ...now, ...change };
    const box = el?.getBoundingClientRect();
    keys.push({ y: el ? box.top + top - REST * h + at * box.height : 0, state: now, cut: how === 'cut' });
  }
  for (let i = 1; i < keys.length; i++) keys[i].y = Math.max(keys[i].y, keys[i - 1].y + 1);
}

/** Screen px per px of the 960x540 picture when it covers the screen. */
const cover = () => Math.max(innerWidth / 960, stage.clientHeight / 540);
/** Screen px per px of the picture: for a view `units` high, or the whole width on a phone held upright. */
const sizeOf = (units) => (units ? stage.clientHeight / units : innerWidth < innerHeight ? innerWidth / 960 : cover());

function stateAt(y) {
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].y <= y) i++;
  const a = keys[i], b = keys[i + 1], raw = clamp((y - a.y) / (b.y - a.y)), t = smooth(raw);
  const A = a.state, B = b.state, s = raw >= 1 ? B : A;
  // A drawing in a loop is wherever the clock is, so it can't be blended.
  const both = (k, by = t) => mix(A[k], B[k], b.cut ? +(raw >= 1) : by);
  const span = (k) => (b.cut || (A[k][1] === B[k][1] && A[k][0] === B[k][0]) ? s[k] : [mix(A[k][0], B[k][0], t), mix(A[k][1], B[k][1], t)]);
  const d = both('d', raw), at = (S) => S.x ?? ghostX(d);
  const lineUp = b.cut ? +(raw >= 1) : t;
  return { loop: s.loop, d, others: both('others'), trace: both('trace', raw), glow: both('glow'), dim: both('dim'), blur: both('blur'), shade: both('shade'), veil: both('veil'),
    size: Math.exp(mix(Math.log(sizeOf(A.units)), Math.log(sizeOf(B.units)), lineUp)), x: mix(at(A), at(B), lineUp), y: both('y'),
    clip: hasClip ? span('clip') : [0, 0], jagged: span('jagged'), soft: span('soft') };
}

// ---- downloads, listed in the corner
const loading = $('loading'), downloads = $('downloads');
function listItems() {
  $('items').replaceChildren(...items.map((item) => {
    const line = document.createElement('li'), size = document.createElement('span'), bar = document.createElement('i');
    size.textContent = amount(item);
    bar.style.setProperty('--share', `${100 * (item.state === 'done' ? 1 : item.total ? item.loaded / item.total : 0)}%`);
    line.append(item.name, size, bar);
    return line;
  }));
}
const tidy = () => { downloads.hidden = percent() === 100 && !downloads.open; };
downloads.addEventListener('toggle', tidy);
changes.addEventListener('change', () => {
  const text = `Loading ${percent()}%`;
  if (loading.textContent !== text) loading.textContent = text;
  listItems();
  tidy();
});
const traces = addItem('Waveform lines'), original = hasClip ? addItem('Original clip', 2_910_644) : null;

// ---- laying the picture and what is over it
const LABELS = { clip: ['Redrawn in 4K', 'Old video'], jagged: ['First version', 'Redrawn in 4K'], soft: ['Second version', 'First version'], back: ['Redrawn in 4K', 'Second version'] };
const overs = { clip: $('original'), jagged: $('jagged'), soft: $('soft') };
let clipReady = false;

const tracing = () => state.trace < 1 || state.glow < 1;
const laid = (name) => name !== 'clip' || (clipReady && state.veil > 0.999 && !tracing());
/** Whether something hides the whole drawing. */
const covered = () => ['clip', 'jagged', 'soft'].some((name) => state[name][0] < 0.001 && state[name][1] > 0.999 && laid(name));

function place() {
  const { size, x, y, dim } = state, move = `translate(-50%, -50%) scale(${size / cover()}) translate(${(480 - x) / 9.6}%, ${(270 - y) / 5.4}%)`;
  stage.style.opacity = dim;
  picture.classList.add('placed');
  picture.style.transform = move;
  $('shade').style.opacity = state.shade;
  let edge = null;
  for (const [name, el] of Object.entries(overs)) {
    const [from, to] = state[name], on = to - from > 0.001 && (name !== 'clip' || (clipReady && state.veil > 0));
    el.style.visibility = on ? 'visible' : 'hidden';
    if (!on) continue;
    el.firstElementChild.style.transform = move;
    el.style.clipPath = `inset(0 ${100 * (1 - to)}% 0 ${100 * from}%)`;
    if (name === 'clip') {
      // While it is traced, the clip shows through the drawing. Otherwise it is shown as it is.
      el.style.mixBlendMode = tracing() ? 'screen' : 'normal';
      el.style.opacity = state.veil;
      el.classList.toggle('pixels', size * 0.75 > 4);     // so large that its own pixels show
    }
    if (from > 0.001 && from < 0.999) edge = { at: from, labels: LABELS[name === 'soft' ? 'back' : name] };
    else if (to > 0.001 && to < 0.999) edge = { at: to, labels: LABELS[name] };
  }
  const line = $('edge');
  line.style.visibility = edge ? 'visible' : 'hidden';
  if (edge) {
    line.style.left = `${100 * edge.at}%`;
    edge.labels.forEach((text, i) => {
      const tag = $(i ? 'right' : 'left');
      if (tag.textContent !== text) tag.textContent = text;
      tag.classList.toggle('new', text.startsWith('Redrawn'));
    });
  }
}

/** The drawing in which the clip is, or will next be, shown: decoded ahead, so that it is there in time. */
function clipAt() {
  if (state.clip[1] > state.clip[0]) return Math.round(state.d);
  const next = keys.find((k) => k.y > scrollY && k.state.clip[1] > k.state.clip[0]);
  return next ? next.state.d : HELD;
}

async function start() {
  let renderer = new TraceRenderer(canvas);
  // A phone held upright shows a slice of the picture, so it can draw that in 4K, but the whole picture only in 1080p.
  const most = { whole: matchMedia('(pointer: coarse)').matches ? 2 : 4, slice: 4 };
  let pack = null, paused = calm, drawing = 0, clock = 0, loop = null, direction = 1;
  let shown = null, ready = null, slow = 0, ticks = -WARM_UP, spent = 0, last = performance.now(), at = scrollY, footage = null;

  const has = (d) => pack && pack.has(contentIndex(2 * d + 1));
  /** The picture to draw of drawing d in the current view. */
  function wanted(d) {
    const seen = innerWidth / state.size, width = Math.ceil((seen + 80) / 40) * 40, sliced = width < 720;
    const part = sliced ? 'slice' : 'whole', w = sliced ? width : 960;
    const others = Math.round(100 * (state.loop ? Math.min(state.others, 1 - 0.94 * revealed) : state.others)) / 100;
    return { d, part, width: w, pan: sliced ? clamp(Math.round((state.x - 480) / 8) * 8, w / 2 - 480 - 200, 480 - w / 2 + 200) : 0,
      scale: Math.min(most[part], Math.ceil(state.size * devicePixelRatio / 1.15)),
      others, trace: Math.round(state.trace * 250) / 250, glow: Math.round(state.glow * 50) / 50, soft: state.blur };
  }
  const same = (a, b) => a && Object.keys(b).every((k) => a[k] === b[k]);
  let kept = null;                               // the last decoded drawing: a held one is drawn many times
  function prepare(p) {
    if (kept?.d !== p.d) kept = { d: p.d, fr: decodeFrame(pack, 2 * p.d + 1) };
    const x0 = 480 + p.pan - p.width / 2 - 1, x1 = 480 + p.pan + p.width / 2 + 1;
    let fr = dimOthers(kept.fr, p.others, shares?.get(p.d));
    fr = traceStrands(fr, p.trace, x0, x1);
    renderer.setScale(p.scale, p.width);
    renderer.prepare({ ...cropFrame(stageFrame(fr, { glow: p.glow, soft: p.soft }), x0, x1), pan: p.pan });
    ready = p;
  }
  function present() {
    const p = ready;
    ready = null;
    if (!shown || p.scale !== shown.scale || p.width !== shown.width) { slow = 0; ticks = -WARM_UP; spent = 0; }
    canvas.style.width = `${p.width / 9.6}%`;
    canvas.style.left = `${50 + p.pan / 9.6}%`;
    renderer.present();
    if (!shown) { document.body.classList.add('drawn'); performance.mark('first picture'); renderer.warmUp(); }
    shown = p;
    document.documentElement.dataset.drawing = p.d;
  }
  function draw(d) {
    const p = wanted(d);
    if (!renderer || !has(d) || (shown && covered())) return;
    if (!same(shown, p)) {
      if (!same(ready, p)) prepare(p);
      present();
    } else if (state.loop && !paused && !ready) {
      // A picture stays for two screen updates: do half the work for the next one in the second.
      const next = d + direction > state.loop[1] ? state.loop[0] : Math.max(0, d + direction);
      if (has(next)) prepare(wanted(next));
    }
  }

  /** The drawing to show now, dt ms after the last. */
  function advance(dt) {
    if (!state.loop) {
      const to = Math.round(state.d);
      loop = null;
      // Rewinding is for the eye to follow. Where the clip or a tracing is shown, the picture has to be the right one.
      drawing = state.clip[1] > state.clip[0] || state.trace < 1 ? to : drawing + clamp(to - drawing, -REWIND, REWIND);
      while (!has(drawing) && drawing > 0) drawing--;       // still downloading
      return;
    }
    if (loop !== state.loop) {
      loop = state.loop;
      clock = (drawing >= loop[0] && drawing < loop[1] - 40 ? drawing : loop[0]) / FPS * 1000;
      direction = 1;
    }
    if (paused) return;
    let next = clock + direction * dt, d = Math.floor(next * FPS / 1000);
    if (d > loop[1]) { next = loop[0] / FPS * 1000; d = loop[0]; }
    // Still downloading: play what has arrived back and forth.
    if (!has(d)) {
      if (!has(FIRST)) return;
      direction = -1;
      next = clock;
      if (!has(drawing)) { d = drawing; while (!has(d) && d > 0) d--; next = d / FPS * 1000; } else d = drawing;
    } else if (next < 0 || (direction < 0 && d <= 0)) { direction = 1; next = Math.max(0, next); d = Math.max(0, d); }
    clock = next;
    drawing = d;
  }

  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(now - last, 200);
    last = now;
    // Follow the scroll softly, so that a wheel's steps don't show.
    const gap = scrollY - at;
    at = calm || Math.abs(gap) < 0.5 || Math.abs(gap) > 4 * innerHeight ? scrollY : at + gap * (1 - Math.exp(-dt / 70));
    state = stateAt(at);
    revealed += clamp(+(find.ariaPressed === 'true') - revealed, -dt / 500, dt / 500);
    advance(dt);
    place();
    draw(drawing);
    if (footage) footage.show(clipAt());
    button.hidden = !pack || !state.loop;
    if (++ticks > 0) spent += dt;
    if (spent > SAMPLE_MS && ticks >= 5) {
      slow = spent / ticks > SLOW_MS ? slow + 1 : 0;
      if (slow > 1 && shown && !document.hidden && shown.scale > 1) { most[shown.part] = shown.scale - 1; slow = 0; }
      ticks = 0; spent = 0;
    }
  }
  button.onclick = () => { paused = !paused; button.textContent = paused ? 'Play' : 'Pause'; };
  button.textContent = paused ? 'Play' : 'Pause';
  find.onclick = () => { find.ariaPressed = String(find.ariaPressed !== 'true'); find.textContent = find.ariaPressed === 'true' ? 'Hide it' : 'Show me'; };
  document.addEventListener('visibilitychange', () => { last = performance.now(); ticks = -WARM_UP; spent = 0; });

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
        for (const p in most) most[p] = Math.max(1, most[p] - 1);
        renderer = new TraceRenderer(canvas);
        canvas.addEventListener('webglcontextlost', onLost, { once: true });
        shown = ready = null;
      } catch (e) { showStill(e); }
    }, 300);
  }
  canvas.addEventListener('webglcontextlost', onLost, { once: true });

  layOut();
  requestAnimationFrame(tick);
  pack = await loadPack(window.tracesResponse, (p) => {
    pack = p;
    updateItem(traces, { state: 'loading', loaded: Math.round(p.progress * p.size), total: p.size });
  }, window.tracesWorker);
  await pack.whole;
  updateItem(traces, { state: 'done' });
  // Only now, so that the rest doesn't hold up the page's first picture.
  loadShares('ghost/share.bin').then((s) => { shares = s; shown = null; }).catch(console.error);
  for (const img of document.querySelectorAll('img[data-src]')) img.src = img.dataset.src;
  if (!hasClip) return;
  try {
    footage = await loadFootage('original.mp4', $('clip'), {
      onProgress: (loaded) => updateItem(original, { state: 'loading', loaded }),
      onFirst: () => { clipReady = true; },
      onFail: leaveOutClip,
    });
    updateItem(original, { state: 'done' });
  } catch (e) { console.error(e); leaveOutClip(); }
}

/** Without the clip, leave out the beats that show it. */
function leaveOutClip() {
  hasClip = false;
  for (const el of document.querySelectorAll('.needs-clip')) el.remove();
  if (original) removeItem(original);
  layOut();
}
if (!hasClip) leaveOutClip();
new ResizeObserver(layOut).observe(document.querySelector('main'));
addEventListener('resize', layOut);

// Without WebGL2 or the traces, the opening and the end still read over a still picture.
function showStill(e) {
  console.error(e);
  updateItem(traces, { state: 'failed' });
  document.body.classList.remove('drawn');
  document.body.classList.add('still');
  button.hidden = true;
  layOut();
}
start().catch(showStill);

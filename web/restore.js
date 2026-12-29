// The story page: one picture of the old clip, cured one flaw at a time as the reader scrolls.
//
// Every section.beat shows a picture at one place, and most of them wipe it into the next one.
// The pictures are the real earlier attempts at the re-creation (tools/web/pack_stages.py),
// drawn here by the same renderer as the finished one.
import { loadPack, decodeFrame } from './webgl2/pack.js';
import { TraceRenderer } from './webgl2/renderer.js';
import { stageFrame } from './stages.js';
import { closeUp } from './camera.js';
import { loadFootage } from './footage.js';

const FPS = 60000 / 1001, LAST = 539;
const FROZEN = 463;                              // content frame of the picture that is cured, and in stages.bin
const MIDDLE = { tall: 0.42, wide: 0.34 };       // height at which the picture's place sits, to leave room for the words
const WIPE = [0.16, 0.74];                       // part of a beat's scroll in which the edge crosses the screen
const SLOW_MS = 26, SAMPLE = 14;                 // draw smaller when this many updates in a row take longer on average
const $ = (id) => document.getElementById(id);
const stage = $('stage'), edge = $('edge'), button = $('play'), meter = $('meter'), loading = $('loading');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fixedScale = +new URLSearchParams(location.search).get('scale');       // for screenshots
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;

// ------------------------------------------------------------------ the script
// data-look="x y w h": the part of the 960x540 picture that must fit on the screen (data-tall: on an upright one).
// data-from, data-to: what is before and behind the edge. A number is a step in stages.bin, optionally
//   with ":bare" (lines without light), ":light" (light comes in with the scroll) or ":green" (no colours);
//   "clip" is the original, "live" the finished animation, "squeezed" the picture for the test.
const beats = [...document.querySelectorAll('.beat')].map((el) => ({
  el, from: el.dataset.from, to: el.dataset.to || el.dataset.from, score: +el.dataset.score || 0,
  look: el.dataset.look.split(' ').map(Number), tall: (el.dataset.tall || el.dataset.look).split(' ').map(Number),
  was: el.querySelector('.was'), now: el.querySelector('.now'), pins: [...el.querySelectorAll('.pin')],
}));

/** What the screen shows of the picture: size of the view in picture px at zoom 1, and css px per picture px. */
function screen() {
  const w = stage.clientWidth, h = stage.clientHeight, unit = Math.max(w / 960, h / 540);
  return { w, h, unit, vw: w / unit, vh: h / unit };
}
function cameraOf(beat, { w, h, vw, vh }) {
  const [x, y, bw, bh] = w < h ? beat.tall : beat.look;
  const zoom = Math.min(vw / bw, vh / bh);
  return { x, y: y + (0.5 - MIDDLE[w < h ? 'tall' : 'wide']) * vh / zoom, zoom };
}
function between(a, b, t) {
  if (calm) return t < 0.5 ? a : b;
  t = smooth(t);
  const zoom = Math.exp(mix(Math.log(a.zoom), Math.log(b.zoom), t));
  // Move in proportion to what is on screen, so that the place aimed at doesn't swing past.
  const s = Math.abs(a.zoom / b.zoom - 1) < 0.01 ? t : (1 / a.zoom - 1 / zoom) / (1 / a.zoom - 1 / b.zoom);
  return { x: mix(a.x, b.x, s), y: mix(a.y, b.y, s), zoom };
}

// ------------------------------------------------------------------ pictures
let most = fixedScale || (matchMedia('(pointer: coarse)').matches ? 3 : 4);
let steps = null, traces = null, footage = null, clipShown = false;
const drawn = new Map();                         // decoded steps
function drawing(name, light) {
  if (name === 'live') {
    const c = traces?.has(content()) ? content() : 0;
    return c ? { key: `live ${c}`, frame: () => decodeFrame(traces, c) } : drawing('7');
  }
  const [step, how] = name.split(':');
  const frame = () => {
    if (!drawn.has(step)) drawn.set(step, decodeFrame(steps, +step));
    let fr = drawn.get(step);
    if (how === 'green') fr = { ...fr, tint: new Int8Array(fr.tint.length) };
    if (how === 'bare') fr = stageFrame(fr, { glow: 0.02 });
    if (how === 'light') fr = stageFrame(fr, { glow: Math.max(0.02, light) });
    return fr;
  };
  return { key: how === 'light' ? `${step}:light ${light.toFixed(2)}` : name, frame };
}

/** A canvas with a renderer of its own. Two of them take turns, so that the next picture can wait behind the edge. */
class Slot {
  constructor(id) { this.canvas = $(id); this.shown = ''; this.start(); }
  start() {
    this.renderer = new TraceRenderer(this.canvas);
    this.canvas.addEventListener('webglcontextlost', () => {
      this.renderer = null;
      const fresh = this.canvas.cloneNode();
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
      this.shown = '';
      most = Math.max(1, most - 1);
      setTimeout(() => { this.start(); change(); }, 300);
    }, { once: true });
  }
  draw(name, cam, view, light = 1) {
    if (!this.renderer || !steps) return false;
    const { key, frame } = drawing(name, light);
    const width = Math.min(960, Math.ceil(view.vw / 20) * 20);
    const scale = fixedScale || Math.min(most, Math.ceil(view.unit * devicePixelRatio / 1.15));
    const id = [key, cam.x.toFixed(2), cam.y.toFixed(2), cam.zoom.toFixed(4), width, scale].join();
    if (this.shown === id) return true;
    this.renderer.setScale(scale, width);
    this.renderer.prepare(closeUp(frame(), cam, width / 2));
    this.renderer.present();
    this.shown = id;
    this.canvas.style.width = `${width * view.unit}px`;
    this.canvas.style.height = `${540 * view.unit}px`;
    drew = true;
    return true;
  }
}
let slots = null, drew = false;

// ------------------------------------------------------------------ time
let clock = 0, playing = !calm, running = false, last = 0;
const content = () => Math.max(1, 2 * Math.floor((Math.floor(clock * FPS / 1000) + 1) / 2) - 1);
const timeOf = (c) => (c - 0.5) / FPS * 1000;

// ------------------------------------------------------------------ one screen update
const layers = { clip: $('clip'), squeezed: $('squeezed') };
let was = null, lastBeat = -1;
/** Put a layer at the camera's place, before (1), behind (0) or out of sight (-1). */
function place(layer, depth, clip) {
  layer.style.visibility = depth < 0 ? 'hidden' : 'visible';
  layer.style.zIndex = depth;
  layer.style.clipPath = depth === 1 ? clip : 'none';
}
function update() {
  const view = screen(), h = innerHeight;
  // The beat whose screen has arrived, or is arriving over the last one.
  const tops = beats.map(({ el }) => el.getBoundingClientRect());
  let i = beats.length - 1;
  while (i > 0 && tops[i].top >= h) i--;
  const beat = beats[i], enter = i ? clamp01(1 - tops[i].top / h) : 1;
  const p = clamp01(-tops[i].top / Math.max(1, tops[i].height - h));
  const camera = i ? between(cameraOf(beats[i - 1], view), cameraOf(beat, view), clamp01(enter / 0.9)) : cameraOf(beat, view);
  const wipes = beat.to !== beat.from && !beat.to.endsWith(':light');
  const wiped = wipes ? clamp01((p - WIPE[0]) / (WIPE[1] - WIPE[0])) : 0;
  const x = Math.round(wiped * (view.w + 8) - 4);
  const before = wipes && wiped < 1, behind = wipes && enter === 1;

  // The clip: moving in the opening and at the end, and still in between.
  const moving = i === 0 ? tops[1].top > h * 0.98 : beat.to === 'live';
  run(moving);
  if (footage) footage.show(moving ? (content() - 1) / 2 : (FROZEN - 1) / 2);
  if (!moving && i <= 1) clock = timeOf(FROZEN);

  const cut = `inset(0 0 0 ${Math.max(0, x)}px)`;
  const wanted = new Map();                      // layer -> [depth, name]
  const layer = (name, slot) => (name === 'clip' && clipShown ? layers.clip : name === 'squeezed' ? layers.squeezed : slots?.[slot]);
  const add = (name, slot, depth) => {
    const l = layer(name, slot);
    if (!l) return;
    if (l instanceof Slot) {
      if (!l.draw(name === 'clip' ? '3' : name, camera, view, clamp01((p - 0.1) / 0.6))) return;
      wanted.set(l.canvas, depth);
    } else wanted.set(l, depth);
  };
  const [a, b] = (beat.el.dataset.slots || '0 1').split(' ').map(Number);
  if (behind) add(beat.to, b, 0);
  if (before || !wipes) add(wipes ? beat.from : beat.to, a, 1);
  for (const l of [layers.clip, layers.squeezed, ...(slots || []).map((s) => s.canvas)]) place(l, wanted.has(l) ? wanted.get(l) : -1, before && wiped > 0 ? cut : 'none');
  const { unit } = view, pic = `translate(${view.w / 2 - camera.x * camera.zoom * unit}px, ${view.h / 2 - camera.y * camera.zoom * unit}px) scale(${camera.zoom * unit * 960 / 1280})`;
  layers.clip.style.transform = layers.squeezed.style.transform = pic;
  // clip-path is applied before the transform, so it is cut in the picture's own pixels
  for (const l of [layers.clip, layers.squeezed]) if (wanted.get(l) === 1 && before && wiped > 0) {
    l.style.clipPath = `inset(0 0 0 ${Math.max(0, (x - view.w / 2 + camera.x * camera.zoom * unit) / (camera.zoom * unit * 0.75))}px)`;
  }
  for (const s of slots || []) if (wanted.get(s.canvas) === 1 && before && wiped > 0) {      // the canvas can be wider than the screen
    s.canvas.style.clipPath = `inset(0 0 0 ${Math.max(0, x + (parseFloat(s.canvas.style.width) - view.w) / 2)}px)`;
  }

  edge.style.visibility = before && wiped > 0 ? 'visible' : 'hidden';
  edge.style.transform = `translateX(${x}px)`;
  if (beat.was && beat.now) {
    beat.was.style.clipPath = wiped > 0 ? `inset(-99px 0 -99px ${x}px)` : 'none';
    beat.now.style.clipPath = `inset(-99px ${view.w - x}px -99px 0)`;
    beat.now.style.visibility = wiped > 0 ? 'visible' : 'hidden';
  }
  for (const pin of beat.pins) {
    const [px, py] = pin.dataset.at.split(' ').map(Number), from = +(pin.dataset.from || 0), to = +(pin.dataset.to || 1);
    pin.style.transform = `translate(${view.w / 2 + (px - camera.x) * camera.zoom * unit}px, ${view.h / 2 + (py - camera.y) * camera.zoom * unit}px)`;
    pin.classList.toggle('on', enter > 0.96 && p >= from && p <= to);
  }
  stage.classList.toggle('squares-on', beat.el.classList.contains('squares'));
  score(i, wiped);
  if (was !== beat) { was?.el.classList.remove('here'); beat.el.classList.add('here'); was = beat; }
  lastBeat = i;
}

// ------------------------------------------------------------------ the likeness, as a line that dips and climbs
const marks = beats.filter((b) => b.score);
if (marks.length) {
  const lo = 95.9, hi = 98.7, at = marks.map((b, k) => [6 + k * 88 / (marks.length - 1), 30 - (b.score - lo) / (hi - lo) * 26]);
  meter.querySelector('svg').innerHTML = `<polyline points="${at.join(' ')}"/>` + at.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.2"/>`).join('');
}
function score(i, wiped) {
  let k = -1;
  marks.forEach((b, n) => { const at = beats.indexOf(b); if (at < i || (at === i && (wiped > 0.5 || b.to === b.from || b.to.endsWith(':light')))) k = n; });
  const on = k >= 0 && i < beats.length - 2;
  meter.classList.toggle('on', on);
  if (!on || meter.dataset.k === String(k)) return;
  meter.dataset.k = k;
  meter.querySelector('b').textContent = `${marks[k].score.toFixed(1)} %`;
  const length = [...meter.querySelectorAll('circle')].map((c, n) => (c.classList.toggle('past', n <= k), c.classList.toggle('at', n === k), c));
  const pts = length.slice(0, k + 1).map((c) => `${c.getAttribute('cx')},${c.getAttribute('cy')}`);
  meter.querySelector('polyline').setAttribute('points', pts.join(' '));
}

// ------------------------------------------------------------------ the loop
let queued = false, ticks = [];
function change() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(tick);
}
function tick(now) {
  queued = false;
  const dt = now - last;
  last = now;
  if (running && playing && dt < 1000) clock = (clock + dt) % ((LAST + 1) / FPS * 1000);
  drew = false;
  update();
  if (!fixedScale && drew && dt < 250) {
    ticks.push(dt);
    if (ticks.length === SAMPLE) {
      if (ticks.reduce((a, v) => a + v, 0) / SAMPLE > SLOW_MS && most > 1) most--;
      ticks = [];
    }
  } else if (!drew) ticks = [];
  if (running && playing) change();
}
function run(on) {
  if (running === on) return;
  running = on;
  button.hidden = !on;
  if (on) change();
}
button.onclick = () => { playing = !playing; button.textContent = playing ? 'Pause' : 'Play'; last = performance.now(); change(); };
button.textContent = playing ? 'Pause' : 'Play';
addEventListener('scroll', change, { passive: true });
addEventListener('resize', change);

// ------------------------------------------------------------------ downloads, in the order they are needed
const CLIP = 2_910_644, sizes = { clip: [0, CLIP], traces: [0, 5e6] };
function report() {
  const [got, all] = Object.values(sizes).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  loading.textContent = `Loading ${Math.floor(100 * got / all)}%`;
  loading.hidden = got >= all;
}
async function start() {
  try { slots = [new Slot('a'), new Slot('b')]; } catch (e) { console.error(e); document.body.classList.add('still'); slots = null; }
  change();
  if (slots) loadPack(fetch('data/stages.bin')).then(async (pack) => { await pack.whole; steps = pack; change(); }).catch(console.error);
  if ('VideoDecoder' in window) {
    try {
      footage = await loadFootage('original.mp4', $('clip'), {
        onProgress: (n) => { sizes.clip[0] = n; report(); },
        onFirst: () => { clipShown = true; document.body.classList.add('ready'); change(); },
        onFail: () => { clipShown = false; },
      });
      change();
    } catch (e) { console.error(e); }
  }
  sizes.clip = [CLIP, CLIP];
  if (!slots) { sizes.traces[0] = sizes.traces[1]; return report(); }
  const progress = (pack) => { sizes.traces = [pack.progress * pack.size, pack.size]; report(); };
  traces = await loadPack(fetch('data/traces.bin'), (pack) => { traces = pack; progress(pack); });
  await traces.whole;
  sizes.traces[0] = sizes.traces[1];
  report();
  change();
}
start().catch(console.error);

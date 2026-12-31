// The story page: one camera move, from the whole picture down to a single line and back.
//
// The page's sections set the pace. Each has a stop: where the camera goes, and which
// versions of the picture it shows. Between the opening and the end time stands still
// on one drawing, which lens.js draws at any depth; before and after, the player's own
// renderer plays the animation.
import { loadPack, decodeFrame, contentIndex } from './webgl2/pack.js';
import { download } from './webgl2/download.js';
import { TraceRenderer } from './webgl2/renderer.js';
import { Lens, loadVersions, clipPicture } from './lens.js';
import { readMp4 } from './footage.js';
import { items, addItem, updateItem, removeItem, percent, amount, changes } from './loading.js';

const FPS = 60000 / 1001, LAST = 539;
const FIRST = 30;                                // frames to download before playing starts
const HELD = 407;                                // the drawing that time stops on (content frame), number 203 of the clip
const HELD_FRAME = 407;                          // the output frame that shows it
const LINE = [301.5, 243];                       // the top of the arch that the dive ends at, in the picture (960x540)
const RUSH = 7;                                  // how much faster than normal it runs to that drawing
const SLOW_MS = 24, VERY_SLOW_MS = 32, SAMPLE_MS = 700, WARM_UP = 5;   // draw smaller when ticks take longer than this

const $ = (id) => document.getElementById(id);
const stage = $('stage'), picture = $('picture'), button = $('play'), edge = $('edge'), ring = $('ring');
const [freshTag, oldTag] = edge.querySelectorAll('.tag'), [map, depth] = $('depth').children, frameOnMap = map.querySelector('i');
let canvas = $('c');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, touch = matchMedia('(pointer: coarse)').matches;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
/** 0 before a, 1 after b, and smooth in between. */
const ramp = (v, a, b) => smooth(clamp01((v - a) / (b - a)));

// ------------------------------------------------------------------ what each stop shows
// box: the middle and the width of what the camera sees, in the picture; tall: the width on a phone held upright.
// parts(q): the versions on screen at q, 0..1 through the stop. fresh covers old from the left up to the share `at`.
const V = (version, more) => ({ version, ...more });
const clip = (blocks, more) => V('clip', { blocks, ...more });
const NONE = { core: [0, 0], glow: [0, 0] };
const curve = (alpha) => V('now', { ...NONE, strokes: [alpha, 0] });
const stops = [
  { box: null, parts: () => ({ old: V('now') }) },
  { box: [320, 262, 230], tall: 120, parts: (q) => ({ old: V('now'), fresh: clip(ramp(q, 0.55, 0.85)), at: ramp(q, 0.12, 0.5), tags: ['The video', ''] }) },
  { box: [292, 262, 130], tall: 92, parts: (q) => ({ old: clip(1, { over: 'jagged', faint: -0.45, strokes: [0, 0.95], front: [mix(0, 190, clamp01((q - 0.3) / 0.6)), 14] }) }) },
  { box: [262, 262, 92], tall: 62, parts: (q) => ({ old: clip(1, { over: 'jagged', faint: -0.45, strokes: [0, 0.95], front: [190, 14] }), fresh: V('jagged'), at: ramp(q, 0.25, 0.65), tags: ['First try: <b>98</b>', 'The video'] }) },
  { box: [256, 262, 76], tall: 50, parts: (q) => ({ old: V('jagged'), fresh: V('soft'), at: ramp(q, 0.3, 0.75), tags: ['Smooth: <b>96</b>', 'First try: <b>98</b>'] }) },
  { box: [292, 254, 60], tall: 40, parts: (q) => ({ old: V('soft'), fresh: V('now'), at: ramp(q, 0.32, 0.75), tags: ['Sharp', 'Too soft'] }) },
  { box: [302, 247.5, 48], tall: 25, ring: [0.5, 0.7], parts: (q) => ({ old: V('now'), fresh: clip(1), at: ramp(q, 0.12, 0.42), tags: ['The video', 'Redrawn'] }) },
  { box: [301.5, 245.5, 24], tall: 11, parts: () => ({ old: clip(1) }) },
  { box: [302, 248.5, 34], tall: 17, dots: (q) => ramp(q, 0.5, 0.75), parts: (q) => ({ old: clip(1), fresh: curve(1), at: ramp(q, 0.1, 0.5), tags: ['The line', 'The video'] }) },
  { box: [303, 258, 66], tall: 46, dots: (q) => 1 - ramp(q, 0.05, 0.3),
    parts: (q) => ({ old: V('now', { core: [ramp(q, 0.15, 0.45), 0], glow: [ramp(q, 0.5, 0.85), 0], strokes: [1 - ramp(q, 0.2, 0.5), 0] }) }) },
  { box: [318, 262, 210], tall: 125,
    parts: (q) => { const far = mix(0, 330, Math.max(0, (q - 0.1) / 0.6) ** 1.6), lit = mix(0, 380, Math.max(0, (q - 0.32) / 0.6) ** 1.6);
      return { old: V('now', { strokes: [0, 1 - ramp(q, 0.78, 1)], strokeFront: [far, 30], front: [lit, 60] }) }; } },
  // The original in a window half as wide as the screen, over the same place, from the left to the right.
  { box: [318, 262, 190], tall: 115, parts: (q) => ({ old: V('now'), fresh: clip(1), at: mix(0, 1.5, clamp01((q - 0.1) / 0.85)), window: 0.5, tags: ['The video', ''] }) },
  { box: null, end: true, parts: () => ({ old: V('now') }) },
];
const ARRIVE = 0.45;                             // the camera reaches a stop this far through it, and creeps on from there
const CREEP = 0.9;
const LAST_STOP = 1.75;                          // screens that the last stop takes; the text at the end may go on for longer

const parts = [...document.querySelectorAll('header, section, footer')], caps = [...document.querySelectorAll('.cap')];

/** Where we are: the number of the stop, plus how far through it. */
function place() {
  const y = scrollY, h = innerHeight;
  if (y <= 0) return 0;
  let i = parts.length - 1;
  const start = (n) => (n === 0 ? 0 : parts[n].offsetTop - 0.45 * h);
  while (i > 0 && start(i) > y) i--;
  const end = i + 1 < parts.length ? start(i + 1) : Math.max(start(i) + 1, Math.min(start(i) + LAST_STOP * h, document.documentElement.scrollHeight - h));
  return i + clamp01((y - start(i)) / (end - start(i)));
}

/** The camera at a stop: the point of the picture it looks at, css px per picture px, the turn, and where that point is on screen. */
function cameraAt(i, q) {
  const w = innerWidth, h = stage.clientHeight, upright = w < h, stop = stops[i];
  if (!stop.box) {
    // The whole picture. At the end, a phone held upright gets it on its side, as large as the screen.
    if (stop.end && upright) return { x: 480, y: 270, k: Math.min(h / 960, w / 400), turn: Math.PI / 2, at: [w / 2, h / 2] };
    return { x: 480, y: 270, k: upright ? w / 960 : Math.max(w / 960, Math.min(h / 540, w / 760)), turn: 0, at: [w / 2, upright ? 0.42 * h : h / 2] };
  }
  const [x, y, wide] = stop.box, creep = calm ? 1 : CREEP ** (1 - 2 * clamp01((q - ARRIVE) / (1 - ARRIVE)));
  return { x, y, k: (upright ? w / stop.tall : Math.min(w / wide, h / (0.62 * wide))) * (i < 8 ? creep : 1 / creep), turn: 0, at: [w / 2, (upright ? 0.41 : 0.45) * h] };
}

/** Between two cameras: the zoom changes by equal factors, and what is coming up stays in place while it grows. */
function between(a, b, t) {
  const k = a.k * (b.k / a.k) ** t, s = Math.abs(b.k / a.k - 1) < 0.02 ? t : (1 / a.k - 1 / k) / (1 / a.k - 1 / b.k);
  return { k, x: mix(a.x, b.x, s), y: mix(a.y, b.y, s), turn: mix(a.turn, b.turn, t), at: [mix(a.at[0], b.at[0], t), mix(a.at[1], b.at[1], t)] };
}

function camera(p) {
  const i = Math.min(stops.length - 1, Math.floor(p)), q = p - i;
  if (i === 0) return cameraAt(0, 0);
  const t = calm ? (q > 0.1 ? 1 : 0) : smooth(clamp01(q / (stops[i].end ? 0.6 : ARRIVE)));
  return t >= 1 ? cameraAt(i, q) : between(cameraAt(i - 1, 1), cameraAt(i, 0), t);
}

// ------------------------------------------------------------------ loading list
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
  const text = items.some((i) => i.state === 'failed') ? 'Loading stopped' : `Loading ${percent()}%`;
  if (loading.textContent !== text) loading.textContent = text;
  listItems();
  tidy();
});
const traces = addItem('Waveform lines'), earlier = addItem('Earlier versions', 132505), original = addItem('Original clip', 2_910_644);

/** All of a file, with its progress in the list. */
async function whole(url, item) {
  const chunks = [], options = { priority: 'low' };
  let loaded = 0;
  for await (const chunk of download(url, fetch(url, options), () => item.total, options)) {
    chunks.push(chunk);
    updateItem(item, { state: 'loading', loaded: loaded += chunk.length });
  }
  updateItem(item, { state: 'done' });
  return new Blob(chunks).arrayBuffer();
}

// ------------------------------------------------------------------ the still picture
const lensCanvas = $('lens');
let lens = null, pack = null, lensFailed = false;
let sharpness = Math.min(devicePixelRatio, touch ? 2 : 3);   // canvas px per css px of the still picture
let at = place(), target = at, queued = false, lastDraw = 0, slowDraws = 0;

function sizeLens() {
  const w = stage.clientWidth, h = stage.clientHeight, s = Math.min(sharpness, Math.sqrt(6e6 / (w * h)));
  const [cw, ch] = [Math.round(w * s), Math.round(h * s)];
  if (lensCanvas.width !== cw || lensCanvas.height !== ch) { lensCanvas.width = cw; lensCanvas.height = ch; }
  return cw / w;
}

/** The versions of the picture at p, for lens.draw(), and what goes over them. */
function scene(p, s) {
  const i = Math.min(stops.length - 1, Math.floor(p)), q = p - i, stop = stops[i], width = lensCanvas.width;
  let { old, fresh, at = 0, tags = ['', ''], window: wide = 0 } = stop.parts(q);
  // What isn't there yet, or can't be decoded here
  const usable = (v) => v && (v.version === 'clip' ? lens.clip : lens.versions.has(v.version)) ? v : null;
  if (fresh && !usable(fresh)) { fresh = null; at = 0; tags = ['', '']; }
  old = usable(old) || V('now');
  const x = Math.round(at * width), shown = [];
  const back = wide ? Math.max(0, x - Math.round(wide * width)) : 0;    // the window's other edge
  if (back > 0) shown.push({ ...old, from: 0, to: back });
  if (fresh && at > 0) shown.push({ ...fresh, from: back, to: Math.min(x, width) });
  if (at < 1 || !fresh) shown.push({ ...old, from: fresh ? x : 0, to: width });
  return { shown, tags, x: x / s, wide, crossing: at > 0 && at < 1 + wide, dots: stop.dots?.(q) ?? 0, ring: i === 6 && lens.clip ? ramp(q, ...stop.ring) * (1 - ramp(q, 0.94, 1)) : 0 };
}

function setTag(tag, html) { if (tag.dataset.html !== html) { tag.dataset.html = html; tag.innerHTML = html; } }

function drawStill() {
  const s = sizeLens(), cam = camera(at), { shown, tags, x, wide, crossing, dots, ring: drawn } = scene(at, s);
  lens.draw({ ...cam, k: cam.k * s, at: cam.at.map((v) => v * s) }, shown, { width: (innerWidth < 600 ? 2 : 2.5) * s, dots, dotSize: 13 * s });
  edge.style.visibility = crossing ? 'visible' : 'hidden';
  if (crossing) {
    edge.style.transform = `translateX(${x}px)`;
    edge.classList.toggle('window', wide > 0);
    edge.style.setProperty('--window', `${wide * innerWidth}px`);
    setTag(freshTag, tags[0]);
    setTag(oldTag, tags[1]);
  }
  ring.style.visibility = drawn > 0 ? 'visible' : 'hidden';
  if (drawn > 0) {
    const r = 9.5 * cam.k, [px, py] = [(301.8 - cam.x) * cam.k + cam.at[0], (245.5 - cam.y) * cam.k + cam.at[1]];
    ring.style.transform = `translate(${px - r}px, ${py - r}px) scale(${r / 50})`;
    ring.style.strokeWidth = 150 / r;            // 3 px on screen
    ring.firstElementChild.style.strokeDashoffset = 1 - drawn;
  }
}

/** The depth and the part of the picture on screen. */
function showDepth(cam) {
  const w = innerWidth, h = stage.clientHeight, times = cam.k / Math.min(w / 960, h / 540);
  depth.textContent = `×${times < 10 ? times.toFixed(1) : Math.round(times)}`;
  const [x, y] = [cam.x + (w / 2 - cam.at[0]) / cam.k, cam.y + (h / 2 - cam.at[1]) / cam.k];
  Object.assign(frameOnMap.style, { left: `${x / 9.6}%`, top: `${y / 5.4}%`, width: `${w / cam.k / 9.6}%`, height: `${h / cam.k / 5.4}%` });
}

// ------------------------------------------------------------------ following the scroll
let redraw = () => {}, hold = () => {};
const live = (p) => p < 1 || p >= stops.length - 1 + 0.55;

function update(now) {
  queued = false;
  const dt = Math.min(now - lastDraw, 50) || 16;
  lastDraw = now;
  at = calm || document.body.classList.contains('jump') ? target : at + (target - at) * (1 - Math.exp(-dt / 70));
  if (Math.abs(target - at) < 0.0004) at = target;
  render(dt);
  if (at !== target) queue();
}
function queue() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(update);
}
function render(dt = 0) {
  const still = !live(at) && lens?.versions.has('now');
  const cam = camera(at);
  // The player's picture lies under the still one all the way, so that either can take over.
  if (live(at) || !still) picture.style.transform = `translate(${cam.at[0]}px, ${cam.at[1]}px) rotate(${cam.turn}rad) scale(${cam.k}) translate(${-cam.x}px, ${-cam.y}px)`;
  document.body.classList.toggle('diving', Boolean(still));
  document.body.classList.toggle('deep', Boolean(still) && at > 1.1 && at < stops.length - 1.05);
  if (still) {
    drawStill();
    showDepth(cam);
    // Draw smaller when the screen can't keep up.
    slowDraws = dt > SLOW_MS ? slowDraws + 1 : Math.max(0, slowDraws - 2);
    if (slowDraws > 14 && sharpness > 1) { sharpness = Math.max(1, sharpness * 0.75); slowDraws = 0; }
  } else {
    edge.style.visibility = ring.style.visibility = 'hidden';
  }
  caps.forEach((cap, n) => {
    const q = at - (n + 1);
    cap.classList.toggle('on', q > 0.06 && q < 0.95);
  });
  hold();
  redraw();
}
const onScroll = () => { target = place(); queue(); };
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', () => { at = target = place(); queue(); });
render();

function prepareLens() {
  if (lens || lensFailed || !pack?.has(HELD)) return;
  try {
    const made = new Lens(lensCanvas), fr = decodeFrame(pack, HELD);
    // The one line: the strand that passes over the top of the arch.
    let line = -1, from = 0, best = Infinity;
    for (let k = 0, a = 0; k < fr.lens.length; a += fr.lens[k++]) {
      for (let j = a; j < a + fr.lens[k]; j++) {
        const d = Math.hypot(fr.x[j] + 0.5 - LINE[0], fr.y[j] + 0.5 - LINE[1]);
        if (d < best && fr.lens[k] > 50) { best = d; line = k; }
      }
    }
    made.add('now', fr, { line, at: LINE });
    const { n, x, y } = pack.byC.get(HELD).data, { q_scale: scale, q_off: off } = pack.meta;
    for (let k = 0; k < line; k++) from += n[k];
    made.setDots(Array.from({ length: n[line] }, (_, i) => [x[from + i] / scale - off + 0.5, y[from + i] / scale - off + 0.5]).flat());
    for (const el of document.querySelectorAll('.lines')) {
      el.textContent = fr.lens.length;
      const heading = el.closest('h2');
      heading.dataset.text = heading.textContent;  // what headings.js types
    }
    for (const el of document.querySelectorAll('.points')) el.textContent = n[line];
    // The small map: the same picture, whole
    lensCanvas.width = 192; lensCanvas.height = 108;
    made.draw({ x: 480, y: 270, k: 0.2, at: [96, 54] }, [V('now', { to: 192 })]);
    map.querySelector('canvas').getContext('2d').drawImage(lensCanvas, 0, 0);
    lens = made;
    lensCanvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lens = null; });
    lensCanvas.addEventListener('webglcontextrestored', () => { prepareLens(); addVersions(); });
    queue();
  } catch (e) {
    lensFailed = true;
    showStill(e);
  }
}
let versions = null, picture203 = null;
function addVersions() {
  if (!lens) return;
  for (const [name, fr] of versions || []) if (!lens.versions.has(name)) lens.add(name, fr, { at: LINE });
  if (picture203 && !lens.clip) lens.setClip(picture203);
  queue();
}

// ------------------------------------------------------------------ the player
async function start() {
  let renderer = new TraceRenderer(canvas);
  let most = touch ? 2 : 4, settled = false, first = null;
  let playing = !calm, scheduled = false, shown = null, ready = null, moving = false;
  let frame = 0, last = 0, clock = 0, direction = 1, ticks = -WARM_UP, spent = 0, slow = 0, resting = false;

  const has = (i) => pack && pack.has(contentIndex(Math.min(LAST, i)));
  const wanted = (i) => ({ c: contentIndex(i), scale: Math.max(1, Math.min(most, Math.ceil(960 * camera(at).k * devicePixelRatio / 1100))) });
  function prepare(p) {
    renderer.setScale(p.scale);
    renderer.prepare(decodeFrame(pack, p.c));
    ready = p;
  }
  function present() {
    const p = ready;
    ready = null;
    if (!shown || p.scale !== shown.scale) restartTiming();
    renderer.present();
    if (!shown) { document.body.classList.add('drawn'); performance.mark('first picture'); renderer.warmUp(); }
    shown = p;
  }
  function show() {
    const p = wanted(frame);
    if (!renderer || !has(frame) || (shown && shown.c === p.c && shown.scale === p.scale)) return;
    prepare(p);
    present();
  }
  /** A picture stays for two screen updates, and its drawing is spread over both. */
  function play() {
    if (!renderer || !has(frame)) return;
    const p = wanted(frame);
    if (shown && shown.c === p.c) {
      const next = contentIndex(frame) + direction * 2, up = next > LAST ? 0 : Math.max(0, next);
      if (!ready && has(up)) prepare(wanted(up));
      return;
    }
    if (!ready || ready.c !== p.c) prepare(p);
    present();
  }
  const restartTiming = () => { ticks = -WARM_UP; spent = 0; };
  function adjust(ms) {
    slow = ms > SLOW_MS ? slow + 1 : 0;
    if (settled || !slow || (slow < 2 && ms <= VERY_SLOW_MS)) return;
    slow = 0;
    first ??= { scale: shown.scale, ms };
    if (shown.scale > 1) most = shown.scale - 1;
    else if (first.scale > 1 && ms > 0.8 * first.ms) { most = first.scale; settled = true; }   // size made no difference
  }
  redraw = () => {
    if ((playing && !resting) || scheduled || !live(at)) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; show(); });
  };
  /** Time stands still while the still picture is up. Before that, it runs ahead to the drawing it will stop on. */
  hold = () => {
    const rest = !live(at) && Boolean(lens);
    if (rest === resting) return;
    resting = rest;
    if (rest) {
      frame = HELD_FRAME;
      clock = (HELD_FRAME + 0.5) / FPS * 1000;
      show();                                    // ready under the still picture for the way out
    } else if (playing) { last = performance.now(); restartTiming(); requestAnimationFrame(tick); }
  };
  function advance(dt) {
    if (has(LAST)) {
      const all = (LAST + 1) / FPS * 1000, stop = (HELD_FRAME + 0.5) / FPS * 1000;
      direction = 1;
      if (at > 0.45 && at < 1 && lens) {
        const left = ((stop - clock) % all + all) % all;
        // Past it already, or nearly there: wait on it.
        clock = left < dt * RUSH || left > all - 60 ? stop : (clock + dt * RUSH) % all;
      } else clock = (clock + dt) % all;
    } else {
      // Still downloading: play what has arrived back and forth.
      if (!has(FIRST)) return false;
      const next = clock + direction * dt;
      if (next < 0) direction = 1;
      else if (!has(Math.floor(next * FPS / 1000))) direction = -1;
      else clock = next;
    }
    frame = Math.floor(clock * FPS / 1000);
    return true;
  }
  function tick(now) {
    if (!playing || resting) return;
    requestAnimationFrame(tick);
    const dt = now - last;
    last = now;
    if (dt <= 0 || !advance(Math.min(dt, 1000))) return;
    if (!moving) { moving = true; performance.mark('playing'); }     // read by tests/phone
    if (++ticks > 0) spent += dt;
    if (spent > SAMPLE_MS && ticks >= 5) { adjust(spent / ticks); restartTiming(); }
    play();
  }
  function setPlaying(p) {
    playing = p;
    button.textContent = p ? 'Pause' : 'Play';
    if (p && !resting) { last = performance.now(); restartTiming(); requestAnimationFrame(tick); } else redraw();
  }
  button.onclick = () => setPlaying(!playing);
  document.addEventListener('visibilitychange', () => { last = performance.now(); restartTiming(); });

  // Phones can take the graphics context away when memory runs short.
  let losses = 0;
  function onLost() {
    renderer = null;
    const fresh = canvas.cloneNode();
    canvas.replaceWith(fresh);
    canvas = fresh;
    setTimeout(() => {
      try {
        if (++losses > 3) throw new Error('graphics context lost too often');
        most = Math.max(1, most - 1);
        renderer = new TraceRenderer(canvas);
        canvas.addEventListener('webglcontextlost', onLost, { once: true });
        shown = ready = null;
        show();
      } catch (e) { setPlaying(false); showStill(e); }
    }, 300);
  }
  canvas.addEventListener('webglcontextlost', onLost, { once: true });

  pack = await loadPack('data/traces.bin', window.tracesResponse, (p) => {
    pack = p;
    updateItem(traces, { state: 'loading', loaded: Math.round(p.progress * p.size), total: p.size });
    if (!shown) show();
  }, window.tracesWorker);
  button.hidden = false;
  setPlaying(playing);
  try {
    await pack.whole;
    updateItem(traces, { state: 'done' });
  } catch (e) {
    if (!has(FIRST)) throw e;
    console.error(e);                            // go on with the part that has arrived, and say so
    updateItem(traces, { state: 'failed' });
  }
  prepareLens();
  import('./wallpaper.js').then(({ offer }) => offer($('wallpaper'), pack)).catch((e) => console.error(e));
  // Only now, so that the rest doesn't hold up the page's own download.
  try {
    versions = await loadVersions(await whole('dive.bin', earlier));
    addVersions();
  } catch (e) { console.error(e); removeItem(earlier); }
  try {
    if (!('VideoDecoder' in window)) throw new Error('no VideoDecoder');
    const movie = readMp4(await whole('original.mp4', original));
    if (!(await VideoDecoder.isConfigSupported(movie.config)).supported) throw new Error(`can't decode ${movie.config.codec}`);
    picture203 = await clipPicture(movie, (HELD - 1) / 2);
    addVersions();
  } catch (e) {
    // Without the original, leave its pixels out: the dive shows the drawing instead.
    console.warn('original clip:', e);
    removeItem(original);
  }
  document.body.dataset.ready = '1';
}

/** Without WebGL2 or the traces, the story still reads over a still picture. */
function showStill(e) {
  console.error(e);
  for (const item of [...items]) updateItem(item, { state: 'failed' });
  document.body.classList.remove('drawn', 'diving', 'deep');
  document.body.classList.add('still');
  button.hidden = true;
}
start().catch(showStill);

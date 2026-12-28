// Measures the story page as published, without any hooks in it.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Call run(f) every second until it returns something truthy. */
export async function until(run, f, what, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    const v = await run(f);
    if (v) return v;
  }
  throw new Error(`${what} took over ${seconds} s`);
}

// Runs in the page. The renderer draws its strands with one drawArrays(POINTS)
// a picture, so counting those counts the pictures.
function watch() {
  const w = window.speedWatch = { pictures: 0, script: 0, size: '', changes: [], lost: 0, at: 0, start: performance.now() };
  // Capturing, because the event doesn't bubble and the page may swap its canvas.
  document.addEventListener('webglcontextlost', () => w.lost++, true);
  const gl = WebGL2RenderingContext.prototype, draw = gl.drawArrays;
  gl.drawArrays = function (mode, ...rest) {
    if (mode === this.POINTS) {
      w.pictures++;
      const size = `${this.canvas.width}x${this.canvas.height}`;
      if (size !== w.size) w.changes.push({ s: (performance.now() - w.start) / 1000, at: w.at, size: w.size = size });
    }
    return draw.call(this, mode, ...rest);
  };
  // PROBE
  w.log = [];
  const note = (what, ms) => w.log.push([+performance.now().toFixed(0), what, +ms.toFixed(0)]);
  w.note = note;
  const wrap = (o, k) => { const f = o[k]; o[k] = function (...a) { const t = performance.now(); try { return f.apply(this, a); } finally { const ms = performance.now() - t; w.n = (w.n || 0) + 1; if (ms > 4 || k === 'reset' || k === 'configure') note(k, ms); } }; };
  wrap(CanvasRenderingContext2D.prototype, 'drawImage');
  for (const k of ['decode', 'reset', 'configure']) wrap(VideoDecoder.prototype, k);
  for (const k of ['drawArrays', 'drawArraysInstanced', 'texSubImage2D', 'bufferSubData', 'bufferData', 'texImage2D']) wrap(gl, k);
  const raf = window.requestAnimationFrame.bind(window);
  w.raf = raf;
  window.requestAnimationFrame = (f) => raf((now) => {
    const t = performance.now();
    try { f(now); } finally { w.script += performance.now() - t; }
  });
}

// Runs in the page: scroll from top to bottom at a constant speed and keep
// count separately for each of `parts` stretches. `still` stays at the top.
function scrollThrough(parts, seconds, still = false) {
  const w = window.speedWatch;
  w.result = null;
  scrollTo(0, 0);
  // An entry appears once a download has finished.
  const loaded = () => performance.getEntriesByType('resource').some((e) => /traces\.bin/.test(e.name));
  const rows = [];
  let row = null, start = 0, last = 0;
  const step = (now) => {
    if (!start) start = last = now;
    const at = (now - start) / 1000 / seconds;
    if (row) { row.ticks++; row.ms += now - last; row.worst = Math.max(row.worst, now - last); }
    if (now - last > 45) w.note(`GAP at ${at.toFixed(3)} ${document.querySelector('.pane')?.style.transform} ${document.querySelector('.track')?.style.visibility}`, now - last);
    last = now;
    const i = Math.floor(at * parts);
    if (i !== rows.length - 1 || at >= 1) {
      if (row) { row.pictures = w.pictures - row.p0; row.script = w.script - row.s0; row.size = w.size; row.loaded = loaded(); }
      if (at >= 1) { w.result = rows.map(({ p0, s0, ...r }) => r); return; }
      rows.push(row = { ticks: 0, ms: 0, worst: 0, p0: w.pictures, s0: w.script });
    }
    w.at = still ? 0 : at;
    if (!still) scrollTo(0, at * (document.documentElement.scrollHeight - innerHeight));
    w.raf(step);
  };
  setTimeout(() => w.raf(step), still ? 0 : 1500);
}

// Runs in the page. A page that reloaded itself has lost the counters.
function result() {
  if (!window.speedWatch) throw new Error('the page reloaded itself');
  return window.speedWatch.result;
}

/** Resolution changes (seconds since loading, share of the page scrolled) and
 *  how often the graphics were cut off. */
const events = (run) => run(() => ({ changes: window.speedWatch.changes, lost: window.speedWatch.lost, log: window.speedWatch.log }));

/** Seconds from opening the page to its text, its first picture, playing and
 *  the end of the download, or null where the page doesn't say. */
const opening = (run) => run(() => {
  const mark = (name) => performance.getEntriesByName(name)[0]?.startTime / 1000 || null;
  const traces = performance.getEntriesByType('resource').find((e) => /traces\.bin/.test(e.name));
  return { text: mark('first-contentful-paint'), picture: mark('first picture'), playing: mark('playing'),
    loaded: traces ? traces.responseEnd / 1000 : null };
});

const toRates = (rows) => rows.map((r) => ({
  pictures: r.pictures / r.ms * 1000, fps: r.ticks / r.ms * 1000, worst: r.worst,
  script: r.pictures ? r.script / r.pictures : 0, size: r.size, loaded: r.loaded,
}));

/** Stay at the top from the first picture on, where every new picture is the
 *  animation moving: 30 a second when it plays at full speed. */
export async function measureStill({ go, run }, url, { parts = 12, seconds = 60 } = {}) {
  await go(url);
  await run(watch);
  await until(run, () => window.speedWatch.pictures > 0, 'Loading', 120);
  await run(scrollThrough, parts, seconds, true);
  const rows = await until(run, result, 'Watching', seconds * 3 + 20);
  return { passes: [toRates(rows)], ...await events(run), open: await opening(run) };
}

/** Stay at the top for `rest` seconds, reported as the first pass, then scroll
 *  through the page `passes` times. Rates are per second, times in ms. */
export async function measureStory({ go, run }, url, { rest = 0, passes = 2, parts = 16, seconds = 24 } = {}) {
  const variants = {
    base: () => {},
    layers: () => { document.head.insertAdjacentHTML('beforeend', '<style>.pane,.screen,.track,.hole{will-change:transform}</style>'); },
    nodraw: () => { CanvasRenderingContext2D.prototype.drawImage = () => {}; },
    nodecode: () => { VideoDecoder.prototype.decode = () => {}; },
    nocanvas: () => { document.getElementById('clip').style.display = 'none'; },
    notags: () => { document.head.insertAdjacentHTML('beforeend', '<style>.tag,.pane::after{display:none!important}</style>'); },
    nopane: () => { document.querySelector('.pane').style.display = 'none'; },
  };
  for (const [name, f] of Object.entries(variants)) {
    await go(url);
    await until(run, () => document.querySelector('.track').style.visibility === 'visible', 'Clip', 60);
    await run(f);
    await run(() => {
      const m = document.documentElement.scrollHeight - innerHeight, log = window.gaps = [];
      scrollTo(0, 0.45 * m);
      setTimeout(() => {
        let start = 0, last = 0;
        const step = (now) => {
          if (!start) start = last = now;
          const t = (now - start) / 9000;
          if (now - last > 34) log.push(`${(0.45 + t * 0.35).toFixed(3)}:${Math.round(now - last)}`);
          last = now;
          scrollTo(0, (0.45 + t * 0.35) * m);
          if (t < 1) requestAnimationFrame(step); else window.gapsDone = true;
        };
        requestAnimationFrame(step);
      }, 1500);
    });
    await until(run, () => window.gapsDone, 'Variant', 60);
    console.log(`PROBE ${name} ${await run(() => window.gaps.join(' '))}`);
  }
  await go(url);
  await run(watch);
  await until(run, () => window.speedWatch.pictures > 0, 'Loading', 120);
  const out = [];
  if (rest) {
    await run(scrollThrough, Math.ceil(rest / 2), rest, true);
    out.push(toRates(await until(run, result, 'Resting', rest * 3 + 20)));
  }
  for (let p = 0; p < passes; p++) {
    await run(scrollThrough, parts, seconds);
    const rows = await until(run, result, 'Scrolling', seconds * 3 + 20);
    out.push(toRates(rows));
  }
  const ev = await events(run);
  console.log(`PROBE ${JSON.stringify(ev.log)}`);
  return { passes: out, ...ev, open: await opening(run) };
}

/** Photograph the page, scrolled by each of `places` (0 to 1), and say how large
 *  its canvas is. Allows a few seconds for things to start. */
export async function lookAt({ go, run, shoot }, url, places) {
  await go(url);
  await until(run, () => document.body.classList.contains('drawn'), 'Loading', 120);
  const out = [];
  for (const at of places) {
    // In steps, as a reader would, so that what loads on approach gets to load.
    await run((to) => {
      const from = scrollY, end = to * (document.documentElement.scrollHeight - innerHeight);
      let i = 0;
      const id = setInterval(() => { scrollTo(0, from + (end - from) * ++i / 20); if (i === 20) clearInterval(id); }, 100);
    }, at);
    await sleep(5000);
    const png = await shoot();
    const state = await run(() => {
      const c = document.querySelector('canvas');
      return `canvas ${c.width}x${c.height}`;
    });
    out.push({ at, png, state });
  }
  return out;
}

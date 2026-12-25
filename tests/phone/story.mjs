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
  const w = window.speedWatch = { pictures: 0, script: 0, width: 0 };
  const gl = WebGL2RenderingContext.prototype, draw = gl.drawArrays;
  gl.drawArrays = function (mode, ...rest) {
    if (mode === this.POINTS) { w.pictures++; w.width = this.canvas.width; }
    return draw.call(this, mode, ...rest);
  };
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
    last = now;
    const i = Math.floor(at * parts);
    if (i !== rows.length - 1 || at >= 1) {
      if (row) { row.pictures = w.pictures - row.p0; row.script = w.script - row.s0; row.width = w.width; row.loaded = loaded(); }
      if (at >= 1) { w.result = rows.map(({ p0, s0, ...r }) => r); return; }
      rows.push(row = { ticks: 0, ms: 0, worst: 0, p0: w.pictures, s0: w.script });
    }
    if (!still) scrollTo(0, at * (document.documentElement.scrollHeight - innerHeight));
    w.raf(step);
  };
  setTimeout(() => w.raf(step), still ? 0 : 1500);
}

const toRates = (rows) => rows.map((r) => ({
  pictures: r.pictures / r.ms * 1000, fps: r.ticks / r.ms * 1000, worst: r.worst,
  script: r.pictures ? r.script / r.pictures : 0, width: r.width, loaded: r.loaded,
}));

/** Stay at the top from the first picture on, where every new picture is the
 *  animation moving: 30 a second when it plays at full speed. */
export async function measureStill({ go, run }, url, { parts = 12, seconds = 60 } = {}) {
  await go(url);
  await run(watch);
  await until(run, () => window.speedWatch.pictures > 0, 'Loading', 120);
  await run(scrollThrough, parts, seconds, true);
  return [toRates(await until(run, () => window.speedWatch.result, 'Watching', seconds * 3 + 20))];
}

/** Scroll through the page `passes` times. Rates are per second, times in ms. */
export async function measureStory({ go, run }, url, { passes = 2, parts = 8, seconds = 24 } = {}) {
  await go(url);
  await run(watch);
  await until(run, () => window.speedWatch.pictures > 0, 'Loading', 120);
  const out = [];
  for (let p = 0; p < passes; p++) {
    await run(scrollThrough, parts, seconds);
    const rows = await until(run, () => window.speedWatch.result, 'Scrolling', seconds * 3 + 20);
    out.push(toRates(rows));
  }
  return out;
}

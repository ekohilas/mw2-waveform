// Loader for the files that tools/web/pack_traces.py writes. traces.bin is unpacked by a
// worker (codec.js, which describes the coding); this file turns its curves into vertices.

import { wholeTint } from './codec.js';

const startWorker = () => new Worker(new URL('./codec.js', import.meta.url), { type: 'module' });

/** Wait before trying again, but not after the phone says that it is back online. */
const pause = (ms) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); removeEventListener('online', done); resolve(); };
  const timer = setTimeout(done, ms);
  addEventListener('online', done);
});

/**
 * The bytes of a file, in chunks. When the connection drops, as phones' connections do, it
 * carries on from there, for as long as it takes. Throws when the server doesn't have the file,
 * or has another version by then. `response` is what fetch(url, options) returned.
 */
export async function* download(url, response, options = {}) {
  let got = 0, tries = 0, version = null;
  for (;;) {
    const res = await response.catch(() => null);
    if (res?.status === 416 && got) return;      // there is no more: it dropped at the very end
    if (res && !res.ok && (res.status < 500 || !got)) throw new Error(`fetch ${res.url}: ${res.status}`);
    if (res?.ok) {
      const modified = res.headers.get('last-modified');
      version ??= modified;
      if (modified !== version) throw new Error(`${res.url} changed during the download`);
      // Part of a compressed file can't be unpacked, so then ask for all of it.
      const usable = res.status !== 206 || (!res.headers.get('content-encoding') && res.headers.get('content-range')?.startsWith(`bytes ${got}-`));
      if (!usable) {
        res.body.cancel().catch(() => {});
        response = fetch(url, options);
        continue;
      }
      let skip = res.status === 206 ? 0 : got;   // what a server that sends the whole file repeats
      const reader = res.body.getReader();
      for (;;) {
        const part = await reader.read().catch(() => null);
        if (!part) break;
        if (part.done) return;
        const fresh = part.value.subarray(Math.min(skip, part.value.length));
        skip -= part.value.length - fresh.length;
        if (!fresh.length) continue;
        got += fresh.length;
        tries = 0;
        yield fresh;
      }
    }
    await pause(Math.min(8000, 500 * 2 ** tries++));
    // Now and then for all of it: a browser may refuse a part that arrives compressed.
    response = fetch(url, got && tries % 3 ? { ...options, headers: { range: `bytes=${got}-` } } : options);
  }
}

/**
 * Fetch a pack and read it as it arrives. Resolves once the index is in; the
 * frames follow in order. The result has the index as `meta`, plus
 *   has(c)    whether content frame c can be drawn
 *   size      of the file, bytes
 *   progress  arrived share of it, 0..1
 *   whole     promise for the end of it all
 * onProgress runs after every chunk, and when a frame is ready. `response` is what fetch(url) returned.
 * `worker` runs codec.js. A page starts it along with the download: a browser may fetch the
 * worker's script again, and behind the traces that would hold up the first picture.
 */
export async function loadPack(url, response, onProgress = () => {}, worker = startWorker()) {
  const chunks = download(url, response);
  let buf = new Uint8Array(1 << 16), got = 0, ended = false;
  const read = async () => {
    const { done, value } = await chunks.next();
    if (done) ended = true;
    return value;
  };
  const collect = async (until) => {             // into buf
    while (got < until) {
      const value = await read();
      if (ended) throw new Error(`trace pack ends early, at ${got} bytes`);
      if (got + value.length > buf.length) {
        const grown = new Uint8Array(Math.max(buf.length * 2, got + value.length));
        grown.set(buf.subarray(0, got));
        buf = grown;
      }
      buf.set(value, got);
      got += value.length;
    }
  };
  await collect(12);
  if (String.fromCharCode(...buf.subarray(0, 4)) !== 'MW2T') throw new Error('not a trace pack');
  const base = 12 + new DataView(buf.buffer).getUint32(8, true);
  await collect(base);
  const meta = JSON.parse(new TextDecoder().decode(buf.subarray(12, base)));
  const byC = new Map(meta.frames.map((fr) => [fr.c, fr]));
  const pack = { meta, base, byC, progress: 0, size: 0, has: (c) => byC.get(c).ready === true };
  if (meta.dtype === 'f32') {                    // for comparisons only, so it needn't show before its end
    const last = meta.frames.at(-1), size = pack.size = base + last.off.tint + 2 * meta.tint[0] * meta.tint[1] * 4;
    worker.terminate();
    pack.whole = collect(size).then(() => {
      pack.buf = buf.buffer;
      for (const fr of meta.frames) fr.ready = true;
      pack.progress = 1;
      onProgress(pack);
      return pack;
    });
    return pack;
  }
  if (meta.dtype !== 'coded') throw new Error(`unknown kind of trace pack (${meta.dtype}): run tools/web/pack_traces.py`);
  const size = pack.size = meta.frames.reduce((a, fr) => a + fr.size, base);
  pack.whole = new Promise((resolve, reject) => {
    let next = 0;
    const fail = (e) => reject(new Error(`unpacking the traces failed: ${e.message || 'the worker did not start'}`));
    if (worker.failed) fail(worker.failed);      // before this module ran
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      const fr = meta.frames[next++];
      fr.data = data;
      fr.ready = true;
      onProgress(pack);
      if (next === meta.frames.length) { worker.terminate(); resolve(pack); }
    };
    const pass = (bytes) => {
      pack.progress = got / size;
      worker.postMessage(bytes, [bytes.buffer]);
      onProgress(pack);
    };
    (async () => {
      worker.postMessage({ meta });
      pass(buf.slice(base, got));
      while (got < size) {
        const value = await read();
        if (ended) throw new Error(`trace pack ends early, at ${got} bytes`);
        got += value.length;
        pass(value);
      }
    })().catch(reject);
  });
  pack.whole.catch(() => worker.terminate());    // reported where it is awaited
  return pack;
}

const kept = {};
/** Working memory of at least n numbers, reused so that playback leaves less to clean up. */
function scratch(name, n) {
  if (!kept[name] || kept[name].length < n) kept[name] = new Float64Array(Math.max(n, 8192));
  return kept[name];
}

const W = new Float64Array(4);
/** Weights W of control points j..j+3 at s, on the span j <= s <= j + 1 of a
 *  uniform cubic B-spline whose ends sit on the first and last of n points. */
function weights(s, j, n) {
  const last = n - 3;
  W[0] = 1; W[1] = W[2] = W[3] = 0;
  for (let d = 1; d <= 3; d++) {
    let carry = 0;
    for (let i = 0; i < d; i++) {
      const a = Math.max(j + 1 - d + i, 0), b = Math.min(j + 1 + i, last), w = W[i] / (b - a);
      W[i] = carry + (b - s) * w;
      carry = (s - a) * w;
    }
    W[d] = carry;
  }
}

// PyTorch's bicubic, A = -0.75
function cubic(x) {
  x = Math.abs(x);
  return x <= 1 ? (1.25 * x - 2.25) * x * x + 1 : x < 2 ? ((-0.75 * x + 3.75) * x - 6) * x + 3 : 0;
}

const enlargers = new Map();
/** For each of b samples, the 4 of a samples it is made of, and their weights. */
function enlarger(a, b) {
  const key = a * 65536 + b;
  let e = enlargers.get(key);
  if (!e) {
    e = { at: new Uint16Array(4 * b), w: new Float64Array(4 * b) };
    for (let i = 0; i < b; i++) {
      const s = (i + 0.5) * a / b - 0.5, f = Math.floor(s);
      for (let k = 0; k < 4; k++) {
        e.at[4 * i + k] = Math.min(a - 1, Math.max(0, f - 1 + k));
        e.w[4 * i + k] = cubic(s - f + 1 - k);
      }
    }
    enlargers.set(key, e);
  }
  return e;
}

/** Three haze grids (gh x gw) enlarged to h x w, as the RGBA light that the renderer takes; 0 outside rows r0..r1. */
function enlargeHaze(grid, gh, gw, h, w, [r0, r1], gain) {
  const out = new Float32Array(4 * h * w);
  if (r0 === r1) return out;
  const { at: xa, w: xw } = enlarger(gw, w), { at: ya, w: yw } = enlarger(gh, h), wide = scratch('wide', gh * w);
  for (let c = 0; c < 3; c++) {
    const plane = c * gh * gw, unit = gain[c];
    for (let r = ya[4 * r0]; r <= ya[4 * r1 - 1]; r++) for (let i = 0, k = 0, g = plane + r * gw, o = r * w; i < w; i++, k += 4) {
      wide[o + i] = xw[k] * grid[g + xa[k]] + xw[k + 1] * grid[g + xa[k + 1]] + xw[k + 2] * grid[g + xa[k + 2]] + xw[k + 3] * grid[g + xa[k + 3]];
    }
    for (let r = r0; r < r1; r++) {
      const k = 4 * r, a = ya[k] * w, b = ya[k + 1] * w, c1 = ya[k + 2] * w, d = ya[k + 3] * w, wa = yw[k] * unit, wb = yw[k + 1] * unit, wc = yw[k + 2] * unit, wd = yw[k + 3] * unit;
      for (let i = 0, o = 4 * r * w + c; i < w; i++, o += 4) {
        const v = wa * wide[a + i] + wb * wide[b + i] + wc * wide[c1 + i] + wd * wide[d + i];
        out[o] = v > 0 ? v : 0;
      }
    }
  }
  return out;
}

/** Three planes of haze, in units of haze_rgb, as the RGBA light that the renderer takes. */
function colourHaze(planes, rgb) {
  const n = planes[0].length, out = new Float32Array(4 * n);
  for (let k = 0; k < 3; k++) for (let i = 0; i < n; i++) out[4 * i + k] = planes[k][i] * rgb[k];
  return out;
}

/** The tint's red and blue plane, `scale` steps per unit, as pairs of bytes. */
function pairTint(planes, scale) {
  const n = planes.length / 2, out = new Int8Array(2 * n);
  for (let i = 0; i < n; i++) { out[2 * i] = planes[i] * scale; out[2 * i + 1] = planes[n + i] * scale; }
  return out;
}

function decodeCurves({ meta }, fr) {
  const { n, lens, m, skip, x: cx, y: cy, b: cb, u: cu, haze, tint } = fr.data, S = n.length;
  const total = lens.reduce((a, v) => a + v, 0);
  const [gh, gw] = fr.haze || meta.haze, [h, w] = fr.haze_shape || meta.haze_shape, [th, tw] = meta.tint;
  const x = new Float32Array(total), y = new Float32Array(total), b = new Float32Array(total), u = new Float32Array(total);
  const pos = 1 / meta.q_scale, off = meta.q_off, light = 1 / meta.b_scale, width = 2 / 255;
  for (let k = 0, c = 0, i = 0; k < S; c += n[k++]) {
    if (n[k] === lens[k]) {                      // the control points are the vertices
      for (let p = c; p < c + n[k]; p++, i++) {
        x[i] = cx[p] * pos - off; y[i] = cy[p] * pos - off; b[i] = cb[p] * light; u[i] = cu[p] * width;
      }
      continue;
    }
    const step = (n[k] - 3) / (m[k] - 1), last = n[k] - 4;
    for (let r = skip[k], end = r + lens[k]; r < end; r++, i++) {
      const s = r * step, j = Math.min(s | 0, last), p = c + j;
      let w0, w1, w2, w3;
      if (j > 1 && j < last - 1) {               // away from the ends, all spans have the same weights
        const t = s - j, q = 1 - t;
        w0 = q * q * q / 6; w3 = t * t * t / 6;
        w1 = 2 / 3 - t * t * (1 - t / 2); w2 = 1 - w0 - w1 - w3;
      } else if (n[k] > 6) {                     // the first two spans, and the last two mirrored
        const back = j > 1, i0 = back ? last - j : j, t = back ? j + 1 - s : s - j, q = 1 - t, t2 = t * t, t3 = t2 * t;
        if (i0) { w0 = q * q * q / 4; w2 = (1 + 3 * t + 3 * t2 - 3 * t3) / 6; } else { w0 = q * q * q; w2 = 1.5 * t2 - 11 / 12 * t3; }
        w3 = t3 / 6;
        w1 = 1 - w0 - w2 - w3;
        if (back) { let v = w0; w0 = w3; w3 = v; v = w1; w1 = w2; w2 = v; }
      } else {
        weights(s, j, n[k]);
        w0 = W[0]; w1 = W[1]; w2 = W[2]; w3 = W[3];
      }
      x[i] = (w0 * cx[p] + w1 * cx[p + 1] + w2 * cx[p + 2] + w3 * cx[p + 3]) * pos - off;
      y[i] = (w0 * cy[p] + w1 * cy[p + 1] + w2 * cy[p + 2] + w3 * cy[p + 3]) * pos - off;
      b[i] = (w0 * cb[p] + w1 * cb[p + 1] + w2 * cb[p + 2] + w3 * cb[p + 3]) * light;
      u[i] = (w0 * cu[p] + w1 * cu[p + 1] + w2 * cu[p + 2] + w3 * cu[p + 3]) * width;
    }
  }
  const look = { ...meta.look, ...fr.look };
  return { c: fr.c, lens, x, y, b, u, haze: enlargeHaze(haze, gh, gw, h, w, fr.haze_rows, look.haze_rgb.map((v) => v / meta.haze_scale)), hazeW: w, hazeH: h, hazeRows: fr.haze_rows,
    tint: wholeTint(th, tw, tint, new Int8Array(2 * th * tw)), tintW: tw, tintH: th, tintSteps: meta.tint_steps, look };
}

/** Decoded strand arrays (Float32Array x, y, b, u; Uint32Array lens), haze (RGBA light
 *  per cell, all 0 outside rows hazeRows) and tint (log2 of the red and blue gain of the strands' light, * tintSteps). */
export function decodeFrame(pack, c) {
  const { meta, buf, base } = pack;
  const fr = pack.byC.get(c);
  if (!fr) return null;
  if (meta.dtype === 'coded') return decodeCurves(pack, fr);
  const [h, w] = fr.haze_shape, f32 = (name, n) => new Float32Array(buf, base + fr.off[name], n);
  const [x, y, b, u] = ['x', 'y', 'b', 'u'].map((k) => f32(k, fr.n_verts));
  const [th, tw] = meta.tint, hz = f32('haze', 3 * h * w);
  return { c, lens: new Uint32Array(buf, base + fr.off.lens, fr.n_strands), x, y, b, u,
    haze: colourHaze([0, 1, 2].map((k) => hz.subarray(k * h * w, (k + 1) * h * w)), fr.look.haze_rgb), hazeW: w, hazeH: h,
    tint: pairTint(f32('tint', 2 * th * tw), meta.tint_steps), tintW: tw, tintH: th, tintSteps: meta.tint_steps, look: fr.look };
}

// Output frame i (59.94 fps) shows content frame c (29.97 fps, each held 2 frames).
export function contentIndex(i) {
  return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1);
}

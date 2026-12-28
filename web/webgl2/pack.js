// Loader for the binary written by tools/web/pack_traces.py, which describes it.
import { drawing, formulaStrokes } from './formulas.js';

/**
 * Fetch a pack and read it as it arrives. Resolves once the index is in; the
 * frames follow in order. The result has the decoder's `meta`, plus
 *   has(c)    whether content frame c has arrived
 *   progress  arrived share of the file, 0..1
 *   whole     promise for the end of the download
 * onProgress runs after every chunk. `response` is what fetch() returned.
 */
export async function loadPack(response, onProgress = () => {}) {
  const res = await response;
  if (!res.ok) throw new Error(`fetch ${res.url}: ${res.status} (run tools/web/pack_traces.py)`);
  const reader = res.body.getReader();
  let buf = new Uint8Array(1 << 18), got = 0, pack = null;
  const read = async (until) => {
    while (got < until()) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`trace pack ends early, at ${got} bytes`);
      if (got + value.length > buf.length) {
        const grown = new Uint8Array(Math.max(buf.length * 2, got + value.length));
        grown.set(buf.subarray(0, got));
        buf = grown;
      }
      buf.set(value, got);
      got += value.length;
      if (pack) { pack.progress = got / pack.size; onProgress(pack); }
    }
  };
  await read(() => 12);
  const start = 12 + new DataView(buf.buffer).getUint32(8, true);
  await read(() => start);
  pack = parsePack(buf.buffer);
  pack.has = (c) => got >= pack.byC.get(c).end;
  if (buf.length < pack.size) {              // the index gives the file size: allocate once
    const full = new Uint8Array(pack.size);
    full.set(buf.subarray(0, got));
    buf = full;
    pack.buf = buf.buffer;
  }
  pack.progress = got / pack.size;
  pack.whole = read(() => pack.size).then(() => pack);
  onProgress(pack);
  return pack;
}

export function parsePack(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'MW2T') throw new Error('not a trace pack');
  const jsonLen = dv.getUint32(8, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, jsonLen)));
  if (meta.dtype !== 'curves' && meta.dtype !== 'f32') throw new Error(`unknown kind of trace pack (${meta.dtype}): run tools/web/pack_traces.py`);
  const base = 12 + jsonLen;
  const byC = new Map();
  let size = base;
  for (const fr of meta.frames) {
    if (meta.dtype === 'curves') {
      fr.start = size;
      size += fr.size;
    } else {
      size = base + fr.off.tint + 2 * meta.tint[0] * meta.tint[1] * 4;    // tint is a frame's last array
    }
    fr.end = size;
    byC.set(fr.c, fr);
  }
  return { meta, buf, base, byC, size };
}

const kept = {};
/** Working memory of at least n numbers, reused so that playback leaves less to clean up. */
function scratch(name, n) {
  if (!kept[name] || kept[name].length < n) kept[name] = new Float64Array(Math.max(n, 8192));
  return kept[name];
}

/** Undo fold() of pack_traces.py for each strand: n[k] numbers whose
 *  differences, or differences of differences (order 2), were stored. */
function unfold(low, high, n, order, name) {
  const out = scratch(name, low.length);
  for (let k = 0, i = 0; k < n.length; k++) {
    let v = 0, d = 0;
    for (const end = i + n[k]; i < end; i++) {
      const z = low[i] | high[i] << 8, e = z >> 1 ^ -(z & 1);
      d = order === 2 ? d + e : e;
      v += d;
      out[i] = v &= 0xffff;
    }
  }
  return out;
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

/** The haze grid (gh x gw) enlarged to h x w; 0 outside rows r0..r1. */
function enlargeHaze(grid, gh, gw, h, w, [r0, r1]) {
  const out = new Float32Array(h * w);
  if (r0 === r1) return out;
  const { at: xa, w: xw } = enlarger(gw, w), { at: ya, w: yw } = enlarger(gh, h);
  const wide = scratch('wide', gh * w);
  for (let r = ya[4 * r0]; r <= ya[4 * r1 - 1]; r++) for (let i = 0, k = 0, g = r * gw, o = r * w; i < w; i++, k += 4) {
    wide[o + i] = xw[k] * grid[g + xa[k]] + xw[k + 1] * grid[g + xa[k + 1]] + xw[k + 2] * grid[g + xa[k + 2]] + xw[k + 3] * grid[g + xa[k + 3]];
  }
  for (let r = r0; r < r1; r++) {
    const k = 4 * r, a = ya[k] * w, b = ya[k + 1] * w, c = ya[k + 2] * w, d = ya[k + 3] * w, wa = yw[k], wb = yw[k + 1], wc = yw[k + 2], wd = yw[k + 3];
    for (let i = 0, o = r * w; i < w; i++) {
      const v = wa * wide[a + i] + wb * wide[b + i] + wc * wide[c + i] + wd * wide[d + i];
      out[o + i] = v > 0 ? v : 0;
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

/** Write the strokes that come from formulas to the end of the vertex arrays. */
function addStrokes(more, c, to) {
  let at = to.x.length - more.reduce((a, s) => a + s.n, 0);
  for (const s of more) { s.write(drawing(c), to, at); at += s.n; }
}

function decodeCurves({ meta, buf }, fr) {
  const S = fr.n_strands, table = new Uint16Array(buf.slice(fr.start, fr.start + 8 * S));
  const more = formulaStrokes(meta.formulas, fr.c), lens = new Uint32Array(S + more.length);
  lens.set(table.subarray(0, S));
  more.forEach((s, k) => { lens[S + k] = s.n; });
  const n = table.subarray(S, 2 * S), m = table.subarray(2 * S, 3 * S), skip = table.subarray(3 * S);
  const N = n.reduce((a, v) => a + v, 0), total = lens.reduce((a, v) => a + v, 0);
  const [gh, gw] = fr.haze || meta.haze, [h, w] = fr.haze_shape || meta.haze_shape;
  let at = fr.start + 8 * S;
  const bytes = (count) => { at += count; return new Uint8Array(buf, at - count, count); };
  const x0 = bytes(N), y0 = bytes(N), b0 = bytes(N), cu = bytes(N), h0 = bytes(3 * gh * gw), [th, tw] = meta.tint;
  const tint = pairTint(new Int8Array(buf, at, 2 * th * tw), 1);
  at += 2 * th * tw;
  const cx = unfold(x0, bytes(N), n, 1, 'x'), cy = unfold(y0, bytes(N), n, 2, 'y'), cb = unfold(b0, bytes(N), n, 2, 'b'), h1 = bytes(3 * gh * gw);

  const x = new Float32Array(total), y = new Float32Array(total), b = new Float32Array(total), u = new Float32Array(total);
  addStrokes(more, fr.c, { x, y, b, u });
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
  const grid = scratch('grid', gh * gw), dark = 1 / meta.haze_scale;
  const planes = [0, 1, 2].map((k) => {
    for (let i = 0, j = k * gh * gw; i < gh * gw; i++, j++) grid[i] = (h0[j] | h1[j] << 8) * dark;
    return enlargeHaze(grid, gh, gw, h, w, fr.haze_rows);
  });
  return { c: fr.c, lens, x, y, b, u, haze: colourHaze(planes, look.haze_rgb), hazeW: w, hazeH: h, hazeRows: fr.haze_rows,
    tint, tintW: tw, tintH: th, tintSteps: meta.tint_steps, look };
}

/** Decoded strand arrays (Float32Array x, y, b, u; Uint32Array lens), haze (RGBA light
 *  per cell, all 0 outside rows hazeRows) and tint (log2 of the red and blue gain of the strands' light, * tintSteps). */
export function decodeFrame(pack, c) {
  const { meta, buf, base } = pack;
  const fr = pack.byC.get(c);
  if (!fr) return null;
  if (meta.dtype === 'curves') return decodeCurves(pack, fr);
  const [h, w] = fr.haze_shape, f32 = (name, n) => new Float32Array(buf, base + fr.off[name], n);
  const more = formulaStrokes(meta.formulas, c), all = fr.n_verts + more.reduce((a, s) => a + s.n, 0);
  const [x, y, b, u] = ['x', 'y', 'b', 'u'].map((k) => { const v = new Float32Array(all); v.set(f32(k, fr.n_verts)); return v; });
  addStrokes(more, c, { x, y, b, u });
  const [th, tw] = meta.tint, hz = f32('haze', 3 * h * w);
  return { c, lens: Uint32Array.from([...new Uint32Array(buf, base + fr.off.lens, fr.n_strands), ...more.map((s) => s.n)]), x, y, b, u,
    haze: colourHaze([0, 1, 2].map((k) => hz.subarray(k * h * w, (k + 1) * h * w)), fr.look.haze_rgb), hazeW: w, hazeH: h,
    tint: pairTint(f32('tint', 2 * th * tw), meta.tint_steps), tintW: tw, tintH: th, tintSteps: meta.tint_steps, look: fr.look };
}

// Output frame i (59.94 fps) shows content frame c (29.97 fps, each held 2 frames).
export function contentIndex(i) {
  return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1);
}

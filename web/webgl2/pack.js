// Loader for the binary written by tools/web/pack_traces.py, which describes it.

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
      size = base + fr.off.haze + fr.haze_shape[0] * fr.haze_shape[1] * 4;    // haze is a frame's last array
    }
    fr.end = size;
    byC.set(fr.c, fr);
  }
  return { meta, buf, base, byC, size };
}

/** Undo fold() of pack_traces.py for each strand: n[k] numbers whose
 *  differences, or differences of differences (order 2), were stored. */
function unfold(low, high, n, order) {
  const out = new Uint16Array(low.length);
  for (let k = 0, i = 0; k < n.length; k++) {
    let v = 0, d = 0;
    for (const end = i + n[k]; i < end; i++) {
      const z = low[i] | high[i] << 8, e = z >> 1 ^ -(z & 1);
      d = order === 2 ? d + e : e;
      v += d;
      out[i] = v;                                // wraps at 2^16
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
  const X = enlarger(gw, w), Y = enlarger(gh, h), out = new Float32Array(h * w), wide = new Float64Array(gh * w);
  for (let r = 0; r < gh; r++) for (let i = 0; i < w; i++) {
    let v = 0;
    for (let k = 4 * i; k < 4 * i + 4; k++) v += X.w[k] * grid[r * gw + X.at[k]];
    wide[r * w + i] = v;
  }
  for (let r = r0; r < r1; r++) for (let i = 0; i < w; i++) {
    let v = 0;
    for (let k = 4 * r; k < 4 * r + 4; k++) v += Y.w[k] * wide[Y.at[k] * w + i];
    out[r * w + i] = Math.max(v, 0);
  }
  return out;
}

function decodeCurves({ meta, buf }, fr) {
  const S = fr.n_strands, table = new Uint16Array(buf.slice(fr.start, fr.start + 8 * S));
  const lens = Uint32Array.from(table.subarray(0, S)), n = table.subarray(S, 2 * S), m = table.subarray(2 * S, 3 * S), skip = table.subarray(3 * S);
  const N = n.reduce((a, v) => a + v, 0), total = lens.reduce((a, v) => a + v, 0);
  const [gh, gw] = fr.haze || meta.haze, [h, w] = fr.haze_shape || meta.haze_shape;
  let at = fr.start + 8 * S;
  const bytes = (count) => { at += count; return new Uint8Array(buf, at - count, count); };
  const x0 = bytes(N), y0 = bytes(N), b0 = bytes(N), cu = bytes(N), h0 = bytes(gh * gw);
  const cx = unfold(x0, bytes(N), n, 1), cy = unfold(y0, bytes(N), n, 2), cb = unfold(b0, bytes(N), n, 2), h1 = bytes(gh * gw);

  const x = new Float32Array(total), y = new Float32Array(total), b = new Float32Array(total), u = new Float32Array(total);
  const pos = 1 / meta.q_scale, off = meta.q_off, light = 1 / meta.b_scale, width = 2 / 255;
  for (let k = 0, c = 0, i = 0; k < S; c += n[k++]) {
    if (n[k] === lens[k]) {                      // the control points are the vertices
      for (let p = c; p < c + n[k]; p++, i++) {
        x[i] = cx[p] * pos - off; y[i] = cy[p] * pos - off; b[i] = cb[p] * light; u[i] = cu[p] * width;
      }
      continue;
    }
    for (let r = skip[k]; r < skip[k] + lens[k]; r++, i++) {
      const s = r * (n[k] - 3) / (m[k] - 1), j = Math.min(Math.floor(s), n[k] - 4), p = c + j;
      weights(s, j, n[k]);
      const w0 = W[0], w1 = W[1], w2 = W[2], w3 = W[3];
      x[i] = (w0 * cx[p] + w1 * cx[p + 1] + w2 * cx[p + 2] + w3 * cx[p + 3]) * pos - off;
      y[i] = (w0 * cy[p] + w1 * cy[p + 1] + w2 * cy[p + 2] + w3 * cy[p + 3]) * pos - off;
      b[i] = (w0 * cb[p] + w1 * cb[p + 1] + w2 * cb[p + 2] + w3 * cb[p + 3]) * light;
      u[i] = (w0 * cu[p] + w1 * cu[p + 1] + w2 * cu[p + 2] + w3 * cu[p + 3]) * width;
    }
  }
  const grid = new Float64Array(gh * gw);
  for (let i = 0; i < grid.length; i++) grid[i] = (h0[i] | h1[i] << 8) / meta.haze_scale;
  return { c: fr.c, lens, x, y, b, u, haze: enlargeHaze(grid, gh, gw, h, w, fr.haze_rows), hazeW: w, hazeH: h, look: { ...meta.look, ...fr.look } };
}

/** Decoded strand arrays (Float32Array x, y, b, u; Uint32Array lens) and haze. */
export function decodeFrame(pack, c) {
  const { meta, buf, base } = pack;
  const fr = pack.byC.get(c);
  if (!fr) return null;
  if (meta.dtype === 'curves') return decodeCurves(pack, fr);
  const [h, w] = fr.haze_shape, f32 = (name, n) => new Float32Array(buf, base + fr.off[name], n);
  const [x, y, b, u] = ['x', 'y', 'b', 'u'].map((k) => f32(k, fr.n_verts));
  return { c, lens: new Uint32Array(buf, base + fr.off.lens, fr.n_strands), x, y, b, u, haze: f32('haze', h * w), hazeW: w, hazeH: h, look: fr.look };
}

// Output frame i (59.94 fps) shows content frame c (29.97 fps, each held 2 frames).
export function contentIndex(i) {
  return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1);
}

// Loader for the binary written by tools/web/pack_traces.py.

function halfToFloat(h) {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * f * 5.960464477539063e-8;          // 2^-24
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * Math.pow(2, e - 15);
}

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
  const base = 12 + jsonLen;
  const byC = new Map();
  let size = base;
  for (const fr of meta.frames) {
    const [th, tw] = fr.tint_shape;
    fr.end = base + fr.off.tint + 2 * th * tw;             // the tint is a frame's last array
    size = Math.max(size, fr.end);
    byC.set(fr.c, fr);
  }
  return { meta, buf, base, byC, size };
}

/** n u16 values; in a compact pack (tools/web/compact_pack.mjs) they are split
 *  into low and high bytes, and x and y hold differences. */
function readU16(pack, off, n, delta) {
  if (!pack.meta.delta) return new Uint16Array(pack.buf, pack.base + off, n);
  const p = new Uint8Array(pack.buf, pack.base + off, 2 * n), v = new Uint16Array(n);
  for (let i = 0, prev = 0; i < n; i++) {
    v[i] = prev + (p[i] | p[n + i] << 8);        // wraps at 2^16
    if (delta) prev = v[i];
  }
  return v;
}

// Decoded strand arrays (Float32Array x, y, b, u; Uint32Array lens), haze (RGBA
// light per cell) and tint (Int8Array: log2 of the red and blue gain * tintSteps).
export function decodeFrame(pack, c) {
  const { meta, buf, base } = pack;
  const fr = pack.byC.get(c);
  if (!fr) return null;
  const n = fr.n_verts, o = fr.off;
  const lens = new Uint32Array(buf, base + o.lens, fr.n_strands);
  const [gh, gw] = fr.haze_shape, cells = gh * gw, [th, tw] = fr.tint_shape;
  let x, y, b, u, hz;
  if (meta.dtype === 'f32') {
    x = new Float32Array(buf, base + o.x, n);
    y = new Float32Array(buf, base + o.y, n);
    b = new Float32Array(buf, base + o.b, n);
    u = new Float32Array(buf, base + o.u, n);
    hz = new Float32Array(buf, base + o.haze, 3 * cells);
  } else {
    const qx = readU16(pack, o.x, n, true), qy = readU16(pack, o.y, n, true);
    const qb = new Uint16Array(buf, base + o.b, n), qu = new Uint8Array(buf, base + o.u, n);
    x = new Float32Array(n); y = new Float32Array(n); b = new Float32Array(n); u = new Float32Array(n);
    const is = 1 / meta.q_scale, off = meta.q_off, bs = meta.b_max / 65535;
    for (let i = 0; i < n; i++) {
      x[i] = qx[i] * is - off;
      y[i] = qy[i] * is - off;
      b[i] = qb[i] * bs;
      u[i] = qu[i] * (2 / 255);
    }
    hz = Float32Array.from(readU16(pack, o.haze, 3 * cells, false), halfToFloat);
  }
  const haze = new Float32Array(4 * cells), planes = new Int8Array(buf, base + o.tint, 2 * th * tw), tint = new Int8Array(2 * th * tw);
  for (let k = 0; k < 3; k++) for (let i = 0; i < cells; i++) haze[4 * i + k] = hz[k * cells + i];
  for (let k = 0; k < 2; k++) for (let i = 0; i < th * tw; i++) tint[2 * i + k] = planes[k * th * tw + i];
  return { c, lens, x, y, b, u, haze, hazeW: gw, hazeH: gh, tint, tintW: tw, tintH: th, tintSteps: meta.tint_steps, look: fr.look };
}

// Output frame i (59.94 fps) shows content frame c (29.97 fps, each held 2 frames).
export function contentIndex(i) {
  return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1);
}

// Loader for the binary written by tools/web/pack_traces.py.

function halfToFloat(h) {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * f * 5.960464477539063e-8;          // 2^-24
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * Math.pow(2, e - 15);
}

export async function loadPack(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url}: ${res.status} (run tools/web/pack_traces.py)`);
  // a compressed response's content-length is the compressed size, so it only
  // serves as a progress estimate
  const total = +res.headers.get('content-length') || 0;
  let buf;
  if (res.body && total && onProgress) {
    const chunks = [];
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress(Math.min(1, got / total));
    }
    const all = new Uint8Array(got);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.length; }
    buf = all.buffer;
  } else {
    buf = await res.arrayBuffer();
  }
  return parsePack(buf);
}

export function parsePack(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'MW2T') throw new Error('not a trace pack');
  const jsonLen = dv.getUint32(8, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, jsonLen)));
  const base = 12 + jsonLen;
  const byC = new Map();
  for (const fr of meta.frames) byC.set(fr.c, fr);
  return { meta, buf, base, byC };
}

// Decoded strand arrays (Float32Array x, y, b, u; Uint32Array lens) and haze.
export function decodeFrame(pack, c) {
  const { meta, buf, base } = pack;
  const fr = pack.byC.get(c);
  if (!fr) return null;
  const n = fr.n_verts, o = fr.off;
  const lens = new Uint32Array(buf, base + o.lens, fr.n_strands);
  const [gh, gw] = fr.haze_shape;
  let x, y, b, u, haze;
  if (meta.dtype === 'f32') {
    x = new Float32Array(buf, base + o.x, n);
    y = new Float32Array(buf, base + o.y, n);
    b = new Float32Array(buf, base + o.b, n);
    u = new Float32Array(buf, base + o.u, n);
    haze = new Float32Array(buf, base + o.haze, gh * gw);
  } else {
    const qx = new Uint16Array(buf, base + o.x, n), qy = new Uint16Array(buf, base + o.y, n);
    const qb = new Uint16Array(buf, base + o.b, n), qu = new Uint8Array(buf, base + o.u, n);
    x = new Float32Array(n); y = new Float32Array(n); b = new Float32Array(n); u = new Float32Array(n);
    const is = 1 / meta.q_scale, off = meta.q_off, bs = meta.b_max / 65535;
    for (let i = 0; i < n; i++) {
      x[i] = qx[i] * is - off;
      y[i] = qy[i] * is - off;
      b[i] = qb[i] * bs;
      u[i] = qu[i] * (2 / 255);
    }
    const qh = new Uint16Array(buf, base + o.haze, gh * gw);
    haze = new Float32Array(gh * gw);
    for (let i = 0; i < qh.length; i++) haze[i] = halfToFloat(qh[i]);
  }
  return { c, lens, x, y, b, u, haze, hazeW: gw, hazeH: gh, look: fr.look };
}

// Output frame i (59.94 fps) shows content frame c (29.97 fps, each held 2 frames).
export function contentIndex(i) {
  return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1);
}

// The seven layers of the waveform, and where the story page puts each of them.
//
// data/layers.bin (tools/web/pack_layers.py) has seven shares for every fourth vertex of
// each strand and for cells of the haze. arrange() copies a drawing's strands once per layer,
// each with its share of the light, and moves every copy by its layer's own scale and place. The
// renderer then draws them like any other strands, so the layers are as sharp as the whole. Shares add up
// to 1: with all layers in one place, the picture is the finished one.

export const N = 7;
const TW = 960, TH = 540;

/** Load the shares. Resolves to { meta, of(c) }, where of(c) has a drawing's shares. */
export async function loadLayers(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${res.url}: ${res.status}`);
  const total = +res.headers.get('content-length') || 0;
  let loaded = 0;
  const count = new TransformStream({ transform(part, to) { onProgress(loaded += part.length, total); to.enqueue(part); } });
  const buf = await new Response(res.body.pipeThrough(count).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const size = new DataView(buf).getUint32(0, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, size)));
  const cells = meta.grid[0] * meta.grid[1], starts = [];
  let at = 4 + size;
  for (const n of meta.knots) { starts.push(at); at += N * (n + cells); }
  const summed = new Map();
  /** Each number is stored less the one before it in its row. */
  const rows = (from, n) => {
    const v = new Uint8Array(buf, from, N * n), sum = new Uint8Array(n);
    for (let l = 0; l < N; l++) for (let i = 0, k = l * n, was = 0; i < n; i++, k++) sum[i] += v[k] = was = was + v[k] & 255;
    return { v, sum, n };
  };
  return {
    meta,
    of(c) {
      const t = (c - 1) / 2;
      if (!summed.has(t)) summed.set(t, { lines: rows(starts[t], meta.knots[t]), haze: rows(starts[t] + N * meta.knots[t], cells) });
      return summed.get(t);
    },
  };
}

// ---- a view: for each layer its scale, slant, place, brightness and the outline of its sheet, then what they share
export const SX = 0, SY = 1, SLANT = 2, OX = 3, OY = 4, LIGHT = 5, SHEET = 6, EACH = 7;
export const CX = N * EACH, CY = CX + 1, WIDTH = CX + 2, GLOW = CX + 3, FINE = CX + 4, SIZE = CX + 5;

/** place(l) returns { sx, sy, slant, ox, oy, light, sheet } of layer l; `shared` { cx, cy, width, glow, fine }. */
export function view(place, { cx = 480, cy = 270, width = 1, glow = 1, fine = 1 } = {}) {
  const v = new Float64Array(SIZE);
  for (let l = 0; l < N; l++) {
    const { s = 1, sx = s, sy = s, slant = 0, ox = 0, oy = 0, light = 1, sheet = 0 } = place(l);
    v.set([sx, sy, slant, ox, oy, light, sheet], l * EACH);
  }
  v.set([cx, cy, width, glow, fine], CX);
  return v;
}
export const blend = (a, b, t) => a.map((v, i) => (v === b[i] ? v : v + (b[i] - v) * t));

/** Where layer l puts the picture's point x, y, in canvas px (960x540, 480, 270 is the middle of the screen). */
export function put(v, l, x, y) {
  const k = l * EACH, dx = (x - v[CX]) * v[k + SX];
  return [480 + dx + v[k + OX], 270 + (y - v[CY]) * v[k + SY] + v[k + SLANT] * dx + v[k + OY]];
}
export function together(v) {
  for (let l = 1; l < N; l++) for (let i = 0; i < EACH; i++) if (Math.abs(v[l * EACH + i] - v[i]) > 1e-4) return false;
  return v[SHEET] === 0;
}

const pool = {};
function room(name, Type, n) {
  if (!pool[name] || pool[name].length < n) {
    const grown = new Type(Math.ceil(n * 1.5));
    if (pool[name]) grown.set(pool[name]);
    pool[name] = grown;
  }
  return pool[name];
}

const SHOWS = 0.0015;                            // strand brightness too low to show

/**
 * A copy of the drawing `fr` with every layer where the view `v` puts it, cut to x0..x1.
 * `shares` is loadLayers().of(c), or null to keep the picture whole; the last `fine` strands are the fine ones.
 */
export function arrange(fr, shares, v, x0, x1, fine = 0) {
  const split = shares && !together(v), layers = [];
  for (let l = 0; l < (split ? N : 1); l++) if (v[l * EACH + LIGHT] > 0.004) layers.push(l);
  let n = 0, strands = 0;
  let X, Y, B, U, lens = room('lens', Uint32Array, 4096);
  const space = (more) => {
    X = room('x', Float32Array, n + more); Y = room('y', Float32Array, n + more); B = room('b', Float32Array, n + more); U = room('u', Float32Array, n + more);
  };
  const end = (from) => {
    if (n - from < 2) { n = from; return; }
    if (strands === lens.length) lens = room('lens', Uint32Array, strands + 1);
    lens[strands++] = n - from;
  };
  const firstFine = fr.lens.length - fine;
  for (const l of layers) {
    const k = l * EACH, sx = v[k + SX], sy = v[k + SY], slant = v[k + SLANT] * sx, light = v[k + LIGHT];
    const ax = 480 + v[k + OX] - v[CX] * sx, ay = 270 + v[k + OY] - v[CY] * sy - v[CX] * slant;
    const w = split && shares.lines, plane = split ? w.v.subarray(l * w.n, (l + 1) * w.n) : null;
    for (let s = 0, at = 0, knot = 0; s < fr.lens.length; s++) {
      const len = fr.lens[s], first = at, first_knot = knot, knots = ((len + 2) >> 2) + 1;
      at += len;
      knot += knots;
      const gain = light * (s >= firstFine ? v[FINE] : 1);
      if (gain * 3 < SHOWS || fr.x[first] * sx + ax > x1 || fr.x[at - 1] * sx + ax < x0) continue;
      if (split) {
        let any = 0;
        for (let i = first_knot; i < knot; i++) any |= plane[i];
        if (!any) continue;
      }
      space(len + 1);
      let from = n, was = false;
      for (let i = 0; i < len; i++) {
        const j = first + i, x = fr.x[j] * sx + ax, y = fr.y[j] * sy + fr.x[j] * slant + ay;
        let part = gain;
        if (split) {
          const q = first_knot + (i >> 2), r = Math.min(q + 1, knot - 1), a = i & 3, span = Math.min(4, len - 1 - (i & ~3)) || 1;
          const p = plane[q] / w.sum[q];
          part *= p + (plane[r] / w.sum[r] - p) * a / span;
        }
        const b = fr.b[j] * part, on = b >= SHOWS && x >= x0 && x <= x1 && y > -60 && y < TH + 60;
        if (!on && !was) { end(from); from = n; }   // dark twice in a row: the strand ends at the first
        X[n] = x; Y[n] = y; B[n] = b; U[n++] = fr.u[j];
        was = on;
      }
      end(from);
    }
    const sheet = v[k + SHEET] * light;
    if (sheet > 0.01) {                          // the sheet's edges are strands too
      const corner = (x, y) => [x * sx + ax, y * sy + x * slant + ay];
      const edge = ([xa, ya], [xb, yb]) => {
        space(2);
        const from = n;
        X[n] = xa; Y[n] = ya; X[n + 1] = Math.max(xb, xa + 0.02); Y[n + 1] = yb;
        for (let i = 0; i < 2; i++, n++) { B[n] = 0.05 * sheet; U[n] = 0; }
        end(from);
      };
      const T = 150, D = 390;
      edge(corner(0, T), corner(TW, T)); edge(corner(0, D), corner(TW, D));
      edge(corner(0, T), corner(0, D)); edge(corner(TW, T), corner(TW, D));
    }
  }
  const wide = v[WIDTH], look = { ...fr.look, sigma: fr.look.sigma.map((s) => s * wide), soft_sigma: fr.look.soft_sigma.map((s) => s * wide) };
  return { ...fr, look, lens: lens.slice(0, strands), x: X ? X.slice(0, n) : new Float32Array(0), y: Y ? Y.slice(0, n) : new Float32Array(0), b: B ? B.slice(0, n) : new Float32Array(0), u: U ? U.slice(0, n) : new Float32Array(0),
    ...moveHaze(fr, split && shares.haze, v, layers), tint: moveTint(fr, v, layers, x0, x1) };
}

function moveHaze({ haze, hazeW: w, hazeH: h, hazeRows }, shares, v, layers) {
  const out = new Float32Array(haze.length), [r0, r1] = hazeRows || [0, h], cell = TW / w, high = TH / h;
  if (r0 === r1) return { haze: out, hazeRows };
  const part = room('haze', Float32Array, haze.length);
  for (const l of layers) {
    const k = l * EACH, light = v[k + LIGHT], sx = v[k + SX], sy = v[k + SY];
    let any = !shares;
    for (let r = r0; r < r1; r++) for (let c = 0; c < w; c++) {
      const i = r * w + c, g = shares ? (r >> 2) * 30 + (c >> 2) : 0, p = shares ? light * shares.v[l * shares.n + g] / shares.sum[g] : light;
      if (p) any = true;
      part[3 * i] = haze[4 * i] * p; part[3 * i + 1] = haze[4 * i + 1] * p; part[3 * i + 2] = haze[4 * i + 2] * p;
    }
    if (!any) continue;
    for (let c = 0; c < w; c++) {
      const X = (c + 0.5) * cell - 480 - v[k + OX], x = (X / sx + v[CX]) / cell - 0.5, xi = Math.floor(x), xf = x - xi;
      if (xi < 0 || xi >= w - 1) continue;
      const base = 270 + v[k + OY] + v[k + SLANT] * X;
      const top = Math.max(0, Math.floor((base + ((r0 - 1) * high - v[CY]) * sy) / high)), bottom = Math.min(h, Math.ceil((base + ((r1 + 1) * high - v[CY]) * sy) / high) + 1);
      for (let r = top; r < bottom; r++) {
        const y = (((r + 0.5) * high - base) / sy + v[CY]) / high - 0.5, yi = Math.floor(y), yf = y - yi;
        if (yi < r0 - 1 || yi >= r1) continue;
        const a = 3 * (Math.max(yi, r0) * w + xi), b = 3 * (Math.min(yi + 1, r1 - 1) * w + xi), o = 4 * (r * w + c);
        const wa = yi < r0 ? 0 : 1 - yf, wb = yi + 1 >= r1 ? 0 : yf;
        for (let q = 0; q < 3; q++) out[o + q] += wa * (part[a + q] * (1 - xf) + part[a + 3 + q] * xf) + wb * (part[b + q] * (1 - xf) + part[b + 3 + q] * xf);
      }
    }
  }
  return { haze: out, hazeRows: [0, h] };
}

/** Every cell takes the colour of the layer nearest to it from top to bottom. */
function moveTint({ tint, tintW: w, tintH: h }, v, layers, x0, x1) {
  const out = new Int8Array(tint.length), cell = TW / w, from = Math.max(0, Math.floor(x0 / cell)), to = Math.min(w, Math.ceil(x1 / cell));
  const pairs = new Int16Array(tint.buffer, tint.byteOffset, w * h), put16 = new Int16Array(out.buffer);
  for (let c = from; c < to; c++) {
    const X = (c + 0.5) * cell - 480;
    const near = layers.map((l) => ({ l, y: 270 + v[l * EACH + OY] + v[l * EACH + SLANT] * (X - v[l * EACH + OX]) + (270 - v[CY]) * v[l * EACH + SY] })).sort((a, b) => a.y - b.y);
    for (let i = 0; i < near.length; i++) {
      const { l } = near[i], k = l * EACH, dx = X - v[k + OX], x = Math.floor((dx / v[k + SX] + v[CX]) / cell);
      if (x < 0 || x >= w) continue;
      const a = i ? (near[i - 1].y + near[i].y) / 2 : 0, b = i < near.length - 1 ? (near[i].y + near[i + 1].y) / 2 : TH;
      const base = 270 + v[k + OY] + v[k + SLANT] * dx, sy = v[k + SY];
      for (let r = Math.max(0, Math.round(a / cell)), e = Math.min(h, Math.round(b / cell)); r < e; r++) {
        const y = Math.floor((((r + 0.5) * cell - base) / sy + v[CY]) / cell);
        if (y >= 0 && y < h) put16[r * w + c] = pairs[y * w + x];
      }
    }
  }
  return out;
}

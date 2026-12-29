// How traces.bin stores the drawings: an entropy coder, and the model of the data that it
// needs. tools/web/squeeze.mjs writes the file with it. In the browser this file is a worker,
// so that unpacking doesn't hold up the animation: see the end.
//
// The coder is an adaptive binary range coder. code...() below take a coder and a drawing. Given a
// Writer, they write the drawing; given a Reader, they fill it in. Both ways run the same
// lines, so they can't disagree about the format. What was coded before, in this drawing and
// the ones before it, predicts the next number, so drawings must be read in order.

// ---- coder. A bit's context is an index into two estimates of how likely a 1 is, one that adapts fast and one slowly.
class Odds {
  constructor(n) {
    this.a = new Uint16Array(n).fill(32768);
    this.b = new Uint16Array(n).fill(32768);
  }
}

export class Reader {
  writing = false;
  constructor(contexts) { this.odds = new Odds(contexts); }
  /** Start on the bytes of one drawing. */
  open(bytes) {
    this.bytes = bytes; this.at = 0; this.range = 0x7fffffff; this.code = 0;
    for (let i = 0; i < 4; i++) this.code = this.code << 8 | this.next();
  }
  next() { return this.at < this.bytes.length ? this.bytes[this.at++] : 0; }
  bit(i) {
    const { a, b } = this.odds, p = a[i], q = b[i], cut = (this.range >>> 12) * (p + q + 32 >>> 5 || 1);
    let v;
    if (this.code < cut) {
      this.range = cut; a[i] = p + (65535 - p >> 4); b[i] = q + (65535 - q >> 7); v = 1;
    } else {
      this.code -= cut; this.range -= cut; a[i] = p - (p >> 4); b[i] = q - (q >> 7); v = 0;
    }
    while (this.range < 0x800000) { this.range <<= 8; this.code = this.code << 8 | this.next(); }
    return v;
  }
  /** n bits without a model. */
  raw(n) {
    let v = 0;
    for (; n > 0; n -= 8) {
      const k = Math.min(n, 8);
      this.range >>>= k;
      const d = this.code / this.range | 0;
      this.code -= d * this.range;
      v = v << k | d;
      while (this.range < 0x800000) { this.range <<= 8; this.code = this.code << 8 | this.next(); }
    }
    return v;
  }
}

export class Writer {
  writing = true;
  constructor(contexts) { this.odds = new Odds(contexts); }
  open() { this.out = []; this.low = 0; this.range = 0x7fffffff; }
  /** The bytes so far are in `out`; `low` is what follows them, 32 bits and a carry. */
  shift() {
    this.range <<= 8;
    this.out.push(Math.floor(this.low / 0x1000000));
    this.low = this.low % 0x1000000 * 256;
  }
  bit(i, v) {
    const { a, b } = this.odds, p = a[i], q = b[i], cut = (this.range >>> 12) * (p + q + 32 >>> 5 || 1);
    if (v) {
      this.range = cut; a[i] = p + (65535 - p >> 4); b[i] = q + (65535 - q >> 7);
    } else {
      this.low += cut; this.range -= cut; a[i] = p - (p >> 4); b[i] = q - (q >> 7);
    }
    while (this.range < 0x800000) this.shift();
    return v;
  }
  raw(n, v) {
    for (let left = n; left > 0; left -= 8) {
      const k = Math.min(left, 8);
      this.range >>>= k;
      this.low += this.range * (v >> left - k & (1 << k) - 1);
      while (this.range < 0x800000) this.shift();
    }
    return v;
  }
  close() {
    for (let i = 0; i < 4; i++) this.shift();
    const { out } = this;
    for (let i = out.length - 1; i > 0; i--) if (out[i] > 255) { out[i] -= 256; out[i - 1]++; }   // carries
    while (out.length && !out[out.length - 1]) out.pop();                                        // the reader adds zeros
    return Uint8Array.from(out);
  }
}

// ---- numbers. Those of 0 and up take MAG contexts: their size in bits, then the two highest bits after the first.
const MAG = 96;
function size(c, at, v) {
  let e = 0;
  while (c.bit(at + e, v + 1 >> e + 1 ? 1 : 0)) e++;
  if (!e) return 0;
  const r = v + 1 - (1 << e);
  let t = c.bit(at + 24 + 4 * e, r >> e - 1 & 1);
  if (e > 1) t = t << 1 | c.bit(at + 25 + 4 * e + t, r >> e - 2 & 1);
  if (e > 2) t = t << e - 2 | c.raw(e - 2, r & (1 << e - 2) - 1);
  return (1 << e) + t - 1;
}
/** A number of either sign. `sign` is the context of its sign. */
function signed(c, at, sign, v) {
  const s = size(c, at, v < 0 ? -v : v);
  return s && c.bit(sign, v < 0 ? 1 : 0) ? -s : s;
}
/** Bits in |v|, and the same in steps of a half. */
const bits = (v) => 32 - Math.clz32(v < 0 ? -v : v);
function halfBits(v) {
  if (v < 0) v = -v;
  if (v < 2) return v;
  const e = 31 - Math.clz32(v);
  return 2 * e + (v >> e - 1 & 1);
}

// ---- contexts of each kind of number, one after the other
let used = 0;
const take = (n) => { const at = used; used += n; return at; };
const KIND = take(3), COUNT = take(2 * MAG), FIRST = take(8 * MAG), FIRST_SIGN = take(2), LENGTH = take(2 * MAG), LENGTH_SIGN = take(2), CUT = take(1);
const B = take(21 * 16 * 4 * MAG), B_SIGN = take(14 * 16);
const U = take(18 * 10 * 10 * 2 * MAG), U_SIGN = take(16 * 3 * 2);
const Y = take(32 * 12 * 4 * MAG), Y_SIGN = take(34 * 34);
const X = take(28 * 28 * 4 * MAG), X_WIDE = take(40 * MAG), X_SIGN = take(40);
const TINT = take(2 * 3 * 36 * 8), TINT_SIGN = take(2 * 9 * 3), TINT_BLOCK = take(2 * 4);
const HAZE = take(3 * 24 * MAG), HAZE_SIGN = take(3 * 24);
export const CONTEXTS = used;
const BLOCK = 5;              // tint cells on a side of the blocks that can be left out

/**
 * Tables that both ways need. meta has
 *   levels   the values that b can take
 *   steps    the steps that x, y and u can be rounded to
 *   fine     [16][steps]: for a stroke of width u / 16, up to which level of b each step of x and y is fine enough
 *   fine_u   [steps]: the same for the step of u
 */
export function model(meta) {
  const L = meta.levels.length;
  const table = (ends) => Uint8Array.from({ length: L }, (_, l) => {
    let k = meta.steps.length - 1;
    while (k > 0 && l > ends[k]) k--;
    return meta.steps[k];
  });
  return { meta, L, levels: Uint16Array.from(meta.levels), step: meta.fine.map(table), stepU: table(meta.fine_u), level: new Uint16Array(65536),
    mean: new Float64Array(28 * 28 * 4), spread: new Float64Array(28 * 28 * 4), seen: new Uint16Array(28 * 28 * 4) };
}

/** Index of the number closest to v in a rising list. */
function nearest(list, v) {
  let i = 0;
  for (let j = list.length - 1; i < j;) { const m = i + j >> 1; if (list[m] < v) i = m + 1; else j = m; }
  return i && v - list[i - 1] < list[i] - v ? i - 1 : i;
}

/** x in steps, rounded, but not past the next point: that would push it along. */
const near = (x, next, step) => { const v = Math.round(x / step); return v * step > next ? Math.floor(x / step) : v; };

/** The curves of one drawing with `S` strands. d has the fields of drawing(), full or, when reading, to fill in. */
function codeCurves(c, T, S, d) {
  const W = c.writing, { L, levels, level, mean, spread, seen } = T, { x, y, b, u } = d;
  let x0 = 0, was = 0;
  for (let k = 0, at = 0; k < S; at += d.n[k++]) {
    const n = d.n[k], kind = d.kind[k], end = at + n, wisp = kind === 1 ? 1 : 0;
    if (kind !== was) { x0 = 0; was = kind; }
    // brightness, as a level
    let p = 0, d1 = 0, d2 = 0, owed = 0;         // owed: light that rounding took so far, given to the next point
    for (let i = at; i < end; i++) {
      const now = W ? nearest(levels, b[i] + owed) : 0;
      let l;
      if (i === at) l = size(c, FIRST + wisp * MAG, now);
      else {
        let q = p + (d1 >> 1);
        q = q < 0 ? 0 : q >= L ? L - 1 : q;
        const height = q * 16 / L | 0;
        l = q + signed(c, B + (((Math.min(halfBits(Math.abs(d1) * 2 + Math.abs(d2)), 20) * 16 + height) * 2 + wisp) * 2 + (i > end - 4 ? 1 : 0)) * MAG,
          B_SIGN + (Math.min(bits(d1), 6) * 2 + (d1 > 0 ? 1 : 0)) * 16 + height, now - q);
        d2 = d1; d1 = l - p;
      }
      level[i - at] = p = l;
      if (W) owed = Math.min(b[i] + owed - levels[l], l ? levels[l] - levels[l - 1] : 1);
      b[i] = levels[l];
    }
    // the brightest of each point and its neighbours says how much the rest has to be right
    const most = (i) => {
      let l = level[i];
      if (i && level[i - 1] > l) l = level[i - 1];
      return i < n - 1 && level[i + 1] > l ? level[i + 1] : l;
    };
    // width
    p = d1 = d2 = owed = 0;
    for (let i = at; i < end; i++) {
      const step = T.stepU[most(i - at)], top = 255 / step | 0;
      owed = Math.max(-step, Math.min(step, owed));               // a coarse step's rest is too much for a bright point
      const now = W ? Math.max(0, Math.min(top, Math.round((u[i] + owed) / step))) : 0;
      let v;
      if (i === at) v = size(c, FIRST + (2 + wisp) * MAG, now) * step;
      else {
        let q = p + d1 * 0.4;
        q = q < 0 ? 0 : q > 255 ? 255 : q;
        const guess = Math.min(top, Math.floor(q / step + 0.5));
        v = (guess + signed(c, U + (((Math.min(halfBits((Math.abs(d1) * 2 + Math.abs(d2)) / step | 0), 17) * 10 + (q / 26 | 0)) * 10 + Math.min(bits(step), 9)) * 2 + wisp) * MAG,
          U_SIGN + ((p >> 4) * 3 + (d1 > 0 ? 2 : d1 < 0 ? 1 : 0)), now - guess)) * step;
        d2 = d1; d1 = v - p;
      }
      if (W) owed = u[i] + owed - v;
      u[i] = p = v;
    }
    // position. x never goes back, and a control point is about as far from the last one as the others are.
    let py = 0, px = 0, gap = 0;
    d1 = d2 = 0;
    const far = kind === 1 ? 1280 : kind === 0 ? 384 : 128;
    for (let i = at; i < end; i++) {
      const w = Math.min(u[i], i > at ? u[i - 1] : 255, i < end - 1 ? u[i + 1] : 255);
      const step = T.step[w >> 4][most(i - at)], now = W ? Math.round(y[i] / step) : 0;
      if (i === at) {
        const mid = Math.round(20340 / step);
        py = y[i] = (mid + signed(c, FIRST + (4 + wisp) * MAG, FIRST_SIGN, now - mid)) * step;
        const to = Math.round(x0 / step);       // the strand before starts at x0, or a rounding step past this one
        px = x[i] = (to + signed(c, FIRST + (6 + wisp) * MAG, FIRST_SIGN + 1, W ? near(x[i], x[i + 1], step) - to : 0)) * step;
        x0 = px;
        continue;
      }
      const edge = Math.min(i - at, end - i), last = edge < 3 ? 1 : 0;      // near the ends, the points are closer
      const guess = Math.floor((py + d1 * 0.86 - d2 * 0.15) / step + 0.5);
      const v = (guess + signed(c, Y + ((Math.min(halfBits((Math.abs(d1) + Math.abs(d2)) / step | 0), 31) * 12 + Math.min(bits(gap / step | 0), 11)) * 4 + wisp * 2 + last) * MAG,
        Y_SIGN + (Math.min(bits(d1), 16) * 2 + (d1 > 0 ? 1 : 0)) * 34 + Math.min(bits(d2), 16) * 2 + (d2 > 0 ? 1 : 0), now - guess)) * step;
      const dy = v - py, reach = kind > 1 ? far : edge === 1 ? far / 3 : edge === 2 ? far * 2 / 3 : far, left = reach * reach - dy * dy;
      const k2 = ((Math.min(halfBits((left > 0 ? Math.sqrt(left) : 0) / step | 0), 27) * 28 + Math.min(halfBits(gap / step | 0), 27)) * 2 + wisp) * 2 + last;
      const from = Math.floor(px / step), g = W ? Math.max(0, near(x[i], i < end - 1 ? x[i + 1] : 65535, step) - from) : 0;
      let a;
      if (seen[k2] < 4 || mean[k2] <= 24) a = size(c, X + k2 * MAG, g);
      else {
        const m = Math.floor(mean[k2]), wide = Math.min(halfBits(Math.floor(spread[k2] * 2)), 39);
        a = m + signed(c, X_WIDE + wide * MAG, X_SIGN + wide, g - m);
      }
      if (seen[k2] < 30) seen[k2]++;
      const off = a - mean[k2], rate = 1 / seen[k2];
      mean[k2] += rate * off;
      spread[k2] += rate * (Math.abs(off) - spread[k2]);
      x[i] = Math.max(px, (from + a) * step);
      gap = x[i] - px; px = x[i];
      y[i] = py = v;
      d2 = d1; d1 = dy;
    }
  }
}

/** How many vertices to draw each strand with. By default, one every 2 px along its control points. */
function codeLengths(c, S, { kind, n, lens, m, skip, x, y }) {
  for (let k = 0, at = 0; k < S; at += n[k++]) {
    if (kind[k] > 1) { lens[k] = m[k] = n[k]; skip[k] = 0; continue; }
    let sum = 0;
    for (let i = at + 1; i < at + n[k]; i++) {
      const dx = x[i] - x[i - 1], dy = y[i] - y[i - 1];
      sum += Math.sqrt(dx * dx + dy * dy);
    }
    const guess = Math.max(4, Math.ceil(sum / 128) + 1);
    m[k] = guess + signed(c, LENGTH + kind[k] * MAG, LENGTH_SIGN + kind[k], m[k] - guess);
    if (c.bit(CUT, lens[k] === m[k] ? 0 : 1)) { lens[k] = c.raw(16, lens[k]); skip[k] = c.raw(16, skip[k]); }
    else { lens[k] = m[k]; skip[k] = 0; }
  }
}

/** Pairs of a red and a blue value, mostly 0, h x w. */
function codeTint(c, h, w, tint) {
  const abs = Math.abs, bw = Math.ceil(w / BLOCK), above = new Uint8Array(bw), row = 2 * w;
  for (let r0 = 0; r0 < h; r0 += BLOCK) {
    for (let bx = 0, left = 0; bx < bw; bx++) {
      const r1 = Math.min(h, r0 + BLOCK), x0 = bx * BLOCK, x1 = Math.min(w, x0 + BLOCK);
      let any = 0;
      if (c.writing) for (let r = r0; r < r1; r++) for (let i = 2 * (r * w + x0); i < 2 * (r * w + x1); i++) any |= tint[i] ? 1 : 0;
      left = above[bx] = c.bit(TINT_BLOCK + left * 2 + above[bx], any);
      if (!left) continue;
      for (let r = r0; r < r1; r++) for (let x = x0; x < x1; x++) for (let k = 0; k < 2; k++) {
        const i = 2 * (r * w + x) + k, W = x ? tint[i - 2] : 0, N = r ? tint[i - row] : 0;
        const near = Math.min(abs(W) + abs(N), 5), far = Math.min(r ? (x ? abs(tint[i - row - 2]) : 0) + (x < x1 - 1 || r === r0 && x < w - 1 ? abs(tint[i - row + 2]) : 0) : 0, 5);
        const red = k ? Math.min(abs(tint[i - 1]), 2) : 0, at = TINT + (((k * 3 + red) * 6 + near) * 6 + far) * 8, v = tint[i], size = abs(v);
        if (!c.bit(at, size ? 1 : 0)) { tint[i] = 0; continue; }
        const minus = c.bit(TINT_SIGN + ((k * 3 + 1 + Math.sign(W)) * 3 + 1 + Math.sign(N)) * 3 + (k ? 1 + Math.sign(tint[i - 1]) : 0), v < 0 ? 1 : 0);
        let e = 1;
        while (e < 127 && c.bit(at + Math.min(e, 7), size > e ? 1 : 0)) e++;
        tint[i] = minus ? -e : e;
      }
    }
  }
}

/** The blocks of a tint that aren't all 0, to keep in memory: { at: their numbers, cells: BLOCK rows of BLOCK pairs each }. */
export function litTint(h, w, tint) {
  const bw = Math.ceil(w / BLOCK), row = 2 * BLOCK, at = [], cells = [];
  for (let block = 0; block < bw * Math.ceil(h / BLOCK); block++) {
    const r0 = Math.floor(block / bw) * BLOCK, x0 = block % bw * BLOCK, values = new Int8Array(BLOCK * row);
    for (let r = r0; r < Math.min(h, r0 + BLOCK); r++) values.set(tint.subarray(2 * (r * w + x0), 2 * (r * w + Math.min(w, x0 + BLOCK))), (r - r0) * row);
    if (values.some((v) => v)) { at.push(block); cells.push(values); }
  }
  const all = new Int8Array(cells.length * BLOCK * row);
  cells.forEach((v, k) => all.set(v, k * BLOCK * row));
  return { at: Uint32Array.from(at), cells: all };
}
/** Write such blocks into `out`, h x w pairs. */
export function wholeTint(h, w, { at, cells }, out) {
  const bw = Math.ceil(w / BLOCK);
  out.fill(0);
  for (let k = 0, i = 0; k < at.length; k++) {
    const r0 = Math.floor(at[k] / bw) * BLOCK, x0 = at[k] % bw * BLOCK, some = 2 * Math.min(BLOCK, w - x0);
    for (let r = r0; r < r0 + BLOCK; r++, i += 2 * BLOCK) if (r < h) for (let q = 0, o = 2 * (r * w + x0); q < some; q++) out[o + q] = cells[i + q];
  }
  return out;
}

/** Three grids h x w, rounded to steps[k]. Each number is predicted from the three before it, to the left and above. */
function codeHaze(c, h, w, steps, haze) {
  for (let k = 0, i = 0; k < 3; k++) for (let r = 0; r < h; r++) for (let x = 0; x < w; x++, i++) {
    const step = steps[k], W = x ? haze[i - 1] / step : 0, N = r ? haze[i - w] / step : 0, NW = r && x ? haze[i - w - 1] / step : 0;
    const NE = r && x < w - 1 ? haze[i - w + 1] / step : N;
    const guess = Math.max(Math.min(W, N), Math.min(Math.max(W, N), W + N - NW));
    const at = k * 24 + Math.min(halfBits(Math.abs(W - NW) + Math.abs(N - NW) + Math.abs(NE - N) + (W + N + 1 >> 1)), 23);
    haze[i] = (guess + signed(c, HAZE + at * MAG, HAZE_SIGN + at, c.writing ? Math.round(haze[i] / step) - guess : 0)) * step;
  }
}

/** Code one drawing with a Reader or Writer. `fr` is its entry in the index; `d` the drawing, when writing. */
export function code(c, T, fr, d) {
  const { meta } = T, S = fr.n_strands, [h, w] = fr.haze || meta.haze, [th, tw] = meta.tint;
  const kind = d ? d.kind : new Uint8Array(S), n = d ? d.n : new Uint16Array(S);
  let N = 0;
  for (let k = 0, was = 0; k < S; k++) {
    // 0: a line, 1: a wisp, whose control points are farther apart, 2: no curve, but every vertex
    was = kind[k] = c.bit(KIND + was, kind[k] ? 1 : 0) && c.bit(KIND + 2, kind[k] - 1) + 1;
    if (was > 1) was = 1;
    N += n[k] = size(c, COUNT + was * MAG, n[k]);
  }
  d ||= { kind, n, lens: new Uint16Array(S), m: new Uint16Array(S), skip: new Uint16Array(S),
    x: new Uint16Array(N), y: new Uint16Array(N), b: new Uint16Array(N), u: new Uint8Array(N),
    haze: new Uint16Array(3 * h * w), tint: new Int8Array(2 * th * tw) };
  codeCurves(c, T, S, d);
  codeLengths(c, S, d);
  codeHaze(c, h, w, meta.haze_steps, d.haze);
  codeTint(c, th, tw, d.tint);
  return d;
}

// ---- the worker. It gets { meta }, then the file's bytes after the index in pieces, and answers with one drawing after another.
if (typeof WorkerGlobalScope !== 'undefined') {
  let reader, T, index, next = 0, at = 0, got = 0, bytes = new Uint8Array(1 << 20);
  self.onmessage = ({ data }) => {
    if (data.meta) {
      T = model(data.meta);
      reader = new Reader(CONTEXTS);
      index = data.meta.frames;
      return;
    }
    if (got + data.length > bytes.length) {
      const more = new Uint8Array(Math.max(2 * bytes.length, got + data.length));
      more.set(bytes.subarray(0, got));
      bytes = more;
    }
    bytes.set(data, got);
    got += data.length;
    while (next < index.length && at + index[next].size <= got) {
      const fr = index[next++];
      reader.open(bytes.subarray(at, at += fr.size));
      const d = code(reader, T, fr);
      d.tint = litTint(...T.meta.tint, d.tint);
      const buffers = [d.kind, d.n, d.lens, d.m, d.skip, d.x, d.y, d.b, d.u, d.haze, d.tint.at, d.tint.cells].map((a) => a.buffer);
      self.postMessage(d, buffers);
    }
  };
}

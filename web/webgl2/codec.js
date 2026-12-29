// How traces.bin stores the drawings: an entropy coder, and the model of the data that it
// needs. tools/web/squeeze.mjs writes the file with it. In the browser this file is a worker,
// so that unpacking doesn't hold up the animation: see the end.
//
// The coder is an adaptive binary range coder. code...() below take a coder and a drawing. Given a
// Writer, they write the drawing; given a Reader, they fill it in. Both ways run the same
// lines, so they can't disagree about the format. What was coded before, in this drawing and
// the ones before it, predicts the next number, so drawings must be read in order.

// ---- coder. A bit's context is an index into two estimates of how likely a 1 is, one that adapts fast and one slowly.
// Both start as the average of what they have seen (n bits so far), and move on by at least 1 / 24 and 1 / 250.
const rates = (least) => Uint16Array.from({ length: 256 }, (_, n) => 65536 * Math.max(1 / (n + 1.6), least));
const FAST = rates(1 / 24), SLOW = rates(1 / 250), MIXED = rates(1 / 200);
class Odds {
  constructor(n) {
    this.a = new Uint16Array(n).fill(32768);
    this.b = new Uint16Array(n).fill(32768);
    this.n = new Uint8Array(n);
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
    const { a, b, n } = this.odds, p = a[i], q = b[i], k = n[i], f = FAST[k], g = SLOW[k], cut = (this.range >>> 12) * (p + q + 32 >>> 5 || 1);
    let v;
    if (this.code < cut) {
      this.range = cut; a[i] = p + ((65535 - p) * f >>> 16); b[i] = q + ((65535 - q) * g >>> 16); v = 1;
    } else {
      this.code -= cut; this.range -= cut; a[i] = p - (p * f >>> 16); b[i] = q - (q * g >>> 16); v = 0;
    }
    if (k < 255) n[i] = k + 1;
    while (this.range < 0x800000) { this.range <<= 8; this.code = this.code << 8 | this.next(); }
    return v;
  }
  /** A bit that is 1 with a chance of odds / 4096. */
  fixed(odds) {
    const cut = (this.range >>> 12) * odds;
    let v = 0;
    if (this.code < cut) { this.range = cut; v = 1; } else { this.code -= cut; this.range -= cut; }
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
    const { a, b, n } = this.odds, p = a[i], q = b[i], k = n[i], f = FAST[k], g = SLOW[k], cut = (this.range >>> 12) * (p + q + 32 >>> 5 || 1);
    if (v) {
      this.range = cut; a[i] = p + ((65535 - p) * f >>> 16); b[i] = q + ((65535 - q) * g >>> 16);
    } else {
      this.low += cut; this.range -= cut; a[i] = p - (p * f >>> 16); b[i] = q - (q * g >>> 16);
    }
    if (k < 255) n[i] = k + 1;
    while (this.range < 0x800000) this.shift();
    return v;
  }
  fixed(odds, v) {
    const cut = (this.range >>> 12) * odds;
    if (v) this.range = cut; else { this.low += cut; this.range -= cut; }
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

// ---- a bit predicted by two contexts at once, each weighed by how right it has been (logistic mixing). It takes longer.
/** 4096 / (1 + e^(-x / 256)), from a table for every 128: Math.exp may differ between browsers. */
const CURVE = [1, 2, 3, 6, 10, 16, 27, 45, 73, 120, 194, 310, 488, 747, 1101, 1546, 2047, 2549, 2994, 3348, 3607, 3785, 3901, 3975, 4022, 4050, 4068, 4079, 4085, 4089, 4092, 4093, 4094];
function squash(x) {
  if (x > 2047) return 4095;
  if (x < -2047) return 1;
  const i = (x >> 7) + 16, w = x & 127;
  return CURVE[i] * (128 - w) + CURVE[i + 1] * w + 64 >> 7;
}
/** The other way round. */
const STRETCH = new Int16Array(4096);
for (let x = -2047, at = 0; x <= 2047; x++) for (const v = squash(x); at <= v; at++) STRETCH[at] = x;
STRETCH[4095] = 2047;
class Mixer {
  constructor(contexts, sets) {
    this.p = new Uint16Array(contexts).fill(32768); this.n = new Uint8Array(contexts); this.w = new Int32Array(sets * 2).fill(45875);
  }
  /** Code bit v, predicted by contexts i and j with the weights `set`. */
  bit(c, i, j, set, v) {
    const { p, n, w } = this, pi = p[i], pj = p[j], xi = STRETCH[pi >> 4], xj = STRETCH[pj >> 4], s = 2 * set;
    const odds = squash((xi * w[s] + xj * w[s + 1]) / 65536 | 0);
    v = c.fixed(odds, v);
    const err = ((v << 12) - odds) * 6;
    w[s] += xi * err + 8192 >> 14;
    w[s + 1] += xj * err + 8192 >> 14;
    const f = MIXED[n[i]], g = MIXED[n[j]];
    if (n[i] < 255) n[i]++;
    if (n[j] < 255) n[j]++;
    if (v) { p[i] = pi + ((65535 - pi) * f >>> 16); p[j] = pj + ((65535 - pj) * g >>> 16); }
    else { p[i] = pi - (pi * f >>> 16); p[j] = pj - (pj * g >>> 16); }
    return v;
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
const KIND = take(3), COUNT = take(3 * MAG), FIRST = take(12 * MAG), FIRST_SIGN = take(6), LENGTH = take(3 * MAG), LENGTH_SIGN = take(3), CUT = take(1);
const B = take(21 * 16 * 6 * MAG), B_SIGN = take(14 * 16);
const U = take(18 * 10 * 10 * 3 * MAG), U_SIGN = take(16 * 3 * 2);
const Y = take(32 * 12 * 6 * MAG), Y_SIGN = take(34 * 34 * 3);
const X = take(28 * 28 * 6 * MAG), X_WIDE = take(40 * MAG), X_SIGN = take(40);
const TINT = take(2 * 4), TINT_BLOCK = take(4), TINT_MIXED = 16 * 2 * (11 * 11 * 7 + 13 * 11 * 11);
const HAZE = take(3 * 24 * MAG), HAZE_SIGN = take(3 * 24);
export const CONTEXTS = used;
const WISP = [0, 1, 0, 2];     // which contexts each kind of strand (see code()) uses
const BLOCK = 5;              // tint cells on a side of the blocks that can be left out
export const TINT_MOST = 6;   // the largest size of a tint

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
    mean: new Float64Array(28 * 28 * 6), spread: new Float64Array(28 * 28 * 6), seen: new Uint16Array(28 * 28 * 6) };
}

/** Index of the number closest to v in a rising list. */
function nearest(list, v) {
  let i = 0;
  for (let j = list.length - 1; i < j;) { const m = i + j >> 1; if (list[m] < v) i = m + 1; else j = m; }
  return i && v - list[i - 1] < list[i] - v ? i - 1 : i;
}

/** x in steps, rounded, but not past the next point: that would push it along. */
const near = (x, next, step) => { const v = Math.round(x / step); return v * step > next ? Math.floor(x / step) : v; };

/** The step for x: `step` is fine enough for a move across the line, d0 and d1 are its climbs on both sides, `change` that of its brightness. */
function coarser(T, step, far, d0, d1, change) {
  const { steps } = T.meta, climb = Math.max(Math.abs(d0), Math.abs(d1), far / 4);
  const most = Math.min(step * Math.max(1, far / climb), Math.max(step, far / Math.max(change, 1)));
  let k = 0;
  while (k < steps.length - 1 && steps[k + 1] <= most) k++;
  return steps[k];
}

/** The curves of one drawing with `S` strands. d has the fields of drawing(), full or, when reading, to fill in. */
function codeCurves(c, T, S, d) {
  const W = c.writing, { L, levels, level, mean, spread, seen } = T, { x, y, b, u } = d;
  let x0 = 0, was = 0;
  for (let k = 0, at = 0; k < S; at += d.n[k++]) {
    const n = d.n[k], kind = d.kind[k], end = at + n, wisp = WISP[kind];
    if (kind !== was) { x0 = 0; was = kind; }
    // brightness, as a level
    let p = 0, d1 = 0, d2 = 0, owed = 0;         // owed: light that rounding took so far, given to the next point
    for (let i = at; i < end; i++) {
      const now = W ? nearest(levels, b[i] + owed) : 0;
      let l;
      if (i === at) l = size(c, FIRST + wisp * 4 * MAG, now);
      else {
        let q = p + (d1 >> 1);
        q = q < 0 ? 0 : q >= L ? L - 1 : q;
        const height = q * 16 / L | 0;
        l = q + signed(c, B + (((Math.min(halfBits(Math.abs(d1) * 2 + Math.abs(d2)), 20) * 16 + height) * 3 + wisp) * 2 + (i > end - 4 ? 1 : 0)) * MAG,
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
      if (i === at) v = size(c, FIRST + (1 + wisp * 4) * MAG, now) * step;
      else {
        let q = p + d1 * 0.4;
        q = q < 0 ? 0 : q > 255 ? 255 : q;
        const guess = Math.min(top, Math.floor(q / step + 0.5));
        v = (guess + signed(c, U + (((Math.min(halfBits((Math.abs(d1) * 2 + Math.abs(d2)) / step | 0), 17) * 10 + (q / 26 | 0)) * 10 + Math.min(bits(step), 9)) * 3 + wisp) * MAG,
          U_SIGN + ((p >> 4) * 3 + (d1 > 0 ? 2 : d1 < 0 ? 1 : 0)), now - guess)) * step;
        d2 = d1; d1 = v - p;
      }
      if (W) owed = u[i] + owed - v;
      u[i] = p = v;
    }
    // position: y one point ahead of x. Along the line a point may be further off than across it, so where
    // the line is level x is rounded more. x never goes back, and a control point is about as far from the
    // last one as the others are.
    let py = 0, px = 0, gap = 0, ahead = 0;
    d1 = d2 = 0;
    let far = kind === 0 ? 384 : kind === 2 ? 128 : 640;
    const part = (i) => Math.min(i - at, end - i, 3);     // the points at the ends are closer: 1/3 and 2/3 of the way
    const fineness = (i) => {
      const w = Math.min(u[i], i > at ? u[i - 1] : 255, i < end - 1 ? u[i + 1] : 255);
      return T.step[w >> 4][most(i - at)];
    };
    const codeY = (i) => {
      const step = fineness(i), now = W ? Math.round(y[i] / step) : 0;
      if (i === at) {
        const mid = Math.round(20340 / step);
        ahead = y[i] = (mid + signed(c, FIRST + (2 + wisp * 4) * MAG, FIRST_SIGN + wisp * 2, now - mid)) * step;
        return;
      }
      const last = Math.min(i - at, end - i) < 3 ? 1 : 0;      // near the ends, the points are closer
      const guess = Math.floor((ahead + (wisp && i > at + 1 ? d1 * part(i) / part(i - 1) : d1 * 0.86 - d2 * 0.15)) / step + 0.5);
      const v = (guess + signed(c, Y + ((Math.min(halfBits((Math.abs(d1) + Math.abs(d2)) / step | 0), 31) * 12 + Math.min(bits(gap / step | 0), 11)) * 6 + wisp * 2 + last) * MAG,
        Y_SIGN + wisp * 34 * 34 + (Math.min(bits(d1), 16) * 2 + (d1 > 0 ? 1 : 0)) * 34 + Math.min(bits(d2), 16) * 2 + (d2 > 0 ? 1 : 0), now - guess)) * step;
      d2 = d1; d1 = v - ahead;
      ahead = y[i] = v;
    };
    codeY(at);
    for (let i = at; i < end; i++) {
      if (i < end - 1) codeY(i + 1);
      const step = coarser(T, fineness(i), far, i > at ? y[i] - y[i - 1] : 0, i < end - 1 ? y[i + 1] - y[i] : 0,
        Math.max(i > at ? Math.abs(level[i - at] - level[i - at - 1]) : 0, i < end - 1 ? Math.abs(level[i - at] - level[i - at + 1]) : 0));
      if (i === at) {
        const to = Math.round(x0 / step);       // the strand before starts at x0, or a rounding step past this one
        px = x[i] = (to + signed(c, FIRST + (3 + wisp * 4) * MAG, FIRST_SIGN + 1 + wisp * 2, W ? near(x[i], x[i + 1], step) - to : 0)) * step;
        x0 = px;
        continue;
      }
      const edge = Math.min(i - at, end - i), last = edge < 3 ? 1 : 0, dy = y[i] - y[i - 1];
      const reach = kind === 2 ? far : far * Math.min(edge, 3) / 3, left = reach * reach - dy * dy;
      const k2 = ((Math.min(halfBits((left > 0 ? Math.sqrt(left) : 0) / step | 0), 27) * 28 + Math.min(halfBits(gap / step | 0), 27)) * 3 + wisp) * 2 + last;
      const from = Math.floor(px / step), g = W ? Math.max(0, near(x[i], i < end - 1 ? x[i + 1] : 1 << 20, step) - from) : 0;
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
      if (wisp) far = Math.sqrt(gap * gap + dy * dy) * 3 / Math.min(edge, 3);
    }
  }
}

/** How many vertices to draw each strand with. By default, one every 2 px along its control points. */
function codeLengths(c, S, { kind, n, lens, m, skip, x, y }) {
  for (let k = 0, at = 0; k < S; at += n[k++]) {
    if (kind[k] === 2) { lens[k] = m[k] = n[k]; skip[k] = 0; continue; }
    let sum = 0;
    for (let i = at + 1; i < at + n[k]; i++) {
      const dx = x[i] - x[i - 1], dy = y[i] - y[i - 1];
      sum += Math.sqrt(dx * dx + dy * dy);
    }
    const g = WISP[kind[k]], guess = Math.max(4, Math.ceil(sum / (g ? 256 : 128)) + 1);
    m[k] = guess + signed(c, LENGTH + g * MAG, LENGTH_SIGN + g, m[k] - guess);
    if (c.bit(CUT, lens[k] === m[k] ? 0 : 1)) { lens[k] = c.raw(16, lens[k]); skip[k] = c.raw(16, skip[k]); }
    else { lens[k] = m[k]; skip[k] = 0; }
  }
}

/** Pairs of a red and a blue value, mostly 0, h x w. */
function codeTint(c, h, w, tint) {
  const mixer = c.mixer ||= new Mixer(TINT_MIXED, 6 * 8), abs = Math.abs, clip = (v, most) => (v > most ? most : v < -most ? -most : v) + most;
  const bw = Math.ceil(w / BLOCK), above = new Uint8Array(bw), row = 2 * w;
  for (let r0 = 0; r0 < h; r0 += BLOCK) {
    for (let bx = 0, left = 0; bx < bw; bx++) {
      const r1 = Math.min(h, r0 + BLOCK), x0 = bx * BLOCK, x1 = Math.min(w, x0 + BLOCK);
      let any = 0;
      if (c.writing) for (let r = r0; r < r1; r++) for (let i = 2 * (r * w + x0); i < 2 * (r * w + x1); i++) any |= tint[i] ? 1 : 0;
      left = above[bx] = c.bit(TINT_BLOCK + left * 2 + above[bx], any);
      if (!left) continue;
      for (let r = r0; r < r1; r++) for (let x = x0; x < x1; x++) for (let k = 0; k < 2; k++) {
        // the cells around that are known by now; those of a block to the right are only above this one
        const i = 2 * (r * w + x) + k, W = x ? tint[i - 2] : 0, WW = x > 1 ? tint[i - 4] : 0, N = r ? tint[i - row] : 0, NN = r > 1 ? tint[i - 2 * row] : 0;
        const NW = r && x ? tint[i - row - 2] : 0, NE = r && x < w - 1 && (r === r0 || x < x1 - 1) ? tint[i - row + 2] : 0;
        const red = k ? tint[i - 1] : 0, redW = k && x ? tint[i - 3] : 0, v = tint[i], size = abs(v);
        const one = 16 * (k + 2 * (clip(W, 5) + 11 * (clip(N, 5) + 11 * clip(red, 3))));
        const two = 16 * (2 * 11 * 11 * 7 + k + 2 * (clip(W + N - NW, 6) + 13 * (clip(red, 5) + 11 * clip(redW, 5))));
        const set = 8 * (k * 3 + Math.min(abs(W) + abs(N), 2));
        // most cells are 0 among zeros, which one context predicts as well
        const some = W || N || NW || NE || red ? mixer.bit(c, one, two, set, size ? 1 : 0) : c.bit(TINT + ((WW ? 1 : 0) * 2 + (NN ? 1 : 0)) * 2 + k, size ? 1 : 0);
        if (!some) { tint[i] = 0; continue; }
        const minus = mixer.bit(c, one + 1, two + 1, set + 1, v < 0 ? 1 : 0), more = minus ? 7 : 1;
        let e = 1;
        while (e < TINT_MOST && mixer.bit(c, one + more + e, two + more + e, set + 1 + e, size > e ? 1 : 0)) e++;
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
    // 0: a line, 1: a fine line, 2: no curve, but every vertex, 3: a fine line of 4 points
    const fine = k >= S - fr.fine ? 1 : 0;
    kind[k] = fine ? 1 + 2 * c.bit(KIND + 1 + was, kind[k] >> 1) : 2 * c.bit(KIND, kind[k] >> 1);
    was = kind[k] >> 1;
    N += n[k] = kind[k] === 3 ? 4 : size(c, COUNT + fine * MAG, n[k]);
  }
  d ||= { kind, n, lens: new Uint16Array(S), m: new Uint16Array(S), skip: new Uint16Array(S),
    x: new Int32Array(N), y: new Uint16Array(N), b: new Uint16Array(N), u: new Uint8Array(N),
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

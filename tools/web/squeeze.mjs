// The second half of pack_traces.py: rounds the control points as far as it can't be seen, and writes traces.bin
// with the coder of web/webgl2/codec.js.
//
//   node tools/web/squeeze.mjs IN OUT
import fs from 'node:fs';
import { CONTEXTS, Reader, TINT_MOST, Writer, code, model } from '../../web/webgl2/codec.js';

// How far off a pixel may be because of rounding, at the worst place next to a single line, in levels of 255.
const POSITION = 1.5, LIGHT = 1, WIDTH = 1.5;
const STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];      // of x, y: 1/64 px, and of u: 1/127.5
const HAZE_STEPS = [3, 1, 10];                          // of red, green and blue, 1/4096: at most 0.3 levels
const B_KNEE = 0.05, B_MAX = 3;                        // b is rounded evenly below the knee and by a share of itself above
const PX = 64, B = 4096, U = 127.5;

const [input, output] = process.argv.slice(2);
const file = fs.readFileSync(input), start = 12 + file.readUInt32LE(8), meta = JSON.parse(file.subarray(12, start));

// ---- what rounding does to the picture
const level = (e) => 255 * (1 - Math.exp(-(Math.max(e, 1e-6) ** meta.look.contrast)));
/** Green light r px from a line, on a little haze. Its width mixes three softer copies of each part of the line.
 *  A faint line glows less than this (glow_b). Counting that saves 70 kB, but moves almost every drawing a little away from the clip. */
function light(b, u, r) {
  const share = [Math.max(1 - u, 0), 0, Math.max(u - 1, 0)];
  share[1] = 1 - share[0] - share[2];
  let e = 0.02;
  meta.look.sigma.forEach((s, k) => [0, ...meta.look.soft_sigma].forEach((soft, j) => {
    const S = Math.hypot(s, soft);
    e += b * meta.look.A[k][1] * share[j] * s / S * Math.exp(-r * r / 2 / S / S);
  }));
  return e;
}
/** The largest change of a level when b, u or r moves on by d, for each unit. */
function slope(b, u, dr, du) {
  let most = 0;
  for (let r = 0; r < 9; r += 0.05) most = Math.max(most, Math.abs(level(light(b, u + du, r + dr)) - level(light(b, u, r))));
  return most / (dr + du);
}
const share = 116 / 2 / LIGHT;                          // levels move by at most 116 for each factor e of light
const levels = [];
for (let i = 0; ; i++) {
  const v = Math.max(Math.round(B * B_KNEE * (Math.exp(i / share) - 1)), i ? levels[i - 1] + 1 : 0);
  if (v > B * B_MAX) break;
  levels.push(v);
}
/** For each step, the last level of b at which it is fine enough. */
const ends = (slopeAt, unit, tolerance) => {
  const s = levels.map((l) => slopeAt(l / B));
  return STEPS.map((step) => { const i = s.findIndex((v) => v * step / unit / 2 > tolerance); return i < 0 ? levels.length : i - 1; });
};
const { q_off, q_scale, b_scale, haze_scale, tint_steps, tint, look, haze, haze_shape } = meta;
const out = { version: 3, dtype: 'coded', q_off, q_scale, b_scale, haze_scale, tint_steps, tint, look, haze, haze_shape, haze_steps: HAZE_STEPS, levels, steps: STEPS,
  fine: Array.from({ length: 16 }, (_, w) => ends((b) => slope(b, w / 8, 0.05, 0), PX, POSITION)),
  fine_u: ends((b) => Math.max(...[0, 0.25, 0.5, 0.75, 1, 1.5].map((u) => slope(b, u, 0, 0.02))), U, WIDTH) };

// ---- drawings
const GROUP = [0, 2, 1, 3];                              // of each kind, in their order in the file
function drawing(fr, at) {
  const S = fr.n_strands, table = new Uint16Array(file.buffer.slice(file.byteOffset + at, file.byteOffset + at + 8 * S));
  const [lens, n, m, skip] = [0, 1, 2, 3].map((k) => table.slice(k * S, (k + 1) * S)), N = n.reduce((a, v) => a + v, 0);
  at += 8 * S;
  const [h, w] = fr.haze || haze, take = (Type, count) => {
    const size = count * Type.BYTES_PER_ELEMENT;
    at += size;
    return new Type(file.buffer.slice(file.byteOffset + at - size, file.byteOffset + at));
  };
  const x = take(Int32Array, N), y = take(Uint16Array, N), b = take(Uint16Array, N), u = take(Uint8Array, N), hz = take(Uint16Array, 3 * h * w), planes = take(Int8Array, 2 * tint[0] * tint[1]);
  if (planes.some((v) => Math.abs(v) > TINT_MOST)) throw new Error(`drawing ${fr.c}: a tint of more than ${TINT_MOST} steps`);
  const pairs = new Int8Array(planes.length), half = planes.length / 2;
  for (let i = 0; i < half; i++) { pairs[2 * i] = planes[i]; pairs[2 * i + 1] = planes[half + i]; }
  // strands from left to right, the lines before the wisps: the order doesn't matter to the sum of their light
  const kind = new Uint8Array(S), first = [];
  for (let k = 0, i = 0; k < S; i += n[k++]) {
    first.push(i);
    kind[k] = k >= S - fr.fine ? n[k] === 4 ? 3 : 1 : n[k] === lens[k] ? 2 : 0;
  }
  const order = [...kind.keys()].sort((p, q) => GROUP[kind[p]] - GROUP[kind[q]] || x[first[p]] - x[first[q]]);
  const sorted = (a) => a.constructor.from(order, (k) => a[k]);
  const joined = (a) => { const r = new a.constructor(N); let i = 0; for (const k of order) { r.set(a.subarray(first[k], first[k] + n[k]), i); i += n[k]; } return r; };
  return { kind: sorted(kind), n: sorted(n), lens: sorted(lens), m: sorted(m), skip: sorted(skip), x: joined(x), y: joined(y), b: joined(b), u: joined(u), haze: hz, tint: pairs };
}
const writer = new Writer(CONTEXTS), T = model(out), blobs = [], coded = [];
let at = start;
out.frames = meta.frames.map((fr) => {
  const d = drawing(fr, at);
  at += fr.size;
  writer.open();
  coded.push(code(writer, T, fr, d));
  const blob = writer.close();
  blobs.push(blob);
  return { ...fr, size: blob.length };
});

// ---- read it back
const reader = new Reader(CONTEXTS), again = model(out);
let ms = performance.now();
out.frames.forEach((fr, k) => {
  reader.open(blobs[k]);
  const d = code(reader, again, fr);
  for (const f in d) if (Buffer.compare(Buffer.from(d[f].buffer), Buffer.from(coded[k][f].buffer))) throw new Error(`drawing ${fr.c}: ${f} reads back differently`);
});
ms = performance.now() - ms;
let json = JSON.stringify(out);
json = json.padEnd(json.length + (-(12 + json.length) & 3));
const head = Buffer.alloc(12);
head.write('MW2T'); head.writeUInt32LE(3, 4); head.writeUInt32LE(json.length, 8);
fs.writeFileSync(output, Buffer.concat([head, Buffer.from(json), ...blobs]));
console.log(`${output}: ${out.frames.length} drawings, ${(fs.statSync(output).size / 1e6).toFixed(2)} MB; read back in ${ms.toFixed(0)} ms`);

// The parts of the picture that follow the sound by a rule, and lines made by
// rule alone. Lengths are px of the 960x540 picture, d is the drawing (0..269).
// The rules were measured on the 1280x720 clip: docs/layers.md (PR 15), docs/audio.md.
import { cropFrame } from './stages.js';

export const MID = 269.5;
const PX = 0.75;                                 // of 960x540 per px of 1280x720

/** Height of the travelling base line's wave in drawing d, when the sound around it is this loud. */
export const baseLine = (x, d, rms) => MID + PX * (0.26 + 170 * rms) * Math.sin(2 * Math.PI * (x / PX / 80.43 - 0.0668 * d) + 5.969);

/** The ding's ring: [radius, height], or null when there is none. Every fifth step is missing. */
export const RING = [169, 205];
export function ring(d) {
  if (d < RING[0] || d > RING[1]) return null;
  const steps = d + Math.floor((d + 1) / 4) - 210.43;
  return [PX * 13.675 * steps, PX * 554 * Math.exp(-steps / 14.6)];
}

const hash = (a, b, c) => {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
};
const ease = (t) => t * t * (3 - 2 * t);
/** Smooth noise about -1..1 with bumps 2 units wide. */
function noise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), u = ease(x - i), v = ease(y - j);
  const row = (k) => hash(i, k, seed) * (1 - u) + hash(i + 1, k, seed) * u;
  return row(j) * (1 - v) + row(j + 1) * v;
}

// Five lines of noise as in the audio research (gen.py): bumps about 47 px apart, new every 2.5 drawings.
const LINES = [[1, -7.5, 0.4], [0.6, -7.5, 0.3], [0.35, -7.5, 0.3], [0.7, 0, 0.22], [0.4, 0, 0.3]];   // height, drift, brightness
const STEP = 4, N = 960 / STEP + 1;

/** A drawing made by rule: noise as tall as the sound is loud, on the base line. `real` lends its colours. */
export function ruleFrame(real, d, rms, hump, height) {
  const total = N * (LINES.length + 2), x = new Float32Array(total), y = new Float32Array(total), b = new Float32Array(total);
  let at = 0;
  const line = (f, light) => { for (let i = 0; i < N; i++, at++) { x[at] = i * STEP; y[at] = f(i * STEP); b[at] = light; } };
  LINES.forEach(([tall, drift, light], k) => line((px) => {
    const c = px / 16, h = hump[c | 0] + ((hump[(c | 0) + 1] ?? 0) - hump[c | 0]) * (c % 1);
    return MID - 2.6 * tall * height * h * noise((px - drift * d) / 24, d / 2.5, k + 1);
  }, light));
  line((px) => baseLine(px, d, rms), 0.4);
  line(() => MID, 0.35);
  return { ...real, lens: new Uint32Array(LINES.length + 2).fill(N), x, y, b, u: new Float32Array(total),
    haze: new Float32Array(real.haze.length), tint: new Int8Array(real.tint.length) };
}

/** `left` up to x = cut, and `right` from there on. */
export function joinFrames(left, right, cut) {
  const a = cropFrame(left, 0, cut), b = cropFrame(right, cut, 960), both = (k) => {
    const out = new a[k].constructor(a[k].length + b[k].length);
    out.set(a[k]);
    out.set(b[k], a[k].length);
    return out;
  };
  const haze = left.haze.slice(), w = left.hazeW;
  for (let i = 0; i < haze.length; i += 4) if ((i / 4 % w + 0.5) * 960 / w > cut) haze[i] = haze[i + 1] = haze[i + 2] = 0;
  return { ...left, lens: both('lens'), x: both('x'), y: both('y'), b: both('b'), u: both('u'), haze };
}

/** The picture moved dx px to the left (a multiple of 8, the size of a cell of haze), to show another part in the middle. */
export function shiftFrame(fr, dx) {
  if (!dx) return fr;
  const move = (grid, w, n) => {
    const out = new grid.constructor(grid.length), by = Math.round(dx * w / 960);
    for (let row = 0; row < grid.length; row += w * n) {
      const from = Math.max(0, by), to = Math.min(w, w + by);
      out.set(grid.subarray(row + from * n, row + to * n), row + (from - by) * n);
    }
    return out;
  };
  return { ...fr, x: fr.x.map((v) => v - dx), haze: move(fr.haze, fr.hazeW, 4), tint: move(fr.tint, fr.tintW, 2) };
}

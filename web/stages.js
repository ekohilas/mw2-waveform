// The stages of the re-creation that the story page shows behind its text,
// made by changing a decoded frame before the renderer draws it.

const BARE = [0.42, 0.52, 0.4];                 // pale colour of a strand before it gets light, per line kernel
const SOFT_SIGMA = 0.6;                          // blur of the 720p stage, in 960x540 px
const BLACK = 0.0015;                              // strand brightness too low to show

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Widen the line kernels by a Gaussian without adding light (A is peak brightness). */
function soften(look, by) {
  const sigma = look.sigma.map((s) => Math.hypot(s, by));
  return { ...look, sigma, A: look.A.map((rgb, k) => rgb.map((v) => v * look.sigma[k] / sigma[k])) };
}

/**
 * A copy of `fr` part of the way through the re-creation.
 *   glow    0: thin, pale strands of even brightness, 1: the finished picture.
 *           Brightness, colour and width come in first, then the haze.
 *   soft    0: as sharp as the renderer draws, 1: about as soft as 720p
 * Strand width u runs from 0 (sharp) through 1 (soft) to 2 (wide glow).
 */
export function stageFrame(fr, { glow = 1, soft = 0 }) {
  if (soft > 0) fr = { ...fr, look: soften(fr.look, SOFT_SIGMA * soft) };
  if (glow >= 1) return fr;
  const n = fr.b.length, b = new Float32Array(n), u = new Float32Array(n);
  const lit = clamp01(glow / 0.7), hazeGain = clamp01((glow - 0.5) / 0.5);
  for (let i = 0; i < n; i++) {
    u[i] = fr.u[i] * lit;
    b[i] = mix(Math.min(1, 3 * fr.b[i]), fr.b[i], lit);
  }
  const look = { ...fr.look, A: fr.look.A.map((rgb) => rgb.map((v, c) => mix(BARE[c], v, lit))) };
  return { ...fr, b, u, look, tintSteps: fr.tintSteps / lit, haze: hazeGain === 1 ? fr.haze : fr.haze.map((h) => h * hazeGain) };
}

/** A copy of `fr` with only its first strands: this share of them, and at least one. */
export function firstLines(fr, share) {
  if (share >= 1) return fr;
  const lens = fr.lens.subarray(0, Math.max(1, Math.round(fr.lens.length * share)));
  const n = lens.reduce((a, b) => a + b, 0), cut = (v) => v.subarray(0, n);
  return { ...fr, lens, x: cut(fr.x), y: cut(fr.y), b: cut(fr.b), u: cut(fr.u) };
}

/**
 * A copy of `fr` with only the strand parts that can be seen: between x0 and x1
 * (960x540 px) and not black. A phone shows a slice of the picture, and some
 * stages turn most strands off, so this saves most of the drawing there.
 */
export function cropFrame(fr, x0, x1) {
  const lens = [], keep = [], { x, b } = fr;
  const lit = (j, s, e) => b[j] >= BLACK || (j > s && b[j - 1] >= BLACK) || (j < e - 1 && b[j + 1] >= BLACK);
  for (let k = 0, s = 0; k < fr.lens.length; s += fr.lens[k++]) {
    const e = s + fr.lens[k];
    let run = 0;
    for (let j = s; j <= e; j++) {
      if (j < e && x[j] >= x0 && x[j] <= x1 && lit(j, s, e)) { run++; continue; }
      if (run > 1) { lens.push(run); keep.push([j - run, j]); }
      run = 0;
    }
  }
  const total = lens.reduce((a, b) => a + b, 0);
  const cut = (v) => {
    const out = new Float32Array(total);
    let at = 0;
    for (const [from, to] of keep) { out.set(v.subarray(from, to), at); at += to - from; }
    return out;
  };
  return { ...fr, lens: new Uint32Array(lens), x: cut(x), y: cut(fr.y), b: cut(b), u: cut(fr.u) };
}

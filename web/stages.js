// The stages of the re-creation that the story page shows behind its text,
// made by changing a decoded frame before the renderer draws it.

const BARE = [0.18, 0.22, 0.17];                 // pale colour of a strand before it gets light, per line kernel

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * A copy of `fr` part of the way through the re-creation.
 *   glow    0: thin, pale strands of even brightness, 1: the finished picture.
 *           Brightness, colour and width come in first, then the haze.
 *   ghosts  0: the finished picture, 1: only the strands wide enough to blur
 *           into soft shapes
 * Strand width u runs from 0 (sharp) through 1 (soft) to 2 (wide glow).
 */
export function stageFrame(fr, { glow = 1, ghosts = 0 }) {
  if (glow >= 1 && ghosts <= 0) return fr;
  const n = fr.b.length, b = new Float32Array(n), u = new Float32Array(n);
  const lit = clamp01(glow / 0.7), hazeGain = clamp01((glow - 0.5) / 0.5) * (1 - ghosts);
  for (let i = 0; i < n; i++) {
    const w = fr.u[i], wide = clamp01((w - 0.7) / 0.6);
    // Wide glow drawn as a thin line would be a stroke that isn't in the picture.
    const bare = Math.min(1, 1.5 * fr.b[i]) * (1 - wide);
    u[i] = w * lit;
    b[i] = mix(bare, fr.b[i], lit) * mix(1, 1.6 * wide, ghosts);
  }
  const look = { ...fr.look, A: fr.look.A.map((rgb) => rgb.map((v, c) => mix(BARE[c], v, lit))) };
  return { ...fr, b, u, look, haze: hazeGain === 1 ? fr.haze : fr.haze.map((h) => h * hazeGain) };
}

// One picture with only some of its ingredients: how the story page builds it up from a single line.

const DIM = 0.4;                                 // light of a line before the light is on
const FIRST = 0.2, ALONE = 0.36, EVEN = 0.05;    // brightness of thin lines: the first one, the same on its own, and the rest
const FAR = 1e4;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;
const grey = ([r, g, b]) => Array(3).fill(0.25 * r + 0.65 * g + 0.1 * b);

/** The strands of a picture, the best one to start with first and then the brightest. Kept with the picture. */
export function ranked(fr) {
  if (fr.ranked) return fr.ranked;
  const all = [];
  for (let k = 0, s = 0; k < fr.lens.length; s += fr.lens[k++]) {
    const e = s + fr.lens[k];
    let light = 0, way = 0;
    for (let i = s + 1; i < e; i++) { light += fr.b[i] * (fr.x[i] - fr.x[i - 1]); way += Math.abs(fr.y[i] - fr.y[i - 1]); }
    const across = fr.x[e - 1] - fr.x[s];
    all.push({ s, n: fr.lens[k], k, light, start: across > 850 ? way : 0 });
  }
  const first = all.reduce((a, b) => (b.start > a.start ? b : a));
  return fr.ranked = [first, ...all.filter((l) => l !== first).sort((a, b) => b.light - a.light)];
}
/** How much of the line with this rank is drawn when there are `count`: the newest ones are still growing. */
export const drawnOf = (rank, count) => clamp01((count - rank) / (1 + 0.1 * count));

/** Where the edge of an ingredient is that has come in by `amount`, from the left to the right of what is on screen. */
export const edgeAt = (amount, [left, right]) => (amount <= 0 ? -FAR : amount >= 1 ? FAR : mix(left, right, amount));

/**
 * A copy of `fr` with some of its ingredients. `lines` counts the lines, and `first` is how much of
 * the first one is drawn. The others go from 0, not there, to 1, and come in from the left:
 *   width    every line gets its own width and strength, instead of being thin and even
 *   light    lines glow, and add up where they cross
 *   colour   instead of grey
 *   haze
 * `shown` is the left and right side of the screen, in 960x540 px like all positions.
 */
export function mixPicture(fr, { lines, width, light, colour, haze, first }, shown) {
  const out = { ...fr };
  const all = ranked(fr), count = Math.min(lines, all.length);
  if (count < all.length || width < 1 || first < 1) {
    const edge = edgeAt(width, shown), crowd = clamp01((count - 1) / 60), some = all.slice(0, Math.ceil(count));
    const lens = [];
    let total = 0;
    some.forEach(({ n }, rank) => {
      const drawn = rank ? drawnOf(rank, count) : first;
      lens.push(count >= all.length && rank ? n : Math.max(2, Math.ceil(n * drawn)));
      total += lens[rank];
    });
    const x = new Float32Array(total), y = new Float32Array(total), b = new Float32Array(total), u = new Float32Array(total);
    let at = 0;
    some.forEach(({ s }, rank) => {
      const n = lens[rank], thin = rank ? rank < 8 ? mix(ALONE, 0.08, crowd) : EVEN : mix(ALONE, FIRST, crowd);
      x.set(fr.x.subarray(s, s + n), at);
      y.set(fr.y.subarray(s, s + n), at);
      for (let i = 0; i < n; i++, at++) {
        const real = x[at] < edge;
        b[at] = real ? fr.b[s + i] : thin;
        u[at] = real ? fr.u[s + i] : 0;
      }
    });
    Object.assign(out, { lens: new Uint32Array(lens), x, y, b, u });
  }
  if (light < 1 || colour < 1) {
    const look = (lit, green) => fr.look.A.map((rgb, k) => {
      const own = green ? rgb : grey(rgb);
      return lit ? own : own.map((v) => (k ? 0 : v * DIM));
    });
    out.look = { ...fr.look, A: look(light > 0, colour > 0) };
    const moving = [light, colour].find((v) => v > 0 && v < 1);
    if (moving !== undefined) out.right = { x: edgeAt(moving, shown), A: look(light >= 1, colour >= 1) };
    if (colour < 1) {
      const cut = Math.round(clamp01(edgeAt(colour, shown) / 960) * fr.tintW);
      out.tint = new Int8Array(fr.tint.length);
      if (cut) for (let r = 0, w = 2 * fr.tintW; r < fr.tintH; r++) out.tint.set(fr.tint.subarray(r * w, r * w + 2 * cut), r * w);
    }
  }
  if (haze < 1 || colour < 1) {
    const edge = edgeAt(haze, shown), cell = 960 / fr.hazeW, h = out.haze = new Float32Array(fr.haze.length);
    if (haze > 0) for (let i = 0; i < h.length; i += 4) {
      const here = clamp01((edge - ((i / 4) % fr.hazeW) * cell) / cell);
      const rgb = colour > 0 ? fr.haze.subarray(i, i + 3) : grey(fr.haze.subarray(i, i + 3));
      for (let c = 0; c < 3; c++) h[i + c] = rgb[c] * here;
    }
  }
  return out;
}

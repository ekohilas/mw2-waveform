// The ghost: which light in drawings 178 to 236 is its own, and drawing it apart from the
// rest. web/ghost/share.bin is made by tools/web/pack_ghost.py.

export const GHOST = [178, 236];                 // drawings that hold it (0 to 269)
const PATH = [[178, 819], [185, 784], [190, 740], [195, 691], [200, 641], [206, 583], [210, 520], [214, 485], [218, 415], [222, 350], [226, 250], [231, 145], [236, 75]];

/** x of its middle in drawing d, in px of the 960x540 picture: read off the clip by hand (docs/layers.md, pull request 15). */
export function ghostX(d) {
  let i = 0;
  while (i < PATH.length - 2 && PATH[i + 1][0] < d) i++;
  const [a, xa] = PATH[i], [b, xb] = PATH[i + 1], t = Math.min(1, Math.max(0, (d - a) / (b - a)));
  return (xa + (xb - xa) * t) * 0.75;
}

/** Load the shares: Map of drawing -> { verts, haze }, bytes where 255 is all ghost. */
export async function loadShares(url, cells = 120 * 68) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`);
  const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const dv = new DataView(buf), out = new Map();
  for (let d = GHOST[0], at = 0; d <= GHOST[1]; d++) {
    const n = dv.getUint32(at, true);
    out.set(d, { verts: new Uint8Array(buf, at + 4, n), haze: new Uint8Array(buf, at + 4 + n, cells) });
    at += 4 + n + cells;
  }
  return out;
}

/** A copy of `fr` in which light that isn't the ghost's is `others` times as bright (0 to 1). */
export function dimOthers(fr, others, share) {
  if (others >= 1) return fr;
  const fits = share && share.verts.length === fr.b.length && share.haze.length * 4 === fr.haze.length;
  const keep = (s) => others + (1 - others) * s / 255;
  const b = new Float32Array(fr.b.length), haze = new Float32Array(fr.haze.length);
  for (let i = 0; i < b.length; i++) b[i] = fr.b[i] * keep(fits ? share.verts[i] : 0);
  for (let i = 0; i < haze.length; i++) haze[i] = fr.haze[i] * keep(fits ? share.haze[i >> 2] : 0);
  return { ...fr, b, haze };
}

const WINDOW = 0.3;                              // share of the tracing that one strand takes
/** A copy of `fr` with its strands drawn up to `t` (0 to 1), brightest first, as the fit finds them, each from left to right. */
export function traceStrands(fr, t, x0, x1) {
  if (t >= 1) return fr;
  const n = fr.lens.length, light = new Float32Array(n), b = new Float32Array(fr.b.length);
  for (let k = 0, i = 0; k < n; k++) for (const e = i + fr.lens[k]; i < e; i++) if (fr.x[i] > x0 && fr.x[i] < x1) light[k] += fr.b[i];
  const order = [...light.keys()].filter((k) => light[k] > 0).sort((p, q) => light[q] - light[p]);
  const start = new Float32Array(n).fill(2);
  order.forEach((k, r) => { start[k] = (1 - WINDOW) * r / order.length; });
  for (let k = 0, i = 0; k < n; k++) {
    const front = (t - start[k]) / WINDOW, first = i, len = fr.lens[k];
    for (; i < first + len; i++) if ((i - first) / len < front) b[i] = fr.b[i];
  }
  return { ...fr, b };
}

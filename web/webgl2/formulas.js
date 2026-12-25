// The strokes that need no traces: the base line and the ring of the ding.
// `spec` comes with the pack (tools/layers/formulas.py); docs/layers.md explains
// the formulas. They work in px of the 1280x720 clip, the strands in 960x540.

const STEP = 2;                       // px between the base line's points
const RING_POINTS = 4;                // points per corner of the ring's outline
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function strand(points, bright, width) {
  const n = points.length, s = { x: new Float32Array(n), y: new Float32Array(n), b: new Float32Array(n), u: new Float32Array(n).fill(width) };
  points.forEach(([x, y, part], i) => { s.x[i] = x; s.y[i] = y; s.b[i] = bright * part; });
  return s;
}

/** A sine that runs right and grows with loudness, plus the vibration of a string that is held still at the left edge. */
function baseLine(s, t, scale) {
  const g = (q) => {
    const k = Math.min(s.g.length - 1, Math.max(0, (q - s.g_first) / s.g_step)), i = Math.min(k | 0, s.g.length - 2);
    return s.g[i] + (s.g[i + 1] - s.g[i]) * (k - i);
  };
  const points = [];
  for (let x = -1; x <= s.end + 1; x += STEP) {
    const X = (x + 0.5) / scale - 0.5, fade = clamp01((s.fade[1] - X) / (s.fade[1] - s.fade[0]));
    const y = s.y + s.amp * s.loudness[t] * Math.sin(2 * Math.PI * (X / s.wavelength - s.cycles * t) + s.phase)
      + fade * (g(t + X / s.speed) - g(t - X / s.speed));
    points.push([x, (y + 0.5) * scale - 0.5, clamp01((s.end - x) / 15)]);
  }
  return strand(points, ...s.look);
}

/** One side of the ring, seen edge on: even steps outwards, with every fifth one missing. */
function ringSide(s, t, side, scale) {
  const radius = s.step * (t + Math.floor((t + 1) / 4) - s.birth), height = ([a, b]) => (a * (b - t)) ** 2, up = height(s.up), down = height(s.down);
  const points = [], last = s.shape.length - 1;
  for (let i = 0; i <= last * RING_POINTS; i++) {
    const k = Math.min(last - 1, Math.floor(i / RING_POINTS)), f = i / RING_POINTS - k;
    const q = s.shape[k][0] + (s.shape[k + 1][0] - s.shape[k][0]) * f, h = s.shape[k][1] + (s.shape[k + 1][1] - s.shape[k][1]) * f;
    const high = h * (h < 0 ? down : up) * scale;
    points.push([(s.x + side * (radius + q) + 0.5) * scale - 0.5, (s.y + 0.5) * scale - 0.5 - high, clamp01(Math.abs(high) / 8)]);
  }
  if (side < 0) points.reverse();     // strands run left to right
  return strand(points, ...s.look);
}

/** `fr` with the strokes of `spec` added, for content frame fr.c. */
export function addFormulas(fr, spec) {
  if (!spec) return fr;
  const t = (fr.c - 1) / 2, { line, ring, scale } = spec;
  const more = [baseLine(line, t, scale)];
  if (t >= ring.drawings[0] && t <= ring.drawings[1]) more.push(ringSide(ring, t, -1, scale), ringSide(ring, t, 1, scale));
  const join = (k) => {
    const out = new Float32Array(fr[k].length + more.reduce((a, s) => a + s[k].length, 0));
    out.set(fr[k]);
    let at = fr[k].length;
    for (const s of more) { out.set(s[k], at); at += s[k].length; }
    return out;
  };
  return { ...fr, lens: Uint32Array.from([...fr.lens, ...more.map((s) => s.x.length)]), x: join('x'), y: join('y'), b: join('b'), u: join('u') };
}

// The strokes that need no traces: the base line and the ring of the ding.
// `spec` comes with the pack (tools/layers/formulas.py); docs/layers.md explains
// the formulas. They work in px of the 1280x720 clip, the strands in 960x540.
// Everything that is the same in every drawing is worked out once.

const STEP = 2;                       // px between the base line's points
const RING_POINTS = 4;                // points per corner of the ring's outline
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** A sine that runs right and grows with loudness, plus the vibration of a string that is held still at the left edge. */
function baseLine(s, scale) {
  const n = Math.floor((s.end + 2) / STEP) + 1, last = s.g.length - 2, [bright, width] = s.look;
  const x = new Float32Array(n), b = new Float32Array(n), sin = new Float64Array(n), cos = new Float64Array(n), fade = new Float64Array(n), delay = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = STEP * i - 1;
    const X = (x[i] + 0.5) / scale - 0.5, a = 2 * Math.PI * X / s.wavelength + s.phase;
    sin[i] = Math.sin(a); cos[i] = Math.cos(a);
    fade[i] = clamp01((s.fade[1] - X) / (s.fade[1] - s.fade[0]));
    delay[i] = X / s.speed;
    b[i] = bright * clamp01((s.end - x[i]) / 15);
  }
  const g = (q) => {
    const k = Math.min(last + 1, Math.max(0, (q - s.g_first) / s.g_step)), i = Math.min(k | 0, last);
    return s.g[i] + (s.g[i + 1] - s.g[i]) * (k - i);
  };
  return { n, write(t, to, at) {
    const turn = 2 * Math.PI * s.cycles * t, amp = s.amp * s.loudness[t], c = amp * Math.cos(turn), d = amp * Math.sin(turn);
    for (let i = 0; i < n; i++) {
      to.y[at + i] = (s.y + sin[i] * c - cos[i] * d + fade[i] * (g(t + delay[i]) - g(t - delay[i])) + 0.5) * scale - 0.5;
    }
    to.x.set(x, at);
    to.b.set(b, at);
    to.u.fill(width, at, at + n);
  } };
}

/** One side of the ring, seen edge on: even steps outwards, with every fifth one missing. */
function ringSide(s, side, scale) {
  const corners = s.shape.length - 1, n = corners * RING_POINTS + 1, [bright, width] = s.look;
  const out = new Float64Array(n), high = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.min(corners - 1, Math.floor(i / RING_POINTS)), f = i / RING_POINTS - k, [p, q] = [s.shape[k], s.shape[k + 1]];
    const j = side < 0 ? n - 1 - i : i;          // strands run left to right
    out[j] = p[0] + (q[0] - p[0]) * f;
    high[j] = p[1] + (q[1] - p[1]) * f;
  }
  return { n, write(t, to, at) {
    const radius = s.step * (t + Math.floor((t + 1) / 4) - s.birth), middle = (s.y + 0.5) * scale - 0.5;
    const up = (s.up[0] * (s.up[1] - t)) ** 2 * scale, down = (s.down[0] * (s.down[1] - t)) ** 2 * scale;
    for (let i = 0; i < n; i++) {
      const h = high[i] * (high[i] < 0 ? down : up);
      to.x[at + i] = (s.x + side * (radius + out[i]) + 0.5) * scale - 0.5;
      to.y[at + i] = middle - h;
      to.b[at + i] = bright * clamp01(Math.abs(h) / 8);
    }
    to.u.fill(width, at, at + n);
  } };
}

const ready = new WeakMap(), NONE = [];

/** The strokes of `spec` in content frame c. Each has `n` vertices, and write(t, to, at) puts them in the arrays to.x, y, b and u for drawing t. */
export function formulaStrokes(spec, c) {
  if (!spec) return NONE;
  if (!ready.has(spec)) {
    const { line, ring, scale } = spec, base = baseLine(line, scale);
    ready.set(spec, { calm: [base], ding: [base, ringSide(ring, -1, scale), ringSide(ring, 1, scale)] });
  }
  const t = drawing(c), [first, last] = spec.ring.drawings;
  return t >= first && t <= last ? ready.get(spec).ding : ready.get(spec).calm;
}

/** The drawing number of content frame c. */
export const drawing = (c) => (c - 1) / 2;

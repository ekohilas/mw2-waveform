// Close-ups of a decoded drawing. Moving and enlarging the curves themselves, instead of the
// picture made from them, keeps the lines sharp at any zoom.

const TW = 960, TH = 540, REACH = 24;            // REACH: light from this far outside still shows, in units of the close-up
const FAINT = 0.0015;                            // strand brightness too low to show
const FINE = 8;                                  // more steps for the tint, because the close-up lies between its cells

// PyTorch's bicubic, A = -0.75, as the renderer enlarges the haze
const cubic = (x) => {
  x = Math.abs(x);
  return x <= 1 ? (1.25 * x - 2.25) * x * x + 1 : x < 2 ? ((-0.75 * x + 3.75) * x - 6) * x + 3 : 0;
};
const clamp = (v, max) => Math.min(max, Math.max(0, v));

/** For each of n cells across the close-up: the cells of the whole picture it is made of, and their weights. */
function mixture(n, size, at, zoom, taps, weight) {
  const from = new Int32Array(n * taps), w = new Float32Array(n * taps), half = taps / 2;
  for (let i = 0; i < n; i++) {
    const s = (at - 0.5 / zoom + (i + 0.5) / n / zoom) * size - 0.5, f = Math.floor(s);
    for (let k = 0; k < taps; k++) {
      from[i * taps + k] = clamp(f + 1 - half + k, size - 1);
      w[i * taps + k] = weight(s - f - 1 + half - k);
    }
  }
  return [from, w];
}

/** Resample the first `use` channels of a grid. */
function resample(src, sw, sh, channels, use, out, w, h, { x, y, zoom }, taps, weight) {
  const [xi, xw] = mixture(w, sw, x / TW, zoom, taps, weight), [yi, yw] = mixture(h, sh, y / TH, zoom, taps, weight);
  const rows = new Map();
  const row = (r) => {
    let line = rows.get(r);
    if (line) return line;
    rows.set(r, line = new Float32Array(w * use));
    for (let i = 0, o = 0; i < w; i++) for (let c = 0; c < use; c++, o++) {
      let v = 0;
      for (let k = i * taps, e = k + taps; k < e; k++) v += xw[k] * src[(r * sw + xi[k]) * channels + c];
      line[o] = v;
    }
    return line;
  };
  for (let j = 0; j < h; j++) {
    const lines = Array.from({ length: taps }, (_, k) => row(yi[j * taps + k]));
    for (let i = 0; i < w; i++) for (let c = 0; c < use; c++) {
      let v = 0;
      for (let k = 0; k < taps; k++) v += yw[j * taps + k] * lines[k][i * use + c];
      out[(j * w + i) * channels + c] = v;
    }
  }
  return out;
}

/**
 * A copy of drawing `fr` in which the point (x, y) of the picture is in the middle, everything is
 * `zoom` times as large, and lines more than `half` from the middle are left out.
 */
export function closeUp(fr, { x: cx, y: cy, zoom }, half = TW / 2) {
  const lens = [], keep = [], { x, y, b } = fr;
  const dx = (half + REACH) / zoom, dy = (TH / 2 + REACH) / zoom;
  const x0 = cx - dx, x1 = cx + dx, y0 = cy - dy, y1 = cy + dy;
  const seen = (i, j) => (b[i] >= FAINT || b[j] >= FAINT) && Math.max(x[i], x[j]) >= x0 && Math.min(x[i], x[j]) <= x1
    && Math.max(y[i], y[j]) >= y0 && Math.min(y[i], y[j]) <= y1;
  for (let k = 0, s = 0; k < fr.lens.length; s += fr.lens[k++]) {
    const e = s + fr.lens[k];
    for (let j = s; j < e - 1; j++) {
      if (!seen(j, j + 1)) continue;
      const from = j;
      while (j < e - 1 && seen(j, j + 1)) j++;
      lens.push(j - from + 1);
      keep.push([from, j + 1]);
    }
  }
  const total = lens.reduce((a, n) => a + n, 0);
  const cut = (v, scale = 1, shift = 0) => {
    const out = new Float32Array(total);
    let at = 0;
    for (const [from, to] of keep) for (let i = from; i < to; i++) out[at++] = v[i] * scale + shift;
    return out;
  };
  const wide = Math.exp(Math.round(Math.log(zoom) * 40) / 40);      // in steps, so that few blur kernels are needed while the zoom changes
  const [tw, th] = zoom > 2 || zoom < 0.6 ? [240, 135] : [480, 270], at = { x: cx, y: cy, zoom };
  const haze = resample(fr.haze, fr.hazeW, fr.hazeH, 4, 3, new Float32Array(4 * fr.hazeW * fr.hazeH), fr.hazeW, fr.hazeH, at, 4, cubic);
  const tint = resample(fr.tint, fr.tintW, fr.tintH, 2, 2, new Float32Array(2 * tw * th), tw, th, at, 2, (d) => Math.max(0, 1 - Math.abs(d)));
  return {
    ...fr, lens: new Uint32Array(lens), x: cut(x, zoom, TW / 2 - cx * zoom), y: cut(y, zoom, TH / 2 - cy * zoom), b: cut(b), u: cut(fr.u),
    look: { ...fr.look, sigma: fr.look.sigma.map((v) => v * wide), soft_sigma: fr.look.soft_sigma.map((v) => v * wide) },
    haze, hazeRows: [0, fr.hazeH],
    tint: Int8Array.from(tint, (v) => Math.round(v * FINE)), tintW: tw, tintH: th, tintSteps: fr.tintSteps * FINE,
  };
}

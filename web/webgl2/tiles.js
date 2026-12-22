// Which tiles of the padded canvas each blur pass has to draw. Strands cover
// a thin band, so most tiles stay at the cleared zero.

/**
 * Tile masks of width layers 0, 1, 2 (rows * cols bytes). PCHIP segments are
 * monotone, so a segment stays inside the box of its two vertices; the 2x2
 * splat adds one pixel.
 */
export function layerTiles(fr, scale, ofs, tile, cols, rows) {
  const { x, y, u, lens } = fr;
  const m = [0, 1, 2].map(() => new Uint8Array(cols * rows));
  const clampX = (v) => Math.min(cols - 1, Math.max(0, v)), clampY = (v) => Math.min(rows - 1, Math.max(0, v));
  // one pixel of slack also covers float32 rounding in the vertex shader
  const lo = (v) => Math.floor((v * scale + ofs - 1) / tile), hi = (v) => Math.floor((v * scale + ofs + 2) / tile);
  let s = 0;
  for (let k = 0; k < lens.length; k++) {
    for (let j = s; j < s + lens[k] - 1; j++) {
      const x0 = clampX(lo(Math.min(x[j], x[j + 1]))), x1 = clampX(hi(Math.max(x[j], x[j + 1])));
      const y0 = clampY(lo(Math.min(y[j], y[j + 1]))), y1 = clampY(hi(Math.max(y[j], y[j + 1])));
      const uMin = Math.min(u[j], u[j + 1]), uMax = Math.max(u[j], u[j + 1]);
      for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) {
        const i = r * cols + c;
        if (uMin < 1) m[0][i] = 1;
        if (uMax > 0 && uMin < 2) m[1][i] = 1;
        if (uMax > 1) m[2][i] = 1;
      }
    }
    s += lens[k];
  }
  return m;
}

/** Grow a mask by dx, dy tiles on each side. */
export function dilate(m, cols, rows, dx, dy) {
  const o = new Uint8Array(m.length);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (!m[r * cols + c]) continue;
    for (let q = Math.max(0, r - dy); q <= Math.min(rows - 1, r + dy); q++) {
      o.fill(1, q * cols + Math.max(0, c - dx), q * cols + Math.min(cols - 1, c + dx) + 1);
    }
  }
  return o;
}

/** Mask -> Float32Array of (x0, y0, x1, y1) pixel boxes, one per run of tiles in a row. */
export function tileRects(m, cols, rows, tile) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!m[r * cols + c]) continue;
      const c0 = c;
      while (c < cols && m[r * cols + c]) c++;
      out.push(c0 * tile, r * tile, c * tile, (r + 1) * tile);
    }
  }
  return new Float32Array(out);
}

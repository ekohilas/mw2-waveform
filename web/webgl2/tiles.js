// Which tiles of the padded canvas each blur pass has to draw. Strands cover
// a thin band, so most tiles stay at the cleared zero.

/**
 * Tile masks of width layers 0, 1, 2 (rows * cols bytes). PCHIP segments are
 * monotone, so a segment stays inside the box of its two vertices; the 2x2
 * splat adds one pixel.
 */
export function layerTiles(fr, scale, ofsX, ofsY, tile, cols, rows) {
  const { x, y, u, lens } = fr;
  const m = [0, 1, 2].map(() => new Uint8Array(cols * rows));
  const clampX = (v) => Math.min(cols - 1, Math.max(0, v)), clampY = (v) => Math.min(rows - 1, Math.max(0, v));
  // one pixel of slack also covers float32 rounding in the vertex shader
  const lo = (v, ofs) => Math.floor((v * scale + ofs - 1) / tile), hi = (v, ofs) => Math.floor((v * scale + ofs + 2) / tile);
  let s = 0;
  for (let k = 0; k < lens.length; k++) {
    for (let j = s; j < s + lens[k] - 1; j++) {
      const x0 = clampX(lo(Math.min(x[j], x[j + 1]), ofsX)), x1 = clampX(hi(Math.max(x[j], x[j + 1]), ofsX));
      const y0 = clampY(lo(Math.min(y[j], y[j + 1]), ofsY)), y1 = clampY(hi(Math.max(y[j], y[j + 1]), ofsY));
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

/**
 * Mask -> Float32Array of (x0, y0, x1, y1) pixel boxes, one per run of tiles
 * in a row, cut to the pixel box `clip` and then grown to whole d-pixel bins.
 */
export function tileRects(m, cols, rows, tile, clip, d = 1) {
  if (d > tile) {             // merge tiles into whole bins, so that no bin is drawn twice
    const f = d / tile, C = Math.ceil(cols / f), R = Math.ceil(rows / f), big = new Uint8Array(C * R);
    for (let i = 0; i < m.length; i++) if (m[i]) big[Math.floor(Math.floor(i / cols) / f) * C + Math.floor(i % cols / f)] = 1;
    return tileRects(big, C, R, d, clip, d);
  }
  const down = (v) => Math.floor(v / d) * d, up = (v) => Math.ceil(v / d) * d;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!m[r * cols + c]) continue;
      const c0 = c;
      while (c < cols && m[r * cols + c]) c++;
      const x0 = Math.max(c0 * tile, clip[0]), y0 = Math.max(r * tile, clip[1]);
      const x1 = Math.min(c * tile, clip[2]), y1 = Math.min((r + 1) * tile, clip[3]);
      if (x0 < x1 && y0 < y1) out.push(down(x0), down(y0), up(x1), up(y1));
    }
  }
  return new Float32Array(out);
}

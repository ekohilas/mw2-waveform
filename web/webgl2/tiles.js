// Which tiles of the padded canvas each blur pass has to draw. Strands cover
// a thin band, so most tiles stay at the cleared zero.

let marks = new Uint8Array(0);                   // kept, so that playback leaves less to clean up

/**
 * Tile masks of width layers 0, 1, 2 (rows * cols bytes). PCHIP segments are
 * monotone, so a segment stays inside the box of its two vertices; the 2x2
 * splat adds one pixel.
 */
export function layerTiles(fr, scale, ofsX, ofsY, tile, cols, rows) {
  const { x, y, u, lens } = fr, size = cols * rows;
  if (marks.length < size) marks = new Uint8Array(size);
  marks.fill(0);                                 // a bit for each layer
  // Tiles are counted from FAR before the first one, where | 0 rounds down too.
  // One pixel of slack also covers float32 rounding in the vertex shader.
  const FAR = 4096, k0 = scale / tile, wide = 3 / tile, bx = (ofsX - 1) / tile + FAR, by = (ofsY - 1) / tile + FAR;
  let s = 0;
  for (let k = 0; k < lens.length; k++) {
    const end = s + lens[k];
    let px = 0, qx = 0, py = 0, qy = 0, pu = 0, seen = -1, was = 0;
    for (let j = s; j < end; j++) {
      const tx = x[j] * k0 + bx, ty = y[j] * k0 + by, w = u[j];
      const lx = (tx | 0) - FAR, hx = (tx + wide | 0) - FAR, ly = (ty | 0) - FAR, hy = (ty + wide | 0) - FAR;
      if (j > s) {
        const bits = (pu < 1 || w < 1 ? 1 : 0) | ((pu > 0 || w > 0) && (pu < 2 || w < 2) ? 2 : 0) | (pu > 1 || w > 1 ? 4 : 0);
        let x0 = lx < px ? lx : px, x1 = hx > qx ? hx : qx, y0 = ly < py ? ly : py, y1 = hy > qy ? hy : qy;
        // strands past the edges count for the tiles there
        x0 = x0 < 0 ? 0 : x0 >= cols ? cols - 1 : x0; x1 = x1 < 0 ? 0 : x1 >= cols ? cols - 1 : x1;
        y0 = y0 < 0 ? 0 : y0 >= rows ? rows - 1 : y0; y1 = y1 < 0 ? 0 : y1 >= rows ? rows - 1 : y1;
        const only = x0 === x1 && y0 === y1 ? y0 * cols + x0 : -1;
        if (only < 0) for (let r = y0; r <= y1; r++) for (let i = r * cols + x0, e = r * cols + x1; i <= e; i++) marks[i] |= bits;
        else if (only !== seen || bits !== was) marks[only] |= bits;
        seen = only; was = bits;
      }
      px = lx; qx = hx; py = ly; qy = hy; pu = w;
    }
    s = end;
  }
  const m = [new Uint8Array(size), new Uint8Array(size), new Uint8Array(size)], [m0, m1, m2] = m;
  for (let i = 0; i < size; i++) {
    const v = marks[i];
    if (v) { m0[i] = v & 1; m1[i] = v >> 1 & 1; m2[i] = v >> 2; }
  }
  return m;
}

/** Grow a mask by dx, dy tiles on each side. */
export function dilate(m, cols, rows, dx, dy) {
  const n = cols * rows, o = new Uint8Array(n);
  let from = m;
  if (dx > 0) {
    for (let r = 0, i = 0; r < rows; r++) {
      const start = i, end = i + cols;
      for (let filled = start; i < end; i++) {
        if (!m[i]) continue;
        // what the tile to the left has filled already is left out
        const to = i + dx + 1 < end ? i + dx + 1 : end;
        for (let q = i - dx > filled ? i - dx : filled; q < to; q++) o[q] = 1;
        filled = to;
      }
    }
    if (!(dy > 0)) return o;
    from = o.slice();
  }
  o.set(from);
  if (dy > 0) {
    for (let r = 0, i = 0; r < rows; r++) {
      const up = Math.min(dy, r) * cols, down = Math.min(dy, rows - 1 - r) * cols;
      for (const end = i + cols; i < end; i++) {
        if (!from[i]) continue;
        if (!r || !from[i - cols]) for (let q = i - up; q < i; q += cols) o[q] = 1;
        if (r === rows - 1 || !from[i + cols]) for (let q = i + down; q > i; q -= cols) o[q] = 1;
      }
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
    for (let r = 0, i = 0; r < rows; r++) for (let c = 0, row = Math.floor(r / f) * C; c < cols; c++, i++) if (m[i]) big[row + (c / f | 0)] = 1;
    return tileRects(big, C, R, d, clip, d);
  }
  const down = (v) => Math.floor(v / d) * d, up = (v) => Math.ceil(v / d) * d;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0, row = r * cols; c < cols; c++) {
      if (!m[row + c]) continue;
      const c0 = c;
      while (c < cols && m[row + c]) c++;
      const x0 = Math.max(c0 * tile, clip[0]), y0 = Math.max(r * tile, clip[1]);
      const x1 = Math.min(c * tile, clip[2]), y1 = Math.min((r + 1) * tile, clip[3]);
      if (x0 < x1 && y0 < y1) out.push(down(x0), down(y0), up(x1), up(y1));
    }
  }
  return new Float32Array(out);
}

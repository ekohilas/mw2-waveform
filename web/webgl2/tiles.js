// Which tiles of the padded canvas each blur pass has to draw. Strands cover
// a thin band, so most tiles stay at the cleared zero.

let marks = new Uint8Array(0);                   // kept, so that playback leaves less to clean up

/** What a tile is needed for, a bit each. */
export const STRANDS = [1, 2, 4];                // it holds strands of width layer 0, 1 or 2
export const LINE_X = 8, LINE = 16;              // layer 0's blur reaches it: along x alone, or along both
export const SOFT_X = 32, SOFT = 64;             // layer 1's blur

let boxes = new Float32Array(0);                 // left, right, top, bottom in tiles, bits: also kept

/**
 * Go through the first n numbers of `boxes` and take the boxes with one of the bits `of`. Mark the tiles
 * of each, grown by g along x, with `along` (or if 0 with the box's own bits), and grown by g both ways with `both`.
 */
function grow(n, cols, rows, g, of, along, both) {
  const right = cols - 1, down = rows - 1;
  let wasX0 = -1, wasX1 = -1, wasY0 = -1, wasY1 = -1, wasV0 = -1, wasV1 = -1, wasBits = 0;
  for (let k = 0; k < n; k += 5) {
    const own = boxes[k + 4];
    if (!(own & of)) continue;
    const l = boxes[k] - g, r = boxes[k + 1] + g, t = boxes[k + 2], b = boxes[k + 3], bits = along || own;
    // What is past the edges counts for the tiles there. | 0 rounds down, as nothing is below 0 after the test.
    const x0 = l < 0 ? 0 : l > right ? right : l | 0, x1 = r < 0 ? 0 : r > right ? right : r | 0;
    const y0 = t < 0 ? 0 : t > down ? down : t | 0, y1 = b < 0 ? 0 : b > down ? down : b | 0;
    const v0 = t < g ? 0 : t - g > down ? down : t - g | 0, v1 = b + g < 0 ? 0 : b + g > down ? down : b + g | 0;
    if (x0 === wasX0 && x1 === wasX1 && y0 === wasY0 && y1 === wasY1 && v0 === wasV0 && v1 === wasV1 && bits === wasBits) continue;
    wasX0 = x0; wasX1 = x1; wasY0 = y0; wasY1 = y1; wasV0 = v0; wasV1 = v1; wasBits = bits;
    for (let q = v0; q <= v1; q++) {
      const put = q >= y0 && q <= y1 ? bits | both : both;
      for (let i = q * cols + x0, e = q * cols + x1; i <= e; i++) marks[i] |= put;
    }
  }
}

/**
 * The bits of each tile (rows * cols bytes), good until the next call.
 * `reach` has how far those two blurs carry light, in pixels, and `glow`: whether layer 0 is blurred
 * along with layer 1 too.
 *
 * PCHIP segments are monotone, so a segment stays inside the box of its two vertices; the 2x2
 * splat adds one pixel. The box grows by the reach before it is turned into tiles: that
 * lights far fewer than growing the mask by whole tiles.
 */
export function layerTiles(fr, scale, ofsX, ofsY, tile, cols, rows, reach) {
  const { x, y, u, lens } = fr, size = cols * rows;
  if (marks.length < size) marks = new Uint8Array(size);
  marks.fill(0);                                 // a bit for each mask
  if (boxes.length < 5 * x.length) boxes = new Float32Array(6 * x.length);
  // One pixel of slack also covers the rounding of float32, here and in the vertex shader.
  const k0 = scale / tile, wide = 3 / tile, bx = (ofsX - 1) / tile, by = (ofsY - 1) / tile;
  let s = 0, n = 0;
  for (let k = 0; k < lens.length; k++) {
    const end = s + lens[k];
    let l = x[s] * k0 + bx, t = y[s] * k0 + by, r = l, b = t, pu = u[s], bits = 0;
    for (let j = s + 1; j < end; j++) {
      const tx = x[j] * k0 + bx, ty = y[j] * k0 + by, w = u[j];
      if (tx > r) r = tx;                        // x never goes back
      if (ty < t) t = ty; else if (ty > b) b = ty;
      bits |= (pu < 1 || w < 1 ? 1 : 0) | ((pu > 0 || w > 0) && (pu < 2 || w < 2) ? 2 : 0) | (pu > 1 || w > 1 ? 4 : 0);
      if (j === end - 1 || r - l > 0.75 || b - t > 0.75) {      // a few short segments share a box
        boxes[n] = l; boxes[n + 1] = r + wide; boxes[n + 2] = t; boxes[n + 3] = b + wide; boxes[n + 4] = bits;
        n += 5;
        l = r = tx; t = b = ty; bits = 0;
      }
      pu = w;
    }
    s = end;
  }
  grow(n, cols, rows, 0, 7, 0, 0);
  grow(n, cols, rows, reach.line / tile, 1, LINE_X, LINE);
  grow(n, cols, rows, reach.soft / tile, reach.glow ? 3 : 2, SOFT_X, SOFT);
  const tiles = marks.subarray(0, size);
  let top = 0, end = size;                       // most rows are empty, so tileRects() can skip those above and below the lines
  while (top < size && !tiles[top]) top++;
  while (end > top && !tiles[end - 1]) end--;
  tiles.top = Math.floor(top / cols); tiles.end = Math.ceil(end / cols);
  return tiles;
}

/** The tiles of m with one of `bits`, and those up to dx, dy tiles from them, as a mask of 0 and 1. */
export function dilate(m, cols, rows, dx, dy, bits = 255) {
  const n = cols * rows, o = new Uint8Array(n);
  if (dx > 0) {
    for (let r = 0, i = 0; r < rows; r++) {
      const start = i, end = i + cols;
      for (let filled = start; i < end; i++) {
        if (!(m[i] & bits)) continue;
        // what the tile to the left has filled already is left out
        const to = i + dx + 1 < end ? i + dx + 1 : end;
        for (let q = i - dx > filled ? i - dx : filled; q < to; q++) o[q] = 1;
        filled = to;
      }
    }
  } else for (let i = 0; i < n; i++) if (m[i] & bits) o[i] = 1;
  if (dy > 0) {
    const from = o.slice();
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
 * with one of `bits` in a row, cut to the pixel box `clip` and then grown to whole d-pixel bins.
 */
export function tileRects(m, cols, rows, tile, clip, d = 1, bits = 255) {
  const { top = 0, end = rows } = m;             // rows with marks, if layerTiles() has counted them
  if (d > tile) {             // merge tiles into whole bins, so that no bin is drawn twice
    const f = d / tile, C = Math.ceil(cols / f), R = Math.ceil(rows / f), big = new Uint8Array(C * R);
    for (let r = top, i = top * cols; r < end; r++) for (let c = 0, row = Math.floor(r / f) * C; c < cols; c++, i++) if (m[i] & bits) big[row + (c / f | 0)] = 1;
    return tileRects(big, C, R, d, clip, d);
  }
  const down = (v) => Math.floor(v / d) * d, up = (v) => Math.ceil(v / d) * d;
  const out = [];
  for (let r = top; r < end; r++) {
    for (let c = 0, row = r * cols; c < cols; c++) {
      if (!(m[row + c] & bits)) continue;
      const c0 = c;
      while (c < cols && m[row + c] & bits) c++;
      const x0 = Math.max(c0 * tile, clip[0]), y0 = Math.max(r * tile, clip[1]);
      const x1 = Math.min(c * tile, clip[2]), y1 = Math.min((r + 1) * tile, clip[3]);
      if (x0 < x1 && y0 < y1) out.push(down(x0), down(y0), up(x1), up(y1));
    }
  }
  return new Float32Array(out);
}

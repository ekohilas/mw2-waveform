// Strand preparation for GPU-side arc-length sampling (a port of
// pchip_slopes() and the sample counts of sample_strands() in src/traces.py).
//
// The CPU only does O(vertices) work per content frame: PCHIP tangents and
// the number of samples n of each segment (ceil(1.3 * chord / 0.5 render px)).
// The vertex shader evaluates the samples themselves (one point per sample,
// found from gl_VertexID through a coarse index plus a short binary search).

export const TEX_W = 4096;   // width of the 2-D textures that hold 1-D tables
export const IDX_STEP = 64;  // samples per entry of the coarse sample -> segment index

export function pchipSlopes(x, y, lens) {
  const n = x.length;
  const d = new Float32Array(n);
  let s = 0;
  for (let k = 0; k < lens.length; k++) {
    const L = lens[k];
    for (let j = s; j < s + L; j++) {
      const dl = j > s ? (y[j] - y[j - 1]) / Math.max(x[j] - x[j - 1], 1e-3) : 0;
      const dr = j < s + L - 1 ? (y[j + 1] - y[j]) / Math.max(x[j + 1] - x[j], 1e-3) : 0;
      let v;
      if (L < 2) v = 0;
      else if (j === s) v = dr;
      else if (j === s + L - 1) v = dl;
      else v = dl * dr > 0 ? (2 * dl * dr) / (dl + dr) : 0;
      d[j] = v;
    }
    s += L;
  }
  return d;
}

/**
 * Vertex table (x, y, d, b | u) and segment table (sample start, first vertex),
 * padded to TEX_W-wide rows. The segment table has a sentinel entry whose
 * start is the total sample count.
 */
export function buildSegments(fr, scale, step = 0.5) {
  const { x, y, b, u, lens } = fr;
  const nv = x.length;
  const d = pchipSlopes(x, y, lens);
  const vRows = Math.max(1, Math.ceil(nv / TEX_W));
  const vert = new Float32Array(vRows * TEX_W * 4);
  const vertU = new Float32Array(vRows * TEX_W);
  for (let j = 0; j < nv; j++) {
    vert[j * 4] = x[j]; vert[j * 4 + 1] = y[j]; vert[j * 4 + 2] = d[j]; vert[j * 4 + 3] = b[j];
    vertU[j] = u[j];
  }
  let nseg = 0;
  for (let k = 0; k < lens.length; k++) nseg += Math.max(lens[k] - 1, 0);
  const sRows = Math.max(1, Math.ceil((nseg + 1) / TEX_W));
  const seg = new Int32Array(sRows * TEX_W * 2);
  let total = 0, s = 0, q = 0;
  for (let k = 0; k < lens.length; k++) {
    const L = lens[k];
    for (let j = s; j < s + L - 1; j++) {
      const h = x[j + 1] - x[j], dy = y[j + 1] - y[j];
      const chord = Math.fround(Math.sqrt(h * h + dy * dy) * scale);
      const n = Math.min(4096, Math.max(1, Math.ceil(Math.fround(chord * 1.3) / step)));
      seg[q * 2] = total;
      seg[q * 2 + 1] = j;
      total += n;
      q++;
    }
    s += L;
  }
  seg[q * 2] = total;
  seg[q * 2 + 1] = 0;
  // idx[e] = segment that holds sample e * IDX_STEP; entries past the end hold the last segment
  const ni = Math.floor(total / IDX_STEP) + 2;
  const iRows = Math.ceil(ni / TEX_W);
  const idx = new Int32Array(iRows * TEX_W);
  for (let e = 0, g = 0; e < ni; e++) {
    while (g < nseg - 1 && seg[(g + 1) * 2] <= e * IDX_STEP) g++;
    idx[e] = g;
  }
  return { vert, vertU, vRows, seg, sRows, idx, iRows, nseg, samples: total };
}

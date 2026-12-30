// Strand preparation for GPU-side arc-length sampling (a port of
// pchip_slopes() and the sample counts of sample_strands() in src/traces.py).
//
// The CPU only does O(vertices) work per content frame: PCHIP tangents and
// the number of samples n of each segment (ceil(1.3 * chord / sampleStep), fewer where the line is soft).
// The vertex shader evaluates the samples themselves (one point per sample,
// found from gl_VertexID through a coarse index plus a short binary search).

export const TEX_W = 4096;   // width of the 2-D textures that hold 1-D tables
export const IDX_STEP = 64;  // samples per entry of the coarse sample -> segment index

const kept = {};
/** Working memory of n numbers, reused so that playback leaves less to clean up. */
function table(Type, name, n) {
  if (!kept[name] || kept[name].length < n) kept[name] = new Type(Math.ceil(n * 1.25));
  return kept[name].subarray(0, n);
}

/**
 * Render px between samples, about. Every sample is spread over 2x2 pixels, which leaves a ripple
 * along the line; the blur by the line's width hides it, and the more so the larger the picture.
 */
const sampleStep = (scale) => 0.5 * Math.sqrt(Math.max(scale, 1));

/** The same where a line is soft (u of 1 or more). Its sigma there is 1.37 trace px or more, which hides a ripple from wider steps. */
const softStep = (scale) => 0.7 * Math.max(scale, 1) ** 0.75;

/**
 * Vertex table (x, y, d, b | u) and segment table (sample start, first vertex),
 * in TEX_W-wide rows. The segment table has a sentinel entry whose
 * start is the total sample count. d are the PCHIP tangents.
 * What is past the end of a table is left over from other drawings, and the
 * tables are only good until the next call.
 */
export function buildSegments(fr, scale, step = sampleStep(scale)) {
  const { x, y, b, u, lens } = fr, soft = Math.max(step, softStep(scale));
  const nv = x.length, vRows = Math.max(1, Math.ceil(nv / TEX_W)), vSize = vRows * TEX_W;
  const vert = table(Float32Array, 'vert', vSize * 4), vertU = table(Float32Array, 'vertU', vSize);
  vertU.set(u);
  let nseg = 0;
  for (let k = 0; k < lens.length; k++) nseg += Math.max(lens[k] - 1, 0);
  const sRows = Math.max(1, Math.ceil((nseg + 1) / TEX_W));
  const seg = table(Int32Array, 'seg', sRows * TEX_W * 2);
  let total = 0, q = 0, j = 0, v = 0;
  for (let k = 0; k < lens.length; k++) {
    const last = j + lens[k] - 1;
    if (last < j) continue;
    let xa = x[j], ya = y[j], before = 0;        // before: slope of the segment on the left
    for (const first = j; j <= last; j++, v += 4) {
      let slope = before;
      vert[v] = xa; vert[v + 1] = ya; vert[v + 3] = b[j];
      if (j < last) {
        const xb = x[j + 1], yb = y[j + 1], h = xb - xa, dy = yb - ya, next = dy / (h > 1e-3 ? h : 1e-3);
        const chord = Math.fround(Math.sqrt(h * h + dy * dy) * scale);
        const n = Math.ceil(Math.fround(chord * 1.3) / (u[j] >= 1 && u[j + 1] >= 1 ? soft : step));
        seg[q++] = total;
        seg[q++] = j;
        total += n < 1 ? 1 : n > 4096 ? 4096 : n;
        slope = j === first ? next : before * next > 0 ? (2 * before * next) / (before + next) : 0;
        before = next; xa = xb; ya = yb;
      }
      vert[v + 2] = slope;
    }
  }
  seg[q] = total;
  seg[q + 1] = 0;
  // idx[e] = segment that holds sample e * IDX_STEP; entries past the end hold the last segment
  const ni = Math.floor(total / IDX_STEP) + 2;
  const iRows = Math.ceil(ni / TEX_W);
  const idx = table(Int32Array, 'idx', iRows * TEX_W);
  for (let e = 0, g = 0; e < ni; e++) {
    while (g < nseg - 1 && seg[(g + 1) * 2] <= e * IDX_STEP) g++;
    idx[e] = g;
  }
  return { vert, vertU, vRows, seg, sRows, idx, iRows, nseg, samples: total };
}

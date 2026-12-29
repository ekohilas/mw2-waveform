// Leaves out the strand parts of a picture that can't be seen, before the renderer draws it.

const BLACK = 0.0015;                              // strand brightness too low to show

/**
 * A copy of `fr` with only the strand parts that can be seen: between x0 and x1
 * (960x540 px) and not black. A phone shows a slice of the picture, and some
 * stages turn most strands off, so this saves most of the drawing there.
 */
export function cropFrame(fr, x0, x1) {
  const lens = [], keep = [], { x, b } = fr;
  const lit = (j, s, e) => b[j] >= BLACK || (j > s && b[j - 1] >= BLACK) || (j < e - 1 && b[j + 1] >= BLACK);
  for (let k = 0, s = 0; k < fr.lens.length; s += fr.lens[k++]) {
    const e = s + fr.lens[k];
    let run = 0;
    for (let j = s; j <= e; j++) {
      if (j < e && x[j] >= x0 && x[j] <= x1 && lit(j, s, e)) { run++; continue; }
      if (run > 1) { lens.push(run); keep.push([j - run, j]); }
      run = 0;
    }
  }
  const total = lens.reduce((a, b) => a + b, 0);
  const cut = (v) => {
    const out = new Float32Array(total);
    let at = 0;
    for (const [from, to] of keep) { out.set(v.subarray(from, to), at); at += to - from; }
    return out;
  };
  return { ...fr, lens: new Uint32Array(lens), x: cut(x), y: cut(fr.y), b: cut(b), u: cut(fr.u) };
}

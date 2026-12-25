// The original trailer clip, and how alike a drawing is to it.
//
// likeness() gives the scores of tools/score.py, ported so that the tests need
// no Python. They run from 0 (as unlike as a black picture) to 1 (identical).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT } from '../lib/player.mjs';
import { DRAWINGS } from './capture.mjs';

const CLIP = path.join(ROOT, 'reference', 'teaser-waveform.mp4');
const W = 960, H = 540, N = W * H;

/**
 * The clip's picture of each drawing, in order, at 960x540. The clip holds
 * drawing d in its frames 2d and 2d + 1 (see reference/README.md). Scaled as in
 * tools/extract_ref.sh.
 */
export async function* clipDrawings() {
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', CLIP,
    '-vf', `select=not(mod(n\\,2)),scale=${W}:${H}:flags=area`, '-fps_mode', 'passthrough',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  ffmpeg.stderr.on('data', (s) => { errors += s; });
  const ended = new Promise((resolve) => {
    ffmpeg.on('error', (e) => resolve(e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message));
    ffmpeg.on('close', (code) => resolve(code ? errors || `ffmpeg stopped with code ${code}` : ''));
  });
  let count = 0;
  try {
    let data = Buffer.alloc(N * 3), filled = 0;
    for await (const chunk of ffmpeg.stdout) {
      for (let at = 0; at < chunk.length;) {
        const n = chunk.copy(data, filled, at);
        at += n;
        filled += n;
        if (filled < data.length) continue;
        count++;
        yield { width: W, height: H, data };
        data = Buffer.alloc(N * 3);
        filled = 0;
      }
    }
    const problem = await ended;
    if (problem) throw new Error(`cannot read the original clip: ${problem}`);
    if (count !== DRAWINGS) throw new Error(`the original clip has ${count} drawings, not ${DRAWINGS}`);
  } finally {
    ffmpeg.kill();
  }
}

/** The clip's picture of one drawing. */
export async function clipDrawing(d) {
  for await (const picture of clipDrawings()) if (d-- === 0) return picture;
}

/** Scores of tools/score.py's frame_metrics(), and their mean as `score`. */
export function likeness(clip, drawing) {
  const a = luma(clip.data), b = luma(drawing.data);
  const lit = litRegion(a, b);
  const blurA = blur(clip.data), blurB = blur(drawing.data);
  let apart = 0, most = 0;
  for (let i = 0; i < N * 3; i++) {
    apart += Math.abs(blurA[i] - blurB[i]);
    most += Math.max(blurA[i], blurB[i]);
  }
  const r = {
    ssim: meanSsim(a, b, lit),                            // fine structure and line placement
    ssim_blur: meanSsim(blurredLuma(blurA), blurredLuma(blurB), lit), // glow and layout
    color: 1 - apart / Math.max(most, 1e-6),
    energy: energyLikeness(a, b),                         // brightness of each column
  };
  r.score = (r.ssim + r.ssim_blur + r.color + r.energy) / 4;
  return r;
}

function luma(rgb) {
  const out = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 3) out[i] = (rgb[j] * 9798 + rgb[j + 1] * 19235 + rgb[j + 2] * 3735 + 16384) >> 15;
  return out;
}

function blurredLuma(rgb) {
  const out = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 3) out[i] = rgb[j] * 0.299 + rgb[j + 1] * 0.587 + rgb[j + 2] * 0.114;
  return out;
}

/** 1 within 7 px, across and down, of a pixel brighter than 8 in either picture. */
function litRegion(a, b) {
  const across = new Uint8Array(N), lit = new Uint8Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (a[i] > 8 || b[i] > 8) across.fill(1, y * W + Math.max(0, x - 7), y * W + Math.min(W, x + 8));
    }
  }
  for (let y = 0; y < H; y++) {
    for (let v = Math.max(0, y - 7); v <= Math.min(H - 1, y + 7); v++) {
      for (let x = 0; x < W; x++) lit[y * W + x] |= across[v * W + x];
    }
  }
  return lit;
}

// Half a Gaussian, from its centre outwards, that sums to 1 when mirrored.
function gaussian(sigma, radius) {
  const k = Float64Array.from({ length: radius + 1 }, (_, i) => Math.exp(-i * i / (2 * sigma * sigma)));
  const sum = 2 * k.reduce((s, v) => s + v) - k[0];
  return k.map((v) => v / sum);
}
const mirror = (i, n) => (i < 0 ? -i : i >= n ? 2 * n - 2 - i : i);

/** Gaussian blur of an RGB picture, sigma 6, rounded to whole levels. */
const BLUR = gaussian(6, 18);
function blur(rgb) {
  const R = BLUR.length - 1, row = W * 3, pad = R * 3;
  const out = new Uint8Array(N * 3), down = new Float64Array(row + 2 * pad), sums = new Float64Array(row);
  for (let y = 0; y < H; y++) {
    down.fill(0);
    for (let r = 0; r <= R; r++) {
      const k = r ? BLUR[r] : BLUR[0] / 2, up = mirror(y - r, H) * row, dn = mirror(y + r, H) * row;
      for (let i = 0; i < row; i++) down[pad + i] += k * (rgb[up + i] + rgb[dn + i]);
    }
    for (let x = 1; x <= R; x++) {
      for (let c = 0; c < 3; c++) {
        down[pad - 3 * x + c] = down[pad + 3 * x + c];
        down[pad + row + 3 * (x - 1) + c] = down[pad + row - 3 * (x + 1) + c];
      }
    }
    sums.fill(0.5);                                       // rounds
    for (let r = 0; r <= R; r++) {
      const k = r ? BLUR[r] : BLUR[0] / 2, left = pad - 3 * r, right = pad + 3 * r;
      for (let i = 0; i < row; i++) sums[i] += k * (down[left + i] + down[right + i]);
    }
    out.set(sums, y * row);
  }
  return out;
}

/** Mean structural similarity over the lit region: 7x7 windows, as scikit-image does by default. */
function meanSsim(a, b, lit) {
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, sample = 49 / 48;
  const aa = new Float64Array(N), bb = new Float64Array(N), ab = new Float64Array(N);
  for (let i = 0; i < N; i++) { aa[i] = a[i] * a[i]; bb[i] = b[i] * b[i]; ab[i] = a[i] * b[i]; }
  const [ma, mb, maa, mbb, mab] = [a, b, aa, bb, ab].map(box7);
  let sum = 0, count = 0;
  for (let i = 0; i < N; i++) {
    if (!lit[i]) continue;
    const va = sample * (maa[i] - ma[i] * ma[i]), vb = sample * (mbb[i] - mb[i] * mb[i]), cov = sample * (mab[i] - ma[i] * mb[i]);
    sum += ((2 * ma[i] * mb[i] + C1) * (2 * cov + C2)) / ((ma[i] * ma[i] + mb[i] * mb[i] + C1) * (va + vb + C2));
    count++;
  }
  return count ? sum / count : 1;
}

/** Mean of each 7x7 window; past an edge the picture is mirrored, edge pixel included. */
function box7(src) {
  const across = new Float64Array(N), out = new Float64Array(N), sums = new Float64Array(W);
  const edge = (i, n) => (i < 0 ? -1 - i : i >= n ? 2 * n - 1 - i : i);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let s = 0;
    for (let x = -3; x <= 3; x++) s += src[o + edge(x, W)];
    for (let x = 0; x < W; x++) {
      across[o + x] = s;
      s += src[o + edge(x + 4, W)] - src[o + edge(x - 3, W)];
    }
  }
  for (let y = -3; y <= 3; y++) for (let x = 0, o = edge(y, H) * W; x < W; x++) sums[x] += across[o + x];
  for (let y = 0; y < H; y++) {
    const add = edge(y + 4, H) * W, drop = edge(y - 3, H) * W;
    for (let x = 0; x < W; x++) {
      out[y * W + x] = sums[x] / 49;
      sums[x] += across[add + x] - across[drop + x];
    }
  }
  return out;
}

const SPREAD = gaussian(8, 32);
function energyLikeness(a, b) {
  const [ea, eb] = [a, b].map((l) => {
    const columns = new Float64Array(W);
    for (let i = 0; i < N; i++) columns[i % W] += l[i];
    return columns.map((v, x) => SPREAD.reduce((s, k, r) => s + (r ? k * (columns[mirror(x - r, W)] + columns[mirror(x + r, W)]) : k * v), 0));
  });
  let apart = 0, most = 0;
  for (let x = 0; x < W; x++) { apart += Math.abs(ea[x] - eb[x]); most += Math.max(ea[x], eb[x]); }
  return 1 - apart / Math.max(most, 1e-6);
}

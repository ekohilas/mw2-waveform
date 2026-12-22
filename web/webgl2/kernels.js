// 1-D Gaussian taps that match src/traces.py's FFT blurs exactly.
//
// Python multiplies the 2-D spectrum by exp(-2 pi^2 S^2 (fx^2 + fy^2)) on an
// Hp x Wp periodic grid. That is separable, so the equivalent spatial filter
// is the product of two 1-D periodic kernels k_N[n] = IDFT_N(exp(-2 pi^2 S^2 f^2)).
// For S below ~1 px it is not a sampled Gaussian (it rings slightly), which
// is why the taps are derived from the spectrum rather than exp(-n^2/2S^2).

export function fftfreq(N) {
  const f = new Float64Array(N);
  for (let j = 0; j < N; j++) f[j] = (j < Math.ceil(N / 2) ? j : j - N) / N;
  return f;
}

/** Taps k[0..R] (symmetric) of the period-N kernel with std S samples. */
export function gaussTaps(S, N, R) {
  R = Math.min(R, Math.floor(N / 2));
  const f = fftfreq(N);
  const spec = new Float64Array(N);
  for (let j = 0; j < N; j++) spec[j] = Math.exp(-2 * Math.PI * Math.PI * S * S * f[j] * f[j]);
  const taps = new Float32Array(R + 1);
  for (let n = 0; n <= R; n++) {
    let acc = 0;
    for (let j = 0; j < N; j++) acc += spec[j] * Math.cos(2 * Math.PI * f[j] * n);
    taps[n] = acc / N;
  }
  // with an even period the offset N/2 is reached from both sides: count it once
  if (2 * R === N) taps[R] *= 0.5;
  return taps;
}

/** Radius that captures a Gaussian of std S to ~1e-6. */
export function tapRadius(S) {
  return Math.max(3, Math.ceil(4.5 * S + 2));
}

/**
 * Taps for kernels of any width. Below S ~ 1.5 px the FFT kernel is not
 * band-limited and rings with a slowly decaying (-1)^n / n^2 tail; cutting
 * it at 4.5 S loses ~0.3 % of the mass per axis (lines come out ~0.6 %
 * darker), so the radius is chosen where the taps drop below `eps`.
 */
const cache = new Map();
export function kernelTaps(S, N, exact = true, eps = 3e-5, maxR = 96) {
  // the wrap-around of these short kernels is irrelevant on the padded
  // canvas, so the period is capped to keep the O(R N) tap DFT cheap
  N = Math.min(N, 1024);
  const key = `${S}|${N}|${exact}`;
  let t = cache.get(key);
  if (t) return t;
  const R0 = tapRadius(S);
  if (S >= 1.5) {
    t = gaussTaps(S, N, R0);
  } else if (exact) {
    t = gaussTaps(S, N, Math.max(R0, maxR));
    let R = t.length - 1;
    while (R > R0 && Math.abs(t[R]) < eps) R--;
    t = t.slice(0, R + 1);
  } else {
    // fast: short kernel, rescaled to unit sum (keeps line brightness, drops the ringing tail)
    t = gaussTaps(S, N, R0);
    let sum = t[0];
    for (let i = 1; i < t.length; i++) sum += 2 * t[i];
    for (let i = 0; i < t.length; i++) t[i] /= sum;
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, t);
  return t;
}

/** Python's _good_size: smallest m >= n with only prime factors 2, 3, 5. */
export function goodSize(n) {
  for (let m = n; ; m++) {
    let k = m;
    for (const p of [2, 3, 5]) while (k % p === 0) k /= p;
    if (k === 1) return m;
  }
}

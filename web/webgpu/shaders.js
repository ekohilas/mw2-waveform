// WGSL for the WebGPU port of src/traces.py. Each kernel mirrors one step of
// src.traces.exposure()/tonemap(); comments name the Python it reproduces.
// Operation order follows the torch expressions so float32 results match to
// rounding (the GPU may still contract a*b+c into an FMA).

// Per-frame uniforms. Every float the Python computes from Python scalars
// (1/n, the Gaussian exponent coefficients, ...) is pre-rounded to f32 in JS.
const FRAME = /* wgsl */ `
struct Frame {
  s: f32, half: f32, pad: f32, fix: f32,          // scale, (s-1)/2, pad, fixed-point scale
  Hp: u32, Wp: u32, H: u32, W: u32,               // padded FFT canvas, cropped canvas
  nverts: u32, hh: u32, hw: u32, flags: u32,      // vertices, haze grid, bit0 strands, bit1 haze
  invHp: f32, invWp: f32, invN: f32, offset: f32, // fftfreq steps, irfft2 norm, tonemap offset
  hazeSy: f32, hazeSx: f32, b1: f32, b2: f32,     // bicubic in/out scales, blur_hat exponents
  gc: vec4f,                                      // gauss_hat exponents (per component k)
  ga: vec4f,                                      // gauss_hat amplitudes sqrt(2pi)*s*S
  A0: vec4f, A1: vec4f, A2: vec4f,                // A[k][c], rgb
  hazeRGB: vec4f,
};
@group(0) @binding(0) var<uniform> P: Frame;

fn tid(wid: vec3u, nwg: vec3u, lid: u32) -> u32 {
  return (wid.y * nwg.x + wid.x) * 256u + lid;
}
`;

// pchip_slopes(): PCHIP tangents per vertex of the concatenated polylines.
// FL bit0 = first vertex of its strand, bit1 = last.
export const SLOPES = FRAME + /* wgsl */ `
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read> FL: array<u32>;
@group(0) @binding(3) var<storage, read_write> D: array<f32>;

fn delta(j: u32) -> f32 {
  if ((FL[j] & 2u) != 0u) { return 0.0; }            // segment crosses strands: zeroed
  let dx = V[j + 1u].x - V[j].x;
  let dy = V[j + 1u].y - V[j].y;
  return dy / max(dx, 1e-3);
}

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let i = tid(wid, nwg, lid);
  let n = P.nverts;
  if (i >= n) { return; }
  var dl = 0.0;
  if (i > 0u) { dl = delta(i - 1u); }
  var dr = 0.0;
  if (i + 1u < n) { dr = delta(i); }
  var d = 0.0;
  if (dl * dr > 0.0) { d = 2.0 * dl * dr / (dl + dr); }
  let f = FL[i];
  let first = (f & 1u) != 0u;
  let last = (f & 2u) != 0u;
  if (first) { d = dr; }
  if (last) { d = dl; }
  if (first && last) { d = 0.0; }
  D[i] = d;
}
`;

// sample_strands() + splat(): one thread per segment walks its arc-length
// samples and splats mass into the three width layers in fixed point.
export const SPLAT = FRAME + /* wgsl */ `
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read> FL: array<u32>;
@group(0) @binding(3) var<storage, read> D: array<f32>;
@group(0) @binding(4) var<storage, read_write> ACC: array<atomic<i32>>;

fn put(l: u32, xi: i32, yi: i32, v: f32) {
  if (xi < 0 || yi < 0 || xi >= i32(P.Wp) || yi >= i32(P.Hp)) { return; }
  let q = i32(round(v * P.fix));
  if (q != 0) {
    atomicAdd(&ACC[l * P.Hp * P.Wp + u32(yi) * P.Wp + u32(xi)], q);
  }
}

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let j = tid(wid, nwg, lid);
  if (j + 1u >= P.nverts) { return; }
  if ((FL[j] & 2u) != 0u) { return; }
  let a = V[j];
  let b = V[j + 1u];
  let da = D[j];
  let db = D[j + 1u];
  let h = b.x - a.x;
  let dyc = b.y - a.y;
  let chord = sqrt(h * h + dyc * dyc) * P.s;
  let n = u32(clamp(ceil(chord * 1.3 / 0.5), 1.0, 4096.0));
  let nf = f32(n);
  for (var k = 0u; k < n; k++) {
    let t = (f32(k) + 0.5) / nf;
    let t2 = t * t;
    let t3 = t * t * t;
    let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
    let h10 = t3 - 2.0 * t2 + t;
    let h01 = -2.0 * t3 + 3.0 * t2;
    let h11 = t3 - t2;
    let g00 = 6.0 * t2 - 6.0 * t;
    let g10 = 3.0 * t2 - 4.0 * t + 1.0;
    let g01 = -6.0 * t2 + 6.0 * t;
    let g11 = 3.0 * t2 - 2.0 * t;
    let py = h00 * a.y + h10 * h * da + h01 * b.y + h11 * h * db;
    let dydt = g00 * a.y + g10 * h * da + g01 * b.y + g11 * h * db;
    let px = a.x + t * h;
    let ds = sqrt(h * h + dydt * dydt + 1e-12) / nf;
    let bs = a.z * (1.0 - t) + b.z * t;
    let us = a.w * (1.0 - t) + b.w * t;
    let m = bs * ds;
    let w0 = max(1.0 - us, 0.0);
    let w2 = max(us - 1.0, 0.0);
    let ms = vec3f(m * w0, m * (1.0 - w0 - w2), m * w2);
    // Canvas.to_px
    let rx = px * P.s + P.half + P.pad;
    let ry = py * P.s + P.half + P.pad;
    let x0 = floor(rx);
    let y0 = floor(ry);
    let fx = rx - x0;
    let fy = ry - y0;
    let xi = i32(x0);
    let yi = i32(y0);
    let w = vec4f((1.0 - fx) * (1.0 - fy), fx * (1.0 - fy), (1.0 - fx) * fy, fx * fy);
    for (var l = 0u; l < 3u; l++) {
      let ml = ms[l];
      if (ml == 0.0) { continue; }
      put(l, xi, yi, ml * w.x);
      put(l, xi + 1, yi, ml * w.y);
      put(l, xi, yi + 1, ml * w.z);
      put(l, xi + 1, yi + 1, ml * w.w);
    }
  }
}
`;

// Fixed point -> complex: Z1 = layer0 + i layer1, Z2 = layer2 (real), so two
// complex FFTs give the three real-input spectra.
export const UNPACK = FRAME + /* wgsl */ `
@group(0) @binding(1) var<storage, read> ACC: array<i32>;
@group(0) @binding(2) var<storage, read_write> Z1: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> Z2: array<vec2f>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let i = tid(wid, nwg, lid);
  let N = P.Hp * P.Wp;
  if (i >= N) { return; }
  let inv = 1.0 / P.fix;                       // power of two: exact
  Z1[i] = vec2f(f32(ACC[i]) * inv, f32(ACC[N + i]) * inv);
  Z2[i] = vec2f(f32(ACC[2u * N + i]) * inv, 0.0);
}
`;

// One radix-R pass of a mixed-radix (2/3/4/5) Stockham FFT along rows or
// columns. Twiddles come from a float64-computed table (WGSL sin/cos are
// only accurate to 2^-11).
export const FFT = /* wgsl */ `
struct Pass { N: u32, R: u32, Ns: u32, stride: u32, bstride: u32, nb: u32, inv: u32, toff: u32 };
@group(0) @binding(0) var<uniform> Q: Pass;
@group(0) @binding(1) var<storage, read> X: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> Y: array<vec2f>;
@group(0) @binding(3) var<storage, read> T: array<vec2f>;

fn tw(i: u32) -> vec2f {
  let w = T[Q.toff + i];
  if (Q.inv == 1u) { return vec2f(w.x, -w.y); }
  return w;
}
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let idx = (wid.y * nwg.x + wid.x) * 256u + lid;
  let NR = Q.N / Q.R;
  if (idx >= Q.nb * NR) { return; }
  let batch = idx / NR;
  let j = idx % NR;
  let base = batch * Q.bstride;
  let k = j % Q.Ns;
  let tstep = k * (Q.N / (Q.Ns * Q.R));
  var v: array<vec2f, 5>;
  for (var r = 0u; r < Q.R; r++) {
    var x = X[base + (j + r * NR) * Q.stride];
    if (r > 0u) { x = cmul(x, tw(r * tstep)); }
    v[r] = x;
  }
  let o = (j / Q.Ns) * Q.Ns * Q.R + k;
  for (var q = 0u; q < Q.R; q++) {
    var acc = v[0];
    for (var r = 1u; r < Q.R; r++) { acc += cmul(v[r], tw(((r * q) % Q.R) * NR)); }
    Y[base + (o + q * Q.Ns) * Q.stride] = acc;
  }
}
`;

// Spectral step of exposure(): split Z1 into F(layer0), F(layer1), apply the
// soft pre-blurs and the per-channel 3-Gaussian kernel, and pack the RGB
// spectra as O1 = G_r + i G_g, O2 = G_b (both Hermitian, so one inverse FFT
// each yields real channels).
export const SPECTRUM = FRAME + /* wgsl */ `
@group(0) @binding(1) var<storage, read> Z1: array<vec2f>;
@group(0) @binding(2) var<storage, read> Z2: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> O1: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> O2: array<vec2f>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let i = tid(wid, nwg, lid);
  let Hp = P.Hp;
  let Wp = P.Wp;
  if (i >= Hp * Wp) { return; }
  let ky = i / Wp;
  let kx = i % Wp;
  let ny = (Hp - ky) % Hp;
  let nx = (Wp - kx) % Wp;
  let zk = Z1[i];
  let zn = Z1[ny * Wp + nx];
  let F0 = 0.5 * vec2f(zk.x + zn.x, zk.y - zn.y);       // (Z(k) + conj Z(-k)) / 2
  let dd = vec2f(zk.x - zn.x, zk.y + zn.y);             // Z(k) - conj Z(-k)
  let F1 = 0.5 * vec2f(dd.y, -dd.x);                    // ... / 2i
  let F2 = Z2[i];
  // torch.fft.fftfreq / rfftfreq, squared (sign is irrelevant)
  var sy = f32(ky);
  if (ky > (Hp - 1u) / 2u) { sy = -f32(Hp - ky); }
  var sx = f32(kx);
  if (kx > (Wp - 1u) / 2u) { sx = -f32(Wp - kx); }
  let fy = sy * P.invHp;
  let fx = sx * P.invWp;
  let f2 = fy * fy + fx * fx;
  let Fl = F0 + F1 * exp(P.b1 * f2) + F2 * exp(P.b2 * f2);
  let g0 = P.ga.x * exp(P.gc.x * f2);
  let g1 = P.ga.y * exp(P.gc.y * f2);
  let g2 = P.ga.z * exp(P.gc.z * f2);
  let K = P.A0.xyz * g0 + P.A1.xyz * g1 + P.A2.xyz * g2;   // rgb
  let Gr = Fl * K.x;
  let Gg = Fl * K.y;
  O1[i] = vec2f(Gr.x - Gg.y, Gr.y + Gg.x);
  O2[i] = Fl * K.z;
}
`;

// crop + haze (F.interpolate bicubic, align_corners=False, A = -0.75) +
// tonemap + the uint8 rounding of render_trace. Writes packed RGBA8.
export const FINAL = FRAME + /* wgsl */ `
@group(0) @binding(1) var<storage, read> O1: array<vec2f>;
@group(0) @binding(2) var<storage, read> O2: array<vec2f>;
@group(0) @binding(3) var<storage, read> HZ: array<f32>;
@group(0) @binding(4) var<storage, read_write> OUT: array<u32>;

const CA = -0.75;
fn cc1(x: f32) -> f32 { return ((CA + 2.0) * x - (CA + 3.0)) * x * x + 1.0; }
fn cc2(x: f32) -> f32 { return ((CA * x - 5.0 * CA) * x + 8.0 * CA) * x - 4.0 * CA; }
fn coeffs(t: f32) -> vec4f { return vec4f(cc2(t + 1.0), cc1(t), cc1(1.0 - t), cc2(2.0 - t)); }
fn hz(yy: i32, xx: i32) -> f32 {
  let y = clamp(yy, 0, i32(P.hh) - 1);
  let x = clamp(xx, 0, i32(P.hw) - 1);
  return HZ[u32(y) * P.hw + u32(x)];
}
fn bicubic(oy: u32, ox: u32) -> f32 {
  let ry = P.hazeSy * (f32(oy) + 0.5) - 0.5;
  let rx = P.hazeSx * (f32(ox) + 0.5) - 0.5;
  let iy = min(i32(floor(ry)), i32(P.hh) - 1);
  let ix = min(i32(floor(rx)), i32(P.hw) - 1);
  let cy = coeffs(clamp(ry - f32(iy), 0.0, 1.0));
  let cx = coeffs(clamp(rx - f32(ix), 0.0, 1.0));
  var rows: vec4f;
  for (var r = 0; r < 4; r++) {
    let yy = iy - 1 + r;
    rows[r] = hz(yy, ix - 1) * cx.x + hz(yy, ix) * cx.y + hz(yy, ix + 1) * cx.z + hz(yy, ix + 2) * cx.w;
  }
  return rows.x * cy.x + rows.y * cy.y + rows.z * cy.z + rows.w * cy.w;
}

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nwg: vec3u,
        @builtin(local_invocation_index) lid: u32) {
  let i = tid(wid, nwg, lid);
  if (i >= P.H * P.W) { return; }
  let y = i / P.W;
  let x = i % P.W;
  var E = vec3f(0.0);
  if ((P.flags & 1u) != 0u) {
    let p = (y + u32(P.pad)) * P.Wp + x + u32(P.pad);
    let a = O1[p];
    let b = O2[p];
    E = vec3f(a.x, a.y, b.x) * P.invN;
  }
  if ((P.flags & 2u) != 0u) {
    E = E + P.hazeRGB.xyz * max(bicubic(y, x), 0.0);
  }
  let v = clamp(255.0 * (1.0 - exp(-max(E, vec3f(0.0))) - P.offset), vec3f(0.0), vec3f(255.0));
  let q = vec3u(clamp(v + 0.5, vec3f(0.0), vec3f(255.0)));   // astype(uint8) truncates
  OUT[i] = q.x | (q.y << 8u) | (q.z << 16u) | (255u << 24u);
}
`;

// Present OUT (cropped canvas resolution) on the page canvas.
export const PRESENT = /* wgsl */ `
struct Size { W: u32, H: u32, cw: u32, ch: u32 };
@group(0) @binding(0) var<uniform> S: Size;
@group(0) @binding(1) var<storage, read> OUT: array<u32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let x = min(u32(pos.x * f32(S.W) / f32(S.cw)), S.W - 1u);
  let y = min(u32(pos.y * f32(S.H) / f32(S.ch)), S.H - 1u);
  let v = OUT[y * S.W + x];
  return vec4f(f32(v & 255u), f32((v >> 8u) & 255u), f32((v >> 16u) & 255u), 255.0) / 255.0;
}
`;

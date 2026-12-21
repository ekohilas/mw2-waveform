// WebGL2 port of src/traces.py's exposure() + tonemap().
//
// Passes per content frame (all full-size buffers are the padded Hp x Wp
// canvas of the Python Canvas, so geometry and FFT wrap periods match):
//   1 splat   one point per arc-length sample, evaluated in the vertex
//             shader from the vertex/segment tables -> SPLAT (r,g,b = mass
//             of width layers 0,1,2); exact bilinear weights on 2x2 point
//             sprites, additive float blending
//   4 down    SPLAT.b box-summed by D (power of 2)        -> LOW
//   5 blur    LOW by soft_sigma[1] / D, periodic          -> LOWB
//   2 blur    SPLAT.g by soft_sigma[0] (separable)       -> S = SPLAT.r + that
//   3 blur    S by sigma_k, k = 0..2 (separable)         -> K (rgb = k, into SPLAT)
//   6 compose crop, E_c = sum_k A_kc n_k K_k + (sum_k A_kc n_k) LOWB_up + haze, tonemap
// Layer 2's soft_sigma[1] is 20-180 trace px, so applying sigma_k (< 1 px)
// after it is skipped (pass 6 adds it with the kernel's peak gain only).

import { gaussTaps, kernelTaps, tapRadius, goodSize } from './kernels.js';
import { buildSegments, TEX_W } from './strands.js';

const TW = 960, TH = 540;
const MAX_TAPS = 512;
const TAP_SETS = 4;   // 0 soft0 (r), 1 sigma_k (rgb), 2 low-H (r), 3 low-V (r)

const VS_QUAD = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID & 1) * 4 - 1, (gl_VertexID & 2) * 2 - 1);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// One point per arc-length sample; the sample is evaluated here from the
// segment/vertex tables (src/traces.py sample_strands(), in float32).
const VS_SPLAT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp isampler2D;
uniform isampler2D uSeg;     // (sample start, first vertex j), + sentinel
uniform sampler2D uVert;     // (x, y, pchip slope, b)
uniform sampler2D uVertU;    // u
uniform int uNseg;
uniform float uScale;
uniform float uOfs;          // (s - 1) / 2 + pad
uniform vec2 uSize;
flat out vec2 vPos;
flat out vec3 vMass;
const int TW = ${TEX_W};
ivec2 at(int i) { return ivec2(i % TW, i / TW); }
void main() {
  int id = gl_VertexID;
  int lo = 0, hi = uNseg;                       // start[lo] <= id < start[hi]
  while (hi - lo > 1) {
    int mid = (lo + hi) >> 1;
    if (texelFetch(uSeg, at(mid), 0).r <= id) lo = mid; else hi = mid;
  }
  ivec2 sg = texelFetch(uSeg, at(lo), 0).rg;
  int n = texelFetch(uSeg, at(lo + 1), 0).r - sg.r;
  int j = sg.g;
  vec4 A = texelFetch(uVert, at(j), 0), B = texelFetch(uVert, at(j + 1), 0);
  float ua = texelFetch(uVertU, at(j), 0).r, ub = texelFetch(uVertU, at(j + 1), 0).r;
  float t = (float(id - sg.r) + 0.5) / float(n);
  float h = B.x - A.x;
  float t2 = t * t, t3 = t2 * t;
  float py = (2.0 * t3 - 3.0 * t2 + 1.0) * A.y + (t3 - 2.0 * t2 + t) * h * A.z
           + (-2.0 * t3 + 3.0 * t2) * B.y + (t3 - t2) * h * B.z;
  float dydt = (6.0 * t2 - 6.0 * t) * A.y + (3.0 * t2 - 4.0 * t + 1.0) * h * A.z
             + (-6.0 * t2 + 6.0 * t) * B.y + (3.0 * t2 - 2.0 * t) * h * B.z;
  float px = A.x + t * h;
  float ds = sqrt(h * h + dydt * dydt + 1e-12) / float(n);
  float m = mix(A.w, B.w, t) * ds;
  float us = mix(ua, ub, t);
  float w0 = max(1.0 - us, 0.0), w2 = max(us - 1.0, 0.0);
  vMass = m * vec3(w0, 1.0 - w0 - w2, w2);
  vec2 pos = vec2(px, py) * uScale + uOfs;
  vPos = pos;
  // pixel i spans [i, i+1) in window coords; a 2-px point centred on
  // floor(p) + 1 covers exactly pixels floor(p) and floor(p) + 1
  gl_Position = vec4((floor(pos) + 1.0) / uSize * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 2.0;
}`;

const FS_SPLAT = `#version 300 es
precision highp float;
flat in vec2 vPos;
flat in vec3 vMass;
out vec4 o;
void main() {
  vec2 w = max(1.0 - abs(gl_FragCoord.xy - 0.5 - vPos), 0.0);
  o = vec4(vMass * (w.x * w.y), 0.0);
}`;

// Separable 1-D convolution, specialised per use (constant swizzles: no
// dynamic component indexing, which is slow on some drivers). Up to 3
// kernels run at once: tap set uSet holds them in r, g, b (zero past each
// kernel's own radius), and SWZ picks the source channel each one reads.
function blurShader(swz, wrap, addCh) {
  return `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform sampler2D uTaps;
uniform sampler2D uAdd;
uniform ivec2 uDir;
uniform int uR;
uniform int uSet;
out vec4 o;
vec3 S(ivec2 q, ivec2 sz) {
  ${wrap ? 'q = ((q % sz) + sz) % sz;' : 'q = clamp(q, ivec2(0), sz - 1);   // the padded canvas edge is ~0'}
  return texelFetch(uSrc, q, 0).${swz};
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uSrc, 0);
  vec3 acc = texelFetch(uTaps, ivec2(0, uSet), 0).rgb * S(p, sz);
  for (int i = 1; i <= uR; i++) {
    ivec2 d = uDir * i;
    acc += texelFetch(uTaps, ivec2(i, uSet), 0).rgb * (S(p + d, sz) + S(p - d, sz));
  }
  ${addCh ? `acc.r += texelFetch(uAdd, p, 0).${addCh};` : ''}
  o = vec4(acc, 0.0);
}`;
}

const FS_DOWN = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform int uD;
uniform int uCh;
out vec4 o;
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy) * uD;
  ivec2 sz = textureSize(uSrc, 0);
  float a = 0.0;
  for (int j = 0; j < uD; j++) {
    for (int i = 0; i < uD; i++) {
      ivec2 p = q + ivec2(i, j);
      if (p.x < sz.x && p.y < sz.y) a += texelFetch(uSrc, p, 0)[uCh];
    }
  }
  o = vec4(a, 0.0, 0.0, 0.0);
}`;

const FS_COMPOSE = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uK;
uniform sampler2D uLow;
uniform sampler2D uHaze;
uniform mat3 uM;          // E = uM * K   (uM[k][c] = A_kc * n_k)
uniform vec3 uMsum;       // sum_k A_kc n_k
uniform vec3 uHazeRGB;
uniform float uOffset;
uniform int uPad;
uniform int uH;
uniform int uD;
uniform vec2 uOut;        // W, H
out vec4 o;

float cub(float x) {      // PyTorch bicubic, A = -0.75
  const float A = -0.75;
  x = abs(x);
  if (x <= 1.0) return ((A + 2.0) * x - (A + 3.0)) * x * x + 1.0;
  if (x < 2.0) return ((A * x - 5.0 * A) * x + 8.0 * A) * x - 4.0 * A;
  return 0.0;
}
float haze(vec2 pix) {
  ivec2 hs = textureSize(uHaze, 0);
  vec2 s = (pix + 0.5) * vec2(hs) / uOut - 0.5;
  vec2 f = floor(s);
  vec2 t = s - f;
  float acc = 0.0;
  for (int j = -1; j <= 2; j++) {
    float wy = cub(t.y - float(j));
    int yy = clamp(int(f.y) + j, 0, hs.y - 1);
    for (int i = -1; i <= 2; i++) {
      int xx = clamp(int(f.x) + i, 0, hs.x - 1);
      acc += wy * cub(t.x - float(i)) * texelFetch(uHaze, ivec2(xx, yy), 0).r;
    }
  }
  return max(acc, 0.0);
}
float low(vec2 p) {       // bilinear upsample of the D-binned layer-2 glow
  ivec2 ls = textureSize(uLow, 0);
  float D = float(uD);
  vec2 q = (p - 0.5 * (D - 1.0)) / D;
  vec2 f = floor(q);
  vec2 t = q - f;
  ivec2 a = clamp(ivec2(f), ivec2(0), ls - 1);
  ivec2 b = clamp(ivec2(f) + 1, ivec2(0), ls - 1);
  float v00 = texelFetch(uLow, ivec2(a.x, a.y), 0).r, v10 = texelFetch(uLow, ivec2(b.x, a.y), 0).r;
  float v01 = texelFetch(uLow, ivec2(a.x, b.y), 0).r, v11 = texelFetch(uLow, ivec2(b.x, b.y), 0).r;
  return mix(mix(v00, v10, t.x), mix(v01, v11, t.x), t.y) / (D * D);
}
void main() {
  int x = int(gl_FragCoord.x);
  int y = uH - 1 - int(gl_FragCoord.y);          // canvas rows run top-down
  ivec2 p = ivec2(x + uPad, y + uPad);
  vec3 K = texelFetch(uK, p, 0).rgb;
  vec3 E = uM * K + uMsum * low(vec2(p)) + uHazeRGB * haze(vec2(x, y));
  vec3 v = clamp(255.0 * (1.0 - exp(-max(E, 0.0)) - uOffset), 0.0, 255.0);
  o = vec4(floor(v + 0.5) / 255.0, 1.0);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name;
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

export class TraceRenderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL2 not available');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float not available');
    this.floatBlend = !!gl.getExtension('EXT_float_blend');
    this.gl = gl;
    this.canvas = canvas;
    this.progSplat = compile(gl, VS_SPLAT, FS_SPLAT);
    this.blurProgs = new Map();
    this.progDown = compile(gl, VS_QUAD, FS_DOWN);
    this.progCompose = compile(gl, VS_QUAD, FS_COMPOSE);
    this.emptyVao = gl.createVertexArray();
    this.taps = this._tex(MAX_TAPS, TAP_SETS, gl.RGBA32F);
    this.tapData = new Float32Array(MAX_TAPS * TAP_SETS * 4);
    this.targets = null;
    this.stats = {};
    this.exact = true;
  }

  _tex(w, h, fmt) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** (Re)upload a table texture, reallocating only when it must grow. */
  _upload(name, w, h, fmt, format, type, data) {
    const gl = this.gl;
    this.up = this.up || {};
    let t = this.up[name];
    if (!t || t.h < h) {
      if (t) gl.deleteTexture(t.tex);
      t = this.up[name] = { tex: this._tex(w, Math.max(h, 8), fmt), h: Math.max(h, 8) };
    }
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, type, data);
  }

  _target(w, h, fmt) {
    const gl = this.gl;
    const tex = this._tex(w, h, fmt);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`framebuffer incomplete (${st}) for ${w}x${h}`);
    return { tex, fb, w, h };
  }

  _free() {
    if (!this.targets) return;
    const gl = this.gl;
    for (const t of Object.values(this.targets)) {
      if (t && t.fb) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
    }
    this.targets = null;
  }

  /** Allocate buffers for render scale s (1, 2, 4 = 960x540, 1080p, 4K). */
  setScale(s) {
    if (this.s === s && this.targets) return;
    this._free();
    const gl = this.gl;
    this.s = s;
    this.W = TW * s; this.H = TH * s;
    this.pad = Math.ceil(3.2 * 7.6 * s);
    this.Wp = goodSize(this.W + 2 * this.pad);
    this.Hp = goodSize(this.H + 2 * this.pad);
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    const splatFmt = this.floatBlend && !this.forceHalf ? gl.RGBA32F : gl.RGBA16F;
    this.targets = {
      splat: this._target(this.Wp, this.Hp, splatFmt),
      t1: this._target(this.Wp, this.Hp, gl.R32F),
      S: this._target(this.Wp, this.Hp, gl.R32F),
      kh: this._target(this.Wp, this.Hp, gl.RGBA16F),
    };
    this.lowD = 0;
    this.lastKey = null;
  }

  _lowTargets(D) {
    if (this.lowD === D) return;
    const gl = this.gl;
    for (const k of ['low', 'lowT', 'lowB']) {
      const t = this.targets[k];
      if (t) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
    }
    const w = Math.ceil(this.Wp / D), h = Math.ceil(this.Hp / D);
    this.targets.low = this._target(w, h, gl.R32F);
    this.targets.lowT = this._target(w, h, gl.R32F);
    this.targets.lowB = this._target(w, h, gl.R32F);
    this.lowD = D;
  }

  _setTaps(set, chan, taps) {
    if (taps.length > MAX_TAPS) throw new Error(`kernel radius ${taps.length - 1} > ${MAX_TAPS - 1}`);
    const o = set * MAX_TAPS * 4;
    for (let i = 0; i < MAX_TAPS; i++) this.tapData[o + i * 4 + chan] = i < taps.length ? taps[i] : 0;
    return taps.length - 1;
  }

  _blur(src, dst, dir, R, set, swz, { add = null, addCh = '', wrap = false } = {}) {
    const gl = this.gl;
    const key = `${swz}|${wrap}|${addCh}`;
    let prog = this.blurProgs.get(key);
    if (!prog) { prog = compile(gl, VS_QUAD, blurShader(swz, wrap, addCh)); this.blurProgs.set(key, prog); }
    const { p, u } = prog;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.taps);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, add ? add.tex : src.tex);
    gl.uniform1i(u.uSrc, 0); gl.uniform1i(u.uTaps, 1);
    if (u.uAdd) gl.uniform1i(u.uAdd, 2);
    gl.uniform2i(u.uDir, dir[0], dir[1]);
    gl.uniform1i(u.uR, R);
    gl.uniform1i(u.uSet, set);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Render one decoded content frame to the canvas. */
  render(fr) {
    const gl = this.gl;
    const s = this.s;
    const look = fr.look;
    const T = this.targets;
    const t0 = performance.now();

    // ---- CPU: strand samples + kernel taps
    const sg = buildSegments(fr, s);
    const count = sg.nseg ? sg.samples : 0;
    this._upload('seg', TEX_W, sg.sRows, gl.RG32I, gl.RG_INTEGER, gl.INT, sg.seg);
    this._upload('vert', TEX_W, sg.vRows, gl.RGBA32F, gl.RGBA, gl.FLOAT, sg.vert);
    this._upload('vertU', TEX_W, sg.vRows, gl.R32F, gl.RED, gl.FLOAT, sg.vertU);
    const t1 = performance.now();
    const S0 = look.soft_sigma[0] * s;
    const ex = this.exact;
    const r0 = this._setTaps(0, 0, kernelTaps(S0, this.Wp, ex));
    // components with equal sigma share one blur (the fitted looks tie sigma[1] = sigma[2])
    const comp = [0, 1, 2];
    let rk = 0;
    this.tapData.fill(0, MAX_TAPS * 4, 2 * MAX_TAPS * 4);
    look.sigma.forEach((sg, k) => {
      const j = look.sigma.indexOf(sg);
      if (j < k) { comp[k] = j; return; }
      rk = Math.max(rk, this._setTaps(1, k, kernelTaps(sg * s, this.Wp, ex)));
    });
    // layer 2: box-bin by D, then a periodic blur on the binned grid; box (D^2/12)
    // and bilinear-upsample (D^2/6) variances are taken out of the kernel
    const S1 = look.soft_sigma[1] * s;
    let D = 1;
    while (D * 2 <= S1 / 8) D *= 2;
    if (this.forceD) D = this.forceD;
    this._lowTargets(D);
    const SL = Math.sqrt(Math.max(S1 * S1 - (D > 1 ? D * D / 4 : 0), 0.01)) / D;
    const rLH = this._setTaps(2, 0, gaussTaps(SL, T.low.w, tapRadius(SL)));
    const rLV = this._setTaps(3, 0, gaussTaps(SL, T.low.h, tapRadius(SL)));
    gl.bindTexture(gl.TEXTURE_2D, this.taps);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_TAPS, TAP_SETS, gl.RGBA, gl.FLOAT, this.tapData);
    if (!this.hazeTex || this.hazeW !== fr.hazeW || this.hazeH !== fr.hazeH) {
      if (this.hazeTex) gl.deleteTexture(this.hazeTex);
      this.hazeTex = this._tex(fr.hazeW, fr.hazeH, gl.R32F);
      this.hazeW = fr.hazeW; this.hazeH = fr.hazeH;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.hazeTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fr.hazeW, fr.hazeH, gl.RED, gl.FLOAT, fr.haze);
    const t2 = performance.now();

    const prof = this.profile ? {} : null;
    let tp = performance.now();
    const mark = (k) => { if (prof) { this.finish(); const t = performance.now(); prof[k] = t - tp; tp = t; } };
    mark('upload');
    // ---- 1 splat
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.splat.fb);
    gl.viewport(0, 0, this.Wp, this.Hp);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(this.emptyVao);
    if (count) {
      const { p, u } = this.progSplat;
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.up.seg.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.up.vert.tex);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.up.vertU.tex);
      gl.uniform1i(u.uSeg, 0); gl.uniform1i(u.uVert, 1); gl.uniform1i(u.uVertU, 2);
      gl.uniform1i(u.uNseg, sg.nseg);
      gl.uniform1f(u.uScale, s);
      gl.uniform1f(u.uOfs, (s - 1) / 2 + this.pad);
      gl.uniform2f(u.uSize, this.Wp, this.Hp);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.disable(gl.BLEND);
    }
    mark('splat');
    // ---- 4/5 layer 2 wide glow (first, so SPLAT is free for reuse after pass 2)
    {
      const { p, u } = this.progDown;
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.low.fb);
      gl.viewport(0, 0, T.low.w, T.low.h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.splat.tex);
      gl.uniform1i(u.uSrc, 0); gl.uniform1i(u.uD, D); gl.uniform1i(u.uCh, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    mark('down');
    this._blur(T.low, T.lowT, [1, 0], rLH, 2, 'rrr', { wrap: true });
    this._blur(T.lowT, T.lowB, [0, 1], rLV, 3, 'rrr', { wrap: true });
    mark('wide');

    // ---- 2 layer 1 pre-blur, + layer 0
    this._blur(T.splat, T.t1, [1, 0], r0, 0, 'ggg');
    this._blur(T.t1, T.S, [0, 1], r0, 0, 'rrr', { add: T.splat, addCh: 'r' });
    mark('soft0');
    // ---- 3 line kernel components
    this._blur(T.S, T.kh, [1, 0], rk, 1, 'rrr');
    this._blur(T.kh, T.splat, [0, 1], rk, 1, 'rgb');     // K -> reuses SPLAT
    mark('kernel');

    // ---- 6 compose
    const n = look.sigma.map((sg) => Math.sqrt(2 * Math.PI) * s * sg * s);
    const M = new Float32Array(9), Ms = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) {
      M[comp[k] * 3 + c] += look.A[k][c] * n[k];   // column k of uM = component k's RGB
      Ms[c] += look.A[k][c] * n[k];
    }
    {
      const { p, u } = this.progCompose;
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.W, this.H);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.splat.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.lowB.tex);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.hazeTex);
      gl.uniform1i(u.uK, 0); gl.uniform1i(u.uLow, 1); gl.uniform1i(u.uHaze, 2);
      gl.uniformMatrix3fv(u.uM, false, M);
      gl.uniform3f(u.uMsum, ...Ms);
      gl.uniform3f(u.uHazeRGB, ...look.haze_rgb);
      gl.uniform1f(u.uOffset, look.offset);
      gl.uniform1i(u.uPad, this.pad);
      gl.uniform1i(u.uH, this.H);
      gl.uniform1i(u.uD, D);
      gl.uniform2f(u.uOut, this.W, this.H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    mark('compose');
    const t3 = performance.now();
    this.stats = { samples: count, cpuSample: t1 - t0, cpuTaps: t2 - t1, gpuSubmit: t3 - t2, D, prof };
    return this.stats;
  }

  /** Block until the GPU is done (for timing). */
  finish() {
    // gl.finish() does not wait in Chrome; a 1-px readback does
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this._px || (this._px = new Uint8Array(4)));
  }

  /** RGBA bytes of the canvas, top row first. */
  readPixels() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const px = new Uint8Array(this.W * this.H * 4);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const row = this.W * 4, out = new Uint8Array(px.length);
    for (let y = 0; y < this.H; y++) out.set(px.subarray((this.H - 1 - y) * row, (this.H - y) * row), y * row);
    return out;
  }
}

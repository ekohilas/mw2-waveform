// WebGL2 port of src/traces.py's exposure() + tonemap().
//
// Passes per content frame (full-size buffers are the padded Hp x Wp canvas
// of the Python Canvas, so geometry matches):
//   splat    one point per arc-length sample, evaluated in the vertex shader
//            -> SPLAT (r,g,b = mass of width layers 0,1,2; a = the part of
//            layer 0 that glows); exact bilinear weights on 2x2 point sprites,
//            additive float blending
//   wide     SPLAT.b summed in D x D bins, periodic blur by soft_sigma[1]
//   soft     SPLAT.g summed in D1 x D1 bins, blur by hypot(soft_sigma[0],
//            sigma_k), k = r,g,b: layer 1's pre-blur and line kernel in one
//   line     SPLAT.r blurred by sigma_0 and SPLAT.a by the wider sigma_k -> K (into SPLAT)
//            (kernels wide enough for layer 1's bins are added to soft instead)
//   haze     bicubic upsample, x axis only
//   compose  crop, E_c = tint_c sum_k A_kc n_k (K_k + soft_k + wide) + haze_c (y axis), tonemap
// The soft and line passes only draw the tiles that strands can reach
// (tiles.js); everything else stays at the cleared zero. Compose leaves out what no light reaches.
// prepare() runs everything up to soft and present() the rest, so that a page can
// spread one picture over two screen updates. render() does both.
// Layer 2 is one blur for all k: soft_sigma[1] is much wider than the sigma_k
// that follow it, so their average width stands in for them.

import { TAIL_EPS, kernelTaps, wrapTaps, tapRadius, goodSize } from './kernels.js';
import { buildSegments, TEX_W, IDX_STEP } from './strands.js';
import { STRANDS, LINE_X, LINE, SOFT_X, SOFT, layerTiles, dilate, tileRects } from './tiles.js';

const TW = 960, TH = 540;
const MAX_TAPS = 128;       // uniform array size of the blur shaders
const TILE = 8;             // tile side in trace px
const MAX_BIN = 16;         // largest bin side in trace px
const SOFT_MIN = 2;         // layers 1 and 2 are binned while their blur stays >= this many bins
const GLOW = 3;             // SPLAT channel that the wider line kernels blur; sigma_0 is never wide enough for bins

// Instanced tile rectangles, in pixels of the padded canvas / uDiv.
const VS_RECT = `#version 300 es
layout(location = 0) in vec4 aRect;
uniform vec3 uTarget;       // target w, h, divisor
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(mix(aRect.xy, aRect.zw, c) / uTarget.z / uTarget.xy * 2.0 - 1.0, 0.0, 1.0);
}`;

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
uniform isampler2D uIdx;     // segment of every IDX_STEP-th sample, + end
uniform float uScale;
uniform vec2 uOfs;           // (s - 1) / 2 + pad, less the left edge of the part drawn
uniform vec2 uSize;
uniform float uGlowB;        // brightness of a sharp stroke that has half of the glow
flat out vec2 vPos;
flat out vec4 vMass;
const int TW = ${TEX_W};
ivec2 at(int i) { return ivec2(i % TW, i / TW); }
void main() {
  int id = gl_VertexID;
  int e = id / ${IDX_STEP};
  int lo = texelFetch(uIdx, at(e), 0).r;        // start[lo] <= id < start[hi]
  int hi = texelFetch(uIdx, at(e + 1), 0).r + 1;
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
  float b = mix(A.w, B.w, t), m = b * ds;
  float us = mix(ua, ub, t);
  float w0 = max(1.0 - us, 0.0), w2 = max(us - 1.0, 0.0);
  vMass = m * vec4(w0, 1.0 - w0 - w2, w2, w0 * b / max(b + uGlowB, 1e-9));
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
flat in vec4 vMass;
out vec4 o;
void main() {
  vec2 w = max(1.0 - abs(gl_FragCoord.xy - 0.5 - vPos), 0.0);
  o = vMass * (w.x * w.y);
}`;

// Separable 1-D convolution. swz has one source channel for each kernel that
// runs at once, 1 to 3 (taps r, g, b, zero past each kernel's own radius).
// edge: 'wrap', 'clamp', or 'none' when no read can leave the texture.
function blurShader(swz, edge) {
  const T = ['float', 'vec2', 'vec3'][swz.length - 1], ch = 'rgb'.slice(0, swz.length);
  return `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform vec3 uTaps[${MAX_TAPS}];
uniform ivec2 uDir;
uniform int uR;
out vec4 o;
${T} S(ivec2 q, ivec2 sz) {
  ${{ none: '', wrap: 'q += sz * (ivec2(lessThan(q, ivec2(0))) - ivec2(greaterThanEqual(q, sz)));   // kernels reach at most sz / 2',
      clamp: 'q = clamp(q, ivec2(0), sz - 1);   // the padded canvas edge is ~0' }[edge]}
  return texelFetch(uSrc, q, 0).${swz};
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uSrc, 0);
  ${T} acc = uTaps[0].${ch} * S(p, sz);
  for (int i = 1; i <= uR; i++) {
    ivec2 d = uDir * i;
    acc += uTaps[i].${ch} * (S(p + d, sz) + S(p - d, sz));
  }
  o = vec4(acc${', 0.0'.repeat(4 - swz.length)});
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

const CUBIC = `
vec4 cubic(float t) {     // weights of the cells at -1, 0, 1, 2 for a point t past cell 0: PyTorch bicubic, A = -0.75
  float q = 1.0 - t;
  return vec4(-0.75 * t * q * q, (1.25 * t - 2.25) * t * t + 1.0, (1.25 * q - 2.25) * q * q + 1.0, -0.75 * q * t * t);
}`;

// Haze upsampled along x only: W x (haze rows).
const FS_HAZE = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uHaze;
uniform float uW;            // width of the whole picture
uniform float uX0;           // left edge of the part drawn
out vec4 o;
${CUBIC}
void main() {
  ivec2 hs = textureSize(uHaze, 0);
  float s = (gl_FragCoord.x + uX0) * float(hs.x) / uW - 0.5, f = floor(s);
  vec4 w = cubic(s - f);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    int xx = clamp(int(f) + i - 1, 0, hs.x - 1);
    acc += w[i] * texelFetch(uHaze, ivec2(xx, int(gl_FragCoord.y)), 0).rgb;
  }
  o = vec4(acc, 0.0);
}`;

// lit: whether layers 0 and 1 can reach the pixels drawn. split: whether the light changes at an edge (fr.right).
const composeShader = (lit, split = false) => `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSoft;
uniform int uD1;
uniform sampler2D uK;
uniform sampler2D uLow;
uniform sampler2D uHaze;
uniform mat3 uM;          // E = uM * K   (uM[k][c] = A_kc * n_k)
uniform vec3 uMsum;       // sum_k A_kc n_k
${split ? `uniform mat3 uM2;         // the same two to the right of uEdge, in pixels
uniform vec3 uMsum2;
uniform float uEdge;` : ''}
uniform sampler2D uTint;   // log2 of the red and blue gain of the strands' light, / uTintMax
uniform float uTintMax;
uniform vec2 uTintAt;     // left edge of the part drawn, width of the whole picture
uniform float uOffset;
uniform float uContrast;
uniform int uPad;
uniform int uH;
uniform int uD;
uniform vec2 uOut;        // W, H
out vec4 o;

${CUBIC}
vec3 haze(ivec2 pix) {
  int rows = textureSize(uHaze, 0).y;
  float s = (float(pix.y) + 0.5) * float(rows) / uOut.y - 0.5, f = floor(s);
  vec4 w = cubic(s - f);
  ivec4 r = clamp(ivec4(-1, 0, 1, 2) + int(f), 0, rows - 1);
  return max(w.x * texelFetch(uHaze, ivec2(pix.x, r.x), 0).rgb + w.y * texelFetch(uHaze, ivec2(pix.x, r.y), 0).rgb
           + w.z * texelFetch(uHaze, ivec2(pix.x, r.z), 0).rgb + w.w * texelFetch(uHaze, ivec2(pix.x, r.w), 0).rgb, 0.0);
}
vec3 up(sampler2D t, int d, ivec2 p) {   // bilinear upsample of a d-binned blur
  if (d == 1) return texelFetch(t, p, 0).rgb;
  ivec2 ls = textureSize(t, 0) - 1;
  float D = float(d);
  vec2 q = (vec2(p) - 0.5 * (D - 1.0)) / D;
  vec2 f = floor(q), w = q - f;
  ivec2 a = clamp(ivec2(f), ivec2(0), ls), b = clamp(ivec2(f) + 1, ivec2(0), ls);
  return mix(mix(texelFetch(t, a, 0).rgb, texelFetch(t, ivec2(b.x, a.y), 0).rgb, w.x),
             mix(texelFetch(t, ivec2(a.x, b.y), 0).rgb, texelFetch(t, b, 0).rgb, w.x), w.y) / (D * D);
}
void main() {
  int x = int(gl_FragCoord.x);
  int y = uH - 1 - int(gl_FragCoord.y);          // canvas rows run top-down
  ivec2 p = ivec2(x + uPad, y + uPad);
  ${lit ? 'vec3 K = texelFetch(uK, p, 0).rgb + up(uSoft, uD1, p);' : ''}
  vec2 t = textureLod(uTint, (vec2(x, y) + 0.5 + vec2(uTintAt.x, 0.0)) / vec2(uTintAt.y, uOut.y), 0.0).rg * uTintMax;
  ${split ? 'bool left = float(x) < uEdge;' : ''}
  vec3 E = (${lit ? `${split ? '(left ? uM : uM2)' : 'uM'} * K + ` : ''}${split ? '(left ? uMsum : uMsum2)' : 'uMsum'} * up(uLow, uD, p).r) * vec3(exp2(t.x), 1.0, exp2(t.y)) + haze(ivec2(x, y));
  vec3 v = clamp(255.0 * (1.0 - exp(-pow(max(E, 1e-6), vec3(uContrast))) - uOffset), 0.0, 255.0);
  o = vec4(floor(v + 0.5) / 255.0, 1.0);
}`;

/** Start building a program, which the browser can do in the background. */
function startProgram(gl, vs, fs) {
  const p = gl.createProgram();
  const shaders = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(p, s);
    return s;
  });
  gl.linkProgram(p);
  return { p, shaders };
}

/** Wait for a program to be built, and look up its uniforms. */
function finishProgram(gl, { p, shaders }) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error([...shaders.map((s) => gl.getShaderInfoLog(s)), gl.getProgramInfoLog(p)].filter(Boolean).join('\n'));
  }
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
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL2 not available');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float not available');
    this.floatBlend = !!gl.getExtension('EXT_float_blend');
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queries = [];
    this.gpuMs = null;
    this.gl = gl;
    this.canvas = canvas;
    [this.progSplat, this.progDown, this.progHaze, ...this.progCompose] = [
      [VS_SPLAT, FS_SPLAT], [VS_RECT, FS_DOWN], [VS_QUAD, FS_HAZE],
      [VS_RECT, composeShader(false)], [VS_RECT, composeShader(true)],
    ].map(([vs, fs]) => startProgram(gl, vs, fs)).map((started) => finishProgram(gl, started));
    this.blurProgs = new Map();
    this.blursStarted = new Map();               // see warmUp()
    this.emptyVao = gl.createVertexArray();
    this.rectVao = gl.createVertexArray();
    this.rectBuf = gl.createBuffer();
    gl.bindVertexArray(this.rectVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rectBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribDivisor(0, 1);
    this.tapData = new Float32Array(MAX_TAPS * 3);
    this.targets = null;
    this.stats = {};
    this.tailEps = TAIL_EPS;
    this.softMin = SOFT_MIN;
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

  /**
   * Allocate buffers for render scale s (1, 2, 4 = 960x540, 1080p, 4K). With a
   * width (trace px), only that much of the middle of the picture is drawn, and
   * the canvas is that much narrower. Strands past its padding are ignored.
   * The canvas keeps its size and picture until the next present().
   */
  setScale(s, width = TW) {
    if (this.s === s && this.width === width && this.targets) return;
    this._free();
    this.prepared = null;
    const gl = this.gl;
    this.s = s;
    this.width = width;
    this.x0 = (TW - width) / 2 * s;
    this.W = width * s; this.H = TH * s;
    this.pad = Math.ceil(3.2 * 7.6 * s);
    this.Wp = goodSize(this.W + 2 * this.pad);
    this.Hp = goodSize(this.H + 2 * this.pad);
    const splatFmt = this.fullFloat && this.floatBlend ? gl.RGBA32F : gl.RGBA16F;
    this.tile = TILE * s;
    this.cols = Math.ceil(this.Wp / this.tile);
    this.rows = Math.ceil(this.Hp / this.tile);
    this.targets = {
      splat: this._target(this.Wp, this.Hp, splatFmt),
    };
  }

  /** Upload a drawing's haze or tint grid, reallocating when its shape changes. */
  _grid(name, w, h, fmt, format, type, data) {
    const gl = this.gl;
    let t = this[name];
    if (!t || t.w !== w || t.h !== h) {
      if (t) gl.deleteTexture(t.tex);
      t = this[name] = { tex: this._tex(w, h, fmt), w, h };
      if (fmt === gl.RG8_SNORM) {              // the tint is enlarged by the sampler
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, type, data);
  }

  _hazeTarget(rows) {
    const T = this.targets;
    if (T.haze && T.haze.h !== rows) {
      this.gl.deleteFramebuffer(T.haze.fb); this.gl.deleteTexture(T.haze.tex);
      T.haze = null;
    }
    return T.haze || (T.haze = this._target(this.W, rows, this.gl.RGBA16F));
  }

  /** Mark in `m` the tiles where the haze alone is bright enough to show. */
  _hazeTiles({ haze, hazeW, hazeH, hazeRows, look }, m) {
    const nc = this.cols, nr = this.rows, tl = this.tile, cw = TW * this.s / hazeW, ch = this.H / hazeH;
    const [h0, h1] = look.offset >= 0 && hazeRows || [0, hazeH];
    // Below this light a pixel rounds to black. The bicubic can pass its brightest cell by 1.5 x 1.5 at most.
    const black = look.offset >= 0 ? (-Math.log(1 - look.offset)) ** (1 / (look.contrast ?? 1)) / 2.25 : -1;
    for (let r = h0; r < h1; r++) {              // a cell reaches 2 cells each way, and one of slack
      const top = Math.max(0, Math.floor((this.pad + (r - 3) * ch) / tl)), end = Math.min(nr, Math.ceil((this.pad + (r + 4) * ch) / tl));
      for (let c = 0; c < hazeW; c++) {
        const i = 4 * (r * hazeW + c);
        if (haze[i] <= black && haze[i + 1] <= black && haze[i + 2] <= black) continue;
        let e = c + 1;                           // a run of bright cells
        while (e < hazeW && Math.max(haze[4 * (r * hazeW + e)], haze[4 * (r * hazeW + e) + 1], haze[4 * (r * hazeW + e) + 2]) > black) e++;
        const x0 = Math.max(0, Math.floor((this.pad - this.x0 + (c - 3) * cw) / tl)), x1 = Math.min(nc, Math.ceil((this.pad - this.x0 + (e + 3) * cw) / tl));
        if (x0 < x1) for (let q = top; q < end; q++) m.fill(1, q * nc + x0, q * nc + x1);
        c = e;
      }
    }
  }

  /** Buffer of the padded canvas in d x d bins, kept for later frames. */
  _low(name, d, fmt) {
    const key = `${name}${d}|${fmt}`;
    return this.targets[key] ||
      (this.targets[key] = this._target(Math.ceil(this.Wp / d), Math.ceil(this.Hp / d), fmt));
  }

  /**
   * Start building the blurs that the fitted looks can need at any size, so that
   * playback doesn't stop for them at the first change of size.
   */
  warmUp() {
    for (const swz of ['r', 'rr', 'ra', 'gg', 'rg']) {
      const key = `${swz}|none`;
      if (!this.blurProgs.has(key)) this.blursStarted.set(key, startProgram(this.gl, VS_RECT, blurShader(swz, 'none')));
    }
  }

  _blurProg(swz, edge) {
    const key = `${swz}|${edge}`;
    let prog = this.blurProgs.get(key);
    if (!prog) {
      prog = finishProgram(this.gl, this.blursStarted.get(key) || startProgram(this.gl, VS_RECT, blurShader(swz, edge)));
      this.blurProgs.set(key, prog);
    }
    return prog;
  }

  /** Blur src into dst along dir; taps = up to 3 kernels (r, g, b). */
  _blur(src, dst, dir, taps, swz, rects, d = 1, wrap = false, add = false) {
    const gl = this.gl;
    const R = Math.max(...taps.map((t) => t.length)) - 1;
    // the padding is wide enough for the kernels in use; the clamp is a fallback
    const edge = wrap ? 'wrap' : (R + 2) * d <= this.pad ? 'none' : 'clamp';
    const { p, u } = this._blurProg(swz, edge);
    gl.useProgram(p);
    if (R >= MAX_TAPS) throw new Error(`kernel radius ${R} > ${MAX_TAPS - 1}`);
    this.tapData.fill(0);
    taps.forEach((t, k) => { for (let i = 0; i < t.length; i++) this.tapData[i * 3 + k] = t[i]; });
    gl.uniform3fv(u['uTaps[0]'], this.tapData);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(u.uSrc, 0);
    gl.uniform2i(u.uDir, dir[0], dir[1]);
    gl.uniform1i(u.uR, R);
    if (add) { gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE); }
    this._drawRects(u, dst, rects, d, !add);
    if (add) gl.disable(gl.BLEND);
  }

  /** Sum channel ch of SPLAT in d x d bins. */
  _down(dst, ch, rects, d) {
    const gl = this.gl;
    const { p, u } = this.progDown;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.targets.splat.tex);
    gl.uniform1i(u.uSrc, 0); gl.uniform1i(u.uD, d); gl.uniform1i(u.uCh, ch);
    this._drawRects(u, dst, rects, d);
  }

  /** Clear dst, then run the current program on a list of tile rectangles. */
  _drawRects(u, dst, rects, d, clear = true) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    if (clear) gl.clear(gl.COLOR_BUFFER_BIT);
    if (!rects.length) return;
    gl.uniform3f(u.uTarget, dst.w, dst.h, d);
    gl.bindVertexArray(this.rectVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rectBuf);
    gl.bufferData(gl.ARRAY_BUFFER, rects, gl.STREAM_DRAW);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rects.length / 4);
  }

  /** Collect finished GPU timer queries into this.gpuMs (null if unsupported). */
  _pollTimer() {
    const gl = this.gl, q = this.queries;
    while (q.length && gl.getQueryParameter(q[0], gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(this.timer.GPU_DISJOINT_EXT)) this.gpuMs = gl.getQueryParameter(q[0], gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q.shift());
    }
  }

  /** The programs for drawings with fr.right. Apart, because the choice costs every pixel time. Call it early to have them ready. */
  splitLight() {
    return this.progSplit ??= [false, true].map((lit) => startProgram(this.gl, VS_RECT, composeShader(lit, true))).map((started) => finishProgram(this.gl, started));
  }

  /** Render one decoded content frame to the canvas. With fr.right, { x, A }, the strands
   *  right of x (960x540 px) are lit by that A instead of the look's. */
  render(fr) {
    const gl = this.gl;
    let query = null;
    if (this.timer) {
      this._pollTimer();
      if (this.queries.length < 4) { query = gl.createQuery(); gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query); }
    }
    this.prepare(fr);
    this.present();
    if (query) { gl.endQuery(this.timer.TIME_ELAPSED_EXT); this.queries.push(query); }
    return this.stats;
  }

  /** The first half of render(): all that doesn't touch the canvas yet. */
  prepare(fr) {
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
    this._upload('idx', TEX_W, sg.iRows, gl.R32I, gl.RED_INTEGER, gl.INT, sg.idx);
    const eps = this.tailEps;
    // components with equal sigma share one blur (the fitted looks tie sigma[1] = sigma[2])
    const comp = look.sigma.map((v) => look.sigma.indexOf(v));
    const nk = Math.max(...comp) + 1;            // blurs per layer: 2 for the fitted looks
    const uniq = (f) => look.sigma.slice(0, nk).map((v, k) => (comp[k] === k ? f(v * s) : [0]));
    const fmtK = [gl.R16F, gl.RG16F, gl.RGBA16F][nk - 1];
    const one = (ch) => ch.repeat(nk), each = 'rgb'.slice(0, nk);
    // binned layers: the box (D^2/12) and bilinear-upsample (D^2/6) variances
    // are taken out of the kernel
    const binned = (S, d) => Math.sqrt(Math.max(S * S - (d > 1 ? d * d / 4 : 0), 0.01)) / d;
    const S0 = look.soft_sigma[0] * s;
    let D1 = 1;
    while (D1 < MAX_BIN * s && S0 / (D1 * 2) >= this.softMin) D1 *= 2;
    const softTaps = uniq((v) => kernelTaps(binned(Math.hypot(S0, v), D1), this.Wp, eps));
    // mean variance of the line kernels, weighted by the light each one adds
    const light = look.sigma.map((v, k) => (look.A[k][0] + look.A[k][1] + look.A[k][2]) * v);
    const lineVar = look.sigma.reduce((a, v, k) => a + light[k] * v * v, 0) / light.reduce((a, v) => a + v, 1e-9);
    // where layer 1 is binned, so are the line kernels that are wide enough:
    // they are blurred in the same bins and added to layer 1's result
    const inBins = (v) => D1 > 1 && v / D1 >= this.softMin;
    const lineTaps = uniq((v) => (inBins(v) ? [0] : kernelTaps(v, this.Wp, eps)));
    const glowTaps = uniq((v) => (inBins(v) ? kernelTaps(binned(v, D1), this.Wp, eps) : [0]));
    const glow = glowTaps.some((t) => t.length > 1);
    const S1 = Math.sqrt(look.soft_sigma[1] ** 2 + lineVar) * s;
    let D = 1;
    while (D < MAX_BIN * s && S1 / (D * 2) >= this.softMin) D *= 2;
    const low = this._low('wide', D, gl.R32F), lowT = this._low('wideT', D, gl.R32F);
    const SL = binned(S1, D);
    const wideH = [wrapTaps(SL, low.w)], wideV = [wrapTaps(SL, low.h)];
    const ofsY = (s - 1) / 2 + this.pad, ofsX = ofsY - this.x0;
    // tiles each pass has to draw
    const tl = this.tile, nc = this.cols, nr = this.rows;
    const rects = (m, clip, d, bits) => tileRects(m, nc, nr, tl, clip, d, bits);
    // pixels of the padded canvas that compose reads, plus a margin
    const view = (mx, my) => [Math.max(0, this.pad - mx), Math.max(0, this.pad - my),
      Math.min(this.Wp, this.pad + this.W + mx), Math.min(this.Hp, this.pad + this.H + my)];
    const radius = (taps) => Math.max(...taps.map((t) => t.length)) - 1;
    const whole = view(this.Wp, this.Hp);
    const edge = D1 > 1 ? D1 : 0;         // the bilinear upsample reads one more bin
    const marks = layerTiles(fr, s, ofsX, ofsY, tl, nc, nr, {
      line: radius(lineTaps), soft: (Math.max(radius(softTaps), radius(glowTaps)) + 1) * D1 + 2 * edge, glow,       // compose reads the bins bilinearly
    });
    this._grid('hazeTex', fr.hazeW, fr.hazeH, gl.RGBA32F, gl.RGBA, gl.FLOAT, fr.haze);
    this._grid('tintTex', fr.tintW, fr.tintH, gl.RG8_SNORM, gl.RG, gl.BYTE, fr.tint);
    const t2 = performance.now();

    const prof = this.profile ? {} : null;
    let tp = performance.now();
    const mark = (k) => { if (prof) { this.finish(); const t = performance.now(); prof[k] = t - tp; tp = t; } };
    mark('upload');
    // ---- splat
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
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.up.idx.tex);
      gl.uniform1i(u.uIdx, 3);
      gl.uniform1f(u.uScale, s);
      gl.uniform1f(u.uGlowB, look.glow_b ?? 0);
      gl.uniform2f(u.uOfs, ofsX, ofsY);
      gl.uniform2f(u.uSize, this.Wp, this.Hp);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.disable(gl.BLEND);
    }
    mark('splat');
    // ---- layer 2: wide strokes. One more bin than the kernel reaches, because
    // compose reads the bins bilinearly.
    const wideTiles = Math.ceil((tapRadius(SL) + 2) * D / tl);
    const wideRows = dilate(marks, nc, nr, wideTiles, 0, STRANDS[2]), wideAll = dilate(wideRows, nc, nr, 0, wideTiles), wideView = view(D, D);
    this._down(low, 2, rects(marks, whole, D, STRANDS[2]), D);
    this._blur(low, lowT, [1, 0], wideH, 'r', rects(wideRows, [wideView[0], 0, wideView[2], this.Hp], D), D, true);
    this._blur(lowT, low, [0, 1], wideV, 'r', rects(wideAll, wideView, D), D, true);
    mark('wide');
    // ---- layer 1: soft strands
    const soft = this._low('soft', D1, fmtK), tmp = this._low('tmp', 1, fmtK);
    const softView = view(edge, edge), softViewH = view(edge, edge + (radius(softTaps) + 1) * D1);
    if (D1 > 1) {
      const softT = this._low('softT', D1, fmtK);
      this._down(soft, 1, rects(marks, whole, D1, STRANDS[1]), D1);
      this._blur(soft, softT, [1, 0], softTaps, one('r'), rects(marks, softViewH, D1, SOFT_X), D1);
      this._blur(softT, soft, [0, 1], softTaps, each, rects(marks, softView, D1, SOFT), D1);
      if (glow) {
        const bins = this._low('glow', D1, gl.R16F);
        this._down(bins, GLOW, rects(marks, whole, D1, STRANDS[0]), D1);
        this._blur(bins, softT, [1, 0], glowTaps, one('r'), rects(marks, view(edge, edge + (radius(glowTaps) + 1) * D1), D1, SOFT_X), D1);
        this._blur(softT, soft, [0, 1], glowTaps, each, rects(marks, softView, D1, SOFT), D1, false, true);
      }
    } else {
      this._blur(T.splat, tmp, [1, 0], softTaps, one('g'), rects(marks, softViewH, 1, SOFT_X));
      this._blur(tmp, soft, [0, 1], softTaps, each, rects(marks, softView, 1, SOFT));
    }
    mark('soft');
    const t3 = performance.now();
    this.prepared = { fr, count, comp, D, D1, low, soft, tmp, wideAll, marks, lineTaps, one, each, edge, view, rects, radius, mark, prof, t0, t1, t2, t3 };
    gl.flush();                                  // start now, not when present() adds to it
  }

  /** The second half of render(): put the prepared picture on the canvas. */
  present() {
    const gl = this.gl, T = this.targets, s = this.s, nc = this.cols, nr = this.rows, tl = this.tile;
    const { fr, count, comp, D, D1, low, soft, tmp, wideAll, marks, lineTaps, one, each, edge, view, rects, radius, mark, prof, t0, t1, t2, t3 } = this.prepared;
    const look = fr.look, t4 = performance.now();
    this.prepared = null;                        // its buffers are used up below
    // Resizing clears the canvas, so it waits until there is a picture to put there.
    if (this.canvas.width !== this.W) this.canvas.width = this.W;
    if (this.canvas.height !== this.H) this.canvas.height = this.H;
    // ---- layer 0: sharp strands; K reuses SPLAT, which is done with
    this._blur(T.splat, tmp, [1, 0], lineTaps, 'raa'.slice(0, one('r').length), rects(marks, view(0, radius(lineTaps)), 1, LINE_X));
    this._blur(tmp, T.splat, [0, 1], lineTaps, each, rects(marks, view(0, 0), 1, LINE));
    mark('line');
    // ---- haze, x axis
    const hz = this._hazeTarget(fr.hazeH);
    gl.bindVertexArray(this.emptyVao);
    gl.useProgram(this.progHaze.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, hz.fb);
    gl.viewport(0, 0, hz.w, hz.h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.hazeTex.tex);
    gl.uniform1i(this.progHaze.u.uHaze, 0);
    gl.uniform1f(this.progHaze.u.uW, TW * s);
    gl.uniform1f(this.progHaze.u.uX0, this.x0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- compose
    const n = look.sigma.map((sg) => Math.sqrt(2 * Math.PI) * s * sg * s);
    const matrix = (A) => {
      const M = new Float32Array(9), Ms = [0, 0, 0];
      for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) {
        M[comp[k] * 3 + c] += A[k][c] * n[k];      // column k of uM = component k's RGB
        Ms[c] += A[k][c] * n[k];
      }
      return [M, Ms];
    };
    const [M, Ms] = matrix(look.A), [M2, Ms2] = fr.right ? matrix(fr.right.A) : [], programs = fr.right ? this.splitLight() : this.progCompose;
    // tiles that neither strand blur reaches skip those two layers, and need
    // drawing where the wide glow or the haze reaches; the rest is black
    const dim = dilate(wideAll, nc, nr, Math.ceil(D / tl), Math.ceil(D / tl));
    this._hazeTiles(fr, dim);
    for (let i = 0; i < dim.length; i++) if (marks[i] & (LINE | SOFT)) dim[i] = 0;
    for (const isLit of [0, 1]) {
      const { p, u } = programs[isLit];
      const r = isLit ? rects(marks, view(0, 0), 1, LINE | SOFT) : rects(dim, view(0, 0));
      for (let i = 0; i < r.length; i += 4) {      // padded canvas, top-down -> window
        const y0 = r[i + 1] - this.pad, y1 = r[i + 3] - this.pad;
        r[i] -= this.pad; r[i + 2] -= this.pad;
        r[i + 1] = this.H - y1; r[i + 3] = this.H - y0;
      }
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.splat.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, low.tex);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, hz.tex);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, soft.tex);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.tintTex.tex);
      gl.uniform1i(u.uTint, 4); gl.uniform1f(u.uTintMax, 127 / fr.tintSteps);
      gl.uniform2f(u.uTintAt, this.x0, TW * s);
      gl.uniform1i(u.uSoft, 3); gl.uniform1i(u.uD1, D1);
      gl.uniform1i(u.uK, 0); gl.uniform1i(u.uLow, 1); gl.uniform1i(u.uHaze, 2);
      gl.uniformMatrix3fv(u.uM, false, M);
      gl.uniform3f(u.uMsum, ...Ms);
      if (fr.right) {
        gl.uniformMatrix3fv(u.uM2, false, M2);
        gl.uniform3f(u.uMsum2, ...Ms2);
        gl.uniform1f(u.uEdge, fr.right.x * s - this.x0);
      }
      gl.uniform1f(u.uOffset, look.offset);
      gl.uniform1f(u.uContrast, look.contrast ?? 1);      // packs made before it had one
      gl.uniform1i(u.uPad, this.pad);
      gl.uniform1i(u.uH, this.H);
      gl.uniform1i(u.uD, D);
      gl.uniform2f(u.uOut, this.W, this.H);
      this._drawRects(u, { fb: null, w: this.W, h: this.H }, r, 1, !isLit);
    }
    mark('compose');
    this.stats = { samples: count, cpuSample: t1 - t0, cpuTaps: t2 - t1, gpuSubmit: t3 - t2 + performance.now() - t4, gpuMs: this.gpuMs, D, D1, prof };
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

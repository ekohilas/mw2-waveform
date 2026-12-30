// One still drawing, drawn from its curves at any depth of zoom.
//
// The player's renderer (webgl2/renderer.js) blurs whole pictures of a fixed size,
// at most 4K. The dive goes far past that, so here every piece of a curve is a
// rectangle whose pixels work out the same light directly: the integral of a round
// Gaussian along a straight piece, which is exp(-d²/2σ²) across it and a pair of
// error functions along it. Only the thin core needs that at screen size. What is
// wider than SMOOTH trace px (soft strands, glow, haze) is drawn once per version
// on the 960x540 grid and enlarged with a B-spline.

const TW = 960, TH = 540, PIECES = 3, SMOOTH = 1, REACH = 3.3, FLOATS = 14;

const CAMERA = `
uniform vec4 uCam;          // point of the picture (trace px), screen px per trace px, rotation
uniform vec4 uScreen;       // where that point is on screen, and the size of the screen, px from the top left
vec2 toClip(vec2 p) {
  float c = cos(uCam.w), s = sin(uCam.w);
  vec2 q = (p - uCam.xy) * uCam.z;
  q = vec2(c * q.x - s * q.y, s * q.x + c * q.y) + uScreen.xy;
  return vec2(q.x, uScreen.w - q.y) / uScreen.zw * 2.0 - 1.0;
}
vec2 toPicture(vec2 frag) {
  float c = cos(uCam.w), s = sin(uCam.w);
  vec2 q = vec2(frag.x, uScreen.w - frag.y) - uScreen.xy;
  return vec2(c * q.x + s * q.y, -s * q.x + c * q.y) / uCam.z + uCam.xy;
}`;
// How far a spread that began at the one line has come. uFront: radius and softness, trace px.
const FRONT = `
uniform vec2 uFront;
uniform vec2 uFrom;
float front(vec2 p) { return 1.0 - smoothstep(uFront.x - uFront.y, uFront.x, distance(p, uFrom)); }`;

const VS_PIECE = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aEnds;
layout(location = 1) in vec4 aA;      // light per length at the start: layers 0, 1, 2, and the part of 0 that glows
layout(location = 2) in vec4 aB;      // and at the end
layout(location = 3) in vec2 aKind;   // 1 for the one line; brightness
uniform float uReach;
uniform vec4 uUse;                    // the layers that count
uniform vec2 uGain;                   // of the one line, and of the rest
${CAMERA}${FRONT}
out vec2 vAt;
flat out float vLen;
flat out vec4 vA, vB;
flat out vec2 vKind;
flat out float vGain;
void main() {
  vec2 along = aEnds.zw - aEnds.xy;
  float len = max(length(along), 1e-5);
  along /= len;
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vAt = vec2(mix(-uReach, len + uReach, c.x), mix(-uReach, uReach, c.y));
  vLen = len; vA = aA; vB = aB; vKind = aKind;
  vGain = aKind.x > 0.5 ? uGain.x : uGain.y * front(aEnds.xy);
  bool none = vGain <= 0.0 || dot(uUse, aA + aB) <= 0.0;
  gl_Position = none ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(toClip(aEnds.xy + along * vAt.x + vec2(-along.y, along.x) * vAt.y), 0.0, 1.0);
}`;
const FS_LIGHT = `#version 300 es
precision highp float;
in vec2 vAt;
flat in float vLen;
flat in vec4 vA, vB;
flat in float vGain;
uniform vec3 uSigma;                  // of the three line kernels, as blurred here
uniform mat3 uColour;                 // their light at the peak, a column each
uniform ivec3 uPick;                  // the layer each one draws
out vec4 o;
vec3 erf(vec3 x) {
  vec3 a = abs(x), d = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  d *= d;
  return sign(x) * (1.0 - 1.0 / (d * d));
}
void main() {
  vec4 m = mix(vA, vB, clamp(vAt.x / vLen, 0.0, 1.0));
  vec3 s = uSigma * 1.41421356, q = vAt.y / s;
  vec3 g = exp(-q * q) * 0.5 * (erf((vLen - vAt.x) / s) + erf(vAt.x / s));
  o = vec4(uColour * (g * vec3(m[uPick.x], m[uPick.y], m[uPick.z])) * vGain, 0.0);
}`;
const FS_STROKE = `#version 300 es
precision highp float;
in vec2 vAt;
flat in float vLen;
flat in vec2 vKind;
flat in float vGain;
uniform vec4 uCam;
uniform float uHalf;                  // half the width of the stroke, screen px
uniform float uFaint;                 // how visible the faintest line is; below 0, it isn't
out vec4 o;
void main() {
  vec2 p = vec2(vAt.x - clamp(vAt.x, 0.0, vLen), vAt.y) * uCam.z;
  float a = clamp(uHalf + 0.5 - length(p), 0.0, 1.0) * vGain;
  a *= vKind.x > 0.5 ? 1.0 : clamp(uFaint + 2.2 * sqrt(max(vKind.y, 0.0)), 0.0, 0.8);
  o = vec4(vec3(0.86, 1.0, 0.78) * a, 1.0);
}`;
const VS_ALL = `#version 300 es
void main() { gl_Position = vec4((gl_VertexID & 1) * 4 - 1, (gl_VertexID & 2) * 2 - 1, 0.0, 1.0); }`;
const SPLINE = `
vec3 spline(sampler2D t, vec2 p) {    // cubic B-spline in 4 reads; p in texels
  vec2 size = vec2(textureSize(t, 0)), i = floor(p - 0.5), f = p - 0.5 - i, g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = 2.0 / 3.0 - f * f * (1.0 - 0.5 * f), w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 a = w0 + w1, b = w2 + w3, pa = (i - 0.5 + w1 / a) / size, pb = (i + 1.5 + w3 / b) / size;
  return (textureLod(t, pa, 0.0).rgb * a.x + textureLod(t, vec2(pb.x, pa.y), 0.0).rgb * b.x) * a.y
       + (textureLod(t, vec2(pa.x, pb.y), 0.0).rgb * a.x + textureLod(t, pb, 0.0).rgb * b.x) * b.y;
}`;
// Everything wide, with its colour, on the 960x540 grid. Row 0 is the top.
const FS_BAKE = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uNear, uFar, uTint, uHaze;
uniform float uTintMax, uHazeGain;
out vec4 o;
${SPLINE}
vec4 cubic(float t) {                 // PyTorch's bicubic, as in the player
  float q = 1.0 - t;
  return vec4(-0.75 * t * q * q, (1.25 * t - 2.25) * t * t + 1.0, (1.25 * q - 2.25) * q * q + 1.0, -0.75 * q * t * t);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy), hs = textureSize(uHaze, 0);
  vec2 uv = gl_FragCoord.xy / vec2(${TW}, ${TH}), h = uv * vec2(hs) - 0.5, f = floor(h);
  vec4 wx = cubic(h.x - f.x), wy = cubic(h.y - f.y);
  vec3 haze = vec3(0.0);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++)
    haze += wx[i] * wy[j] * texelFetch(uHaze, clamp(ivec2(f) + ivec2(i, j) - 1, ivec2(0), hs - 1), 0).rgb;
  vec2 t = textureLod(uTint, uv, 0.0).rg * uTintMax;
  o = vec4((texelFetch(uNear, at, 0).rgb + spline(uFar, uv * vec2(textureSize(uFar, 0)))) * vec3(exp2(t.x), 1.0, exp2(t.y)) + max(haze, 0.0) * uHazeGain, 1.0);
}`;
const FS_SHOW = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uCore, uRest, uLine, uTint, uTint2;
uniform vec3 uTintMax;                // of the two tints, and how much of the second
uniform vec2 uGlow;                   // of the one line, and of the rest
uniform float uOffset, uContrast;
${CAMERA}${FRONT}${SPLINE}
out vec4 o;
void main() {
  vec2 p = toPicture(gl_FragCoord.xy), uv = p / vec2(${TW}, ${TH});
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { o = vec4(0, 0, 0, 1); return; }
  vec2 t = mix(textureLod(uTint, uv, 0.0).rg * uTintMax.x, textureLod(uTint2, uv, 0.0).rg * uTintMax.y, uTintMax.z);
  vec3 E = texelFetch(uCore, ivec2(gl_FragCoord.xy), 0).rgb * vec3(exp2(t.x), 1.0, exp2(t.y));
  if (uGlow.x > 0.0) E += uGlow.x * spline(uLine, p);
  if (uGlow.y > 0.0) E += uGlow.y * front(p) * spline(uRest, p);
  vec3 v = 1.0 - exp(-pow(max(E, 1e-6), vec3(uContrast))) - uOffset;
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;   // smooths the steps of 8 bits, which a deep zoom would show
  o = vec4(max(v, 0.0) + grain * step(0.004, v.g) / 255.0, 1.0);
}`;
const FS_CLIP = `#version 300 es
precision highp float;
uniform sampler2D uClip;
uniform float uBlocks;                // 0: enlarged smoothly, as a video player does; 1: every pixel a square
${CAMERA}
out vec4 o;
void main() {
  vec2 p = toPicture(gl_FragCoord.xy) / vec2(${TW}, ${TH}), size = vec2(1280, 720), q = p * size - 0.5, i = floor(q), f = q - i;
  float soft = 0.5 * 0.75 * uCam.z;   // screen px in half a pixel of the clip
  f = mix(f, clamp((f - 0.5) * soft * 2.0 + 0.5, 0.0, 1.0), uBlocks);
  bool inside = all(greaterThan(p, vec2(0))) && all(lessThan(p, vec2(1)));
  o = vec4(inside ? textureLod(uClip, (i + f + 0.5) / size, 0.0).rgb : vec3(0), 1.0);
}`;
const VS_DOT = `#version 300 es
layout(location = 0) in vec2 aAt;
uniform float uSize;
${CAMERA}
void main() { gl_Position = vec4(toClip(aAt), 0.0, 1.0); gl_PointSize = uSize + 2.0; }`;
const FS_DOT = `#version 300 es
precision highp float;
uniform float uSize, uAlpha;
out vec4 o;
void main() {
  float r = length((gl_PointCoord - 0.5) * (uSize + 2.0)), half_ = uSize * 0.5;
  float ring = clamp(half_ - r + 0.5, 0.0, 1.0), hole = clamp(half_ * 0.62 - r + 0.5, 0.0, 1.0);
  if (ring * uAlpha <= 0.0) discard;
  o = vec4(mix(vec3(0.65, 0.95, 0.35), vec3(0.02, 0.06, 0.01), hole), ring * uAlpha);
}`;

/** Slopes of the curve at each point of a strand, as the player's (PCHIP). */
function slopes(x, y, from, to) {
  const d = new Float32Array(to - from);
  let before = 0;
  for (let j = from; j < to; j++) {
    if (j === to - 1) { d[j - from] = before; break; }
    const next = (y[j + 1] - y[j]) / Math.max(x[j + 1] - x[j], 1e-3);
    d[j - from] = j === from ? next : before * next > 0 ? 2 * before * next / (before + next) : 0;
    before = next;
  }
  return d;
}

/** Every strand of a drawing as straight pieces, PIECES to a pair of points. `line` is the index of the one line. */
function pieces(fr, line) {
  const { x, y, b, u, lens } = fr, glowB = fr.look.glow_b ?? 0;
  let n = 0;
  for (const l of lens) n += Math.max(l - 1, 0) * PIECES;
  const out = new Float32Array(n * FLOATS);
  const light = (at, bright, wide) => {
    const w0 = Math.max(1 - wide, 0), w2 = Math.max(wide - 1, 0);
    out[at] = bright * w0; out[at + 1] = bright * (1 - w0 - w2); out[at + 2] = bright * w2;
    out[at + 3] = bright * w0 * bright / Math.max(bright + glowB, 1e-9);
  };
  let at = 0, from = 0;
  for (let k = 0; k < lens.length; from += lens[k++]) {
    const d = slopes(x, y, from, from + lens[k]);
    for (let j = from; j < from + lens[k] - 1; j++) {
      const h = x[j + 1] - x[j], da = d[j - from] * h, db = d[j - from + 1] * h;
      const level = (t) => { const s = 1 - t; return (1 + 2 * t) * s * s * y[j] + t * s * s * da + t * t * (3 - 2 * t) * y[j + 1] - t * t * s * db; };
      for (let q = 0; q < PIECES; q++, at += FLOATS) {
        const t0 = q / PIECES, t1 = (q + 1) / PIECES;
        // A trace counts from the centre of the first pixel, everything here from its corner.
        out[at] = x[j] + h * t0 + 0.5; out[at + 1] = level(t0) + 0.5; out[at + 2] = x[j] + h * t1 + 0.5; out[at + 3] = level(t1) + 0.5;
        light(at + 4, b[j] + (b[j + 1] - b[j]) * t0, u[j] + (u[j + 1] - u[j]) * t0);
        light(at + 8, b[j] + (b[j + 1] - b[j]) * t1, u[j] + (u[j + 1] - u[j]) * t1);
        out[at + 12] = k === line ? 1 : 0;
        out[at + 13] = b[j];
      }
    }
  }
  return { data: out, count: n };
}

export class Lens {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('no WebGL2 with float buffers for the dive');
    gl.getExtension('EXT_float_blend');
    this.canvas = canvas;
    this.versions = new Map();
    this.empty = gl.createVertexArray();
    this.light = this._program(VS_PIECE, FS_LIGHT);
    this.stroke = this._program(VS_PIECE, FS_STROKE);
    this.bake = this._program(VS_ALL, FS_BAKE);
    this.show = this._program(VS_ALL, FS_SHOW);
    this.clipShow = this._program(VS_ALL, FS_CLIP);
    this.dot = this._program(VS_DOT, FS_DOT);
    this.dots = null;
    this.core = null;
  }

  _program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
    }
    gl.linkProgram(p);
    const u = {};
    for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0); i++) {
      const { name } = gl.getActiveUniform(p, i);
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  _texture(w, h, inner, format, type, data, filter = this.gl.LINEAR) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, format, type, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _target(w, h) {
    const gl = this.gl, tex = this._texture(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null), fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  _drop(target) {
    if (!target) return;
    this.gl.deleteFramebuffer(target.fb);
    this.gl.deleteTexture(target.tex);
  }

  _bind(u, textures) {
    const gl = this.gl;
    Object.entries(textures).forEach(([name, tex], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(u[name], i);
    });
  }

  _camera(u, { x, y, k, turn = 0, at }, w, h) {
    this.gl.uniform4f(u.uCam, x, y, k, turn);
    this.gl.uniform4f(u.uScreen, at[0], at[1], w, h);
  }

  /** Add a version of the drawing: a frame as decodeFrame() gives it. `line`: index of the one line, `at`: a point on it. */
  add(name, fr, { line = -1, at = [0, 0] } = {}) {
    const gl = this.gl, { look } = fr, { data, count } = pieces(fr, line);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (const [i, size, offset] of [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 2, 48]]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, FLOATS * 4, offset);
      gl.vertexAttribDivisor(i, 1);
    }
    const v = { name, look, vao, count, at,
      tint: this._texture(fr.tintW, fr.tintH, gl.RG8_SNORM, gl.RG, gl.BYTE, fr.tint), tintMax: 127 / fr.tintSteps };
    const haze = this._texture(fr.hazeW, fr.hazeH, gl.RGBA32F, gl.RGBA, gl.FLOAT, fr.haze, gl.NEAREST);
    // The wide parts, once for the one line and once for the rest.
    const near = this._target(TW, TH), wide = look.soft_sigma[1] > 20 ? 16 : 4, far = this._target(TW / wide, Math.ceil(TH / wide));
    const whole = (t) => ({ x: 0, y: 0, k: t.w / TW, at: [0, 0] });
    for (const [part, gain, hazeGain] of [['rest', [0, 1], 1], ['line', [1, 0], 0]]) {
      if (part === 'line' && line < 0) continue;
      const lit = { gain, front: [1e5, 1], from: at };
      this._begin(near);
      this._light(v, whole(near), near, lit, look.sigma.map((s) => Math.hypot(s, look.soft_sigma[0])), [1, 1, 1], () => true);
      this._light(v, whole(near), near, lit, look.sigma, [0, 3, 3], (s) => s >= SMOOTH);
      this._begin(far);
      this._light(v, whole(far), far, lit, look.sigma.map((s) => Math.hypot(s, look.soft_sigma[1])), [2, 2, 2], () => true);
      const out = v[part] = this._target(TW, TH);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
      gl.viewport(0, 0, TW, TH);
      const { p, u } = this.bake;
      gl.useProgram(p);
      gl.bindVertexArray(this.empty);
      this._bind(u, { uNear: near.tex, uFar: far.tex, uTint: v.tint, uHaze: haze });
      gl.uniform1f(u.uTintMax, v.tintMax);
      gl.uniform1f(u.uHazeGain, hazeGain);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    this._drop(near); this._drop(far);
    gl.deleteTexture(haze);
    this.versions.set(name, v);
  }

  /** The control points of the one line. */
  setDots(points) {
    const gl = this.gl;
    this.dots = { vao: gl.createVertexArray(), count: points.length / 2 };
    gl.bindVertexArray(this.dots.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  /** The original's picture: a VideoFrame, or anything else a texture takes. */
  setClip(picture) {
    const gl = this.gl;
    this.clip = this._texture(1280, 720, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
  }

  _begin({ fb, w, h }) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Add the light of a version's strands to the target at hand. pick: the layer for each of the look's three kernels. */
  _light(v, cam, { w, h, flip = true }, { gain, front, from }, sigma, pick, use) {
    const gl = this.gl, { p, u } = this.light, { A } = v.look, colour = new Float32Array(9), seen = [];
    // On the grid, the enlarging spline adds a variance of 1/3 of a cell. On screen, no line is thinner than a pixel can show.
    const grid = flip ? 1 / 3 / cam.k ** 2 : 0, least = 0.45 / cam.k;
    let reach = 0;
    for (let i = 0; i < 3; i++) {
      seen[i] = Math.max(Math.sqrt(Math.max(sigma[i] ** 2 - grid, 0)), least);
      if (!use(v.look.sigma[i]) || !Math.max(...A[i])) continue;
      reach = Math.max(reach, REACH * seen[i]);
      for (let c = 0; c < 3; c++) colour[3 * i + c] = A[i][c] * v.look.sigma[i] / seen[i];
    }
    if (!reach) return;
    gl.useProgram(p);
    // Rows of the grid run from the top, those of the screen from the bottom.
    this._camera(u, cam, w, h);
    if (flip) gl.uniform4f(u.uScreen, 0, -h, w, -h);
    gl.uniform1f(u.uReach, reach);
    gl.uniform2f(u.uGain, ...gain);
    gl.uniform2f(u.uFront, ...front);
    gl.uniform2f(u.uFrom, ...from);
    gl.uniform3f(u.uSigma, ...seen);
    gl.uniform3i(u.uPick, ...pick);
    gl.uniform4f(u.uUse, ...[0, 1, 2, 3].map((l) => (pick.includes(l) ? 1 : 0)));
    gl.uniformMatrix3fv(u.uColour, false, colour);
    gl.bindVertexArray(v.vao);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, v.count);
    gl.disable(gl.BLEND);
  }

  /**
   * Draw what the camera sees. cam: { x, y } trace px, k canvas px per trace px, turn, and at: where that point is on the canvas.
   * parts: from left to right, { version, from, to } in canvas px; version 'clip' is the original, with blocks 0..1.
   * Others take core and glow, each [of the one line, of the rest], front [radius, softness], strokes (the same pair) and tint
   * [another version, how much of its colours]. The original takes strokes too, of the version `over`.
   * faint: how visible the strokes of the faintest lines are.
   */
  draw(cam, parts, { width = 3, dots = 0, dotSize = 14 } = {}) {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height, screen = { w, h, flip: false };
    if (!this.core || this.core.w !== w || this.core.h !== h) { this._drop(this.core); this.core = this._target(w, h); }
    this._begin(this.core);
    gl.enable(gl.SCISSOR_TEST);
    const cut = ({ from = 0, to = w }) => gl.scissor(from, 0, Math.max(0, to - from), h);
    const drawn = parts.filter(({ from = 0, to = w }) => to > from).map((q) => ({ core: [1, 1], glow: [1, 1], front: [1e5, 1], strokes: [0, 0], ...q, v: this.versions.get(q.version) }));
    for (const q of drawn) {
      if (!q.v) continue;
      cut(q);
      this._light(q.v, cam, screen, { gain: q.core, front: q.front, from: q.v.at }, q.v.look.sigma, [0, 3, 3], (s) => s < SMOOTH);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    for (const q of drawn) {
      cut(q);
      const { v } = q, { p, u } = v ? this.show : this.clipShow;
      gl.useProgram(p);
      this._camera(u, cam, w, h);
      gl.bindVertexArray(this.empty);
      if (v) {
        const other = q.tint ? this.versions.get(q.tint[0]) : v;
        this._bind(u, { uCore: this.core.tex, uRest: v.rest.tex, uLine: (v.line || v.rest).tex, uTint: v.tint, uTint2: other.tint });
        gl.uniform3f(u.uTintMax, v.tintMax, other.tintMax, q.tint ? q.tint[1] : 0);
        gl.uniform2f(u.uGlow, v.line ? q.glow[0] : 0, q.glow[1]);
        gl.uniform2f(u.uFront, ...q.front);
        gl.uniform2f(u.uFrom, ...v.at);
        gl.uniform1f(u.uOffset, v.look.offset);
        gl.uniform1f(u.uContrast, v.look.contrast ?? 1);
      } else {
        this._bind(u, { uClip: this.clip });
        gl.uniform1f(u.uBlocks, q.blocks ?? 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const lines = v || this.versions.get(q.over);
      if (lines && (q.strokes[0] > 0 || q.strokes[1] > 0)) {
        const { p, u } = this.stroke;
        gl.useProgram(p);
        this._camera(u, cam, w, h);
        gl.uniform1f(u.uReach, (width / 2 + 1) / cam.k);
        gl.uniform1f(u.uHalf, width / 2);
        gl.uniform1f(u.uFaint, q.faint ?? 0.12);
        gl.uniform4f(u.uUse, 1, 1, 1, 0);
        gl.uniform2f(u.uGain, ...q.strokes);
        gl.uniform2f(u.uFront, ...(q.strokeFront || q.front));
        gl.uniform2f(u.uFrom, ...lines.at);
        gl.bindVertexArray(lines.vao);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.MAX);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines.count);
        gl.blendEquation(gl.FUNC_ADD);
        gl.disable(gl.BLEND);
      }
    }
    gl.disable(gl.SCISSOR_TEST);
    if (dots > 0 && this.dots) {
      const { p, u } = this.dot;
      gl.useProgram(p);
      this._camera(u, cam, w, h);
      gl.uniform1f(u.uSize, dotSize);
      gl.uniform1f(u.uAlpha, dots);
      gl.bindVertexArray(this.dots.vao);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS, 0, this.dots.count);
      gl.disable(gl.BLEND);
    }
  }
}

/** The earlier versions of the drawing in the bytes of dive.bin (tools/web/make_dive.py), as frames. */
export async function loadVersions(file) {
  const buf = await new Response(new Blob([file]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const size = new DataView(buf).getUint32(0, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, size)));
  let at = 4 + size;
  const take = (Type, n) => { const v = new Type(buf.slice(at, at + n * Type.BYTES_PER_ELEMENT)); at += n * Type.BYTES_PER_ELEMENT; return v; };
  return new Map(meta.versions.map(({ name, lens, n, look, haze: [hazeH, hazeW], haze_unit: unit, tint: [tintH, tintW] }) => {
    const place = (q) => Float32Array.from(q, (v) => v / meta.q_scale - meta.q_off);
    const x = place(take(Uint16Array, n)), y = place(take(Uint16Array, n));
    const b = Float32Array.from(take(Uint16Array, n), (v) => v / meta.b_scale), u = Float32Array.from(take(Uint8Array, n), (v) => v / 127.5);
    const planes = take(Uint16Array, 3 * hazeH * hazeW), haze = new Float32Array(4 * hazeH * hazeW), cells = hazeH * hazeW;
    for (let c = 0; c < 3; c++) for (let i = 0; i < cells; i++) haze[4 * i + c] = planes[c * cells + i] * unit * look.haze_rgb[c];
    return [name, { c: meta.c, lens, x, y, b, u, haze, hazeW, hazeH, tint: take(Int8Array, 2 * tintH * tintW), tintW, tintH, tintSteps: meta.tint_steps, look }];
  }));
}

/** Decode one picture of the clip as a VideoFrame. Close it after use. */
export async function clipPicture({ samples, config }, d) {
  let key = d, found = null, failed = null;
  while (!samples[key].key) key--;
  const decoder = new VideoDecoder({
    output(frame) { if (frame.timestamp === d) { found?.close(); found = frame; } else frame.close(); },
    error(e) { failed = e; },
  });
  decoder.configure(config);
  for (let i = key; i <= d; i++) decoder.decode(new EncodedVideoChunk({ type: samples[i].key ? 'key' : 'delta', timestamp: i, data: samples[i].data }));
  await decoder.flush().catch((e) => { failed ??= e; });
  if (decoder.state !== 'closed') decoder.close();
  if (!found) throw failed || new Error(`picture ${d} of the clip did not decode`);
  return found;
}

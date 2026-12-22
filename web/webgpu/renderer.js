// WebGPU port of src/traces.py's frame renderer (Canvas + exposure + tonemap +
// render_trace's uint8 rounding). See docs/web-webgpu.md.
//
// Two ways to get from the splatted strands to pixels:
//   fast   binned spatial blurs on the tiles strands reach (default)
//   exact  the FFT convolution of the Python renderer, step for step
import { SLOPES, SPLAT, UNPACK, FFT, SPECTRUM, FINAL, PRESENT,
         DOWN, HAZEX, FINAL_FAST, MAX_R, blurShader } from "./shaders.js";
import { gaussTaps, kernelTaps, tapRadius } from "../webgl2/kernels.js";
import { layerTiles, dilate } from "../webgl2/tiles.js";
import { loadPack, decodeFrame } from "../webgl2/pack.js";

export const TW = 960, TH = 540, N_OUT = 540;
const FIX = 2 ** 22;                 // fixed-point scale of the splat accumulators
const WG = 256;
const f32 = Math.fround;
const RUN = 64, LINES = 16;          // blur unit: pixels along the axis, lines across it
const SOFT_MIN = 3;                  // layer 1 is binned while its blur stays >= this many bins

/** Output frame i shows content frame c (src.traces.content_index). */
export function contentIndex(i) { return Math.max(1, 2 * Math.floor((i + 1) / 2) - 1); }

/** src.traces._good_size: next 2^a 3^b 5^c >= n. */
export function goodSize(n) {
  for (let m = n; ; m++) {
    let k = m;
    for (const p of [2, 3, 5]) while (k % p === 0) k /= p;
    if (k === 1) return m;
  }
}

function factor(n) {
  const f = [];
  while (n % 4 === 0) { f.push(4); n /= 4; }
  while (n % 2 === 0) { f.push(2); n /= 2; }
  for (const p of [3, 5]) while (n % p === 0) { f.push(p); n /= p; }
  if (n !== 1) throw new Error("FFT size not 2^a 3^b 5^c");
  return f;
}

/**
 * Both loaders return { maxVerts, frame(c) }; a frame has interleaved verts
 * (x, y, b, u), separate x, y, u for the tile masks, lens, haze and look.
 */

/** Full-precision pack: web/data/webgpu/manifest.json + traces.bin (76 MB). */
export async function loadTraces(base, onProgress) {
  const manRes = await fetch(base + "manifest.json");
  if (!manRes.ok) throw new Error(`fetch ${base}manifest.json: ${manRes.status} (run python -m tools.web.pack_traces_webgpu)`);
  const man = await manRes.json();
  const res = await fetch(base + "traces.bin");
  const total = Number(res.headers.get("content-length")) || man.bytes;
  const buf = new Uint8Array(man.bytes);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf.set(value, got);
    got += value.length;
    if (onProgress) onProgress(got / total);
  }
  const byC = new Map(man.frames.map((f) => [f.c, f]));
  return {
    maxVerts: Math.max(2, ...man.frames.map((f) => f.verts)),
    frame(c) {
      const f = byC.get(c);
      if (!f) return null;
      const verts = new Float32Array(buf.buffer, f.off_verts, f.verts * 4);
      const pick = (k) => Float32Array.from({ length: f.verts }, (_, i) => verts[i * 4 + k]);
      const [hh, hw] = f.haze || [0, 0];
      return { verts, x: pick(0), y: pick(1), u: pick(3), look: f.look, hh, hw,
               lens: new Int32Array(buf.buffer, f.off_lens, f.strands),
               haze: f.haze ? new Float32Array(buf.buffer, f.off_haze, hh * hw) : null };
    },
  };
}

/** The WebGL2 player's quantised pack: web/data/traces.bin (34 MB). */
export async function loadQuantised(url, onProgress) {
  const pack = await loadPack(url, onProgress);
  return {
    maxVerts: Math.max(2, ...pack.meta.frames.map((f) => f.n_verts)),
    frame(c) {
      const f = decodeFrame(pack, c);
      if (!f) return null;
      const n = f.x.length, verts = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        verts[i * 4] = f.x[i]; verts[i * 4 + 1] = f.y[i]; verts[i * 4 + 2] = f.b[i]; verts[i * 4 + 3] = f.u[i];
      }
      return { verts, x: f.x, y: f.y, u: f.u, look: f.look, hh: f.hazeH, hw: f.hazeW, lens: f.lens, haze: f.haze };
    },
  };
}

export class TraceRenderer {
  static async create(traces, { exact = false, blur = null } = {}) {
    if (!navigator.gpu) throw new Error("WebGPU is not available in this browser (navigator.gpu is missing).");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("WebGPU is available but no GPU adapter was found.");
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxStorageBuffersPerShaderStage: Math.min(8, adapter.limits.maxStorageBuffersPerShaderStage),
      },
    });
    device.lost.then((i) => console.log("WebGPU device lost:", i.reason, i.message));
    device.addEventListener("uncapturederror", (e) => console.log("WebGPU error:", e.error.message));
    // Sharing reads in workgroup memory saves most buffer reads, but software
    // adapters pay more for the barrier than they save.
    const software = adapter.info && (adapter.info.isFallbackAdapter || adapter.info.architecture === "swiftshader");
    return new TraceRenderer(adapter, device, traces, exact, blur ? blur === "direct" : !!software);
  }

  constructor(adapter, device, traces, exact, direct) {
    this.exact = exact;
    this.direct = direct;
    this.adapter = adapter;
    this.device = device;
    this.traces = traces;
    const mk = (code) => device.createComputePipeline({
      layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" } });
    this.pipe = { slopes: mk(SLOPES), splat: mk(SPLAT) };
    Object.assign(this.pipe, exact
      ? { unpack: mk(UNPACK), fft: mk(FFT), spectrum: mk(SPECTRUM), final: mk(FINAL) }
      : { down: mk(DOWN), wide: mk(blurShader("f32", "f32", { wrap: true })),
          hazex: mk(HAZEX), finalFast: mk(FINAL_FAST) });
    this._blurPipes = (words) => {
      const o = { words, direct: this.direct };
      Object.assign(this.pipe, { accPack: mk(blurShader("acc", "pack", o)), f32Pack: mk(blurShader("f32", "pack", o)),
                                 packPack: mk(blurShader("pack", "pack", o)) });
    };
    const maxV = traces.maxVerts;
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.vBuf = device.createBuffer({ size: maxV * 16, usage: S });
    this.flBuf = device.createBuffer({ size: maxV * 4, usage: S });
    this.dBuf = device.createBuffer({ size: maxV * 4, usage: S });
    this.hazeBuf = device.createBuffer({ size: 68 * 120 * 4, usage: S });
    this.frameU = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.flags = new Uint32Array(maxV);
    this.scale = 0;
    this.lastC = -1;
  }

  /** Allocate the padded canvas for render scale s (2 = 1920x1080). */
  setScale(s) {
    if (s === this.scale) return;
    const dev = this.device;
    for (const b of this.sized || []) b.destroy();
    this.scale = s;
    this.H = TH * s; this.W = TW * s;
    this.pad = Math.ceil(3.2 * 7.6 * s);
    this.Hp = goodSize(this.H + 2 * this.pad);
    this.Wp = goodSize(this.W + 2 * this.pad);
    const N = this.Hp * this.Wp;
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.acc = dev.createBuffer({ size: 3 * N * 4, usage: S });
    this.out = dev.createBuffer({ size: this.H * this.W * 4, usage: S });
    this.bg = {};
    this.lastC = -1;
    if (!this.exact) { this._sizeFast(S); return; }
    this.cb = [0, 1, 2, 3].map(() => dev.createBuffer({ size: N * 8, usage: S }));
    // twiddles exp(-2 pi i q / n), computed in float64
    const tw = (n) => { const t = new Float32Array(2 * n);
      for (let q = 0; q < n; q++) { t[2 * q] = Math.cos(-2 * Math.PI * q / n); t[2 * q + 1] = Math.sin(-2 * Math.PI * q / n); }
      return t; };
    const tR = tw(this.Wp), tC = tw(this.Hp);
    this.twBuf = dev.createBuffer({ size: (tR.length + tC.length) * 4, usage: S });
    dev.queue.writeBuffer(this.twBuf, 0, tR);
    dev.queue.writeBuffer(this.twBuf, tR.length * 4, tC);
    // FFT passes: rows (N = Wp, contiguous), then columns (N = Hp, stride Wp)
    this.passes = { 0: [], 1: [] };
    const plan = [[this.Wp, 1, this.Wp, this.Hp, 0], [this.Hp, this.Wp, 1, this.Wp, this.Wp]];
    for (const inv of [0, 1]) {
      for (const [n, stride, bstride, nb, toff] of plan) {
        let Ns = 1;
        for (const R of factor(n)) {
          const u = dev.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
          dev.queue.writeBuffer(u, 0, new Uint32Array([n, R, Ns, stride, bstride, nb, inv, toff]));
          this.passes[inv].push({ u, threads: nb * (n / R) });
          Ns *= R;
        }
      }
    }
    this.sized = [this.acc, ...this.cb, this.out, this.twBuf,
                  ...this.passes[0].map((p) => p.u), ...this.passes[1].map((p) => p.u)];
  }

  /** Buffers of the fast path: three full-size ones, the rest binned at least 2 x 2. */
  _sizeFast(S) {
    const dev = this.device, N = this.Hp * this.Wp;
    const Nlow = Math.ceil(this.Hp / 2) * Math.ceil(this.Wp / 2);
    const buf = (size, usage = S) => dev.createBuffer({ size, usage });
    this.words = 0;                                    // tmp, lines, soft: see _packed()
    this.softSrc = buf(Nlow * 4);
    this.wide = [buf(Nlow * 4), buf(Nlow * 4)];
    this.hazeX = buf(this.W * 68 * 4);
    this.fastU = buf(256, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    // most units any pass can have (either axis)
    const units = Math.max(Math.ceil(this.Wp / RUN) * Math.ceil(this.Hp / LINES),
                           Math.ceil(this.Hp / RUN) * Math.ceil(this.Wp / LINES));
    this.steps = {};
    for (const k of ["wideD", "wideH", "wideV", "softD", "softH", "softV", "lineH", "lineV"]) {
      this.steps[k] = { u: buf(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
                        units: buf(units * 8),
                        taps: buf((MAX_R + 1) * 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST) };
    }
    this.sized = [this.acc, this.out, this.softSrc, ...this.wide, this.hazeX, this.fastU,
                  ...Object.values(this.steps).flatMap((t) => [t.u, t.units, t.taps])];
  }

  /** (Re)allocate the half-float buffers for `words` u32 per pixel (2 channels each). */
  _packed(words) {
    if (this.words === words) return;
    if (this.words) for (const b of [this.tmp, this.lines, this.soft]) { b.destroy(); this.sized.splice(this.sized.indexOf(b), 1); }
    if (this.pipeWords !== words) { this._blurPipes(words); this.pipeWords = words; this.bg = {}; }
    this.words = words;
    const mk = () => this.device.createBuffer({ size: this.Hp * this.Wp * 4 * words, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.tmp = mk(); this.lines = mk(); this.soft = mk();
    this.sized.push(this.tmp, this.lines, this.soft);
  }

  _bind(name, buffers) {
    const key = name + ":" + buffers.map((b) => b.label || (b.label = "b" + Math.random())).join(",");
    if (!this.bg[key]) {
      this.bg[key] = this.device.createBindGroup({ layout: this.pipe[name].getBindGroupLayout(0),
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    }
    return this.bg[key];
  }

  _dispatch(pass, name, buffers, threads) {
    const groups = Math.ceil(threads / WG);
    const gx = Math.min(groups, 32768), gy = Math.ceil(groups / gx);
    pass.setPipeline(this.pipe[name]);
    pass.setBindGroup(0, this._bind(name, buffers));
    pass.dispatchWorkgroups(gx, gy);
  }

  /** 2D FFT of complex buffer X in place (S = scratch); copies back if the pass count is odd. */
  _fft2(enc, X, S, inv) {
    let src = X, dst = S;
    const pass = enc.beginComputePass();
    for (const p of this.passes[inv]) {
      this._dispatch(pass, "fft", [p.u, src, dst, this.twBuf], p.threads);
      [src, dst] = [dst, src];
    }
    pass.end();
    if (src !== X) enc.copyBufferToBuffer(src, 0, X, 0, this.Hp * this.Wp * 8);
  }

  _writeFrame(fr) {
    const s = this.scale, L = fr.look;
    const nv = fr.verts.length / 4;
    const hasStrands = nv > 1;
    const S = (v) => f32(f32(v) * s);                      // sigma * s (tensor f32)
    const sq = (v) => f32(v * v);
    const c2 = f32(-2 * Math.PI ** 2);
    const blur = (sig) => f32(c2 * sq(S(sig)));
    const gamp = f32(Math.sqrt(2 * Math.PI) * s);
    const sig = [...L.sigma, 0, 0, 0].slice(0, 3);
    const A = [0, 1, 2].map((k) => (L.A[k] || [0, 0, 0]));
    const { hh, hw } = fr;
    const buf = new ArrayBuffer(256);
    const F = new Float32Array(buf), U = new Uint32Array(buf);
    F.set([s, (s - 1) / 2, this.pad, FIX], 0);
    U.set([this.Hp, this.Wp, this.H, this.W], 4);
    U.set([nv, hh, hw, (hasStrands ? 1 : 0) | (fr.haze ? 2 : 0)], 8);
    F.set([1 / this.Hp, 1 / this.Wp, 1 / (this.Hp * this.Wp), L.offset], 12);
    F.set([hh / this.H, hw / this.W, blur(L.soft_sigma[0]), blur(L.soft_sigma[1])], 16);
    F.set([blur(sig[0]), blur(sig[1]), blur(sig[2]), 0], 20);
    F.set(sig.map((v) => f32(gamp * S(v))).concat(0), 24);
    F.set([...A[0], 0, ...A[1], 0, ...A[2], 0], 28);
    F.set([...L.haze_rgb, 0], 40);
    this.device.queue.writeBuffer(this.frameU, 0, buf);
    if (hasStrands) {
      this.device.queue.writeBuffer(this.vBuf, 0, fr.verts);
      const fl = this.flags.subarray(0, nv);
      fl.fill(0);
      let o = 0;
      for (const n of fr.lens) { if (n > 0) { fl[o] |= 1; fl[o + n - 1] |= 2; } o += n; }
      this.device.queue.writeBuffer(this.flBuf, 0, fl);
    }
    if (fr.haze) this.device.queue.writeBuffer(this.hazeBuf, 0, fr.haze);
    return hasStrands;
  }

  /** Render content frame c into this.out (skips work if already there). */
  renderContent(c) {
    if (c === this.lastC) return;
    const fr = this.traces.frame(c);
    if (!fr) throw new Error("no trace for content frame " + c);
    const dev = this.device;
    const hasStrands = this._writeFrame(fr);
    const nv = fr.verts.length / 4;
    const enc = dev.createCommandEncoder();
    enc.clearBuffer(this.acc);
    if (hasStrands) {
      const pass = enc.beginComputePass();
      this._dispatch(pass, "slopes", [this.frameU, this.vBuf, this.flBuf, this.dBuf], nv);
      this._dispatch(pass, "splat", [this.frameU, this.vBuf, this.flBuf, this.dBuf, this.acc], nv);
      pass.end();
    }
    if (this.exact) this._encodeExact(enc, hasStrands);
    else this._encodeFast(enc, fr);
    dev.queue.submit([enc.finish()]);
    this.lastC = c;
  }

  _encodeExact(enc, hasStrands) {
    const N = this.Hp * this.Wp;
    const [A, B, C, D] = this.cb;
    if (hasStrands) {
      let pass = enc.beginComputePass();
      this._dispatch(pass, "unpack", [this.frameU, this.acc, A, C], N);
      pass.end();
      this._fft2(enc, A, B, 0);
      this._fft2(enc, C, D, 0);
      pass = enc.beginComputePass();
      this._dispatch(pass, "spectrum", [this.frameU, A, C, B, D], N);
      pass.end();
      this._fft2(enc, B, A, 1);
      this._fft2(enc, D, C, 1);
    }
    const pass = enc.beginComputePass();
    this._dispatch(pass, "final", [this.frameU, B, D, this.hazeBuf, this.out], this.H * this.W);
    pass.end();
  }

  /**
   * Units (64 x 16 along x, or 16 x 64 along y) that cover a mask of
   * 16-pixel tiles; null = the whole w x h grid.
   */
  _units(mask, w, h, axis) {
    const nc = Math.ceil(w / LINES), nr = Math.ceil(h / LINES), k = RUN / LINES;
    const out = [];
    const [na, nl] = axis ? [nr, nc] : [nc, nr];
    const at = axis ? (a, l) => mask[a * nc + l] : (a, l) => mask[l * nc + a];
    for (let l = 0; l < nl; l++) for (let a = 0; a < na; a += k) {
      let lit = !mask;
      for (let q = a; !lit && q < Math.min(a + k, na); q++) lit = !!at(q, l);
      if (lit) out.push(a * LINES, l * LINES);
    }
    return new Uint32Array(out);
  }

  /** Upload one step's parameters and dispatch it over its units. */
  _step(pass, key, pipe, { w, h, axis = 0, taps = null, mask = null, D = 1, layer = 0 }, src, dst) {
    const t = this.steps[key], q = this.device.queue;
    const units = this._units(mask, w, h, axis);
    if (!units.length) return;
    const R = taps ? Math.max(...taps.map((k) => k.length)) - 1 : 0;
    if (R > MAX_R) throw new Error(`kernel radius ${R} > ${MAX_R}`);
    const buf = new ArrayBuffer(48), U = new Uint32Array(buf);
    U.set(axis ? [h, w, w, 1] : [w, h, 1, w]);
    U.set([R, 0, w * h, D, layer * this.Hp * this.Wp, this.Wp, this.Hp], 4);
    new Float32Array(buf)[11] = 1 / FIX;
    q.writeBuffer(t.u, 0, buf);
    q.writeBuffer(t.units, 0, units);
    const binds = [t.u, t.units];
    if (taps) {
      const T = new Float32Array((MAX_R + 1) * 4);
      taps.forEach((k, c) => k.forEach((v, i) => { T[i * 4 + c] = v; }));
      q.writeBuffer(t.taps, 0, T);
      binds.push(t.taps);
    }
    pass.setPipeline(this.pipe[pipe]);
    pass.setBindGroup(0, this._bind(pipe, [...binds, src, dst]));
    pass.dispatchWorkgroups(LINES, units.length / 2);
  }

  /** The same passes as web/webgl2/renderer.js, on storage buffers. */
  _encodeFast(enc, fr) {
    const s = this.scale, L = fr.look, { Wp, Hp } = this;
    const sig = [...new Set(L.sigma)];                 // equal sigma_k share one kernel
    this._packed(Math.ceil(sig.length / 2));
    // binned layers: the box (D^2/12) and bilinear-upsample (D^2/6) variances
    // are taken out of the kernel
    const binned = (S, d) => Math.sqrt(Math.max(S * S - (d > 1 ? d * d / 4 : 0), 0.01)) / d;
    const lineTaps = sig.map((v) => kernelTaps(v * s, Wp));
    const S0 = L.soft_sigma[0] * s, S1 = L.soft_sigma[1] * s;
    let D1 = 1, D = 2;
    while (S0 / (D1 * 2) >= SOFT_MIN) D1 *= 2;
    while (D < 16 * s && D * 2 <= S1 / 8) D *= 2;
    const softTaps = sig.map((v) => kernelTaps(binned(Math.hypot(S0, v * s), D1), Wp));
    const wide = { w: Math.ceil(Wp / D), h: Math.ceil(Hp / D) };
    const soft = { w: Math.ceil(Wp / D1), h: Math.ceil(Hp / D1) };
    const full = { w: Wp, h: Hp };
    const SL = binned(S1, D);
    const wideTaps = (n) => [gaussTaps(SL, n, tapRadius(SL))];
    // tiles of 16 grid pixels each layer touches, grown by the kernel radius
    const tiles = (g, d, layer, taps) => {
      const nc = Math.ceil(g.w / LINES), nr = Math.ceil(g.h / LINES);
      const r = Math.ceil(Math.max(...taps.map((t) => t.length)) / LINES);
      const m = layerTiles(fr, s, (s - 1) / 2 + this.pad, LINES * d, nc, nr)[layer];
      const x = dilate(m, nc, nr, r, 0);
      return [m, x, dilate(x, nc, nr, 0, r)];
    };
    const [, lineX, lineY] = tiles(full, 1, 0, lineTaps);
    const [softM, softX, softY] = tiles(soft, D1, 1, softTaps);

    for (const b of [this.tmp, this.soft]) enc.clearBuffer(b);
    if (D1 > 1) enc.clearBuffer(this.softSrc);
    let pass = enc.beginComputePass();
    this._step(pass, "wideD", "down", { ...wide, D, layer: 2 }, this.acc, this.wide[0]);
    this._step(pass, "wideH", "wide", { ...wide, taps: wideTaps(wide.w) }, this.wide[0], this.wide[1]);
    this._step(pass, "wideV", "wide", { ...wide, taps: wideTaps(wide.h), axis: 1 }, this.wide[1], this.wide[0]);
    if (D1 > 1) {
      this._step(pass, "softD", "down", { ...soft, mask: softM, D: D1, layer: 1 }, this.acc, this.softSrc);
      this._step(pass, "softH", "f32Pack", { ...soft, mask: softX, taps: softTaps }, this.softSrc, this.tmp);
    } else {
      this._step(pass, "softH", "accPack", { ...soft, mask: softX, taps: softTaps, layer: 1 }, this.acc, this.tmp);
    }
    this._step(pass, "softV", "packPack", { ...soft, mask: softY, taps: softTaps, axis: 1 }, this.tmp, this.soft);
    pass.end();
    for (const b of [this.tmp, this.lines]) enc.clearBuffer(b);
    pass = enc.beginComputePass();
    this._step(pass, "lineH", "accPack", { ...full, mask: lineX, taps: lineTaps }, this.acc, this.tmp);
    this._step(pass, "lineV", "packPack", { ...full, mask: lineY, taps: lineTaps, axis: 1 }, this.tmp, this.lines);

    const buf = new ArrayBuffer(256), F = new Float32Array(buf), U = new Uint32Array(buf);
    U.set([this.W, this.H, Wp, this.pad, fr.hw, fr.hh, this.words, Wp * Hp,
           D1, soft.w, soft.h, soft.w * soft.h, D, wide.w, wide.h]);
    F.set([L.offset, fr.hh / this.H, fr.hw / this.W], 15);
    L.sigma.forEach((v, k) => {
      const n = Math.sqrt(2 * Math.PI) * s * v * s;
      for (let c = 0; c < 3; c++) { F[20 + c * 4 + sig.indexOf(v)] += L.A[k][c] * n; F[32 + c] += L.A[k][c] * n; }
    });
    F.set(L.haze_rgb, 36);
    this.device.queue.writeBuffer(this.fastU, 0, buf);
    const run = (name, buffers, x, y) => {
      pass.setPipeline(this.pipe[name]);
      pass.setBindGroup(0, this._bind(name, buffers));
      pass.dispatchWorkgroups(x, y);
    };
    if (fr.hh) run("hazex", [this.fastU, this.hazeBuf, this.hazeX], Math.ceil(this.W / 64), fr.hh);
    run("finalFast", [this.fastU, this.lines, this.soft, this.wide[0], this.hazeX, this.out],
        Math.ceil(this.W / 8), Math.ceil(this.H / 8));
    pass.end();
  }

  renderFrame(i) { this.renderContent(contentIndex(i)); }

  /** RGBA8 pixels of the last render (W x H). */
  async readback() {
    const size = this.H * this.W * 4;
    const rb = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.out, 0, rb, 0, size);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const px = new Uint8Array(rb.getMappedRange().slice(0));
    rb.unmap();
    rb.destroy();
    return px;
  }

  /** Max |accumulator| of the last render, to check fixed-point headroom. */
  async accMax() {
    const size = 3 * this.Hp * this.Wp * 4;
    const rb = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.acc, 0, rb, 0, size);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const a = new Int32Array(rb.getMappedRange());
    let m = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > m) m = Math.abs(a[i]);
    rb.unmap();
    rb.destroy();
    return { max: m, maxMass: m / FIX, headroom: 2 ** 31 / Math.max(m, 1) };
  }

  /** Draw this.out onto a canvas configured for WebGPU. */
  present(ctx) {
    const dev = this.device;
    if (!this.presentPipe) {
      const mod = dev.createShaderModule({ code: PRESENT });
      this.presentFmt = navigator.gpu.getPreferredCanvasFormat();
      this.presentPipe = dev.createRenderPipeline({ layout: "auto",
        vertex: { module: mod, entryPoint: "vs" },
        fragment: { module: mod, entryPoint: "fs", targets: [{ format: this.presentFmt }] } });
      this.sizeU = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    const tex = ctx.getCurrentTexture();
    dev.queue.writeBuffer(this.sizeU, 0, new Uint32Array([this.W, this.H, tex.width, tex.height]));
    const bg = dev.createBindGroup({ layout: this.presentPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.sizeU } }, { binding: 1, resource: { buffer: this.out } }] });
    const enc = dev.createCommandEncoder();
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: "clear",
      storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    rp.setPipeline(this.presentPipe);
    rp.setBindGroup(0, bg);
    rp.draw(3);
    rp.end();
    dev.queue.submit([enc.finish()]);
  }
}

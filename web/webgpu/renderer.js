// WebGPU port of src/traces.py's frame renderer (Canvas + exposure + tonemap +
// render_trace's uint8 rounding). See docs/web-webgpu.md.
import { SLOPES, SPLAT, UNPACK, FFT, SPECTRUM, FINAL, PRESENT } from "./shaders.js";

export const TW = 960, TH = 540, N_OUT = 540;
const FIX = 2 ** 22;                 // fixed-point scale of the splat accumulators
const WG = 256;
const f32 = Math.fround;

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

/** Fetch web/data/webgpu/manifest.json + traces.bin. */
export async function loadTraces(base, onProgress) {
  const man = await (await fetch(base + "manifest.json")).json();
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
  return { manifest: man, bin: buf.buffer, byC };
}

export class TraceRenderer {
  static async create(traces) {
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
    return new TraceRenderer(adapter, device, traces);
  }

  constructor(adapter, device, traces) {
    this.adapter = adapter;
    this.device = device;
    this.traces = traces;
    const mk = (code) => device.createComputePipeline({
      layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" } });
    this.pipe = { slopes: mk(SLOPES), splat: mk(SPLAT), unpack: mk(UNPACK), fft: mk(FFT),
                  spectrum: mk(SPECTRUM), final: mk(FINAL) };
    const maxV = Math.max(2, ...traces.manifest.frames.map((f) => f.verts));
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.vBuf = device.createBuffer({ size: maxV * 16, usage: S });
    this.flBuf = device.createBuffer({ size: maxV * 4, usage: S });
    this.dBuf = device.createBuffer({ size: maxV * 4, usage: S });
    const hz = traces.manifest.frames.find((f) => f.haze);
    this.hazeBuf = device.createBuffer({ size: Math.max(16, hz ? hz.haze[0] * hz.haze[1] * 4 : 16), usage: S });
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
    this.cb = [0, 1, 2, 3].map(() => dev.createBuffer({ size: N * 8, usage: S }));
    this.out = dev.createBuffer({ size: this.H * this.W * 4, usage: S });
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
    this.bg = {};
    this.lastC = -1;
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
    const nv = fr.strands ? fr.verts : 0;
    const hasStrands = nv > 1;
    const S = (v) => f32(f32(v) * s);                      // sigma * s (tensor f32)
    const sq = (v) => f32(v * v);
    const c2 = f32(-2 * Math.PI ** 2);
    const blur = (sig) => f32(c2 * sq(S(sig)));
    const gamp = f32(Math.sqrt(2 * Math.PI) * s);
    const sig = [...L.sigma, 0, 0, 0].slice(0, 3);
    const A = [0, 1, 2].map((k) => (L.A[k] || [0, 0, 0]));
    const hh = fr.haze ? fr.haze[0] : 0, hw = fr.haze ? fr.haze[1] : 0;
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
    const bin = this.traces.bin;
    if (hasStrands) {
      this.device.queue.writeBuffer(this.vBuf, 0, bin, fr.off_verts, nv * 16);
      const lens = new Int32Array(bin, fr.off_lens, fr.strands);
      const fl = this.flags.subarray(0, nv);
      fl.fill(0);
      let o = 0;
      for (const n of lens) { if (n > 0) { fl[o] |= 1; fl[o + n - 1] |= 2; } o += n; }
      this.device.queue.writeBuffer(this.flBuf, 0, fl);
    }
    if (fr.haze) this.device.queue.writeBuffer(this.hazeBuf, 0, bin, fr.off_haze, hh * hw * 4);
    return hasStrands;
  }

  /** Render content frame c into this.out (skips work if already there). */
  renderContent(c) {
    if (c === this.lastC) return;
    const fr = this.traces.byC.get(c);
    if (!fr) throw new Error("no trace for content frame " + c);
    const dev = this.device;
    const hasStrands = this._writeFrame(fr);
    const N = this.Hp * this.Wp;
    const [A, B, C, D] = this.cb;
    const enc = dev.createCommandEncoder();
    if (hasStrands) {
      enc.clearBuffer(this.acc);
      let pass = enc.beginComputePass();
      const nv = fr.verts;
      this._dispatch(pass, "slopes", [this.frameU, this.vBuf, this.flBuf, this.dBuf], nv);
      this._dispatch(pass, "splat", [this.frameU, this.vBuf, this.flBuf, this.dBuf, this.acc], nv);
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
    dev.queue.submit([enc.finish()]);
    this.lastC = c;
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

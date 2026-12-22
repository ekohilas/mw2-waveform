import { TraceRenderer, loadTraces, contentIndex, N_OUT } from "./renderer.js";

const FPS = 60000 / 1001;
const $ = (id) => document.getElementById(id);
const status = (t) => { $("status").textContent = t; };
const params = new URLSearchParams(location.search);
const DATA = params.get("data") || "../data/webgpu/";
// ?nopresent=1: compute + readback only (headless SwiftShader loses the device on canvas present)
const PRESENT = !params.get("nopresent");

let r, ctx, frame = 0, playing = false, t0 = 0, f0 = 0, gpuMs = 0;

async function draw(i) {
  frame = i;
  $("scrub").value = String(i);
  const c = contentIndex(i);
  const fresh = c !== r.lastC;
  const t = performance.now();
  r.renderFrame(i);
  if (PRESENT) r.present(ctx);
  if (fresh) {
    await r.device.queue.onSubmittedWorkDone();
    gpuMs = performance.now() - t;
  }
  status(`frame ${i} (content ${c}) · ${r.W}×${r.H} · ${gpuMs.toFixed(1)} ms/content frame`);
}

function setScale(s) {
  r.setScale(s);
  $("view").width = r.W;
  $("view").height = r.H;
}

async function loop() {
  if (!playing) return;
  const i = (f0 + Math.floor((performance.now() - t0) / 1000 * FPS)) % N_OUT;
  if (i !== frame) await draw(i);
  requestAnimationFrame(loop);
}

async function main() {
  if (!navigator.gpu) throw new Error("WebGPU is not available in this browser, so this page can't render.\n" +
    "Use a current Chrome, Edge or Safari, or Firefox with WebGPU enabled, on a secure (https or localhost) page.");
  const traces = await loadTraces(DATA, (p) => status(`Loading traces… ${(100 * p).toFixed(0)}%`));
  r = await TraceRenderer.create(traces);
  ctx = $("view").getContext("webgpu");
  if (PRESENT) ctx.configure({ device: r.device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: "opaque" });
  setScale(Number($("scale").value));
  window.mw2 = { renderer: r, contentIndex,
    async still(i, s) {                          // used by tools/web/check_webgpu.mjs
      if (s && s !== r.scale) setScale(s);
      const t = performance.now();
      r.lastC = -1;
      r.renderFrame(i);
      await r.device.queue.onSubmittedWorkDone();
      const ms = performance.now() - t;
      const px = await r.readback();
      let bin = "";
      for (let k = 0; k < px.length; k += 0x8000) bin += String.fromCharCode.apply(null, px.subarray(k, k + 0x8000));
      return { W: r.W, H: r.H, ms, rgba: btoa(bin), acc: await r.accMax() };
    } };
  $("play").disabled = $("scrub").disabled = false;
  $("play").onclick = () => {
    playing = !playing;
    $("play").textContent = playing ? "Pause" : "Play";
    if (playing) { t0 = performance.now(); f0 = frame; requestAnimationFrame(loop); }
  };
  $("scrub").oninput = (e) => { f0 = Number(e.target.value); t0 = performance.now(); draw(f0); };
  $("scale").onchange = (e) => { setScale(Number(e.target.value)); r.lastC = -1; draw(frame); };
  await draw(Number(params.get("frame") || 0));
  window.mw2.ready = true;
}

main().catch((e) => { console.log("main failed:", e && e.stack); status("Not running"); $("error").textContent = String(e.message || e); window.mw2 = { error: String(e) }; });

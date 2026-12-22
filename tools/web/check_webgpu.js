// Headless check of web/webgpu/: renders output frames in Chromium's WebGPU
// and writes raw RGBA to out/webgpu/ for tools/web/compare.py.
//
//   node tools/web/check_webgpu.js [--scale 2] [--exact] [--data full|quantised] [--blur shared|direct] [--time] [frames...]
//
// Frames default to 21 101 251 345 421. --time prints the best of 3 renders and
// writes nothing.
//
// Serves the repo root on localhost (WebGPU needs a secure context) and
// launches Playwright's Chromium with the SwiftShader (CPU) WebGPU adapter,
// so timings are for a software GPU, not real hardware.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..", "..");
const args = process.argv.slice(2);
let scale = 2, query = "", time = false;
const frames = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--scale") scale = Number(args[++i]);
  else if (args[i] === "--exact") query += "&exact=1";
  else if (args[i] === "--data") query += `&data=${args[++i]}`;
  else if (args[i] === "--blur") query += `&blur=${args[++i]}`;
  else if (args[i] === "--time") time = true;
  else frames.push(Number(args[i]));
}
if (!frames.length) frames.push(21, 101, 251, 345, 421);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    const idx = path.join(p, "index.html");
    if (fs.existsSync(idx)) { res.writeHead(200, { "content-type": "text/html" }); return fs.createReadStream(idx).pipe(res); }
    res.writeHead(404); return res.end();
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream",
                       "content-length": fs.statSync(p).size });
  fs.createReadStream(p).pipe(res);
});

(async () => {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"] });
  const page = await browser.newPage();
  page.on("console", (m) => console.log("[page]", m.text()));
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/web/webgpu/?nopresent=1&frame=${frames[0]}${query}`);
  await page.waitForFunction(() => window.mw2 && (window.mw2.ready || window.mw2.error), null, { timeout: 600000 });
  const err = await page.evaluate(() => window.mw2.error);
  if (err) throw new Error(err);
  const info = await page.evaluate(() => { const a = window.mw2.renderer.adapter.info || {};
    return `${a.vendor} ${a.architecture} ${a.description || ""}`; });
  console.log(`adapter: ${info}; page ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  fs.mkdirSync(path.join(ROOT, "out", "webgpu"), { recursive: true });
  for (const f of frames) {
    if (time) {
      const ms = [];
      for (let k = 0; k < 3; k++) ms.push(await page.evaluate(async ([f, s]) => (await window.mw2.still(f, s, true)).ms, [f, scale]));
      console.log(`time frame ${f} s${scale}: ${Math.min(...ms).toFixed(0)} ms`);
      continue;
    }
    const r = await page.evaluate(([f, s]) => window.mw2.still(f, s), [f, scale]);
    const out = path.join(ROOT, "out", "webgpu", `still_${String(f).padStart(4, "0")}_s${scale}.rgba`);
    fs.writeFileSync(out, Buffer.from(r.rgba, "base64"));
    console.log(`frame ${f}: ${r.W}x${r.H}, ${r.ms.toFixed(0)} ms (render + GPU wait), ` +
                `acc max mass ${r.acc.maxMass.toFixed(3)} (headroom x${r.acc.headroom.toFixed(0)}) -> ${path.relative(ROOT, out)}`);
  }
  await browser.close();
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });

// Render output frames with the WebGL2 player in headless Chromium and dump
// the canvas pixels (RGBA, top row first) for tools/web/compare_webgl2.py.
//
//   node tools/web/check_webgl2.cjs --scale 2 --frames 21,101,251,345,421 [--data traces_f32.bin]
//   node tools/web/check_webgl2.cjs --scale 4 --time 21,251,421       # frame times only
//
// Uses the pre-installed Playwright. Headless Chromium has no GPU here, so
// WebGL runs on SwiftShader (software): timings are a CPU worst case.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const scale = +opt('--scale', '2');
const frames = opt('--frames', '').split(',').filter(Boolean).map(Number);
const timeFrames = opt('--time', '').split(',').filter(Boolean).map(Number);
const data = opt('--data', 'traces.bin');
const soft = opt('--soft', '');
const eps = opt('--eps', '');
const profile = args.includes('--profile');
const fp32 = args.includes('--fp32');
const outDir = path.join(ROOT, 'out', 'web_check');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
                       'content-length': fs.statSync(p).size });
  fs.createReadStream(p).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
  page.on('pageerror', (e) => console.error('[page]', e.message));
  await page.goto(`http://127.0.0.1:${port}/web/webgl2/index.html?scale=${scale}&data=../data/${data}${soft ? '&soft=' + soft : ''}${eps ? '&eps=' + eps : ''}${fp32 ? '&fp32=1' : ''}`);
  const dtype = await page.evaluate(() => window.player.ready);
  const info = await page.evaluate(() => {
    const gl = window.player.renderer.gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
             floatBlend: window.player.renderer.floatBlend };
  });
  console.log(`pack ${data} (${dtype}), scale ${scale}, GL: ${info.renderer}, float blend: ${info.floatBlend}`);
  fs.mkdirSync(outDir, { recursive: true });
  for (const i of frames) {
    // read back in the same task: the canvas is cleared once it has been shown
    const [st, b64] = await page.evaluate((i) => { const st = window.player.renderOutputFrame(i); return [st, window.player.pixelsBase64()]; }, i);
    const tag = path.basename(data, '.bin') + (soft ? `_soft${soft}` : '') + (eps ? `_eps${eps}` : '') + (fp32 ? '_fp32' : '');
    const f = path.join(outDir, `web_${tag}_s${scale}_${String(i).padStart(4, '0')}.rgba`);
    fs.writeFileSync(f, Buffer.from(b64, 'base64'));
    console.log(`frame ${i}: ${st.samples} samples (D=${st.D}, D1=${st.D1}) -> ${path.relative(ROOT, f)}`);
  }
  if (profile) {
    await page.evaluate(() => { window.player.renderer.profile = true; });
    for (const i of timeFrames) {
      // read back in the same task: the canvas is cleared once it has been shown
    const [st, b64] = await page.evaluate((i) => { const st = window.player.renderOutputFrame(i); return [st, window.player.pixelsBase64()]; }, i);
      console.log(`profile frame ${i}: ` + Object.entries(st.prof).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ') + ' ms');
    }
    await page.evaluate(() => { window.player.renderer.profile = false; });
  }
  if (timeFrames.length && !profile) {
    const t = await page.evaluate((l) => window.player.timeFrames(l, 3), timeFrames);
    for (const r of t) console.log(`time frame ${r.frame}: ${r.ms.toFixed(1)} ms total (cpu prep + upload ${r.cpu_ms.toFixed(1)} ms, ${r.samples} samples)`);
    fs.writeFileSync(path.join(outDir, `timing_s${scale}${eps ? `_eps${eps}` : ''}.json`), JSON.stringify({ scale, gl: info.renderer, frames: t }, null, 1));
  }
  await browser.close();
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });

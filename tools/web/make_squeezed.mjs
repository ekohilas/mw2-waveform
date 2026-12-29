// Write web/squeezed.webp: drawing 463 of the re-creation in nothing but green, after
// video compression as hard as the clip's. The story page shows it to explain the false
// brown: compression alone turns thin green lines brown. Needs ffmpeg.
//
//   node tools/web/make_squeezed.mjs
//
// The encoder and its settings are those of tools/trace/falsebrown.py, which has the test
// on the clip itself. The drawings before 463 are encoded too, as in a real video.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, launch, serve } from '../../tests/lib/player.mjs';

const DRAWING = 463, BEFORE = 30, CRF = 25;
const site = await serve(), browser = await launch(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'squeezed-'));
try {
  const page = await browser.newPage();
  await page.route('**/blank', (r) => r.fulfill({ contentType: 'text/html', body: '<p>' }));
  await page.goto(`${site.url}/blank`);
  await page.evaluate(async () => {
    const { loadPack, decodeFrame } = await import('/web/webgl2/pack.js');
    const { TraceRenderer } = await import('/web/webgl2/renderer.js');
    const pack = await loadPack(fetch('/web/data/traces.bin'));
    await pack.whole;
    const big = document.createElement('canvas'), small = new OffscreenCanvas(1280, 720).getContext('2d', { willReadFrequently: true });
    const renderer = new TraceRenderer(big);
    renderer.setScale(2);
    small.filter = 'blur(0.5px)';                // the clip's own softness
    window.draw = async (c) => {
      const fr = decodeFrame(pack, c);
      fr.tint.fill(0);                           // every line has the usual green of its brightness
      renderer.render(fr);
      small.drawImage(big, 0, 0, 1280, 720);
      const blob = await small.canvas.convertToBlob(), bytes = new Uint8Array(await blob.arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
    };
  });
  for (let k = 0; k <= BEFORE; k++) {
    const png = await page.evaluate((c) => window.draw(c), DRAWING - 2 * (BEFORE - k));
    fs.writeFileSync(path.join(tmp, `${String(k).padStart(3, '0')}.png`), Buffer.from(png, 'base64'));
  }
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: tmp, stdio: 'inherit' });
  ffmpeg('-framerate', '30000/1001', '-i', '%03d.png', '-vf', 'fps=60000/1001,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-profile:v', 'main',
    '-preset', 'medium', '-crf', String(CRF), '-x264-params', 'chroma-qp-offset=2:bframes=2:keyint=300', '-colorspace', 'bt709', '-color_range', 'tv', 'squeezed.mp4');
  const out = path.join(ROOT, 'web', 'squeezed.webp');
  ffmpeg('-i', 'squeezed.mp4', '-vf', `select=eq(n\\,${2 * BEFORE}),scale=in_color_matrix=bt709:in_range=tv`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '92', out);
  if (process.argv[2]) fs.copyFileSync(path.join(tmp, `${String(BEFORE).padStart(3, '0')}.png`), process.argv[2]);   // the picture before compression
  console.log(`web/squeezed.webp: ${(fs.statSync(out).size / 1000).toFixed(0)} kB`);
} finally {
  await browser.close();
  await site.close();
  fs.rmSync(tmp, { recursive: true });
}

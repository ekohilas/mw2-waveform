// Draw pictures of the waveform as an earlier version of this project drew them, with that
// version's own player and traces. Used by make_calls.sh.
//
//   node render_version.mjs CHECKOUT SCALE FIRST COUNT X,Y,W,H OUT
//
// FIRST is an output frame (0-539), and the crop is in 960x540 px. Writes OUT/000.png and on.
import fs from 'node:fs';
import { serve, launch } from '../../tests/lib/player.mjs';

const [root, scale, first, count, crop, out] = process.argv.slice(2);
const [x, y, w, h] = crop.split(',').map(Number), s = +scale;
fs.mkdirSync(out, { recursive: true });
const site = await serve(root), browser = await launch(), page = await browser.newPage();
await page.goto(`${site.url}/web/webgl2/index.html?scale=${s}&frame=${first}&autoplay=0`);
await page.waitForFunction(() => window.player);
await page.evaluate(() => window.player.ready.then(() => true));
for (let i = 0; i < +count; i++) {
  const url = await page.evaluate(async ([frame, s, x, y, w, h]) => {
    window.player.renderOutputFrame(frame);
    const c = new OffscreenCanvas(Math.round(w * s), Math.round(h * s));
    c.getContext('2d').drawImage(window.player.renderer.canvas, -x * s, -y * s);
    const reader = new FileReader(), blob = await c.convertToBlob();
    return new Promise((r) => { reader.onload = () => r(reader.result); reader.readAsDataURL(blob); });
  }, [+first + 2 * i, s, x, y, w, h]);
  fs.writeFileSync(`${out}/${String(i).padStart(3, '0')}.png`, Buffer.from(url.split(',')[1], 'base64'));
}
await browser.close();
await site.close();

// Draw the moment and framing of the owner's phone wallpaper in 4K. Every pull
// request shows these two pictures (docs/agents/pull-request-reports.md).
//
//   npm run shot -- <folder>
//
// 4k.jpg         the whole picture, 3840x2160
// wallpaper.jpg  what the phone shows of it, at the same size of pixel, 1467x3177
import fs from 'node:fs';
import path from 'node:path';
import { launch, openPlayer, serve } from '../../tests/lib/player.mjs';

// Found by matching the wallpaper with every drawing of the original clip: it is
// drawing 188 (correlation 0.996), 6.29 s in, centred.
const FRAME = 377;                                       // output frame
const PHONE = { width: 1125, height: 2436, zoom: 3.0667 };   // screen px, and screen px per px of the 960x540 picture
const SCALE = 4;

const folder = process.argv[2];
if (!folder) {
  console.error('usage: npm run shot -- <folder>');
  process.exit(1);
}
const site = await serve(), browser = await launch();
try {
  const page = await openPlayer(browser, site.url, { scale: SCALE });
  const crop = { width: Math.round(PHONE.width / PHONE.zoom * SCALE), height: Math.round(PHONE.height / PHONE.zoom * SCALE) };
  const pictures = await page.evaluate(({ frame, crop }) => {
    window.player.renderOutputFrame(frame);
    const drawn = window.player.renderer.canvas;
    const jpeg = (width, height) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
      ctx.fillRect(0, 0, width, height);                 // the phone shows black above and below the picture
      ctx.drawImage(drawn, Math.round((width - drawn.width) / 2), Math.round((height - drawn.height) / 2));
      return canvas.toDataURL('image/jpeg', 0.95);
    };
    return { '4k.jpg': jpeg(drawn.width, drawn.height), 'wallpaper.jpg': jpeg(crop.width, crop.height) };
  }, { frame: FRAME, crop });
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, url] of Object.entries(pictures)) {
    const file = path.join(folder, name), data = Buffer.from(url.split(',')[1], 'base64');
    fs.writeFileSync(file, data);
    console.log(`${file}: ${(data.length / 1000).toFixed(0)} kB`);
  }
} finally {
  await browser.close();
  await site.close();
}

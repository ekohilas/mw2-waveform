// Write web/icons/: the app's icon, a close-up of one drawing. The strands reach the edges and
// the rest is black, so a phone can cut any shape out of it.
//
//   npm run icons
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch, openPlayer, serve } from '../../tests/lib/player.mjs';

const FRAME = 101, X = 295, Y = 135, SIDE = 260;   // of the 960x540 picture

const site = await serve(), browser = await launch();
try {
  const page = await openPlayer(browser, site.url, { scale: 4 });
  for (const size of [180, 192, 512]) {
    const url = await page.evaluate(async ({ FRAME, X, Y, SIDE, size }) => {
      window.player.renderOutputFrame(FRAME);
      const icon = document.createElement('canvas');
      icon.width = icon.height = size;
      const c = icon.getContext('2d', { alpha: false });
      c.imageSmoothingQuality = 'high';
      c.drawImage(window.player.renderer.canvas, 4 * X, 4 * Y, 4 * SIDE, 4 * SIDE, 0, 0, size, size);
      return icon.toDataURL('image/png');
    }, { FRAME, X, Y, SIDE, size });
    fs.writeFileSync(path.join(ROOT, 'web', 'icons', `${size}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
} finally {
  await browser.close();
  await site.close();
}

// Write web/poster.jpg: the first frame of the animation at 1080p. The story
// page shows it while the traces load, and when it can't draw them.
//
//   npm run still
//
// Run it again after a change to the traces or the renderer.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch, openPlayer, serve } from '../../tests/lib/player.mjs';

const site = await serve(), browser = await launch();
try {
  const page = await openPlayer(browser, site.url, { scale: 2 });
  const url = await page.evaluate(() => {
    window.player.renderOutputFrame(0);
    return window.player.renderer.canvas.toDataURL('image/jpeg', 0.9);
  });
  const file = path.join(ROOT, 'web', 'poster.jpg'), jpeg = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(file, jpeg);
  console.log(`web/poster.jpg: ${(jpeg.length / 1000).toFixed(0)} kB`);
} finally {
  await browser.close();
  await site.close();
}

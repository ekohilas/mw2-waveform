// Write web/poster.jpg: the first frame of the animation at 1080p. The story
// page shows it while the traces load, and when it can't draw them. And
// web/wallpaper.jpg: the small preview of the wallpaper it offers at its end.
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
  for (const [name, scale] of [['poster.jpg', 2], ['wallpaper.jpg', 1]]) {
    const url = await page.evaluate(async ({ name, scale }) => {
      const { DRAWING } = await import('/web/wallpaper.js');
      window.player.setScale(scale);
      window.player.renderOutputFrame(name === 'poster.jpg' ? 0 : DRAWING);
      return window.player.renderer.canvas.toDataURL('image/jpeg', 0.9);
    }, { name, scale });
    const jpeg = Buffer.from(url.split(',')[1], 'base64');
    fs.writeFileSync(path.join(ROOT, 'web', name), jpeg);
    console.log(`web/${name}: ${(jpeg.length / 1000).toFixed(0)} kB`);
  }
} finally {
  await browser.close();
  await site.close();
}

// Write web/mesh.webp: the mesh of fine lines that fills the big numbers on the
// story page, drawn after the date at the end of the trailer. No footage in it.
//
//   npm run mesh
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../../tests/lib/player.mjs';

const browser = await launch();
try {
  const page = await browser.newPage();
  const url = await page.evaluate(() => {
    const W = 1320, H = 210;                     // twice the largest number's height, and wider than the longest
    const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const c = canvas.getContext('2d');
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const between = (a, b) => a + random() * (b - a);
    function cloud(x, y, rx, ry, colour, alpha) {
      c.save();
      c.translate(x, y); c.rotate(between(-0.5, 0.5)); c.scale(rx, ry);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgb(${colour} / ${alpha})`); g.addColorStop(1, `rgb(${colour} / 0)`);
      c.fillStyle = g; c.fillRect(-1, -1, 2, 2);
      c.restore();
    }
    c.fillStyle = 'rgb(58 100 22)';
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 150; i++) cloud(between(0, W), between(0, H), between(20, 90), between(10, 40), '95 85 55', between(0.1, 0.4));
    // Bundles of near-parallel curves, which cross each other.
    for (let i = 0; i < 130; i++) {
      const x = between(-150, W), y = between(-20, H + 20), length = between(150, 380), tilt = between(-0.55, 0.55);
      const bend = between(-60, 60), step = between(3.5, 7), lines = between(5, 14), fan = between(-1.5, 1.5);
      for (let k = 0; k < lines; k++) {
        const dy = k * step, end = y + dy + length * tilt + k * fan;
        c.strokeStyle = `rgb(165 175 115 / ${between(0.12, 0.5)})`;
        c.lineWidth = between(0.6, 1.5);
        c.beginPath();
        c.moveTo(x, y + dy);
        c.bezierCurveTo(x + length / 3, y + dy + bend, x + length * 2 / 3, end + bend, x + length, end);
        c.stroke();
      }
    }
    // The hot spots, most of them along the middle.
    for (let x = 40; x < W; x += between(80, 170)) cloud(x, H * between(0.42, 0.62), between(30, 65), between(22, 45), '215 190 200', between(0.6, 0.95));
    return canvas.toDataURL('image/webp', 0.4);
  });
  const file = path.join(ROOT, 'web', 'mesh.webp'), webp = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(file, webp);
  console.log(`web/mesh.webp: ${(webp.length / 1000).toFixed(0)} kB`);
} finally {
  await browser.close();
}

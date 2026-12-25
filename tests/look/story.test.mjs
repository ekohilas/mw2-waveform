// The story page (web/index.html) around the drawings.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, openPlayer } from '../lib/player.mjs';

let site, browser;
before(async () => { site = await serve(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

test('the still shown while loading is the first frame of the animation', async (t) => {
  const page = await openPlayer(browser, site.url, { scale: 2 });
  const mean = await page.evaluate(async () => {
    const still = new Image();
    still.src = '/web/poster.jpg';
    await still.decode();
    window.player.renderOutputFrame(0);
    const [a, b] = [still, window.player.renderer.canvas].map((picture) => {
      const c = new OffscreenCanvas(960, 540).getContext('2d');
      c.drawImage(picture, 0, 0, 960, 540);
      return c.getImageData(0, 0, 960, 540).data;
    });
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / (a.length * 3 / 4);
  });
  t.diagnostic(`mean difference ${mean.toFixed(3)} of 255`);
  assert.ok(mean < 0.25, `web/poster.jpg differs from the first frame by ${mean.toFixed(3)} levels on average. Run: npm run still`);
  await page.close();
});

test('a phone shows the whole waveform first, then a close-up', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('.drawn');
  const width = () => page.evaluate(() => document.getElementById('picture').getBoundingClientRect().width);
  assert.ok(Math.abs(await width() - 390) < 1, `the opening picture is ${await width()} px wide on a 390 px screen`);
  await page.evaluate(() => document.querySelector('section:nth-of-type(2) .figure').scrollIntoView({ block: 'center' }));
  await page.waitForFunction(() => document.getElementById('picture').getBoundingClientRect().height >= innerHeight - 1);
  assert.ok(await page.evaluate(() => document.getElementById('c').getBoundingClientRect().width >= innerWidth), 'the slice drawn covers the screen');
  await page.close();
});

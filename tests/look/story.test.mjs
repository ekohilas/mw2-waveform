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

// How far the drawing is from the clip's picture next to it, 0 to 255 on
// average, and the clip's time. `late` compares with the clip that much later.
async function apart(page, late = 0) {
  return page.evaluate(async (late) => {
    const clip = document.querySelector('.compare video');
    const pixels = (picture) => {
      const c = new OffscreenCanvas(480, 270).getContext('2d', { willReadFrequently: true });
      c.drawImage(picture, 0, 0, 480, 270);
      return c.getImageData(0, 0, 480, 270).data;
    };
    let drawn, footage;
    if (late) {
      drawn = pixels(document.getElementById('c'));
      clip.currentTime += late;
      await new Promise((r) => clip.addEventListener('seeked', r, { once: true }));
    } else if (!clip.paused) {
      // The page draws right after the browser hands it a frame of the clip.
      await new Promise((r) => clip.requestVideoFrameCallback(() => requestAnimationFrame(r)));
    }
    footage = pixels(clip);
    drawn ??= pixels(document.getElementById('c'));
    let sum = 0;
    for (let i = 0; i < drawn.length; i++) sum += Math.abs(drawn[i] - footage[i]);
    return sum / (drawn.length * 3 / 4);
  }, late);
}
const openWindow = async (page) => {
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('#play:not([hidden])');
  await page.evaluate(() => document.querySelector('.pane').scrollIntoView({ block: 'center' }));
};

test('the window onto the original clip shows the same picture as the drawing', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await openWindow(page);
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime > 0; });
  await page.waitForSelector('.compare.ready');
  const playing = [];
  for (let i = 0; i < 8; i++) playing.push(await apart(page));
  await page.click('#play');
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.paused && !v.seeking; });
  await page.waitForTimeout(200);
  const paused = await apart(page), later = await apart(page, 0.1);
  t.diagnostic(`playing ${playing.map((v) => v.toFixed(2)).join(', ')}; paused ${paused.toFixed(2)}, against 0.1 s later ${later.toFixed(2)}`);
  assert.ok(paused < 0.6 * later, 'paused, the clip shows another picture than the drawing');
  assert.ok(playing.sort((a, b) => a - b)[4] < 0.6 * later, 'playing, the clip and the drawing are out of step');
  await page.close();
});

test('where video may not start by itself, both stand still until a tap', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return window.tapped ? play.call(this) : Promise.reject(new DOMException('', 'NotAllowedError'));
    };
    addEventListener('click', () => { window.tapped = true; setTimeout(() => { window.tapped = false; }); }, true);
  });
  await openWindow(page);
  await page.waitForSelector('.compare.ready');
  assert.equal(await page.textContent('#play'), 'Play');
  await page.click('#play');
  await page.waitForFunction(() => !document.querySelector('video').paused);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.evaluate(() => document.querySelector('.pane').scrollIntoView({ block: 'center' }));
  await page.waitForFunction(() => document.getElementById('play').textContent === 'Play');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => document.getElementById('play').textContent === 'Pause');
  await page.close();
});

test('without WebGL2 the story leaves the window out', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('.still');
  assert.equal(await page.locator('.compare').count(), 0);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  assert.match(await page.textContent('footer'), /See every line/);
  await page.close();
});

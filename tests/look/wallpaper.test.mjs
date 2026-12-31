// The wallpaper offered at the end of the story (web/wallpaper.js).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { choices, thisDevice, zoom } from '../../web/wallpaper.js';

let site, browser;
before(async () => { site = await serve(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const PHONE = { viewport: { width: 375, height: 700 }, screen: { width: 375, height: 812 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
/** The end of the story, resting, so that drawing in software doesn't hold it up. */
async function open(t, options, init, arg) {
  const page = await browser.newPage({ ...options, reducedMotion: 'reduce' });
  t.after(() => page.close());
  if (init) await page.addInitScript(init, arg);
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('#wallpaper:not([hidden])');
  return page;
}

test('the size is that of the visitor\'s screen', () => {
  const device = (width, height, devicePixelRatio, platform, maxTouchPoints, coarse) =>
    Object.values(thisDevice({ screen: { width, height }, devicePixelRatio, navigator: { platform, maxTouchPoints }, matchMedia: () => ({ matches: coarse }) }));
  assert.deepEqual(device(375, 812, 3, 'iPhone', 5, true), ['phone', 1125, 2436]);
  assert.deepEqual(device(915, 412, 2.625, 'Linux armv81', 5, true), ['phone', 1082, 2402], 'on its side');
  assert.deepEqual(device(1024, 1366, 2, 'MacIntel', 5, false), ['tablet', 2048, 2732], 'an iPad says that it is a Mac');
  assert.deepEqual(device(1512, 982, 2, 'MacIntel', 0, false), ['computer', 3840, 2494]);
  assert.deepEqual(device(1920, 1080, 1.25, 'Win32', 10, false), ['computer', 3840, 2160], 'a laptop with a touch screen, zoomed in');
  assert.deepEqual(device(2560, 1440, 2, 'MacIntel', 0, false), ['computer', 5120, 2880]);
  assert.deepEqual(device(3440, 1440, 1, 'Win32', 0, false), ['ultrawide', 5120, 2143]);
  assert.deepEqual(choices({ type: 'tablet', width: 1, height: 2 }).map((c) => c.name), ['This tablet', 'Phone', 'Computer', 'Ultrawide']);
  assert.ok(Math.abs(zoom({ width: 1125, height: 2436 }) - 3.0667) < 0.01, 'framed as in tools/web/make_shot.mjs');
});

test('a phone gets its own size, and any other on request, drawn as the player draws it', async (t) => {
  const page = await open(t, PHONE);
  const save = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#wallpaper button')]);
    return { name: download.suggestedFilename(), png: PNG.sync.read(fs.readFileSync(await download.path())) };
  };
  const own = await save();
  assert.equal(own.name, 'mw2-waveform-1125x2436.png');
  assert.deepEqual([own.png.width, own.png.height], [1125, 2436]);
  await page.getByLabel('Computer').check();
  const { name, png } = await save();
  assert.equal(name, 'mw2-waveform-3840x2160.png');

  const player = await openPlayer(browser, site.url, { scale: 4 });
  t.after(() => player.close());
  const theirs = Buffer.from(await player.evaluate(() => { window.player.renderOutputFrame(377); return window.player.pixelsBase64(); }), 'base64');
  assert.equal(theirs.length, png.data.length);
  let sum = 0;
  for (let i = 0; i < theirs.length; i++) sum += Math.abs(theirs[i] - png.data[i]);
  const mean = sum / (theirs.length * 3 / 4);
  t.diagnostic(`${mean.toFixed(3)} levels from the player`);
  assert.ok(mean < 0.3, `the wallpaper is ${mean.toFixed(3)} of 255 levels from the player's drawing`);
});

test('an iPhone gets the share sheet, which can save to Photos, also when drawing took too long for the first tap', async (t) => {
  const page = await open(t, PHONE, () => {
    Object.defineProperty(navigator, 'platform', { value: 'iPhone' });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    window.shared = [];
    navigator.canShare = () => true;
    navigator.share = async ({ files }) => {
      window.shared.push(files[0].name);
      if (window.shared.length === 1) throw new DOMException('too late', 'NotAllowedError');
    };
  });
  assert.ok(await page.locator('.how').isVisible());
  await page.click('#wallpaper button');
  await page.getByText('Tap once more').waitFor();
  await page.click('#wallpaper button');
  await page.waitForFunction(() => window.shared.length === 2 && !document.querySelector('#wallpaper [role=status]').textContent);
  assert.deepEqual(await page.evaluate(() => window.shared), Array(2).fill('mw2-waveform-1125x2436.png'));
});

test('the small preview is of the same drawing', async (t) => {
  const page = await openPlayer(browser, site.url, { scale: 1 });
  t.after(() => page.close());
  const mean = await page.evaluate(async () => {
    const still = new Image();
    still.src = '/web/wallpaper.jpg';
    await still.decode();
    window.player.renderOutputFrame(377);
    const [a, b] = [still, window.player.renderer.canvas].map((picture) => {
      const c = new OffscreenCanvas(960, 540).getContext('2d');
      c.drawImage(picture, 0, 0);
      return c.getImageData(0, 0, 960, 540).data;
    });
    return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / (a.length * 3 / 4);
  });
  assert.ok(mean < 0.6, `web/wallpaper.jpg differs by ${mean.toFixed(3)} levels on average. Run: npm run still`);
});

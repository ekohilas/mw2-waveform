// The story page (web/index.html) around the drawings.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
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

/** Mean difference of two pictures' bytes. */
const apart = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

// While playing: which of the page's pictures is up (c) whenever the browser
// hands out a frame of the clip (k). Drawing takes no time here, because the
// software renderer would be too slow to keep up with the video.
const pairsPlaying = (page) => page.evaluate(async () => {
  const { TraceRenderer } = await import('/web/webgl2/renderer.js');
  const { prototype } = TraceRenderer, { render, prepare, present } = prototype, clip = document.querySelector('.compare video');
  let c = 0, next = 0;
  prototype.render = (fr) => { c = fr.c; };
  if (prepare) { prototype.prepare = (fr) => { next = fr.c; }; prototype.present = () => { c = next; }; }
  const pairs = [];
  while (pairs.length < 60) {
    // The page draws in the same screen update, before this.
    const time = await new Promise((r) => clip.requestVideoFrameCallback((_, { mediaTime }) => requestAnimationFrame(() => r(mediaTime))));
    pairs.push({ c, k: Math.round(time * 60000 / 1001) });
  }
  Object.assign(prototype, { render, ...(prepare && { prepare, present }) });
  // Until a few pictures are really drawn, the page counts one as on screen that isn't.
  const last = present ? 'present' : 'render', draw = prototype[last];
  await new Promise((r) => {
    let left = 3;
    prototype[last] = function (...args) { draw.apply(this, args); if (!--left) r(); };
  });
  prototype[last] = draw;
  return pairs.slice(10);
});
// While paused: the middle of the screen, with the window open or taken away.
const photo = async (page, open) => {
  await page.evaluate((open) => { document.querySelector('.compare').style.opacity = +open; }, open);
  return PNG.sync.read(await page.screenshot({ clip: { x: 400, y: 180, width: 480, height: 360 } })).data.filter((_, i) => i % 4 === 1);
};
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
  const pairs = await pairsPlaying(page);
  // Clip frames 2d and 2d + 1 hold drawing d, which is c = 2d + 1 (reference/README.md).
  const off = pairs.filter(({ c, k }) => c !== 2 * Math.floor(k / 2) + 1);
  await page.click('#play');
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.paused && !v.seeking; });
  await page.waitForTimeout(200);
  const clip = await photo(page, true);
  await page.evaluate(() => new Promise((r) => {
    const v = document.querySelector('video');
    v.addEventListener('seeked', () => requestAnimationFrame(r), { once: true });
    v.currentTime += 0.1;
  }));
  await page.waitForTimeout(200);
  const clipLater = await photo(page, true);
  const drawing = await photo(page, false);
  const paused = apart(drawing, clip), later = apart(drawing, clipLater);
  t.diagnostic(`playing, ${off.length} of ${pairs.length} pictures differ; paused, ${paused.toFixed(2)} levels apart, and ${later.toFixed(2)} from 0.1 s later`);
  assert.ok(off.length <= pairs.length / 10, `playing, the clip and the drawing are out of step: ${JSON.stringify(off)}`);
  assert.ok(paused < 0.6 * later, 'paused, the clip shows another picture than the drawing');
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

test('each picture is drawn over two screen updates, also while scrolling', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.clock.install({ time: 0 });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForFunction(() => !document.getElementById('play').hidden);
  await page.clock.pauseAt(600_000);             // or real time would pass as well, more of it on a busy machine
  // Only note what the page asks for, and when. The clock ticks every 16 ms.
  await page.evaluate(async () => {
    const { TraceRenderer } = await import('/web/webgl2/renderer.js');
    window.calls = [];
    for (const name of ['prepare', 'present']) {
      TraceRenderer.prototype[name] = () => { window.calls.push({ name, t: performance.now() }); };
    }
  });
  const play = async (ms) => {
    await page.evaluate(() => { window.calls = []; });
    await page.clock.runFor(ms);
    return page.evaluate(() => window.calls);
  };
  await play(500);
  const resting = await play(2000);
  // Down to the close-up in small steps, so that the view changes at every update.
  const scrolling = [];
  for (let y = 0; y < 60; y++) {
    await page.evaluate((top) => scrollTo(0, top), y * 20);
    await page.evaluate(() => dispatchEvent(new Event('scroll')));
    scrolling.push(...await play(32));
  }
  for (const [what, calls, seconds] of [['resting', resting, 2], ['scrolling', scrolling, 1.92]]) {
    const shown = calls.filter((c) => c.name === 'present').length;
    assert.ok(Math.abs(shown - 29.97 * seconds) <= 3, `${what}: ${shown} pictures in ${seconds} s`);
    const together = calls.filter((c, i) => i && c.name === 'present' && c.t === calls[i - 1].t).length;
    assert.ok(together <= 2, `${what}: ${together} of ${shown} pictures were drawn in a single update`);
  }
  await page.close();
});

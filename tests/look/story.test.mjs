// The story page (web/index.html) around the drawings.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, serve, launch, openPlayer } from '../lib/player.mjs';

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
  await page.waitForSelector('#loading', { state: 'hidden' });           // all loaded, and nobody opened the list
  const width = () => page.evaluate(() => document.getElementById('picture').getBoundingClientRect().width);
  assert.ok(Math.abs(await width() - 390) < 1, `the opening picture is ${await width()} px wide on a 390 px screen`);
  await page.evaluate(() => document.querySelector('section:nth-of-type(2) .figure').scrollIntoView({ block: 'center' }));
  await page.waitForFunction(() => document.getElementById('picture').getBoundingClientRect().height >= innerHeight - 1);
  assert.ok(await page.evaluate(() => document.getElementById('c').getBoundingClientRect().width >= innerWidth), 'the slice drawn covers the screen');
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

test('headings and numbers stay hidden until they are on screen, then arrive, also after a jump', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.goto(`${site.url}/web/index.html`);
  const waiting = () => page.evaluate(() => document.querySelectorAll('.waiting').length);
  await page.waitForFunction(() => document.querySelector('h1.arrive'));
  assert.equal(await waiting(), await page.evaluate(() => document.querySelectorAll('h2, .figure').length), 'all below the opening screen wait');
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForFunction(() => document.querySelector('footer h2.arrive:not(.waiting)'));
  for (const i of [5, 1]) {                      // back up: these were jumped over
    await page.evaluate((n) => document.querySelector(`section:nth-of-type(${n})`).scrollIntoView({ block: 'center' }), i);
    await page.waitForFunction((n) => document.querySelectorAll(`section:nth-of-type(${n}) .arrive:not(.waiting)`).length === 2, i);
  }
  assert.equal(await page.evaluate(() => innerWidth), 390, 'the light on the headings does not widen the page');
  await page.close();
});

test('with reduced motion, headings and numbers are there from the start', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForFunction(() => document.querySelector('footer h2[data-text]'));
  assert.equal(await page.evaluate(() => document.querySelectorAll('.waiting, .arrive').length), 0);
  await page.close();
});

test('the loading text shows the share of the traces that has arrived, and a tap what is loading, then goes away', async () => {
  const traces = fs.readFileSync(path.join(ROOT, 'web/data/traces.bin'));
  const half = Math.ceil(traces.length / 2);
  let finish;
  // Sends the first half, and the rest when told to.
  const slow = http.createServer((req, res) => {
    res.writeHead(200, { 'content-length': traces.length, 'access-control-allow-origin': '*' });
    res.write(traces.subarray(0, half));
    finish = () => res.end(traces.subarray(half));
  });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.addInitScript((url) => {
      const { fetch } = window;
      window.fetch = (what, ...rest) => fetch(what === 'data/traces.bin' ? url : what, ...rest);
    }, `http://127.0.0.1:${slow.address().port}/`);
    await page.route('https://fonts.googleapis.com/**', (route) => route.abort());   // a font that arrives halfway changes the text's width
    await page.goto(`${site.url}/web/index.html`);
    const reads = (text) => page.waitForFunction((t) => document.getElementById('loading').textContent === t, text);
    await reads('Loading 50%');
    const box = await page.locator('#loading').boundingBox();
    assert.ok(box.y < 40 && box.x > 195 && box.x + box.width <= 390, `the text is at ${JSON.stringify(box)}, not in the top right`);

    const list = page.locator('#items');
    assert.ok(!await list.isVisible(), 'the list is closed at first');
    assert.ok(box.height >= 44, `the area to tap is ${box.height} px high`);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 2);         // the edge counts too
    await list.waitFor();
    const size = (n) => (n / 1e6).toFixed(1), total = `${size(traces.length)} MB`;
    assert.deepEqual(await list.locator('li').evaluateAll((all) => all.map((li) => [li.firstChild.textContent, li.querySelector('span').textContent])),
      [['Waveform lines', `${size(Math.floor(half / 1e5) * 1e5)} of ${total}`]]);
    const opened = await list.boundingBox();
    assert.ok(opened.x >= 0 && opened.x + opened.width <= 390, `the list is at ${JSON.stringify(opened)}, not all on screen`);
    assert.deepEqual(await page.locator('#loading').boundingBox(), box, 'the text stays put when the list opens');

    finish();
    await reads('Loading 100%');
    assert.equal(await list.locator('span').textContent(), total, 'the open list follows the download');
    assert.ok(await list.isVisible(), 'the list stays while someone may be reading it');
    await page.locator('#loading').tap();
    await page.waitForSelector('#loading', { state: 'hidden' });
    assert.equal(await page.locator('.still').count(), 0, 'the text went away because the page failed');
  } finally {
    await page.close();
    slow.closeAllConnections();
    slow.close();
  }
});

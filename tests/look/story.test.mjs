// The story page (web/index.html) around the drawings.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, serve, launch, openPlayer } from '../lib/player.mjs';
import { clipDrawings } from './clip.mjs';

let site, browser;
/** A page that is closed after the test, even a failed one: each keeps a whole processor busy. */
async function open(t, options = { viewport: { width: 1280, height: 720 } }) {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  return page;
}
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

/** Scroll until the window onto the clip has gone `share` of its way. */
const toWindow = (page, share) => page.evaluate((share) => {
  const { top, height } = document.querySelector('.compare').getBoundingClientRect(), h = innerHeight;
  scrollTo(0, scrollY + top - 0.32 * h + share * (height - 0.36 * h));
  // The page hears of it in the next screen update.
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}, share);
const openWindow = async (page) => {
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('#play:not([hidden])');
  await toWindow(page, 0.5);
  await page.waitForFunction(() => document.querySelector('.track').style.visibility === 'visible', null, { timeout: 60_000 });
};

test('the window onto the original clip moves from left to right, over the same place in the picture', async (t) => {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    const page = await open(t, { viewport });
    await openWindow(page);
    await page.evaluate(() => document.getElementById('play').click());   // drawing in software would slow this down
    let last = -Infinity;
    for (const share of [0.02, 0.25, 0.5, 0.75, 0.98]) {
      await toWindow(page, share);
      const { left, right, apart } = await page.evaluate(() => {
        const box = (q) => document.querySelector(q).getBoundingClientRect(), a = box('#picture'), b = box('.pane .picture');
        return { left: box('.pane').left, right: box('.pane').right, apart: Math.max(...['left', 'top', 'width', 'height'].map((k) => Math.abs(a[k] - b[k]))) };
      });
      assert.ok(apart < 1, `at ${share} the clip is ${apart} px off the drawing`);
      assert.ok(Math.abs(right - left - viewport.width / 2) < 1, `the window is ${right - left} px wide on a ${viewport.width} px screen`);
      assert.ok(left > last, `at ${share} the window is at ${left} px, after ${last} px`);
      if (share === 0.02) assert.ok(right < 0, 'it comes in from outside the screen');
      if (share === 0.98) assert.ok(left > viewport.width, 'it leaves the screen');
      last = left;
    }
  }
});

test('the clip keeps running next to the drawing, in step with it', async (t) => {
  const page = await open(t, { viewport: { width: 640, height: 360 } });
  await openWindow(page);
  // Note which picture each side shows at every screen update, through the end of
  // the animation. Drawing takes no time here: the software renderer is too slow.
  const pairs = await page.evaluate(async () => {
    const { TraceRenderer: { prototype } } = await import('/web/webgl2/renderer.js');
    const { prepare, present } = prototype, gl = WebGL2RenderingContext.prototype, { texImage2D } = gl;
    let c = 0, next = 0;
    prototype.prepare = (fr) => { next = fr.c; };
    prototype.present = () => { c = next; };
    gl.texImage2D = function (...args) {
      const frame = args.at(-1);
      if (frame instanceof VideoFrame) window.clipShows = Math.round(frame.timestamp * 30000 / 1001 / 1e6);
      return texImage2D.apply(this, args);
    };
    const pairs = [];
    for (let i = 0; i < 660; i++) {
      await new Promise(requestAnimationFrame);
      pairs.push([(c - 1) / 2, window.clipShows]);
    }
    Object.assign(prototype, { prepare, present });
    return pairs.slice(60);
  });
  const off = pairs.filter(([drawing, clip]) => drawing !== clip), seen = new Set(pairs.map(([, clip]) => clip)).size;
  t.diagnostic(`${off.length} of ${pairs.length} screen updates differ; the clip showed ${seen} pictures`);
  assert.ok(off.length <= pairs.length / 50, `out of step: ${JSON.stringify(off.slice(0, 20))}`);
  assert.ok(seen > 250, `the clip showed only ${seen} pictures`);

  // The picture with that number is the reference clip's. A WebGL canvas can be
  // read only until the screen update ends.
  const [d, green] = await page.evaluate(() => new Promise((resolve) => {
    const gl = WebGL2RenderingContext.prototype, { drawArrays } = gl;
    gl.drawArrays = function (...args) {
      drawArrays.apply(this, args);
      if (this.canvas.id !== 'clip') return;
      gl.drawArrays = drawArrays;
      const c = new OffscreenCanvas(960, 540).getContext('2d', { willReadFrequently: true });
      c.drawImage(this.canvas, 0, 0, 960, 540);
      resolve([window.clipShows, [...c.getImageData(0, 0, 960, 540).data].filter((_, i) => i % 4 === 1)]);
    };
  }));
  const levels = [];
  for await (const { data } of clipDrawings()) levels.push(green.reduce((sum, v, i) => sum + Math.abs(v - data[3 * i + 1]), 0) / green.length);
  const best = levels.indexOf(Math.min(...levels));
  t.diagnostic(`drawing ${d} is ${levels[d].toFixed(2)} levels from the reference clip's`);
  assert.equal(best, d, 'the clip shows another picture than its number says');
});

test('the clip is fetched only after the traces', async (t) => {
  const page = await open(t, { viewport: { width: 390, height: 844 } });
  await page.goto(`${site.url}/web/index.html`);
  const [traces, clip] = await (await page.waitForFunction(() => {
    const found = [/traces\.bin/, /original\.mp4/].map((name) => performance.getEntriesByType('resource').find((e) => name.test(e.name)));
    return found.every(Boolean) && found.map((e) => e.toJSON());
  })).jsonValue();
  assert.ok(clip.startTime >= traces.responseEnd, `asked for at ${clip.startTime} ms, and the traces were done at ${traces.responseEnd} ms`);
});

test('a browser that can\'t decode the clip leaves the window out and plays on', async (t) => {
  const ways = [
    () => { delete window.VideoDecoder; },
    () => {                                      // a decoder that takes the clip and then gives up on it, as in Safari 17
      const Chunk = EncodedVideoChunk;
      window.EncodedVideoChunk = function (o) { return new Chunk({ ...o, data: new Uint8Array(50) }); };
    },
  ];
  for (const way of ways) {
    const page = await open(t);
    await page.addInitScript(way);
    await page.goto(`${site.url}/web/index.html`);
    await page.waitForSelector('#play:not([hidden])');
    await page.evaluate(() => document.querySelector('.compare')?.scrollIntoView());
    await page.waitForFunction(() => !document.querySelector('.compare'));
    assert.equal(await page.textContent('#play'), 'Pause');
  }
});

test('without WebGL2 the story leaves the window out', async (t) => {
  const page = await open(t);
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('.still');
  assert.equal(await page.locator('.compare').count(), 0);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  assert.match(await page.textContent('footer'), /See every line/);
});

test('each picture is drawn over two screen updates, also while scrolling', async (t) => {
  const page = await open(t, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.clock.install({ time: 0 });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForSelector('#loading', { state: 'hidden' });           // all unpacked: until then it may have to wait for pictures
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

test('headings are typed out without moving the page, and end as plain text', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());   // a font that arrives halfway changes the text's height
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForFunction(() => document.querySelector('h1.cooling'));
  const seen = await page.evaluate(async () => {
    const h2 = document.querySelector('h2'), text = h2.textContent, before = h2.offsetHeight, counts = [];
    h2.scrollIntoView({ block: 'center' });
    while (!h2.matches('.cooling')) {
      await new Promise(requestAnimationFrame);
      if (h2.matches('.typing')) counts.push([h2.querySelectorAll('.typed').length, h2.offsetHeight, h2.ariaLabel]);
    }
    return { text, before, counts, after: h2.innerHTML, label: h2.ariaLabel };
  });
  assert.ok(seen.counts.length > 3, 'it takes a while');
  assert.ok(seen.counts.every(([n], i) => !i || n >= seen.counts[i - 1][0]), 'letters only appear');
  assert.ok(seen.counts.every(([, height]) => height === seen.before), 'the heading keeps its height');
  assert.ok(seen.counts.every(([, , label]) => label === seen.text), 'screen readers get the whole heading');
  assert.equal(seen.after, seen.text);
  assert.equal(seen.label, null);
  await page.close();
});

test('with reduced motion, headings and numbers are there from the start', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.goto(`${site.url}/web/index.html`);
  await page.waitForFunction(() => document.querySelector('footer h2[data-text]'));
  assert.equal(await page.evaluate(() => document.querySelectorAll('.waiting, .arrive, .typing').length), 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('h1')).opacity), '1');
  await page.close();
});

test('the loading text shows the share of the traces and the clip that has arrived, and a tap what is loading, then goes away', async () => {
  const traces = fs.readFileSync(path.join(ROOT, 'web/data/traces.bin'));
  const half = Math.ceil(traces.length / 2), all = traces.length + fs.statSync(path.join(ROOT, 'web/original.mp4')).size;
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
    await reads(`Loading ${Math.floor(100 * half / all)}%`);
    const box = await page.locator('#loading').boundingBox();
    assert.ok(box.y < 40 && box.x > 195 && box.x + box.width <= 390, `the text is at ${JSON.stringify(box)}, not in the top right`);

    const list = page.locator('#items');
    assert.ok(!await list.isVisible(), 'the list is closed at first');
    assert.ok(box.height >= 44, `the area to tap is ${box.height} px high`);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 2);         // the edge counts too
    await list.waitFor();
    const size = (n) => (n / 1e6).toFixed(1), total = `${size(traces.length)} MB`;
    assert.deepEqual(await list.locator('li').evaluateAll((all) => all.map((li) => [li.firstChild.textContent, li.querySelector('span').textContent])),
      [['Waveform lines', `${size(Math.floor(half / 1e5) * 1e5)} of ${total}`], ['Original clip', 'Waiting']]);
    const opened = await list.boundingBox();
    assert.ok(opened.x >= 0 && opened.x + opened.width <= 390, `the list is at ${JSON.stringify(opened)}, not all on screen`);
    assert.deepEqual(await page.locator('#loading').boundingBox(), box, 'the text stays put when the list opens');

    finish();
    await reads('Loading 100%');
    assert.equal(await list.locator('span').first().textContent(), total, 'the open list follows the download');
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

/** A site whose connection drops halfway through a file, the first time. `again(req, res, file)` answers the requests after that. */
async function droppingSite(t, name, again) {
  const file = fs.readFileSync(path.join(ROOT, 'web', name)), asked = [];
  const dropping = await serve(ROOT, (req, res) => {
    if (!req.url.endsWith(name)) return false;
    asked.push(req.headers.range);
    if (asked.length > 1) again(req, res, file);
    else {
      res.writeHead(200, { 'content-length': file.length, 'last-modified': 'then' });
      res.write(file.subarray(0, file.length >> 1), () => setTimeout(() => res.destroy(), 500));
    }
    return true;
  });
  t.after(() => dropping.close());
  return { url: dropping.url, asked, half: file.length >> 1 };
}
const rest = (req, res, file) => {
  const from = +/bytes=(\d+)-/.exec(req.headers.range)[1];
  res.writeHead(206, { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}`, 'content-length': file.length - from, 'last-modified': 'then' });
  res.end(file.subarray(from));
};
const everything = (req, res, file) => {
  res.writeHead(200, { 'content-length': file.length, 'last-modified': 'then' });
  res.end(file);
};
const compressedPart = (req, res, file) => {
  if (!req.headers.range) return everything(req, res, file);
  res.writeHead(206, { 'content-encoding': 'gzip', 'content-range': 'bytes 5-9/10', 'last-modified': 'then' });
  res.end('part!');
};

for (const [how, name, again] of [
  ['the traces', 'data/traces.bin', rest],
  ['the clip', 'original.mp4', rest],
  ['the traces from a server that can only send all of it', 'data/traces.bin', everything],
  ['the traces from a server that sends compressed parts', 'data/traces.bin', compressedPart],
]) {
  test(`a connection that drops doesn't stop the page: ${how}`, async (t) => {
    const { url, asked, half } = await droppingSite(t, name, again);
    const page = await open(t, { viewport: { width: 390, height: 844 } });
    await page.goto(`${url}/web/index.html`);
    await page.waitForFunction(() => document.getElementById('downloads').hidden || document.body.classList.contains('still'));
    assert.equal(await page.locator('.still').count(), 0, 'the waveform gave way to the still picture');
    assert.equal(await page.textContent('#loading'), 'Loading 100%');
    assert.equal(await page.locator('.compare').count(), 1, 'the window onto the clip is gone');
    assert.equal(asked[1], `bytes=${half}-`, 'it asks for the rest only');
  });
}

test('when the rest of the traces can\'t be had, what has arrived plays on, and the loading box says so', async (t) => {
  const { url } = await droppingSite(t, 'data/traces.bin', (req, res) => { res.writeHead(404); res.end(); });
  const page = await open(t, { viewport: { width: 390, height: 844 } });
  await page.goto(`${url}/web/index.html`);
  await page.waitForFunction(() => document.getElementById('loading').textContent === 'Loading stopped');
  assert.ok(await page.locator('#loading').isVisible());
  assert.equal(await page.locator('.still').count(), 0);
  const drawn = await page.evaluate(async () => {
    const { TraceRenderer: { prototype } } = await import('/web/webgl2/renderer.js');
    const { present } = prototype;
    let n = 0;
    prototype.present = function () { n++; return present.call(this); };
    await new Promise((r) => { const wait = () => (n > 2 ? r() : setTimeout(wait, 50)); wait(); });
    return n;
  });
  assert.ok(drawn > 2);
});

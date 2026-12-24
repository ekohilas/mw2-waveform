// The page around the drawings: what reaches the screen, and when.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PNG } from 'pngjs';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { REFERENCE, readPng, toRgb } from './capture.mjs';
import { assertSame } from './compare.mjs';

let site, browser;
before(async () => { site = await serve(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

test('the page shows the drawing as it is, without styling on top', async () => {
  const page = await openPlayer(browser, site.url, { scale: 1, frame: 421 });
  // The bar's height depends on the fonts; a whole number puts the canvas on whole pixels.
  await page.addStyleTag({ content: '#bar { box-sizing: border-box; height: 60px; flex: none; }' });
  const shot = PNG.sync.read(await page.locator('#c').screenshot());
  assertSame('on-screen', toRgb(shot.data, shot.width, shot.height), readPng(path.join(REFERENCE, 'frame-421-540p.png')));
  await page.close();
});

test('the picture keeps its shape, on black, in any window and at any resolution', async () => {
  const page = await openPlayer(browser, site.url, { scale: 1 });
  for (const [width, height] of [[1280, 800], [700, 900], [1600, 500]]) {
    await page.setViewportSize({ width, height });
    for (const [scale, pixels] of [['1', '960x540'], ['2', '1920x1080'], ['4', '3840x2160']]) {
      await page.selectOption('#res', scale);
      const c = await page.evaluate(() => {
        const el = document.getElementById('c'), box = el.getBoundingClientRect();
        return { pixels: `${el.width}x${el.height}`, w: box.width, h: box.height, background: getComputedStyle(document.body).backgroundColor };
      });
      const where = `${pixels} in a ${width}x${height} window`;
      assert.equal(c.pixels, pixels);
      assert.ok(Math.abs(c.w / c.h - 16 / 9) < 0.01, `${where}: shown at ${c.w}x${c.h}`);
      assert.equal(c.background, 'rgb(0, 0, 0)');
    }
  }
  await page.close();
});

// Playback runs on a fake clock and only notes which drawings are asked for.
async function playing(frame, ms, { loop = true } = {}) {
  const page = await openPlayer(browser, site.url, { scale: 1, frame, clock: true });
  await page.clock.pauseAt(60_000);
  await page.evaluate(() => {
    window.drawn = [];
    window.player.renderer.render = (fr) => { window.drawn.push({ c: fr.c, t: performance.now() }); return { cpuSample: 0, cpuTaps: 0, samples: 0 }; };
  });
  await page.locator('#loop').setChecked(loop);
  const start = await page.evaluate(() => { document.getElementById('play').click(); return performance.now(); });
  await page.clock.runFor(ms);
  const r = await page.evaluate(() => ({ drawn: window.drawn, frame: +document.getElementById('scrub').value, label: document.getElementById('play').textContent }));
  await page.close();
  return { ...r, drawn: r.drawn.map(({ c, t }) => ({ c, t: t - start })) };
}

test('playback shows every drawing in order, at 29.97 per second', async () => {
  const { drawn, frame } = await playing(0, 4000);
  assert.deepEqual(drawn.map((d) => d.c), drawn.map((_, i) => drawn[0].c + 2 * i));
  // Drawing c is due at output frame c, of 59.94 a second; the clock ticks every 16 ms.
  for (const { c, t } of drawn) {
    const due = c * 1001 / 60;
    assert.ok(t >= due - 1 && t <= due + 34, `drawing ${c} was due at ${due.toFixed(0)} ms and came at ${t.toFixed(0)} ms`);
  }
  assert.ok(Math.abs(frame - 4 * 60000 / 1001) <= 2, `after 4 s at output frame ${frame}`);
});

test('playback loops from the last frame to the first', async () => {
  const { drawn } = await playing(520, 1000);
  const cs = drawn.map((d) => d.c), end = cs.indexOf(539);
  assert.ok(end > 0, `drawn: ${cs}`);
  assert.deepEqual(cs.slice(end + 1, end + 4), [1, 3, 5]);
});

test('without loop, playback ends on the last frame', async () => {
  const { drawn, frame, label } = await playing(520, 1000, { loop: false });
  assert.equal(drawn.at(-1).c, 539);
  assert.equal(frame, 539);
  assert.match(label, /play/);
});

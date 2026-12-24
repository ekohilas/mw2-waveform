// The same on every machine: how much work the player asks for, and how often.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { countGl, measureClip } from './work.mjs';

const budgets = JSON.parse(fs.readFileSync(new URL('budgets.json', import.meta.url)));
const TOLERANCE = 0.01;       // for rounding differences between machines
let server, browser;
before(async () => { server = await serve(); browser = await launch(); });
after(async () => { await browser?.close(); await server?.close(); });

const flat = ({ mean, worst, textureBytes }) => ({
  ...Object.fromEntries(Object.entries(mean).map(([k, v]) => [`${k} (mean)`, v])),
  ...Object.fromEntries(Object.entries(worst).map(([k, v]) => [`${k} (worst frame)`, v])),
  textureBytes,
});

for (const scale of [1, 2, 4]) {
  test(`work per frame stays in budget at ${960 * scale}x${540 * scale}`, async (t) => {
    const page = await openPlayer(browser, server.url, { scale, init: countGl });
    const { budget, createdOnReplay } = await measureClip(page);
    await page.close();
    const now = flat(budget), max = flat(budgets[scale]);
    const change = (k) => `${k}: ${max[k]} -> ${now[k]} (${(100 * (now[k] / max[k] - 1)).toFixed(1)} %)`;
    for (const k of Object.keys(max)) assert.ok(now[k] > 0, `${k} is ${now[k]}: work.mjs no longer sees this work`);
    const over = Object.keys(max).filter((k) => now[k] > max[k] * (1 + TOLERANCE));
    const under = Object.keys(max).filter((k) => now[k] < max[k] * (1 - TOLERANCE));
    if (under.length) t.diagnostic(`less work than budgeted, lock it in with npm run test:speed:update\n  ${under.map(change).join('\n  ')}`);
    assert.equal(over.length, 0, `more work per frame than budgeted:\n  ${over.map(change).join('\n  ')}\n`
      + 'If this is worth it, run npm run test:speed:update and commit budgets.json.');
    assert.equal(createdOnReplay, 0, 'textures, buffers or shaders are created again on the second play');
  });
}

test('playback keeps real time, draws each content frame once and rests when paused', async () => {
  const page = await openPlayer(browser, server.url, { clock: true, init: countGl });
  await page.evaluate(() => {
    const r = window.player.renderer, render = r.render;
    window.renders = 0;
    r.render = function (...a) { window.renders++; return render.apply(this, a); };
  });
  const state = () => page.evaluate(() => ({ frame: +document.getElementById('scrub').value, renders: window.renders }));
  await page.click('#play');
  await page.clock.runFor(4000);
  const { frame, renders } = await state();
  // 4 s at 59.94 fps, and half as many content frames
  assert.ok(Math.abs(frame - 239) <= 2, `at frame ${frame} after 4 s, expected 239`);
  assert.ok(renders >= 117 && renders <= 122, `${renders} renders in 4 s, expected about 120`);
  await page.click('#play');
  const paused = await state();
  await page.clock.runFor(1000);
  assert.deepEqual(await state(), paused, 'the player still works while paused');
  await page.close();
});

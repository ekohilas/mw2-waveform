// The drawings: does the player still paint the same pictures?
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { DRAWINGS, PICTURES, REFERENCE, capture, captureSheet, opener, outputFrame, readPng, thumb } from './capture.mjs';
import { assertSame, compare, describe, same } from './compare.mjs';

const reference = (name) => readPng(path.join(REFERENCE, `${name}.png`));
let site, browser, open;
before(async () => {
  site = await serve();
  browser = await launch();
  open = opener(browser, site.url);
});
after(async () => {
  await browser?.close();
  await site?.close();
});

for (const { name, shows, take } of PICTURES) {
  test(`${name}: ${shows}`, async (t) => {
    t.diagnostic(describe(assertSame(name, await take(open), reference(name))));
  });
}

test('all 270 drawings, shrunk', async (t) => {
  const sheet = await captureSheet(await open(1)), old = reference('all-drawings');
  const changed = [];
  let worst = { mean: 0, far: 0, max: 0 };
  for (let d = 0; d < DRAWINGS; d++) {
    const r = compare(thumb(sheet, d), thumb(old, d));
    if (!same(r)) changed.push(d);
    if (r.mean > worst.mean) worst = r;
  }
  t.diagnostic(`worst drawing: ${describe(worst)}`);
  if (!changed.length) return;
  const d = changed[0];
  try {
    assertSame('all-drawings', sheet, old);              // leaves the picture of the difference
  } catch { /* reported below */ }
  assert.fail(`${changed.length} of ${DRAWINGS} drawings look different, the first at output frame ${outputFrame(d)}. Worst: ${describe(worst)}`);
});

test('a drawing does not depend on what was drawn before it', async () => {
  const fresh = await openPlayer(browser, site.url, { scale: 1 });
  const want = await capture(fresh, 101);
  await capture(fresh, 463);                             // other buffers, bins and tiles
  assertSame('redrawn-after-another-frame', await capture(fresh, 101), want);
  await fresh.evaluate(() => window.player.setScale(2));
  await capture(fresh, 421);
  await fresh.evaluate(() => window.player.setScale(1));
  assertSame('redrawn-after-another-size', await capture(fresh, 101), want);
  await fresh.close();
});

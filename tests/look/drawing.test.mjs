// The drawings: does the player still paint the same pictures, as like the original clip?
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { DRAWINGS, PICTURES, REFERENCE, RESULTS, capture, captureSheet, opener, outputFrame, readPng, thumb, writePng } from './capture.mjs';
import { assertSame, compare, describe, same, sideBySide } from './compare.mjs';
import { clipDrawing } from './clip.mjs';
import { LIMITS, clipScorer, judge, mean, readAccepted } from './likeness.mjs';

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

// Two tests look at all the drawings, painted once: { sheet, scores }, where
// scores rejects if the clip can't be read.
let painted;
const paintAll = () => painted ??= (async () => {
  const scorer = clipScorer();
  let problem;
  const sheet = await captureSheet(await open(1), async (drawing) => {
    if (!problem) await scorer.add(drawing).catch((e) => { problem = e; });
  });
  const scores = problem ? Promise.reject(problem) : scorer.finish();
  await scores.catch(() => {});                          // reported by the test that needs them
  await scorer.close();
  return { sheet, scores };
})();

test('all 270 drawings, shrunk', async (t) => {
  const { sheet } = await paintAll(), old = reference('all-drawings');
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

test('the drawings are as like the original clip as before', async (t) => {
  const scores = await (await paintAll()).scores, accepted = readAccepted();
  const r = judge(scores, accepted), d = r.worst;
  const summary = `average ${mean(scores).toFixed(4)}, was ${mean(accepted).toFixed(4)} (may drop ${LIMITS.mean}). `
    + `Output frame ${outputFrame(d)} changed for the worse the most: ${scores[d].toFixed(4)}, was ${accepted[d].toFixed(4)} (may drop ${LIMITS.drawing})`;
  t.diagnostic(summary);
  const file = path.join(RESULTS, 'original-clip.png');
  fs.rmSync(file, { force: true });
  if (r.ok) return;
  writePng(file, sideBySide(await capture(await open(1), outputFrame(d)), await clipDrawing(d), 4));
  assert.fail(`the animation looks less like the original clip: ${summary}. ${r.lost.length} drawings dropped too far.\n`
    + `Clip, player and difference x 4 at that frame, side by side: ${path.relative(process.cwd(), file)}`);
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

test('a slice of a drawing is the middle of the whole drawing', async () => {
  const page = await open(2), width = 360;
  const whole = await capture(page, 421, [(960 - width) / 2 * 2, 0, width * 2, 1080]);
  await page.evaluate((w) => window.player.renderer.setScale(2, w), width);
  const slice = await capture(page, 421);
  await page.evaluate(() => window.player.renderer.setScale(2));
  assertSame('slice', slice, whole);
});

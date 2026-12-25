// Retake the reference pictures, after a change of look that is meant.
//
//   npm run test:look:update
//
// Only pictures that no longer pass are rewritten. Look at them before you commit.
//
// The scores against the original clip are rewritten only when they got better.
// To accept a look that is less like the clip:
//
//   npm run test:look:update -- --less-like-clip
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch } from '../lib/player.mjs';
import { PICTURES, REFERENCE, captureSheet, opener, readPng, thumb, writePng, DRAWINGS } from './capture.mjs';
import { compare, describe, same } from './compare.mjs';
import { LIMITS, clipScorer, judge, mean, readAccepted, writeAccepted } from './likeness.mjs';

const lessLikeClip = process.argv.includes('--less-like-clip');
const site = await serve(), browser = await launch(), scorer = clipScorer();
const open = opener(browser, site.url);

function keep(name, picture, passes) {
  const file = path.join(REFERENCE, `${name}.png`);
  const old = fs.existsSync(file) ? readPng(file) : null;
  const sized = old && old.width === picture.width && old.height === picture.height;
  if (sized && passes(old)) return console.log(`${name}: unchanged`);
  writePng(file, picture);
  console.log(`${name}: ${sized ? `rewritten, ${describe(compare(picture, old))}` : 'new'}`);
}

try {
  for (const { name, take } of PICTURES) {
    const picture = await take(open);
    keep(name, picture, (old) => same(compare(picture, old)));
  }
  const sheet = await captureSheet(await open(1), scorer.add);
  keep('all-drawings', sheet, (old) => {
    for (let d = 0; d < DRAWINGS; d++) if (!same(compare(thumb(sheet, d), thumb(old, d)))) return false;
    return true;
  });

  const scores = await scorer.finish(), accepted = readAccepted(), r = judge(scores, accepted);
  const change = `average ${mean(scores).toFixed(4)}, was ${mean(accepted).toFixed(4)}`;
  if (lessLikeClip || (r.ok && r.mean > LIMITS.mean)) {
    writeAccepted(scores);
    console.log(`original clip: rewritten, ${change}`);
  } else if (r.ok) {
    console.log(`original clip: unchanged, ${change}`);
  } else {
    console.log(`original clip: NOT rewritten, the animation looks less like it: ${change}, ${r.lost.length} drawings dropped too far. To accept that, add -- --less-like-clip`);
    process.exitCode = 1;
  }
} finally {
  await scorer.close();
  await browser.close();
  await site.close();
}

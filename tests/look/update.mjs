// Retake the reference pictures, after a change of look that is meant.
//
//   npm run test:look:update
//
// Only pictures that no longer pass are rewritten. Look at them before you commit.
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch } from '../lib/player.mjs';
import { PICTURES, REFERENCE, captureSheet, opener, readPng, thumb, writePng, DRAWINGS } from './capture.mjs';
import { compare, describe, same } from './compare.mjs';

const site = await serve(), browser = await launch();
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
  const sheet = await captureSheet(await open(1));
  keep('all-drawings', sheet, (old) => {
    for (let d = 0; d < DRAWINGS; d++) if (!same(compare(thumb(sheet, d), thumb(old, d)))) return false;
    return true;
  });
} finally {
  await browser.close();
  await site.close();
}

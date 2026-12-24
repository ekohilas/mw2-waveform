// The rules that keep speed gains. fastest.json names the fastest version so
// far of each timed case, as a commit. It only moves to a faster one, so
// slowdowns too small for the comparison with the base cannot add up.
import fs from 'node:fs';
import { LIMIT, git } from './compare.mjs';

export const FASTEST = new URL('fastest.json', import.meta.url);
export const readFastest = () => JSON.parse(fs.readFileSync(FASTEST));

/** fastest.json as it is in the base version, or this checkout's if the base has none. */
export function baseFastest(base) {
  try {
    return JSON.parse(git('show', `${base}:tests/speed/fastest.json`));
  } catch {
    return readFastest();
  }
}

/**
 * What is wrong with a case, or null.
 *   vsBase     time / the base version's time
 *   vsFastest  time / the time of the fastest version recorded in the base
 *   moved      whether this checkout records another fastest version
 */
export function verdict({ vsBase, vsFastest = 1, moved = false }) {
  const x = (v) => `x${v.toFixed(3)}`;
  if (vsBase > LIMIT) return `takes ${x(vsBase)} the time of the base version (limit x${LIMIT})`;
  if (moved && vsFastest > 1) return `fastest.json names a new version, but this one takes ${x(vsFastest)} the time of the one it replaces`;
  if (vsFastest > LIMIT) return `takes ${x(vsFastest)} the time of the fastest version (limit x${LIMIT}): small slowdowns have added up, or an accepted one was not recorded`;
  if (!moved && vsFastest < 1 / LIMIT) return `takes only ${x(vsFastest)} the time of the fastest version so far. Lock the gain in: commit web/, run npm run test:speed:fastest, and commit fastest.json`;
  return null;
}

// The rules that keep speed gains. fastest.json names the fastest version so
// far of each timed case, as a commit. It only moves to a faster one, so
// slowdowns too small for the comparison with the base cannot add up.
//
// The one exception is a trade: JavaScript may get slower when the same change
// makes frames faster, up to a ceiling.
import fs from 'node:fs';
import { CASES, LIMIT, allCases, compare, git, webTree } from './compare.mjs';

/**
 * JavaScript may never take over `limit` times what it took in `commit`. A
 * ratio, because the ms differ too much between machines: docs/speed-tests.md.
 */
export const CEILING = { commit: 'b13a4e8c76cf87f156028caf255f7a089cd74c70', limit: 1.4 };
export const CPU = CASES.find((c) => c.cpu).name;
const FRAMES = CASES.filter((c) => !c.cpu).map((c) => c.name);

export const FASTEST = new URL('fastest.json', import.meta.url);
export const readFastest = () => JSON.parse(fs.readFileSync(FASTEST));

/** fastest.json as it is in the base version, or this checkout's if the base has none. */
function baseFastest(base) {
  try {
    return JSON.parse(git('show', `${base}:tests/speed/fastest.json`));
  } catch {
    return readFastest();
  }
}

/** Whether frames got faster than the base version by over the limit, averaged over the resolutions. */
export const framesFaster = (vsBase) => FRAMES.reduce((a, n) => a * vsBase[n], 1) ** (1 / FRAMES.length) < 1 / LIMIT;

/**
 * What is wrong with a case, or null.
 *   vsBase     time / the base version's time
 *   vsFastest  time / the time of the fastest version recorded in the base
 *   moved      whether this checkout records another fastest version
 *   traded     JavaScript only: whether frames got faster in the same change
 *   vsCeiling  JavaScript only: time / the time of CEILING.commit
 */
export function verdict({ vsBase, vsFastest = 1, moved = false, traded = false, vsCeiling = 1 }) {
  const x = (v) => `x${v.toFixed(3)}`;
  const record = 'commit web/, run npm run test:speed:fastest, and commit fastest.json';
  if (vsCeiling > CEILING.limit) return `takes ${x(vsCeiling)} the time it took in ${CEILING.commit.slice(0, 7)}: over the ceiling of x${CEILING.limit}, however much faster frames got`;
  if (traded && Math.max(vsBase, vsFastest) > LIMIT) return moved ? null : `takes ${x(Math.max(vsBase, vsFastest))} the time it did, which is allowed because frames got faster. Record it: ${record}`;
  if (vsBase > LIMIT) return `takes ${x(vsBase)} the time of the base version (limit x${LIMIT})`;
  if (moved && !traded && vsFastest > 1) return `fastest.json names a new version, but this one takes ${x(vsFastest)} the time of the one it replaces`;
  if (vsFastest > LIMIT) return `takes ${x(vsFastest)} the time of the fastest version (limit x${LIMIT}): small slowdowns have added up, or an accepted one was not recorded`;
  if (!moved && vsFastest < 1 / LIMIT) return `takes only ${x(vsFastest)} the time of the fastest version so far. Lock the gain in: ${record}`;
  return null;
}

/** Time this checkout against the base, the fastest versions and the ceiling. Returns verdict()'s input for each case. */
export async function measure(base, { log = () => {} } = {}) {
  const before = baseFastest(base), now = readFastest();
  const moved = (name) => now[name] !== before[name];
  // A change that leaves the player alone is not to blame for a lag behind older versions.
  const changed = git('diff', '--name-only', base, '--', 'web') !== '';

  log('against the base version; ms on this machine, only the ratio counts');
  const vsBase = await compare(allCases(base), { log });

  const vsFastest = {}, commits = {};
  for (const { name } of CASES) {
    if (webTree(before[name]) === webTree(base)) vsFastest[name] = vsBase[name];
    else if (changed || moved(name)) commits[name] = before[name];
  }
  if (Object.keys(commits).length) {
    log('against the fastest version so far');
    Object.assign(vsFastest, await compare(commits, { log }));
  }

  let vsCeiling;
  if (webTree(CEILING.commit) === webTree(base)) vsCeiling = vsBase[CPU];
  else if (webTree(CEILING.commit) === webTree(before[CPU])) vsCeiling = vsFastest[CPU];
  else if (changed) {
    log(`against the JavaScript ceiling, x${CEILING.limit}`);
    vsCeiling = (await compare({ [CPU]: CEILING.commit }, { log }))[CPU];
  }

  return Object.fromEntries(CASES.map(({ name }) => [name, {
    vsBase: vsBase[name], vsFastest: vsFastest[name], moved: moved(name),
    ...(name === CPU && { traded: framesFaster(vsBase), vsCeiling }),
  }]));
}

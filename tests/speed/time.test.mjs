// This checkout against the version it started from, and against the fastest so far.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES, allCases, baseCommit, compare, git, webTree } from './compare.mjs';
import { baseFastest, readFastest, verdict } from './ratchet.mjs';

test('frames take no longer than in the base version and the fastest one', async (t) => {
  const log = (s) => t.diagnostic(s);
  const base = baseCommit(), before = baseFastest(base), now = readFastest();
  log('against the base version; ms on this machine, only the ratio counts');
  const vsBase = await compare(allCases(base), { log });

  // A change that leaves the player alone is not to blame for a lag behind the fastest version.
  const changed = git('diff', '--name-only', base, '--', 'web') !== '';
  const moved = (name) => now[name] !== before[name];
  const vsFastest = {}, commits = {};
  for (const { name } of CASES) {
    if (webTree(before[name]) === webTree(base)) vsFastest[name] = vsBase[name];
    else if (changed || moved(name)) commits[name] = before[name];
  }
  if (Object.keys(commits).length) {
    log('against the fastest version so far');
    Object.assign(vsFastest, await compare(commits, { log }));
  }

  const problems = CASES.map(({ name }) => [name, verdict({ vsBase: vsBase[name], vsFastest: vsFastest[name], moved: moved(name) })])
    .filter(([, problem]) => problem);
  assert.equal(problems.length, 0, problems.map(([name, problem]) => `${name} ${problem}`).join('\n'));
});

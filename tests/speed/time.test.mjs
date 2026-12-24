// This checkout against the version it started from, and against the fastest so far.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCommit } from './compare.mjs';
import { measure, verdict } from './ratchet.mjs';

test('frames take no longer than in the base version and the fastest one', async (t) => {
  const results = await measure(baseCommit(), { log: (s) => t.diagnostic(s) });
  const problems = Object.entries(results).map(([name, r]) => [name, verdict(r)]).filter(([, problem]) => problem);
  assert.equal(problems.length, 0, problems.map(([name, problem]) => `${name} ${problem}`).join('\n'));
});

// This checkout against the version it started from, timed side by side.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCommit, compare } from './compare.mjs';

test('frames take no longer than in the base version', async (t) => {
  const commit = baseCommit();
  t.diagnostic(`base ${commit.slice(0, 7)}; ms on this machine, only the ratio counts`);
  const results = await compare(commit, { log: (s) => t.diagnostic(s) });
  const slow = results.filter((r) => r.ratio > r.limit);
  assert.equal(slow.length, 0, slow.map((r) => `${r.name} takes x${r.ratio.toFixed(2)} the time of the base version (limit x${r.limit})`).join('\n'));
});

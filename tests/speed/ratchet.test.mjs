import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES } from './compare.mjs';
import { readFastest, verdict } from './ratchet.mjs';

test('fastest.json names a commit for every timed case', () => {
  const fastest = readFastest();
  assert.deepEqual(Object.keys(fastest).sort(), CASES.map((c) => c.name).sort());
  for (const commit of Object.values(fastest)) assert.match(commit, /^[0-9a-f]{40}$/);
});

test('the ratchet only turns one way', () => {
  assert.equal(verdict({ vsBase: 1.01, vsFastest: 1.015 }), null);
  assert.match(verdict({ vsBase: 1.03 }), /base version/);
  assert.match(verdict({ vsBase: 1.01, vsFastest: 1.03 }), /added up/);
  assert.match(verdict({ vsBase: 0.9, vsFastest: 0.9 }), /Lock the gain in/);
  assert.equal(verdict({ vsBase: 0.9, vsFastest: 0.9, moved: true }), null);
  assert.match(verdict({ vsBase: 1.01, vsFastest: 1.01, moved: true }), /it replaces/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES } from './compare.mjs';
import { CEILING, framesFaster, readFastest, verdict } from './ratchet.mjs';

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

test('JavaScript may get slower only in trade for faster frames, up to the ceiling', () => {
  const frames = (a, b, c) => framesFaster({ 'frame 960x540': a, 'frame 1080p': b, 'frame 4K': c, 'cpu 1080p': 1.3 });
  assert.equal(frames(0.6, 0.65, 0.7), true);
  assert.equal(frames(0.99, 1.0, 0.99), false);

  const slower = { vsBase: 1.3, vsFastest: 1.3, vsCeiling: 1.3 };
  assert.match(verdict(slower), /base version/);
  assert.match(verdict({ ...slower, traded: true }), /Record it/);
  assert.equal(verdict({ ...slower, traded: true, moved: true }), null);
  assert.match(verdict({ ...slower, traded: true, moved: true, vsCeiling: CEILING.limit + 0.01 }), /ceiling/);
  // a gain in frames does not hide a gain in JavaScript that is not recorded
  assert.match(verdict({ vsBase: 0.9, vsFastest: 0.9, traded: true }), /Lock the gain in/);
});

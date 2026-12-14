// 2026-12-14 (David): the word that rises over a gate when the GM switches its state.
import test from 'node:test';
import assert from 'node:assert/strict';
import './mocks.mjs';
const { gateStateWord } = await import('../module/attack-fx.mjs');

test('gate words: each state, and repaired when coming back from broken or burned', () => {
  assert.equal(gateStateWord('locked', 'open')[1], 'Gate locked');
  assert.equal(gateStateWord('open', 'locked')[1], 'Gate opened');
  assert.equal(gateStateWord('broken', 'locked')[1], 'Gate broken!');
  assert.equal(gateStateWord('burned', 'broken')[1], 'Gate burned!');
  assert.equal(gateStateWord('locked', 'broken')[1], 'Gate repaired');
  assert.equal(gateStateWord('open', 'burned')[1], 'Gate repaired');
});

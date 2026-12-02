// David, 2026-12-01: "resist" (vs enemy skills) and "no morale loss when allies rout" are gone from the game.
import test from 'node:test';
import assert from 'node:assert';
import { validateSpec, STATS, FLAGS } from '../module/battle/skill-spec.mjs';
test('resist and noRoutLoss are no longer part of the skill vocabulary', () => {
  assert.ok(!STATS.includes('resist'));
  assert.ok(!FLAGS.includes('noRoutLoss'));
  assert.ok(validateSpec({ mods: [{ stat: 'resist', value: 1 }] }, 'passive').length > 0);
  assert.ok(validateSpec({ flags: [{ flag: 'noRoutLoss' }] }, 'passive').length > 0);
});
test('zone of control (stopAdjacent, ignoreZoc) is gone (David, 2026-12-01)', () => {
  assert.ok(!FLAGS.includes('stopAdjacent') && !FLAGS.includes('ignoreZoc'));
});

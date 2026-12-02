// Conditions added mid-battle start from their own round (David, 2026-12-02).
import test from 'node:test';
import assert from 'node:assert';
import { evaluateObjectives, freshObjState } from '../module/battle/objectives.mjs';

const units = [{ id: 'p', side: 'player', status: 'active' }, { id: 'e', side: 'enemy', status: 'active' }];
test('seize added in round 6: a square seized in round 3 does not count, one seized in round 6 does', () => {
  const st = { ...freshObjState(), playerEnded: { '2,3': 3 }, roundsDone: 5 };
  const old = { victory: [{ id: 'a', type: 'seize', x: 2, y: 3 }], defeat: [] };
  const mid = { victory: [{ id: 'a', type: 'seize', x: 2, y: 3, fromRound: 6 }], defeat: [] };
  assert.ok(evaluateObjectives(old, units, st).victory[0].done, 'set up before the battle: counts');
  assert.ok(!evaluateObjectives(mid, units, st).victory[0].done, 'added in round 6: round 3 does not count');
  st.playerEnded['2,3'] = 6;
  assert.ok(evaluateObjectives(mid, units, st).victory[0].done);
  assert.ok(evaluateObjectives(old, units, { ...st, playerEnded: { '2,3': true } }).victory[0].done, 'older battles (true) still count');
});
test('survive / turn limit added in round 6 count rounds from round 6', () => {
  const o = { victory: [{ id: 's', type: 'survive', rounds: 3, fromRound: 6 }], defeat: [{ id: 't', type: 'turnLimit', rounds: 2, fromRound: 6 }] };
  let r = evaluateObjectives(o, units, { ...freshObjState(), roundsDone: 5 });
  assert.strictEqual(r.victory[0].n, 0); assert.ok(!r.defeat[0].triggered);
  r = evaluateObjectives(o, units, { ...freshObjState(), roundsDone: 7 });
  assert.strictEqual(r.victory[0].n, 2); assert.ok(r.defeat[0].triggered, 'two rounds (6 and 7) used up');
  assert.ok(!r.victory[0].done);
});

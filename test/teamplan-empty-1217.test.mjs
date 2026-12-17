// teamPlan crash (2026-12-17): with an Art of War 3+ tactician, a target that two partners already struck this round and
// nobody left to join made the combined-attack planner read can[0] of an empty list.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
test('combined-attack plan: partners already struck, nobody else can join', () => {
  const s = R.newState(); s.players.p1 = { name: 'A' }; s.map.cols = 12; s.map.rows = 8; s.map.tiles = {};
  s.library.unitTypes.push(inf);
  const add = (side, x, y) => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side, x, y, morale: 70, ...(side === 'player' ? { owner: 'p1' } : {}) })).unitId;
  const e = add('player', 5, 3), a1 = add('enemy', 4, 3), a2 = add('enemy', 6, 3), far = add('enemy', 11, 7);
  must(R.act(s, HOST, { type: 'startBattle' }));
  s.tactics.sides.enemy = { id: 't', name: 'T', aow: 3, kind: 'officer' };
  for (const id of [a1, a2]) { const u = R.unitById(s, id); u.round.activated = true; u.round.attacked = true; u.round.attackedId = e; }
  assert.doesNotThrow(() => AI.teamPlan(s, 'enemy'));
});

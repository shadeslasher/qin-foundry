// Pressing (David, 2026-12-17): a side that must rout every enemy attacks; a side well ahead presses to finish the battle.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
function setup(nP, nE, objectives) {
  const s = R.newState(); s.players.p1 = { name: 'A' }; s.map.cols = 14; s.map.rows = 10; s.map.tiles = {};
  s.library.unitTypes.push(inf);
  for (let i = 0; i < nP; i++) must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 1, y: i, morale: 70 }));
  for (let i = 0; i < nE; i++) must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 12, y: i, morale: 70 }));
  if (objectives) s.objectives = objectives;
  must(R.act(s, HOST, { type: 'startBattle' }));
  return s;
}
test('even armies: balanced; must rout every enemy: aggressive', () => {
  assert.strictEqual(AI.strategy(setup(4, 4), 'player').posture, 'balanced');
  assert.strictEqual(AI.strategy(setup(4, 4, { victory: [{ id: 'v', type: 'routAll' }], defeat: [], extraction: [] }), 'player').posture, 'aggressive');
});
test('well ahead: presses; behind: does not', () => {
  const s = setup(6, 3);
  assert.strictEqual(AI.strategy(s, 'player').posture, 'aggressive');
  assert.notStrictEqual(AI.strategy(s, 'enemy').posture, 'aggressive');
});
test('last stand: a hopeless side attacks, unless time is on its side', () => {
  const s = setup(1, 6); s.turn.round = 3;
  const S = AI.strategy(s, 'player');
  assert.ok(S.lastStand && S.posture === 'aggressive', S.posture);
  const t = setup(1, 6, { victory: [{ id: 'v', type: 'survive', rounds: 10 }], defeat: [], extraction: [] }); t.turn.round = 3;
  assert.ok(!AI.strategy(t, 'player').lastStand, 'surviving: keeps playing for time');
  const e = setup(6, 1, { victory: [], defeat: [{ id: 'd', type: 'turnLimit', rounds: 12 }], extraction: [] }); e.turn.round = 3;
  assert.ok(!AI.strategy(e, 'enemy').lastStand, 'the players are racing the clock: the enemy waits');
});

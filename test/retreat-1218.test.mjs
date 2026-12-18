// Retreat (David, 2026-12-18): AI units near breaking, with no officer near, under an unskilled tactician may break and run
// for their own map edge; at the edge they leave the battle (beaten for its goals, but they live on). Players' units never.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';
import { evaluateObjectives, freshObjState } from '../module/battle/objectives.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
function setup(aow) {
  const s = R.newState(); s.players.p1 = { name: 'A' }; s.map.cols = 16; s.map.rows = 8; s.map.tiles = {};
  s.library.unitTypes.push(inf);
  const p = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 2, y: 3, morale: 70 })).unitId;
  const e = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 11, y: 3, morale: 15 })).unitId;
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 13, y: 6, morale: 70 }));
  must(R.act(s, HOST, { type: 'startBattle' }));
  s.tactics.sides.enemy = { id: 't', name: 'T', aow, kind: 'officer' };
  return { s, p, e };
}
test('home edges: each side falls back to the edge nearest where it deployed', () => {
  const { s, p, e } = setup(0);
  assert.strictEqual(s.homeEdge.player, 'W'); assert.strictEqual(s.homeEdge.enemy, 'E');
  assert.strictEqual(R.toEdge(s, R.unitById(s, e)), 4);
});
test('who may retreat: near broken, no officer near, unskilled tactician; never at Art of War 3, never a player unit', () => {
  let n0 = 0, n3 = 0;
  for (let r = 1; r <= 60; r++) {
    const a = setup(0); a.s.turn.round = r; if (AI.willRetreat(a.s, R.unitById(a.s, a.e))) n0++;
    const b = setup(3); b.s.turn.round = r; if (AI.willRetreat(b.s, R.unitById(b.s, b.e))) n3++;
  }
  assert.ok(n0 >= 8 && n0 <= 30, 'about 30% at Art of War 0: ' + n0 + '/60');
  assert.strictEqual(n3, 0);
  const c = setup(0); const pu = R.unitById(c.s, c.p); pu.morale = 5; c.s.tactics.sides.player = { id: 't2', name: 'T2', aow: 0, kind: 'officer' };
  for (let r = 1; r <= 30; r++) { c.s.turn.round = r; assert.ok(!AI.willRetreat(c.s, pu)); }
  const d = setup(0); R.unitById(d.s, d.e).morale = 70; d.s.turn.round = 1; assert.ok(!AI.willRetreat(d.s, R.unitById(d.s, d.e)), 'steady units stay');
});
test('a retreating unit runs, cannot attack, leaves from its edge, and counts as beaten', () => {
  const { s, e } = setup(0);
  const u = R.unitById(s, e); u.retreating = true;
  s.turn.phase = 'officerless'; s.turn.activation = { unitId: e, step: 'move' }; u.round = { ...u.round, activated: true };
  // walk it out: each turn as far toward the east edge as it can go
  for (let i = 0; i < 4 && u.status === 'active'; i++) {
    s.turn.activation = { unitId: e, step: 'move' }; u.round.moved = false; u.round.attacked = false;
    let a = AI.nextAction(s, e, { level: 0 });
    let guard = 0;
    while (a && guard++ < 4) { const r = R.act(s, HOST, a); if (!r.ok) break; if (u.status !== 'active' || !s.turn.activation || s.turn.activation.unitId !== e) break; a = AI.nextAction(s, e, { level: 0 }); }
  }
  assert.strictEqual(u.status, 'escaped'); assert.ok(u.fled);
  const ev = evaluateObjectives({ victory: [{ id: 'v', type: 'routUnit', unitIds: [e] }], defeat: [] }, s.units.map(x => ({ id: x.id, side: x.side, status: x.status })), freshObjState());
  assert.ok(ev.victory[0].done, 'a unit that fled counts as routed');
});

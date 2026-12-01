// Objectives on objects bigger than a square (David, 2026-11-30).
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import { evaluateObjectives, freshObjState } from '../module/battle/objectives.mjs';

const fort = [[2, 2], [3, 2], [2, 3], [3, 3]];
const seize = { id: 'v1', type: 'seize', x: 2, y: 2, area: fort, areaType: 'fort' };

function battle() {
  const s = R.newState(); s.map.cols = 8; s.map.rows = 8; s.map.tiles = {};
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  for (const [x, y] of fort) s.map.tiles[x + ',' + y] = { terrain: 'plains', overlays: ['fort'] };
  s.library.unitTypes.push({ id: 'inf', name: 'inf', weapon: 'melee', move: 3, rangeMin: 1, rangeMax: 1, damage: 6, armor: 3, tier: 1, category: 'infantry' });
  s.objectives = { victory: [seize], defeat: [], extraction: [] };
  return s;
}
const add = (s, side, x, y) => R.unitById(s, R.act(s, { id: 'host', host: true }, { type: 'addUnit', typeId: 'inf', side, x, y }).unitId);

test('seizing a 2x2 fort: a unit inside with no enemy inside', () => {
  const s = battle();
  const p = add(s, 'player', 3, 3), e = add(s, 'enemy', 2, 2);
  R._trackEndOfTurn(s, p);
  assert.ok(!evaluateObjectives(s.objectives, s.units, s.objState).victory[0].done, 'an enemy is still inside');
  e.status = 'defeated';
  R._trackEndOfTurn(s, p);
  assert.ok(evaluateObjectives(s.objectives, s.units, s.objState).victory[0].done);
});

test('an ally counts for seizing', () => {
  const s = battle();
  const a = add(s, 'ally', 2, 3);
  R._trackEndOfTurn(s, a);
  assert.ok(evaluateObjectives(s.objectives, s.units, s.objState).victory[0].done);
});

test('burning a whole object: done once it has burned and nothing in it still burns', () => {
  const c = { id: 'b', type: 'burn', x: 2, y: 2, area: fort };
  const o = { victory: [c], defeat: [] };
  const st = freshObjState();
  assert.ok(!evaluateObjectives(o, [], st, { burnt: {}, fires: { '2,2': { left: 2 } } }).victory[0].done);
  assert.ok(!evaluateObjectives(o, [], st, { burnt: { '2,2': true }, fires: { '3,3': { left: 1 } } }).victory[0].done);
  assert.ok(evaluateObjectives(o, [], st, { burnt: { '2,2': true, '3,3': true }, fires: {} }).victory[0].done);
});

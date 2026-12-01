// City as a mapmaker overlay (2026-11-30): on import the battle rules still see a city square, with its ground kept.
import test from 'node:test';
import assert from 'node:assert';
import { encodeBattleMap, decodeTiles } from '../module/battle/battlemap.mjs';

test('a city overlay imports as city terrain with its ground', () => {
  const r = encodeBattleMap({ scene: { cols: 2, rows: 1, gridSize: 64 }, tiles: [{ x: 0, y: 0, terrain: 'steppe', overlays: ['city', 'road'] }, { x: 1, y: 0, terrain: 'plains' }] });
  assert.deepStrictEqual(r.unknown, []);
  const t = decodeTiles(r.data);
  assert.strictEqual(t['0,0'].terrain, 'city');
  assert.strictEqual(t['0,0'].ground, 'steppe');
  assert.deepStrictEqual(t['0,0'].overlays, ['road']);
  assert.strictEqual(t['1,0'].terrain, 'plains');
});

test('old maps with city terrain still import the same', () => {
  const r = encodeBattleMap({ scene: { cols: 1, rows: 1, gridSize: 64 }, tiles: [{ x: 0, y: 0, terrain: 'city' }] });
  assert.strictEqual(decodeTiles(r.data)['0,0'].terrain, 'city');
});

import * as R from '../module/battle/engine.mjs';
const HOST = { id: 'host', host: true };
function depotMap() {
  const s = R.newState(); s.map.cols = 6; s.map.rows = 4; s.map.tiles = {};
  for (let x = 0; x < 6; x++) for (let y = 0; y < 4; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) s.map.tiles[x + ',' + y] = { terrain: 'plains', overlays: ['supply-depot-large'] };
  s.map.tiles['4,1'] = { terrain: 'plains', overlays: ['supply-depot'] };
  return s;
}

test('fire on one square of a large supply depot takes the whole depot', () => {
  const s = depotMap();
  const r = R.act(s, HOST, { type: 'gmSetFire', x: 1, y: 1 }); assert.ok(r.ok, r.error);
  const f = s.siege?.fires || {};
  for (const k of ['1,1', '2,1', '1,2', '2,2']) assert.ok(f[k], 'burning ' + k);
  assert.ok(!f['4,1']);
});

test('supply depots heal slowly, never past full, and not while burning', () => {
  const s = depotMap();
  s.library.unitTypes.push({ id: 'inf', name: 'inf', weapon: 'melee', move: 3, rangeMin: 1, rangeMax: 1, damage: 6, armor: 3, tier: 1, category: 'infantry', health: 100 });
  const u = R.unitById(s, R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', x: 4, y: 1 }).unitId);
  u.maxMen = 100; u.men = 90;
  const tr = R.tileRules(s, 4, 1);
  assert.strictEqual(tr.healthTurn, 3);
  assert.strictEqual(tr.fireRes, 1);
  R._finishActivation(s, u); assert.strictEqual(u.men, 93);
  u.men = 99; R._finishActivation(s, u); assert.strictEqual(u.men, 100, 'never past full');
  s.siege = s.siege || {}; s.siege.fires = { '4,1': { left: 2 } }; u.men = 90; R._finishActivation(s, u); assert.strictEqual(u.men, 80, 'a burning depot burns at the full -10, no healing');
});

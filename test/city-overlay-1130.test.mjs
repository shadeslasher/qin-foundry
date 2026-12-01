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

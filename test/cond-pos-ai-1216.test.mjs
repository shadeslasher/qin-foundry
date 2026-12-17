// Conditional bonuses (David, 2026-12-17): the square-by-square weighing of 0.251-0.252 was reverted to the flat half;
// Zhou Yu's noTerrainPenalty flag stays.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as SK from '../module/battle/skills.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const RIVER = { mods: [{ stat: 'attack', value: 2, who: { side: 'allies', range: 4, self: true }, if: { nextToTerrain: ['river', 'ford'] } }] };
const HOLD = { mods: [{ stat: 'meleeDef', value: 3, who: { side: 'allies', range: 4, self: true }, if: { holding: true } }] };
function setup(passive) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 12; s.map.rows = 8; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 8; y++) s.map.tiles[x + ',' + y] = { terrain: x === 6 ? 'river' : 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push({ id: 'o', name: 'O', command: 3, fire: 3, skills: {}, passive: { effects: {} }, skill: null, battle: { passive, passiveName: 'P' } });
  const ids = [{ side: 'enemy', x: 3, y: 3, officerId: 'o' }, { side: 'enemy', x: 4, y: 4 }, { side: 'player', owner: 'p1', x: 10, y: 3 }]
    .map(u => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', morale: 80, ...u })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' }));
  return { s, ids };
}
test('conditional bonuses count a flat half wherever the unit stands (David, 2026-12-17: back to the original weighing)', () => {
  const { s, ids } = setup(RIVER); const u = R.unitById(s, ids[1]);
  const away = SK.skillWorthAt(s, u); u.x = 5; const bank = SK.skillWorthAt(s, u);
  assert.strictEqual(bank, away); assert.strictEqual(away, 1.5 * 2 * 0.5);
});
test('noTerrainPenalty: Zhou Yu\'s allies in a ford keep their defense (David, 2026-12-16)', () => {
  const P = { flags: [{ flag: 'noTerrainPenalty:ford', who: { side: 'allies', range: 4, self: true } }] };
  const { s, ids } = setup(P); s.map.tiles['4,4'] = { terrain: 'ford' }; const u = R.unitById(s, ids[1]);
  assert.strictEqual(SK.penaltyWaived(s, u, 4, 4), true);
  const plain = setup({ mods: [] }); plain.s.map.tiles['4,4'] = { terrain: 'ford' };
  assert.strictEqual(SK.penaltyWaived(plain.s, R.unitById(plain.s, plain.ids[1]), 4, 4), false);
});

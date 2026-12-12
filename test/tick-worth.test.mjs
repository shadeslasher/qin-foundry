// 2026-12-11 (David): the battle AI counts each-round heals and morale, and heal actives, where a unit stands —
// valued by what they would give that unit now (men up to full strength, morale up to 75).
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as SK from '../module/battle/skills.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1, category: 'infantry' };
const A4 = { side: 'allies', range: 4, self: true };

function setup(battle) {
  const off = { id: 'h', name: 'Test Healer', command: 3, fire: 3, skills: {}, passive: { effects: {} }, skill: null, battle, rank: 1, family: 'h' };
  if (battle.active) Object.assign(off, { hasA: true, skill: { name: 'A', text: '', moraleCost: 10, recharge: 6, perBattle: false, lastStand: false } });
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 14; s.map.rows = 6; s.map.tiles = {};
  for (let x = 0; x < 14; x++) for (let y = 0; y < 6; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(off);
  const add = (x, o = {}) => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x, y: 2, ...o })).unitId;
  const h = add(1, { officerId: 'h' }), near = add(4), far = add(8);
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 13, y: 2 }));
  return { s, U: (id) => R.unitById(s, id), h, near, far };
}

test('heal each round: worth the men it would regain, only in reach', () => {
  const { s, U, h, near, far } = setup({ passiveName: 'P', passive: { mods: [], triggers: [{ on: 'roundStart', do: [{ health: 5, who: A4 }] }] } });
  assert.strictEqual(SK.skillWorthAt(s, U(near)), 0, 'full strength: nothing to heal');
  U(near).men -= 3; U(far).men -= 20;
  assert.strictEqual(SK.skillWorthAt(s, U(near)), 3 * SK.TICK_W.health, 'only the 3 missing men');
  U(near).men -= 20;
  assert.strictEqual(SK.skillWorthAt(s, U(near)), 5 * SK.TICK_W.health, 'capped at the heal');
  assert.strictEqual(SK.skillWorthAt(s, U(far)), 0, 'out of reach');
  assert.strictEqual(SK.tickRange(s, U(h)), 4);
});

test('morale each round: worth up to 75; heal on allies at their turn start reaches by the trigger range', () => {
  const { s, U, near } = setup({ passiveName: 'P', passive: { mods: [], triggers: [{ on: 'roundStart', do: [{ morale: 3, who: A4 }] }] } });
  U(near).morale = 74; assert.strictEqual(SK.skillWorthAt(s, U(near)), 1 * SK.TICK_W.morale);
  U(near).morale = 40; assert.strictEqual(SK.skillWorthAt(s, U(near)), 3 * SK.TICK_W.morale);
  const t = setup({ passiveName: 'P', passive: { triggers: [{ on: 'alliesTurnStart', range: 2, do: [{ health: 5, who: { target: true } }] }] } });
  t.U(t.near).men -= 10; t.U(t.far).men -= 10;
  assert.strictEqual(SK.skillWorthAt(t.s, t.U(t.far)), 0);
  assert.strictEqual(SK.tickRange(t.s, t.U(t.h)), 2);
  t.U(t.near).x = 3; assert.strictEqual(SK.skillWorthAt(t.s, t.U(t.near)), 5 * SK.TICK_W.health, 'within 2 of the healer');
});

test('heal active: its area carries the heal for the AI', () => {
  const { s, U, h } = setup({ passiveName: 'P', passive: { mods: [] }, activeName: 'A', active: { do: [{ health: 10, who: A4 }] } });
  U(h).morale = 90;
  const areas = SK.readyActiveAreas(s, U(h));
  assert.strictEqual(areas.length, 1);
  assert.strictEqual(areas[0].heal, 10);
  assert.strictEqual(areas[0].range, 4);
});

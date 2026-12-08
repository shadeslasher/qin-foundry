// Gather, then fire (David, 2026-12-08): an officer with an ally-radius active holds while allies can still step into it.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const rally = (who) => ({ activeName: 'Rally', active: { do: [{ buff: { mods: [{ stat: 'command', value: 4 }] }, who, for: { rounds: 2 } }] } });
const officer = (id, battle) => ({ id, name: 'Officer ' + id, command: 3, fire: 2, skills: {}, passive: { effects: {} }, skill: { name: 'Rally', text: 'x', moraleCost: 10, recharge: 6 }, battle, hasA: true });
function setup(units, officers) {
  const s = R.newState();
  s.map.cols = 16; s.map.rows = 12; s.map.tiles = {};
  for (let x = 0; x < 16; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(...officers);
  const ids = units.map(u => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', ...(u.officerId ? { morale: 80 } : {}), ...u })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  return { s, u: (i) => R.unitById(s, ids[i]) };
}
// officer at (2,5); three allies 4–5 squares away (outside radius 2, within one move of it); enemy far off
const layout = [{ side: 'enemy', x: 2, y: 5, officerId: 'g' }, { side: 'enemy', x: 6, y: 5 }, { side: 'enemy', x: 2, y: 9 }, { side: 'enemy', x: 6, y: 3 }, { side: 'player', x: 15, y: 0 }];

test('an officer with an ally-radius active holds while allies can still step into it', () => {
  const { s, u } = setup(layout, [officer('g', rally({ side: 'allies', range: 2, self: true }))]);
  assert.strictEqual(AI.gatherFirst(s, u(0)), true);
  globalThis.__qinGatherOff = ['enemy'];
  try { assert.strictEqual(AI.gatherFirst(s, u(0)), false, 'switched off for that side'); } finally { delete globalThis.__qinGatherOff; }
});
test('no hold for a whole-army active, or once the allies have moved', () => {
  let { s, u } = setup(layout, [officer('g', rally({ side: 'allies', all: true, self: true }))]);
  assert.strictEqual(AI.gatherFirst(s, u(0)), false, 'whole army reaches everyone already');
  ({ s, u } = setup(layout, [officer('g', rally({ side: 'allies', range: 2, self: true }))]));
  for (const i of [1, 2, 3]) u(i).round.activated = true;
  assert.strictEqual(AI.gatherFirst(s, u(0)), false, 'nobody left to come');
});

test('a buff that only works on certain ground: no hold on open plains, a hold when there is such ground to step onto', () => {
  const fortBuff = { side: 'allies', range: 2, self: true, filter: { onTerrain: ['fort'] } };
  let { s, u } = setup(layout, [officer('g', rally(fortBuff))]);
  assert.strictEqual(AI.gatherFirst(s, u(0)), false, 'no fort within the radius');
  ({ s, u } = setup(layout, [officer('g', rally(fortBuff))]));
  for (const k of ['3,5', '3,6', '2,6', '3,4']) s.map.tiles[k] = { terrain: 'plains', overlays: ['fort'] };
  assert.strictEqual(AI.gatherFirst(s, u(0)), true, 'fort squares inside the radius that allies can reach');
});

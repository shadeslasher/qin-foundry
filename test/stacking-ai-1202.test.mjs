// Stacking passives (David, 2026-12-02): the AI knows what its officer's stacks are worth.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as SK from '../module/battle/skills.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const officer = (id, battle) => ({ id, name: 'Officer ' + id, command: 3, fire: 2, skills: {}, passive: { effects: {} }, skill: { name: 'Act', text: 'x', moraleCost: 10, recharge: 0 }, battle });
function setup(units, officers = []) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 12; s.map.rows = 12; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(...officers);
  const ids = units.map(u => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', owner: u.side === 'player' ? 'p1' : undefined, ...(u.officerId ? { morale: 80 } : {}), ...u })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  return { s, ids, u: (i) => R.unitById(s, ids[i]) };
}
const fortify = { passiveName: 'Fortify', passive: { mods: [{ stat: 'command', value: 1, per: 'fortify', max: 5, who: { side: 'allies', range: 5 } }],
  triggers: [{ on: 'turnEnd', do: [{ if: { moved: true }, who: { self: true }, then: [{ counter: 'fortify', set: 0 }], else: [{ counter: 'fortify', add: 1, max: 5 }] }] }] } };
const reckless = { passiveName: 'Reckless', passive: { mods: [{ stat: 'attack', value: 2, per: 'reckless', max: 5 }],
  triggers: [{ on: 'kill', do: [{ counter: 'reckless', add: 1, who: { self: true } }] }] } };

test('counterStakes: holding-still stacks are worth more the more allies they reach and the more are built', () => {
  const { s, u } = setup([{ side: 'player', x: 1, y: 1, officerId: 'f' }, { side: 'player', x: 2, y: 1 }, { side: 'player', x: 3, y: 1 }, { side: 'enemy', x: 10, y: 10 }], [officer('f', fortify)]);
  let [cs] = SK.counterStakes(s, u(0));
  assert.strictEqual(cs.counter, 'fortify'); assert.ok(cs.hold > 0); assert.strictEqual(cs.kill, 0);
  const one = cs.hold;
  u(0).fx.counters = { fortify: 2 };
  [cs] = SK.counterStakes(s, u(0));
  assert.ok(cs.hold > one, 'more stacks kept, more to lose');
});
test('counterStakes: kill stacks are worth one more stack until the cap', () => {
  const { s, u } = setup([{ side: 'player', x: 1, y: 1, officerId: 'r' }, { side: 'enemy', x: 10, y: 10 }], [officer('r', reckless)]);
  let [cs] = SK.counterStakes(s, u(0));
  assert.ok(cs.kill > 0); assert.strictEqual(cs.hold, 0);
  u(0).fx.counters = { reckless: 5 };
  [cs] = SK.counterStakes(s, u(0));
  assert.strictEqual(cs.kill, 0, 'at the cap a kill adds nothing');
});

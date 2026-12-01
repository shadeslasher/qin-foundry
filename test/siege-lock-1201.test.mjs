// Siege tab fixes (David, 2026-12-01): locking siege equipment returns what the players handed out;
// a placed catapult faces the enemy and can be turned 45° at a time.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
const P1 = { id: 'p1', host: false };
const P2 = { id: 'p2', host: false };
function must(res) { assert.ok(res.ok, res.error); return res; }
const type = (id, o) => Object.assign({ id, name: id, faction: 'X', tier: 1, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
  damage: 6, armor: 3, armorPen: 0, unitValue: 0, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
function field() {
  const s = R.newState(); s.players.p1 = { name: 'Alice' }; s.players.p2 = { name: 'Bob' };
  s.map.cols = 10; s.map.rows = 10; s.map.tiles = {};
  for (let x = 0; x < 10; x++) for (let y = 0; y < 10; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.deployZones = []; for (let x = 0; x <= 4; x++) for (let y = 0; y < 10; y++) s.deployZones.push(x + ',' + y);
  s.library.unitTypes.push(type('inf'));
  s.siegeStock = { p1: { ladders: 1, engine: 1, catapult: 2 }, p2: { ladders: 0, engine: 0, catapult: 0 } };
  return s;
}
const add = (s, o) => R.unitById(s, must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId);

test('locking siege equipment returns ladders, engines and catapults to stock', () => {
  const s = field();
  const a = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 0, y: 5 });
  const b = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 1, y: 5 });
  const foe = add(s, { typeId: 'inf', side: 'enemy', x: 8, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  must(R.act(s, HOST, { type: 'allowSiege', on: true }));
  must(R.act(s, P1, { type: 'assignSiege', unitId: a.id, kind: 'ladders' }));
  must(R.act(s, P1, { type: 'assignSiege', unitId: b.id, kind: 'engine' }));
  must(R.act(s, P1, { type: 'placeCatapult', x: 2, y: 2 }));
  must(R.act(s, HOST, { type: 'placeCatapult', x: 6, y: 6 })); // the GM's own
  foe.carry = 'ladders'; // the GM's units keep theirs
  must(R.act(s, HOST, { type: 'allowSiege', on: false }));
  assert.equal(a.carry, null); assert.equal(b.carry, null);
  assert.equal(foe.carry, 'ladders');
  assert.deepEqual(s.siege.catapults.map(c => c.owner), ['host']);
  assert.ok(!(s.map.tiles['2,2'].overlays || []).includes('catapult'), 'the catapult square is back as it was');
  assert.ok(s.map.tiles['6,6'].overlays.includes('catapult'));
  must(R.act(s, HOST, { type: 'allowSiege', on: true }));
  must(R.act(s, P1, { type: 'placeCatapult', x: 2, y: 2 })); // back in stock: can be placed again
  must(R.act(s, P1, { type: 'placeCatapult', x: 3, y: 3 }));
});

test('a placed catapult faces the enemy and turns 45° at a time', () => {
  const s = field();
  add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 0, y: 5 });
  add(s, { typeId: 'inf', side: 'enemy', x: 9, y: 2 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  must(R.act(s, HOST, { type: 'allowSiege', on: true }));
  must(R.act(s, P1, { type: 'placeCatapult', x: 2, y: 2 }));
  const c = s.siege.catapults[0];
  assert.equal(c.dir, 1, 'the enemy is due east');
  must(R.act(s, P1, { type: 'turnCatapult', x: 2, y: 2, step: 1 })); assert.equal(c.dir, 2);
  must(R.act(s, P1, { type: 'turnCatapult', x: 2, y: 2, step: -1 }));
  must(R.act(s, P1, { type: 'turnCatapult', x: 2, y: 2, step: -1 })); assert.equal(c.dir, 8, 'wraps round to north-east');
  assert.ok(!R.act(s, P2, { type: 'turnCatapult', x: 2, y: 2, step: 1 }).ok, 'not someone else\'s');
  assert.ok(!R.act(s, P1, { type: 'turnCatapult', x: 5, y: 5, step: 1 }).ok, 'no catapult there');
  must(R.act(s, HOST, { type: 'allowSiege', on: false }));
  must(R.act(s, HOST, { type: 'placeCatapult', x: 3, y: 3, owner: 'p1' }));
  assert.ok(!R.act(s, P1, { type: 'turnCatapult', x: 3, y: 3, step: 1 }).ok, 'locked: the player can\'t turn it');
  must(R.act(s, HOST, { type: 'turnCatapult', x: 3, y: 3, step: 1 }));
});

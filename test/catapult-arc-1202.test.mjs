// Catapult firing arcs (David, 2026-12-02): a catapult shoots only into the quarter circle it faces (12.5 squares in a
// straight line, within 45° of its facing), never next to it; outside the arc the crew makes its own attack. A crew turns its
// catapult 45° as its action for the turn.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res && res.ok !== false, res && res.error); return res; }
const bow = { id: 'bow', name: 'Bow', faction: 'X', tier: 2, category: 'infantry', weapon: 'ranged', skill: 'Gongshu', damage: 4, armor: 2, armorPen: 1, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 3 };
const inf = { ...bow, id: 'inf', name: 'Inf', weapon: 'melee', skill: 'Qiangshu', rangeMin: 1, rangeMax: 1 };
function setup(facingDeg) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 30; s.map.rows = 30; s.map.tiles = {};
  for (let x = 0; x < 30; x++) for (let y = 0; y < 30; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.map.tiles['10,10'] = { terrain: 'plains', overlays: ['catapult'], facingDeg };
  s.library.unitTypes.push(bow, inf);
  const a = must(R.act(s, HOST, { type: 'addUnit', typeId: 'bow', owner: 'p1', side: 'player', x: 10, y: 10 })).unitId;
  return { s, u: R.unitById(s, a) };
}

test('the arc: a quarter circle the catapult faces, not next to it', () => {
  const { s, u } = setup(0); // east
  const arc = (dx, dy) => R.inCatapultArc(s, u, 10 + dx, 10 + dy);
  assert.ok(arc(12, 0) && arc(12, 3) && arc(8, 8) && arc(2, 0), 'east, to the edge lines, out to 12.5');
  assert.ok(!arc(12, 4) && !arc(13, 0), 'past the circle');
  assert.ok(!arc(5, 6) && !arc(0, 5) && !arc(-5, 0), 'outside the slice');
  assert.ok(!arc(1, 0), 'not next to it');
  const ne = setup(315); // north-east
  assert.ok(R.inCatapultArc(ne.s, ne.u, 18, 2) && R.inCatapultArc(ne.s, ne.u, 10, 0) && !R.inCatapultArc(ne.s, ne.u, 20, 12));
});

test('outside the arc the crew uses its own attack, in its own range', () => {
  const { s, u } = setup(0);
  const east = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 18, y: 10 })).unitId;
  const west3 = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 7, y: 10 })).unitId;
  const west6 = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 4, y: 10 })).unitId;
  const next = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 11, y: 10 })).unitId;
  const ids = R.attackTargets(s, u).map(t => t.id);
  assert.ok(ids.includes(east), 'in the arc: a catapult shot at 8');
  assert.ok(ids.includes(west3), 'behind it, in its own range 3: its own attack');
  assert.ok(!ids.includes(west6), 'behind it, past its own range: nothing');
  assert.ok(ids.includes(next), 'next to it: its own attack (range 1-3)');
});

test('a crew turns its catapult 45° as its action, and the arc follows', () => {
  const { s, u } = setup(0);
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 10, y: 20 }));
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  s.turn.activation = { unitId: u.id, step: 'act', started: true, tilesMoved: 0, from: { x: 10, y: 10 } };
  assert.ok(R.actionMenu(s, u).turnCatapult);
  must(R.act(s, HOST, { type: 'turnCatapult', unitId: u.id, step: 1 }));
  assert.strictEqual(R.catapultDir(s, 10, 10), 2, 'south-east');
  assert.ok(u.round.attacked, 'it was the unit\'s action');
  assert.ok(R.inCatapultArc(s, u, 18, 18) && !R.inCatapultArc(s, u, 20, 5));
});

test('Siege Stones: a catapult shot ignores Shielded and Deflect; the crew\'s own shot does not', () => {
  const run = (onCat, traits) => {
    const { s, u } = setup(0);
    if (!onCat) s.map.tiles['10,10'] = { terrain: 'plains' };
    const d = R.unitById(s, must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 12, y: 10 })).unitId);
    d.traitTiers = traits;
    must(R.act(s, HOST, { type: 'startBattle' }));
    R.setRng(() => 0.5); must(R.act(s, HOST, { type: 'startRound' }));
    s.turn.activation = { unitId: u.id, step: 'act', started: true, tilesMoved: 0, from: { x: 10, y: 10 } };
    const n = s.log.length; must(R.act(s, HOST, { type: 'attack', unitId: u.id, targetId: d.id }));
    const r = s.log.slice(n).find(e => e.detail?.type === 'attack').detail.result;
    return { r, parts: r.defendRoll.parts.map(p => p[0]).join('|') };
  };
  const cat = run(true, { shielded: 4, deflect: 1 }), plain = run(true, {});
  assert.ok(cat.r.catapult && !/Shielded|Deflect/.test(cat.parts), 'no ranged defense from them');
  assert.strictEqual(cat.r.casualtiesDefender, plain.r.casualtiesDefender, 'and no casualty cuts');
  const own = run(false, { shielded: 4 });
  assert.ok(!own.r.catapult && /Shielded/.test(own.parts), 'an ordinary shot still meets the shield');
});

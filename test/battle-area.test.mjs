// The battle area (David, 2026-12-14): the area's edge is the map's edge for the battle — no moving, routing or
// targeting squares past it.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 4, rangeMin: 1, rangeMax: 1, category: 'infantry' };

function field(area) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 20; s.map.rows = 10; s.map.tiles = {};
  for (let x = 0; x < 20; x++) for (let y = 0; y < 10; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf);
  if (area) s.area = area;
  const u = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 5 })).unitId;
  return { s, u: R.unitById(s, u) };
}

test('battle area: squares past its edge are off the map', () => {
  const open = field(null), boxed = field({ x0: 4, y0: 2, x1: 8, y1: 7 });
  assert.ok(R.reachable(open.s, open.u, 4).has('10,5'), 'no area: the unit can walk east');
  const r = R.reachable(boxed.s, boxed.u, 4);
  assert.ok(r.has('8,5'), 'up to the edge');
  assert.ok(!r.has('9,5') && !r.has('3,5') && !r.has('6,1') && !r.has('6,8'), 'not past it');
  assert.ok(!R._inBounds(boxed.s, 9, 5) && R._inBounds(boxed.s, 8, 7));
  assert.ok(!R.act(boxed.s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 12, y: 5 }).ok, 'nothing can be put down outside it');
});

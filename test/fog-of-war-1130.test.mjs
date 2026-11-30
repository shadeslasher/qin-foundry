// Fog of war (David, 2026-11-30): unlimited, shared sight per side, blocked by forest, mountains, city walls,
// fortress towers and closed gates; units on a wall can be seen, units in forest or mountains only from next to them.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const ut = (id, o) => Object.assign({ id, name: id, faction: 'X', tier: 1, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
  damage: 6, armor: 3, armorPen: 0, unitValue: 0, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
function map(fog = true) {
  const s = R.newState(); s.map.cols = 12; s.map.rows = 10; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 10; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  for (let y = 0; y < 10; y++) s.map.tiles['6,' + y] = { terrain: 'plains', overlays: ['city-wall'] }; // a wall down x = 6
  s.map.tiles['8,8'] = { terrain: 'forest' };
  s.library.unitTypes.push(ut('inf'), ut('arch', { weapon: 'ranged', rangeMax: 8 }));
  s.fog = fog;
  return s;
}
const add = (s, o) => R.unitById(s, must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId);

test('the wall hides what is behind it, but not what stands on it', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 2 });
  const behind = add(s, { typeId: 'inf', side: 'enemy', x: 2, y: 2 });
  const onWall = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 4 });
  assert.ok(!R.visibleTo(s, behind, 'player'));
  assert.ok(R.visibleTo(s, onWall, 'player'));
  assert.ok(R.visibleTo(s, behind, 'enemy'), 'a side always sees its own units');
});

test('without fog everyone sees everything', () => {
  const s = map(false);
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 2 });
  assert.ok(R.visibleTo(s, add(s, { typeId: 'inf', side: 'enemy', x: 2, y: 2 }), 'player'));
});

test('sight is shared: an ally on the wall sees the inside for the players', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 2 });
  const behind = add(s, { typeId: 'inf', side: 'enemy', x: 2, y: 2 });
  assert.ok(!R.visibleTo(s, behind, 'player'));
  add(s, { typeId: 'inf', side: 'ally', x: 6, y: 8 });
  assert.ok(R.visibleTo(s, behind, 'player'), 'the ally on the wall sees over it');
});

test('a unit in forest is unseen except from next to it', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 8 });
  const lurker = add(s, { typeId: 'inf', side: 'enemy', x: 8, y: 8 });
  assert.ok(!R.visibleTo(s, lurker, 'player'));
  add(s, { typeId: 'inf', side: 'player', x: 9, y: 8 });
  assert.ok(R.visibleTo(s, lurker, 'player'));
});

test('a shooter can only target what its side sees, and is seen for the round after shooting', () => {
  const s = map();
  const a = add(s, { typeId: 'arch', side: 'player', x: 10, y: 8 });
  const lurker = add(s, { typeId: 'arch', side: 'enemy', x: 8, y: 8 });
  assert.ok(!R.attackTargets(s, a).some(d => d.id === lurker.id), 'unseen');
  assert.ok(R.attackTargets(s, lurker).some(d => d.id === a.id), 'the lurker sees out of the forest');
  s.turn.round = 3;
  R.resolveAttack(s, lurker, a, {});
  assert.ok(R.visibleTo(s, lurker, 'player'), 'it gave itself away');
  s.turn.round = 4;
  assert.ok(!R.visibleTo(s, lurker, 'player'), 'and is gone again next round');
});

test('fogSquares lists what a side sees', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 2 });
  const sq = R.fogSquares(s, 'player');
  assert.ok(sq.has('6,3') && sq.has('11,9'));
  assert.ok(!sq.has('3,3') && !sq.has('8,8'));
});

test('the AI does not know about enemies it cannot see, but remembers where they went', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'enemy', x: 10, y: 2 });
  const p = add(s, { typeId: 'inf', side: 'player', x: 9, y: 2 });
  s.turn.round = 1;
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', x: 9, y: 5 })); // any action notes sightings
  assert.ok(s.aiSeen.enemy[p.id], 'seen');
  p.x = 2; p.y = 2; // behind the wall now
  const S = AI.strategy(s, 'enemy');
  assert.ok(S.ghosts.some(g => g.x === 9 && g.y === 2), 'remembered where it was last seen');
});

test('a move through an unseen enemy stops short of it', () => {
  const s = map();
  const P1 = { id: 'p1', host: false };
  const p = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 11, y: 2 });
  const e = add(s, { typeId: 'inf', side: 'enemy', x: 9, y: 2 });
  e.hidden = true; // unseen (hiding works the same way as fog)
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: p.id }));
  must(R.act(s, P1, { type: 'move', unitId: p.id, x: 8, y: 2 }));
  assert.deepStrictEqual([p.x, p.y], [10, 2]);
  assert.ok(!e.hidden, 'and the enemy is found');
});

test('with nobody in sight and nothing remembered, the AI searches what it cannot see', () => {
  const s = map();
  add(s, { typeId: 'inf', side: 'enemy', x: 2, y: 2 });
  add(s, { typeId: 'inf', side: 'player', x: 10, y: 2 });
  const S = AI.strategy(s, 'enemy');
  assert.ok(S.search.length, 'search squares');
  assert.ok(S.search.every(p => !R.fogSquares(s, 'enemy').has(p.x + ',' + p.y)));
});

// City walls, ladders and siege equipment.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
const P1 = { id: 'p1', host: false };
function dice(values) { const q = values.slice(); R.setRng(() => (q.length ? q.shift() : 0) / 10 + 0.001); }
function must(res) { assert.ok(res.ok, res.error); return res; }
function unitType(id, o) {
  return Object.assign({ id, name: id, faction: 'X', tier: 1, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
    damage: 6, armor: 3, armorPen: 0, unitValue: 0, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
}
/** 14x14 plains; a walled city from (3,3) to (9,9): wall ring, a tower at (3,3), a gate at (6,9), paving inside. */
function city() {
  const s = R.newState(); s.players.p1 = { name: 'Alice' };
  s.map.cols = 14; s.map.rows = 14; s.map.tiles = {};
  for (let x = 0; x < 14; x++) for (let y = 0; y < 14; y++) {
    const ring = x >= 3 && x <= 9 && y >= 3 && y <= 9 && (x === 3 || x === 9 || y === 3 || y === 9);
    const inside = x > 3 && x < 9 && y > 3 && y < 9;
    s.map.tiles[x + ',' + y] = { terrain: inside ? 'paving' : 'plains', ...(ring ? { overlays: ['city-wall'] } : {}) };
  }
  s.map.tiles['3,3'].overlays = ['fortress-tower'];
  s.map.tiles['6,9'].overlays = ['city-gate'];
  s.siege = { ladders: [], dropped: [], gates: [{ id: 'g1', squares: [[6, 9]], owner: 'friendly', state: 'locked' }] };
  s.library.unitTypes.push(unitType('inf'), unitType('arch', { weapon: 'ranged', rangeMax: 3 }), unitType('cav', { category: 'cavalry', move: 5 }));
  return s;
}
const add = (s, o) => R.unitById(s, must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId);

test('inside the walls is worked out from the map', () => {
  const s = city();
  assert.ok(R.insideCity(s, 6, 6));
  assert.ok(!R.insideCity(s, 1, 1));
  assert.ok(!R.insideCity(s, 6, 9), 'the gate is part of the wall');
});

test('melee and walls: same level, the city inside, or a ladder from outside', () => {
  const s = city();
  const top = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 3 });     // on the north wall
  const out = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 2 });
  const inn = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 4 });
  const wallMate = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 7, y: 3 });
  assert.ok(!R.rangeOk(s, out, top), 'plains cannot attack the wall');
  assert.ok(!R.rangeOk(s, top, out), 'the wall cannot attack the plains');
  assert.ok(R.rangeOk(s, inn, top) && R.rangeOk(s, top, inn), 'city <-> wall');
  assert.ok(R.rangeOk(s, wallMate, top), 'wall <-> wall');
  s.siege.ladders = ['6,3'];
  assert.ok(R.rangeOk(s, out, top) && R.rangeOk(s, top, out), 'a ladder on that square opens it up');
});

test('ranged: shots from the ground stop at the wall; from the wall they carry on, with +1 range', () => {
  const s = city();
  const archer = add(s, { typeId: 'arch', side: 'player', owner: 'p1', x: 6, y: 1 });
  const onWall = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 3 });
  const behind = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 4 });
  assert.ok(R.rangeOk(s, archer, onWall), 'can shoot the wall without ladders');
  assert.ok(!R.rangeOk(s, archer, behind), 'but not past it');
  const wallArcher = add(s, { typeId: 'arch', side: 'enemy', x: 5, y: 9 });
  const far = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 13 });
  assert.ok(R.rangeOk(s, wallArcher, far), 'from the wall: range 3 + 1 reaches 4 out');
});

test('Place Ladder: needs ladders, a wall square next to it, ends the turn; the ladders are used', () => {
  const s = city();
  const u = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 2 });
  add(s, { typeId: 'inf', side: 'enemy', x: 12, y: 12 });
  u.carry = 'ladders';
  assert.strictEqual(R.movementOf(s, u), 3, 'carrying ladders: no movement penalty (David, 2026-11-04)');
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: u.id }));
  assert.ok(R.actionMenu(s, u).placeLadder);
  assert.ok(!R.act(s, P1, { type: 'placeLadder', unitId: u.id, x: 6, y: 9 }).ok, 'not a square next to it');
  must(R.act(s, P1, { type: 'placeLadder', unitId: u.id, x: 6, y: 3 }));
  assert.deepStrictEqual(s.siege.ladders, ['6,3']);
  assert.strictEqual(u.carry, null);
  assert.deepStrictEqual(s.siege.ladderInfo['6,3'], { dx: 0, dy: -1, by: u.name, round: 1 }, 'leans from the side it was set from (2026-12-02)');
  assert.ok(!s.turn.activation || s.turn.activation.unitId !== u.id, 'ends the turn');
});

test('climbing: all its movement, onto an empty laddered wall square; then it can still act', () => {
  const s = city();
  s.siege.ladders = ['6,3'];
  const u = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 2 });
  const foe = add(s, { typeId: 'inf', side: 'enemy', x: 7, y: 3 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: u.id }));
  const opts = R.moveOptions(s, u);
  assert.ok(opts.climb.has('6,3'));
  must(R.act(s, P1, { type: 'moveTo', unitId: u.id, x: 6, y: 3 }));
  assert.deepStrictEqual([u.x, u.y], [6, 3]);
  assert.strictEqual(s.turn.activation.step, 'act', 'movement over, actions remain');
  assert.ok(R.actionMenu(s, u).attack, 'can attack the defender beside it on the wall');
  // cavalry and units carrying equipment can't climb
  const s2 = city(); s2.siege.ladders = ['6,3'];
  const c = add(s2, { typeId: 'cav', side: 'player', owner: 'p1', x: 6, y: 2 });
  assert.strictEqual(R.climbTiles(s2, c).length, 0);
  const l = add(s2, { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 2 }); l.x = 6; l.y = 2; c.x = 1; c.y = 1;
  l.carry = 'engine';
  assert.strictEqual(R.climbTiles(s2, l).length, 0);
});

test('equipment: dropped by choice or when the unit falls; an empty-handed unit on it takes the Pick Up action', () => {
  const s = city();
  const a = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 1, y: 12 });
  const b = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 1, y: 10 });
  add(s, { typeId: 'inf', side: 'enemy', x: 12, y: 1 });
  a.carry = 'engine';
  assert.strictEqual(R.movementOf(s, a), 2, 'siege engine: movement -1 (David, 2026-11-04; was -2)');
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a.id }));
  must(R.act(s, P1, { type: 'dropEquipment', unitId: a.id }));
  assert.deepStrictEqual(s.siege.dropped, [{ x: 1, y: 12, kind: 'engine' }]);
  s.freeMovement = false;
  must(R.act(s, P1, { type: 'moveTo', unitId: a.id, x: 2, y: 12 }));
  must(R.act(s, P1, { type: 'endTurn', unitId: a.id }));
  must(R.act(s, HOST, { type: 'skipPrompt' })); // the enemy's turn
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: b.id }));
  must(R.act(s, P1, { type: 'moveTo', unitId: b.id, x: 1, y: 12 }));
  assert.ok(!b.carry, 'moving onto it is not enough');
  assert.ok(R.actionMenu(s, b).pickUp);
  must(R.act(s, P1, { type: 'pickUpEquipment', unitId: b.id }));
  assert.strictEqual(b.carry, 'engine');
  assert.ok(!s.turn.activation || s.turn.activation.unitId !== b.id, 'ends the turn');
  assert.strictEqual(s.siege.dropped.length, 0);
  // falling drops it
  b.men = 0; R.settle(s);
  assert.deepStrictEqual(s.siege.dropped, [{ x: 1, y: 12, kind: 'engine' }]);
});

test('units on the wall walk along it; gates cannot be entered', () => {
  const s = city();
  const u = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 3 });
  const reach = R.reachable(s, u, 4);
  assert.ok(reach.has('8,3') && reach.has('3,5'), 'along the wall and round the tower');
  assert.ok(reach.has('5,4'), 'down into the city');
  assert.ok(!reach.has('5,2'), 'not down to the outside');
  const c = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 5 });
  assert.ok(R.reachable(s, c, 2).has('6,3'), 'up onto the wall from inside');
  const g = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 10 });
  assert.ok(!R.reachable(s, g, 3).has('6,9'), 'the closed gate');
});

test('gates: locked gates hold no one; owners open them from either side, anyone from inside', () => {
  const s = city();
  const g = s.siege.gates[0];
  const friend = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 10 });
  const foeOut = add(s, { typeId: 'inf', side: 'enemy', x: 7, y: 10 });
  const foeIn = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 8 });
  add(s, { typeId: 'arch', side: 'enemy', x: 12, y: 12 });
  assert.ok(!R.reachable(s, friend, 3).has('6,9'));
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  // an enemy outside can't open a friendly gate
  foeOut.x = 5; foeOut.y = 10;
  s.turn.activation = { unitId: foeOut.id, step: 'move', started: true };
  assert.ok(!R.actionMenu(s, foeOut).openGate);
  assert.ok(!R.act(s, HOST, { type: 'openGate', unitId: foeOut.id }).ok);
  // ...but one inside the city can
  s.turn.activation = { unitId: foeIn.id, step: 'move', started: true };
  assert.ok(R.actionMenu(s, foeIn).openGate);
  must(R.act(s, HOST, { type: 'openGate', unitId: foeIn.id }));
  assert.strictEqual(g.state, 'open');
  foeIn.x = 7; foeIn.y = 7;
  assert.ok(R.reachable(s, friend, 3).has('6,9'), 'open: walk through');
  assert.ok(R.reachable(s, friend, 3).has('6,8'), 'and on into the city');
  // the gate takes no one onto it from above; it's ground level
  assert.ok(!R.isWallTop(s, 6, 9));
  // GM: burned gates are ruins
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', state: 'burned' }));
  assert.deepStrictEqual(R.tileRules(s, 6, 9).names, ['Plains', 'Ruins']);
});

test('gates and shots: a shut gate stops arrows, an open one lets them through', () => {
  const s = city();
  const archer = add(s, { typeId: 'arch', side: 'player', owner: 'p1', x: 6, y: 11 });
  const inside = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 8 });
  assert.ok(!R.rangeOk(s, archer, inside));
  s.siege.gates[0].state = 'open';
  assert.ok(R.rangeOk(s, archer, inside));
});

test('gates from the map file: double gates share one entry; older files pair gate squares', async () => {
  const B = await import('../module/battle/battlemap.mjs');
  const flag = { cols: 4, terrain: new Array(8).fill('plains'), overlays: { 1: ['city-gate'], 2: ['city-gate'], 6: ['city-gate'] }, extras: {}, structures: [] };
  const old = B.gatesFromMap(flag);
  assert.deepStrictEqual(old.map(g => g.squares), [[[1, 0], [2, 0]], [[2, 1]]]);
  assert.ok(old.every(g => g.owner === 'friendly' && g.state === 'locked'));
  flag.structures = [{ type: 'city-gate', size: 2, squares: [[1, 0], [2, 0]] }];
  assert.strictEqual(B.gatesFromMap(flag).length, 1);
});

test('attacking gates: only the other side, Yin/Yang + Command + damage off 80 health per square; at 0 it breaks open', () => {
  const s = city();
  const g = s.siege.gates[0];
  const foe = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 10 });        // damage 6, outside the friendly gate
  const friend = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 10 });
  add(s, { typeId: 'arch', side: 'enemy', x: 12, y: 12 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  friend.x = 6; friend.y = 8; // inside, next to the gate: its own side can't attack it
  s.turn.activation = { unitId: friend.id, step: 'move', started: true };
  assert.ok(!R.actionMenu(s, friend).attackGate, 'owners cannot attack their own gate');
  assert.ok(!R.act(s, HOST, { type: 'attackGate', unitId: friend.id }).ok);
  s.turn.activation = { unitId: foe.id, step: 'move', started: true };
  assert.ok(R.actionMenu(s, foe).attackGate);
  dice([9, 2]); // Yin/Yang 7
  must(R.act(s, HOST, { type: 'attackGate', unitId: foe.id }));
  assert.strictEqual(g.maxHp, 80);
  assert.strictEqual(g.hp, 80 - 13, '7 + damage 6');
  assert.ok(s.log.some(e => e.detail && e.detail.type === 'gateHit'));
  g.hp = 5; foe.round.attacked = false;
  s.turn.activation = { unitId: foe.id, step: 'move', started: true };
  dice([9, 2]); must(R.act(s, HOST, { type: 'attackGate', unitId: foe.id }));
  assert.strictEqual(g.hp, 0); assert.strictEqual(g.state, 'broken');
  assert.ok(R.reachable(s, foe, 3).has('6,9'), 'broken open: walk through');
  // GM repairs it by setting it back to locked
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', state: 'locked' }));
  assert.strictEqual(g.hp, 80);
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', owner: 'enemy' }));
  foe.round.attacked = false; s.turn.activation = { unitId: foe.id, step: 'move', started: true };
  assert.ok(!R.actionMenu(s, foe).attackGate, 'now it is their own gate');
});

test('stairs: units walk up from a stairs square onto the wall and back down; melee from the stairs reaches the wall', () => {
  const s = city();
  s.map.tiles['6,2'].overlays = ['stairs']; // outside the north wall
  const u = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 1 });
  assert.ok(R.reachable(s, u, 3).has('6,3'), 'up the stairs onto the wall');
  const top = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 8, y: 3 });
  assert.ok(R.reachable(s, top, 3).has('6,2'), 'down the stairs from the wall');
  assert.ok(!R.reachable(s, top, 3).has('8,2'), 'but not down the plain wall face');
  const foe = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 3 });
  const atStairs = add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 6, y: 2 });
  assert.ok(R.rangeOk(s, atStairs, foe) && R.rangeOk(s, foe, atStairs), 'stairs <-> wall melee');
});

test('catapults: a ranged unit on a catapult square bombards an enemy gate up to 12 squares away for its attack roll + Damage 10 + Pen 10; a siege engine doubles battering', () => {
  const s = city();
  s.map.tiles['6,13'].overlays = ['catapult'];
  const g = s.siege.gates[0];
  const gunner = add(s, { typeId: 'arch', side: 'enemy', x: 6, y: 13 });  // 4 squares from the gate (damage 6)
  const ram = add(s, { typeId: 'inf', side: 'enemy', x: 6, y: 10 });
  add(s, { typeId: 'inf', side: 'player', owner: 'p1', x: 12, y: 1 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  s.turn.activation = { unitId: gunner.id, step: 'move', started: true };
  assert.ok(R.actionMenu(s, gunner).attackGate, 'in range from the catapult');
  dice([9, 2]); must(R.act(s, HOST, { type: 'attackGate', unitId: gunner.id }));
  const hit = s.log.filter(e => e.detail?.type === 'gateHit').at(-1);
  const roll = Number(/catapult roll (-?\d+)/.exec(hit.text)[1]);
  assert.strictEqual(80 - g.hp, Math.min(80, roll + 24), 'roll + damage 12 + pen 12 (2026-12-02)');
  assert.ok(!/Command/.test(hit.text));
  g.hp = 53; // carry on as before
  ram.carry = 'engine';
  s.turn.activation = { unitId: ram.id, step: 'move', started: true };
  dice([9, 2]); must(R.act(s, HOST, { type: 'attackGate', unitId: ram.id }));
  assert.strictEqual(g.hp, 53 - 26, 'the siege engine doubles battering (7 + damage 6 + pen 0)');
  s.library.unitTypes.find(x => x.id === 'inf').armorPen = 3; // battering adds the unit's pen (David, 2026-11-20)
  delete ram.carry; ram.round.attacked = false; s.turn.activation = { unitId: ram.id, step: 'move', started: true }; const before = g.hp;
  dice([9, 2]); must(R.act(s, HOST, { type: 'attackGate', unitId: ram.id }));
  assert.strictEqual(before - g.hp, 7 + 6 + 3, 'Yin/Yang 7 + damage 6 + pen 3');
  s.library.unitTypes.find(x => x.id === 'inf').armorPen = 0;
  s.map.tiles['5,13'].overlays = ['catapult'];
  const foot = add(s, { typeId: 'inf', side: 'enemy', x: 5, y: 13 }); // melee units can't work a catapult
  s.turn.activation = { unitId: foot.id, step: 'move', started: true };
  assert.ok(!R.actionMenu(s, foot).attackGate, 'only ranged units use catapults');
  const far = add(s, { typeId: 'inf', side: 'enemy', x: 12, y: 13 }); // no catapult: only next to a gate
  s.turn.activation = { unitId: far.id, step: 'move', started: true };
  assert.ok(!R.actionMenu(s, far).attackGate);
});

test('cavalry can\'t pick up dropped siege equipment (David, 2026-12-02)', () => {
  const s = city();
  s.library.unitTypes.push({ ...s.library.unitTypes.find(t => t.id === 'inf'), id: 'cav1', category: 'cavalry', move: 5 });
  const c = add(s, { typeId: 'cav1', side: 'player', owner: 'p1', x: 6, y: 1 });
  add(s, { typeId: 'inf', side: 'enemy', x: 12, y: 12 });
  s.siege.dropped = [{ x: 6, y: 1, kind: 'ladders' }];
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'skipTactics' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: c.id }));
  assert.ok(!R.actionMenu(s, c).pickUp, 'no Pick Up for cavalry');
  assert.ok(!R.act(s, P1, { type: 'pickUpEquipment', unitId: c.id }).ok);
  assert.strictEqual(c.carry || null, null);
});

test('a gate that faces a way: the city behind it is inside even when it runs to the map edge (David, 2026-12-02)', () => {
  const s = R.newState(); s.players.p1 = { name: 'Alice' };
  s.map.cols = 10; s.map.rows = 8; s.map.tiles = {};
  for (let x = 0; x < 10; x++) for (let y = 0; y < 8; y++) s.map.tiles[x + ',' + y] = { terrain: x < 5 ? 'paving' : 'plains', ...(x === 5 ? { overlays: ['city-wall'] } : {}) };
  s.map.tiles['5,3'].overlays = ['city-gate']; s.map.tiles['5,4'].overlays = ['city-gate'];
  s.siege = { ladders: [], dropped: [], gates: [{ id: 'g1', squares: [[5, 3], [5, 4]], owner: 'enemy', state: 'locked' }] };
  assert.ok(!R.insideCity(s, 2, 2), 'without a facing: the city reaches the map edge, so nothing is inside');
  const t = { ...s, _inside: undefined, siege: { ...s.siege, gates: [{ ...s.siege.gates[0], facing: { dx: 1, dy: 0 } }] } };
  assert.ok(R.insideCity(t, 2, 2) && R.insideCity(t, 0, 7), 'facing east: everything west of the wall is inside');
  assert.ok(!R.insideCity(t, 8, 3), 'the open ground east of it is outside');
});

test('gates from the map keep their facing and a saved owner (David, 2026-12-02)', async () => {
  const { gatesFromMap } = await import('../module/battle/battlemap.mjs');
  const flag = { cols: 4, rows: 4, terrain: new Array(16).fill('plains'), overlays: { 5: ['city-gate'], 9: ['city-gate'] }, extras: {},
    structures: [{ type: 'city-gate', size: 2, squares: [[1, 1], [1, 2]], facing: { dir: 'E', dx: 1, dy: 0 } }] };
  const [g] = gatesFromMap(flag, { '1,1;1,2': 'enemy' });
  assert.deepStrictEqual(g.facing, { dx: 1, dy: 0 });
  assert.strictEqual(g.owner, 'enemy');
  assert.strictEqual(gatesFromMap(flag)[0].owner, 'friendly');
});

test('GM gate switches log the old state for the word over the gate; exact health (2026-12-14)', () => {
  const s = city(); const g = s.siege.gates.find(x => x.id === 'g1');
  const last = () => s.log.at(-1).detail;
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', state: 'open' }));
  assert.deepStrictEqual([last().gm, last().was, last().state], [true, 'locked', 'open']);
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', hp: 30 }));
  assert.strictEqual(g.hp, 30); assert.strictEqual(last().was, last().state, 'health only: no state change, no word');
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', hp: 0 }));
  assert.deepStrictEqual([g.state, last().was], ['broken', 'open'], '0 health breaks it');
  must(R.act(s, HOST, { type: 'setGate', gateId: 'g1', state: 'locked' }));
  assert.strictEqual(g.hp, g.maxHp, 'repaired');
});

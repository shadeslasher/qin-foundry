// The traits David moved into Battle traits on 2026-10-24 (Battle Sheets): Outrider, Trample, Stalwart, Shock Troop,
// Hold the Line, Zealot, Suppressing Fire, Repeating (two attacks at half casualties since 2026-11-29), Ambusher, Woodsmen, Scouts, Disciplined, Fanatic, Levy, Cowardly.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
const P1 = { id: 'p1', host: false };
function dice(values) { const q = values.slice(); R.setRng(() => (q.length ? q.shift() : 0) / 10 + 0.001); }
function must(res) { assert.ok(res.ok, res.error); return res; }
function setup() { const s = R.newState(); s.players.p1 = { name: 'Alice' }; return s; }
function add(s, o) { return must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId; }
function unitType(id, o) {
  return Object.assign({ id, name: id, faction: 'X', tier: 1, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
    damage: 6, armor: 3, armorPen: 0, unitValue: 0, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
}
function plains(s, special = {}) {
  s.map.cols = 12; s.map.rows = 12; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  Object.assign(s.map.tiles, special);
}
/** Player unit at (5,5) attacks an enemy at (5,4). setupFn(a, d, s) runs before the battle starts. */
function duel(aType, dType, rolls, setupFn, extra = [], beforeAttack) {
  const s = setup();
  s.library.unitTypes.push(aType, dType, ...extra.map(e => e.type));
  const a = add(s, { typeId: aType.id, side: 'player', owner: 'p1', x: 5, y: 5 });
  const d = add(s, { typeId: dType.id, side: 'enemy', x: 5, y: 4 });
  for (const e of extra) e.id = add(s, { typeId: e.type.id, side: e.side, x: e.x, y: e.y, owner: e.side === 'player' ? 'p1' : undefined });
  if (setupFn) setupFn(R.unitById(s, a), R.unitById(s, d), s);
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  if (beforeAttack) beforeAttack(R.unitById(s, a), R.unitById(s, d), s);
  dice(rolls);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  return { s, A: R.unitById(s, a), D: R.unitById(s, d), r };
}
const part = (roll, re) => roll.parts.filter(([l]) => re.test(l)).reduce((t, [, v]) => t + v, 0);
const traits = (o) => (u) => { u.traitTiers = o; };
const rollOf = (s, u, role, other, extra = {}) => R.buildRoll(s, u, role, Object.assign(role === 'attacker' ? { attacker: u, defender: other } : { attacker: other, defender: u }, { ranged: false }, extra));

test('Shock Troop: Attack +2/+4/+6 on the unit\'s first attack of the battle only', () => {
  const { s, A, D, r } = duel(unitType('a'), unitType('d'), [3, 0, 0, 0], traits({ 'shock troop': 3 }));
  assert.strictEqual(part(r.attackRoll, /^Shock Troop/), 6);
  assert.ok(A.fx.attackedOnce);
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Shock Troop/), 0, 'second attack: no bonus');
  const b = duel(unitType('a'), unitType('d'), [3, 0, 0, 0], traits({ 'shock troop': 1 }));
  assert.strictEqual(part(b.r.attackRoll, /^Shock Troop/), 2);
});

test('Ambusher: attacking from hiding gives Attack +4 instead of +2', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { ambush: true }), /hiding/), 2);
  A.traitTiers = { ambusher: 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { ambush: true }), /hiding/), 4);
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /hiding/), 0, 'not hidden: nothing');
});

test('Suppressing Fire: a hit gives the target Attack -2 until the end of its next turn (was -1 until 2026-11-30)', () => {
  const { s, A, D } = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d'), [9, 0, 0, 0], traits({ 'suppressing fire': 1 }));
  assert.ok(D.fx.suppressed);
  assert.strictEqual(part(rollOf(s, D, 'attacker', A), /^Suppressed/), -2);
  // a miss doesn't suppress
  const m = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d'), [0, 0, 9, 0], traits({ 'suppressing fire': 1 }));
  assert.ok(!m.D.fx.suppressed);
});

test('Suppressing Fire (2026-10-29; -2 since 2026-11-30; movement -1 since 2026-12-02): melee and ranged defense -2, movement -1 (min 1), Hold/Brace/Anti-Cavalry/Charge Reflection lost; result flags the animation', () => {
  const { s, A, D, r } = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d', { move: 4 }), [9, 0, 0, 0], traits({ 'suppressing fire': 1 }));
  assert.ok(r.suppressed, 'the attack result says it landed (UI plays the Suppressed animation)');
  assert.strictEqual(R.movementOf(s, D), 3, 'movement 4 - 1');
  assert.strictEqual(part(rollOf(s, D, 'defender', A), /^Suppressed: melee defense/), -2);
  assert.strictEqual(part(rollOf(s, D, 'defender', A, { ranged: true }), /^Suppressed: ranged defense/), -2, 'ranged defense too');
  D.round.holding = true; D.traitTiers = { brace: 1, 'anti-cavalry': 2, 'charge reflection': 1 };
  const cav = unitType('c', { category: 'cavalry' }); s.library.unitTypes.push(cav); A.typeId = 'c';
  const dr = rollOf(s, D, 'defender', A);
  assert.strictEqual(part(dr, /^Holding|^Brace|^Anti-Cavalry/), 0, 'no Hold, Brace or Anti-Cavalry while suppressed');
  delete D.fx.suppressed;
  assert.strictEqual(R.movementOf(s, D), 4, 'wears off');
  assert.ok(part(rollOf(s, D, 'defender', A), /^Holding/) > 0 && part(rollOf(s, D, 'defender', A), /^Anti-Cavalry/) > 0);
  // movement never below 1
  const slow = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d', { move: 1 }), [9, 0, 0, 0], traits({ 'suppressing fire': 1 }));
  assert.strictEqual(R.movementOf(slow.s, slow.D), 1, 'move 1 - 1 stays at 1');
  // only ranged attacks suppress
  const m = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ 'suppressing fire': 1 }));
  assert.ok(!m.D.fx.suppressed && !m.r.suppressed);
});

test('Hold the Line: a holding unit gives adjacent allied infantry Melee defense +1/+2 (not ranged, not cavalry)', () => {
  const s = setup();
  s.library.unitTypes.push(unitType('i'), unitType('c', { category: 'cavalry' }), unitType('e'));
  const H = R.unitById(s, add(s, { typeId: 'i', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const N = R.unitById(s, add(s, { typeId: 'i', side: 'player', owner: 'p1', x: 6, y: 5 }));
  const C = R.unitById(s, add(s, { typeId: 'c', side: 'player', owner: 'p1', x: 4, y: 5 }));
  const E = R.unitById(s, add(s, { typeId: 'e', side: 'enemy', x: 6, y: 4 }));
  H.traitTiers = { 'hold the line': 2 };
  assert.strictEqual(part(rollOf(s, N, 'defender', E), /^Hold the Line/), 0, 'only while holding');
  H.round.holding = true;
  assert.strictEqual(part(rollOf(s, N, 'defender', E), /^Hold the Line/), 2);
  assert.strictEqual(part(rollOf(s, N, 'defender', E, { ranged: true }), /^Hold the Line/), 0, 'melee only');
  assert.strictEqual(part(rollOf(s, C, 'defender', E), /^Hold the Line/), 0, 'infantry only');
  assert.strictEqual(part(rollOf(s, H, 'defender', E), /^Hold the Line/), 0, 'not itself');
});

test('Zealot: Command rolls +1/+2/+3 at 25 morale or less instead of the Demoralized -2', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5, morale: 20 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { zealot: 3 };
  const roll = rollOf(s, A, 'attacker', D);
  assert.strictEqual(part(roll, /^Zealot/), 3);
  assert.strictEqual(part(roll, /^Demoralized/), 0);
  A.morale = 60;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Zealot/), 0, 'only when low');
});

test('Repeating: two shots, each doing half its final casualties (rounded up); the second at any enemy in range, or skipped', () => {
  // attacker 9+2 = 11 vs 0: damage 6 + 11 = 17 - armor 3 = 14 casualties for a normal hit -> 7 per shot
  let { s, A, D, r } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ repeating: 1 }));
  assert.strictEqual(r.casualtiesDefender, 7);
  const ac = s.turn.activation;
  assert.strictEqual(ac.step, 'second'); assert.strictEqual(ac.second.kind, 'repeat'); assert.ok(ac.second.targets.includes(D.id));
  dice([9, 0, 0, 0]); must(R.act(s, P1, { type: 'secondAttack', unitId: A.id, targetId: D.id }));
  assert.strictEqual(D.men, 100 - 14, 'both shots at the same enemy');
  // the second shot at another enemy in range
  ({ s, A, D } = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d'), [9, 0, 0, 0], traits({ repeating: 1 }),
    [{ type: unitType('e'), side: 'enemy', x: 6, y: 4 }]));
  const other = s.units.find(u => u.typeId === 'e');
  assert.ok(s.turn.activation.second.targets.includes(other.id));
  dice([9, 0, 0, 0]); must(R.act(s, P1, { type: 'secondAttack', unitId: A.id, targetId: other.id }));
  assert.ok(other.men < 100 && D.men < 100, 'one shot each');
  // skipping: no second shot
  ({ s, A, D } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ repeating: 1 })));
  must(R.act(s, P1, { type: 'secondAttack', unitId: A.id }));
  assert.strictEqual(D.men, 100 - 7);
});

test('Repeating+: three shots at half casualties; skipping one ends the volley (David, 2026-11-30)', () => {
  let { s, A, D } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ repeating: 2 }));
  assert.strictEqual(D.men, 100 - 7);
  dice([9, 0, 0, 0]); must(R.act(s, P1, { type: 'secondAttack', unitId: A.id, targetId: D.id }));
  assert.strictEqual(s.turn.activation.step, 'second', 'a third shot is offered');
  dice([9, 0, 0, 0]); must(R.act(s, P1, { type: 'secondAttack', unitId: A.id, targetId: D.id }));
  assert.strictEqual(D.men, 100 - 21, 'three shots of 7');
  assert.ok(!s.turn.activation || s.turn.activation.step !== 'second', 'no fourth');
  ({ s, A, D } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ repeating: 2 })));
  must(R.act(s, P1, { type: 'secondAttack', unitId: A.id }));
  assert.ok(!s.turn.activation || s.turn.activation.step !== 'second', 'skipped: the volley ends');
  assert.strictEqual(D.men, 100 - 7);
});

test('Trample: a winning charge against infantry costs the defender 5 more morale', () => {
  const s = setup();
  s.library.unitTypes.push(unitType('cav', { category: 'cavalry', move: 5 }), unitType('inf'));
  const c = add(s, { typeId: 'cav', side: 'player', owner: 'p1', x: 5, y: 9 });
  const d = add(s, { typeId: 'inf', side: 'enemy', x: 5, y: 4 });
  const C = R.unitById(s, c), D = R.unitById(s, d);
  C.traitTiers = { trample: 1 };
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: c }));
  must(R.act(s, P1, { type: 'moveTo', unitId: c, x: 5, y: 5 }));
  dice([9, 0, 0, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: c, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.ok(r.charge && r.winner === 'attacker');
  // base loss = diff - 1, +5 Trample
  assert.strictEqual(r.moraleLoss, r.diff - 1 + 5);
  assert.strictEqual(D.morale, Math.max(0, 50 - r.moraleLoss - r.casualtyMorale.defender));
});

test('Cowardly: rear attacks cause double morale loss; Disciplined no longer halves morale loss (it raises starting morale instead)', () => {
  // rear: the defender faces away (north), the attacker comes from the south
  let { r } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { cowardly: 1 }; }, [], (a, d) => { d.facing = { dx: 0, dy: -1 }; });
  assert.ok(r.rear);
  assert.strictEqual(r.moraleLoss, (r.diff - 1) * 2);
  ({ r } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { cowardly: 1 }; }));
  assert.strictEqual(r.moraleLoss, r.diff - 1, 'not from the front');
  ({ r } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { disciplined: 1, fragile: 1 }; }));
  assert.strictEqual(r.moraleLoss, r.diff - 1 + 5, 'Fragile +5, no halving');
});

test('Fanatic: never surrenders at 0 morale, fights on (Demoralized) until destroyed', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const a = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5, morale: 10 });
  const A = R.unitById(s, a), D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { fanatic: 1 };
  must(R.act(s, HOST, { type: 'adjust', unitId: a, morale: -10 }));
  assert.strictEqual(A.morale, 0);
  assert.strictEqual(A.status, 'active');
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Demoralized/), -2);
  A.men = 0; R.settle(s);
  assert.strictEqual(A.status, 'defeated');
});

test('Stalwart: cannot be surrounded, so encirclement costs it nothing', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('e'));
  const u = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5, morale: 70 });
  R.unitById(s, u).traitTiers = { stalwart: 1 };
  add(s, { typeId: 'e', side: 'enemy', x: 4, y: 5 });
  add(s, { typeId: 'e', side: 'enemy', x: 6, y: 5 });
  add(s, { typeId: 'e', side: 'enemy', x: 5, y: 4 });
  const last = add(s, { typeId: 'e', side: 'enemy', x: 9, y: 9 });
  must(R.act(s, HOST, { type: 'place', unitId: last, x: 5, y: 6 }));
  assert.strictEqual(R.unitById(s, u).morale, 70);
  assert.ok(!R.unitById(s, u).surrounded);
});

test('Woodsmen: forests cost no extra movement', () => {
  const s = setup(); plains(s, { '5,4': { terrain: 'forest' }, '5,3': { terrain: 'forest' } });
  s.library.unitTypes.push(unitType('w', { move: 2 }));
  const u = R.unitById(s, add(s, { typeId: 'w', side: 'player', owner: 'p1', x: 5, y: 5 }));
  assert.ok(!R.reachable(s, u, 2).has('5,3'), 'two forest squares cost 4 normally');
  u.traitTiers = { woodsmen: 1 };
  assert.strictEqual(R.reachable(s, u, 2).get('5,3'), 2);
});

test('Scouts (2026-10-30): reveal hidden enemies within 3 tiles', () => {
  const s = setup(); plains(s, { '5,2': { terrain: 'forest' } });
  s.library.unitTypes.push(unitType('sc', { move: 3 }), unitType('e'));
  const sc = add(s, { typeId: 'sc', side: 'player', owner: 'p1', x: 5, y: 8 });
  const e = add(s, { typeId: 'e', side: 'enemy', x: 5, y: 2 });
  const S = R.unitById(s, sc), E = R.unitById(s, e);
  S.traitTiers = { scouts: 1 };
  E.hidden = true;
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: sc }));
  must(R.act(s, P1, { type: 'moveTo', unitId: sc, x: 5, y: 6 }));
  assert.ok(E.hidden, '4 tiles away: still hidden');
  S.round.moved = false; s.turn.activation.step = 'move';
  must(R.act(s, P1, { type: 'moveTo', unitId: sc, x: 5, y: 5 }));
  assert.ok(!E.hidden, 'spotted from 3 tiles');
});

test('Stalk (2026-10-30): hides on plains and farmland, not on a road; others only hide in cover', () => {
  const s = setup(); plains(s, { '2,2': { terrain: 'farmland' }, '8,8': { terrain: 'plains', overlays: ['road'] } });
  s.library.unitTypes.push(unitType('st'));
  const a = add(s, { typeId: 'st', side: 'enemy', x: 2, y: 2 }), b = add(s, { typeId: 'st', side: 'enemy', x: 5, y: 5 }),
    c = add(s, { typeId: 'st', side: 'enemy', x: 8, y: 8 }), d = add(s, { typeId: 'st', side: 'enemy', x: 0, y: 0 });
  for (const id of [a, b, c]) R.unitById(s, id).traitTiers = { stalk: 1 };
  const H = (id) => R._hidesIn(s, R.unitById(s, id));
  assert.ok(H(a), 'farmland');
  assert.ok(H(b), 'plains');
  assert.ok(!H(c), 'road');
  assert.ok(!H(d), 'no Stalk: plains give no cover');
});

test('Outrider: after a normal move, ride on 1 tile (Outrider+ 2) instead of attacking; the turn then ends', () => {
  const s = setup(); plains(s);
  s.library.unitTypes.push(unitType('cav', { category: 'cavalry', move: 3 }), unitType('e'));
  const c = add(s, { typeId: 'cav', side: 'player', owner: 'p1', x: 2, y: 9 });
  add(s, { typeId: 'e', side: 'enemy', x: 10, y: 1 });
  const C = R.unitById(s, c);
  C.traitTiers = { outrider: 2 };
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: c }));
  assert.ok(!R.actionMenu(s, C).outrider, 'only after moving');
  must(R.act(s, P1, { type: 'moveTo', unitId: c, x: 2, y: 6 }));
  assert.ok(R.actionMenu(s, C).outrider);
  must(R.act(s, P1, { type: 'outrider', unitId: c }));
  const tiles = s.turn.activation.reposition.tiles.map(([x, y]) => x + ',' + y);
  assert.ok(tiles.includes('2,4') && !tiles.includes('2,3'), 'up to 2 tiles');
  must(R.act(s, P1, { type: 'reposition', unitId: c, x: 2, y: 4 }));
  assert.deepStrictEqual([C.x, C.y], [2, 4]);
  assert.ok(C.round.attacked, 'riding on replaces the attack');
  assert.ok(!s.turn.activation || s.turn.activation.unitId !== c, 'the turn ends');
});

// ---- Total War rebalance traits (David, 2026-10-25) ----
test('Evasion: ignores 25/40/55% of melee casualties (EX 70%), pen included, rounding the damage up; not against ranged attacks', () => {
  // attacker 9+2 = 11 vs 0: damage 6 + 11 = 17, pen 2, armor 3 -> 2 + 14 = 16; Evasion+ ignores 40%: 9.6 -> 10
  let { r } = duel(unitType('a', { armorPen: 2 }), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { evasion: 2 }; });
  assert.strictEqual(r.casualtiesDefender, 10);
  ({ r } = duel(unitType('a', { armorPen: 2 }), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { evasion: 3, 'evasion ex': 1 }; }));
  assert.strictEqual(r.casualtiesDefender, 5, 'Evasion EX: 16 x 0.3 = 4.8 -> 5');
  ({ r } = duel(unitType('a', { weapon: 'ranged', rangeMax: 3, armorPen: 2 }), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { evasion: 3 }; }));
  assert.strictEqual(r.casualtiesDefender, 16, 'a shot is not evaded');
  // the attacker evades the melee strike back too: defender wins 9 vs 2 (attacker bonus): dmg 6 + 7 = 13 - 3 armor = 10 -> Evasion 25%: 7.5 -> 8
  ({ r } = duel(unitType('a'), unitType('d'), [0, 0, 9, 0], (a, d) => { a.traitTiers = { evasion: 1 }; }));
  assert.strictEqual(r.casualtiesAttacker, 8);
  // Repeating: Evasion first (16 x 0.45 = 7.2 -> 8), then half of that on a shot (4)
  let D2; ({ D: D2 } = duel(unitType('a', { armorPen: 2 }), unitType('d'), [9, 0, 0, 0], (a, d) => { a.traitTiers = { repeating: 1 }; d.traitTiers = { evasion: 3 }; }));
  assert.strictEqual(D2.men, 100 - 4);
});

test('Disciplined: no longer halves morale loss, and the engine adds nothing at battle start (the sheet sets the resting morale)', () => {
  const { A } = duel(unitType('a'), unitType('d'), [3, 0, 0, 0], (a, d) => { a.traitTiers = { disciplined: 2 }; });
  assert.strictEqual(A.morale, 50);
  assert.strictEqual(R.disciplinedBonus(A), 10);
});

test('Charging Strike: Attack +2/+4/+6 when the unit moved 2 or more tiles before a melee attack', () => {
  const s = setup(); plains(s); s.library.unitTypes.push(unitType('a', { move: 4 }), unitType('d'));
  const a = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 8 }), d = add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 });
  R.unitById(s, a).traitTiers = { 'charging strike': 2 };
  must(R.act(s, HOST, { type: 'startBattle' })); dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'move', unitId: a, x: 5, y: 5 })); // 3 tiles
  dice([3, 0, 0, 0]); must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(part(r.attackRoll, /^Charging Strike/), 4);
  // one tile only: nothing
  const t = duel(unitType('a'), unitType('d'), [3, 0, 0, 0], traits({ 'charging strike': 3 }));
  assert.strictEqual(part(t.r.attackRoll, /^Charging Strike/), 0);
});

test('Deflect: ranged defense +2 on the shots it covers (2026-11-30), nothing in melee; ranged attacks taken are counted per round', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'), unitType('b', { weapon: 'ranged', rangeMax: 3 }));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const B = R.unitById(s, add(s, { typeId: 'b', side: 'player', owner: 'p1', x: 5, y: 7 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  D.traitTiers = { deflect: 3 };
  assert.strictEqual(part(rollOf(s, D, 'defender', A), /^Deflect/), 0);
  assert.strictEqual(part(rollOf(s, D, 'defender', B, { ranged: true }), /^Deflect/), 2);
  D.round.rangedTaken = 3; assert.strictEqual(part(rollOf(s, D, 'defender', B, { ranged: true }), /^Deflect/), 0, 'after the shots it covers');
  D.round.rangedTaken = 0;
  // the count comes from real attacks: a melee attack doesn't count as a ranged one
  const { D: D2 } = duel(unitType('a'), unitType('d'), [3, 0, 0, 0]);
  assert.strictEqual(D2.round.attacksTaken, 1);
  assert.strictEqual(D2.round.rangedTaken || 0, 0);
});

test('cavalry: Command +1 in melee against infantry, attacking or defending; not for shots', () => {
  const s = setup(); s.library.unitTypes.push(unitType('cav', { category: 'cavalry', move: 5 }), unitType('inf'), unitType('bow', { weapon: 'ranged', rangeMax: 3 }));
  const C = R.unitById(s, add(s, { typeId: 'cav', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const I = R.unitById(s, add(s, { typeId: 'inf', side: 'enemy', x: 5, y: 4 }));
  const B = R.unitById(s, add(s, { typeId: 'bow', side: 'enemy', x: 5, y: 7 }));
  assert.strictEqual(part(rollOf(s, C, 'attacker', I), /^Cavalry vs infantry/), 1);
  assert.strictEqual(part(rollOf(s, C, 'defender', I), /^Cavalry vs infantry/), 1, 'defending too');
  assert.strictEqual(part(rollOf(s, I, 'attacker', C), /^Cavalry vs infantry/), 0, 'the infantry gets nothing');
  assert.strictEqual(part(rollOf(s, C, 'defender', B, { ranged: true }), /^Cavalry vs infantry/), 0, 'not against a shot');
  const C2 = R.unitById(s, add(s, { typeId: 'cav', side: 'enemy', x: 4, y: 5 }));
  assert.strictEqual(part(rollOf(s, C, 'attacker', C2), /^Cavalry vs infantry/), 0, 'not against cavalry');
});

// ---- Equipment (David, 2026-10-25) ----
test('Sharpened Weapons, Saddle, Reinforced Armor and War Drums in the rolls and casualties', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a', { category: 'cavalry' }), unitType('d'), unitType('i'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'sharpened weapons': 2, saddle: 3 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Sharpened Weapons/), 0, 'Sharpened Weapons is damage now, not Attack (2026-11-12)');
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Saddle/), 1);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Saddle\+: melee/), 1, 'Saddle+ and up: melee defense +1');
  assert.strictEqual(part(rollOf(s, A, 'defender', D, { ranged: true }), /^Saddle/), 0, 'not against shots');
  // Saddle is cavalry only (2026-11-12): an infantry unit carrying one gets nothing from it
  const I = R.unitById(s, add(s, { typeId: 'i', side: 'player', owner: 'p1', x: 3, y: 3 })); I.traitTiers = { saddle: 3 };
  assert.strictEqual(part(rollOf(s, I, 'attacker', D), /^Saddle/), 0);
  assert.strictEqual(R.movementOf(s, I), 3, 'no Saddle++ movement for infantry');
  assert.strictEqual(R.movementOf(s, A), 4, 'Saddle++ movement +1 for cavalry');
  // War Drums: an ally's drums within 2 tiles give +1 to every roll; ++ within 3 gives +2
  const B = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 7, y: 5 }));
  B.traitTiers = { 'war drums': 1 };
  assert.strictEqual(R.warDrumsBonus(s, A), 1);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^War Drums/), 1);
  assert.strictEqual(R.warDrumsBonus(s, D), 0, 'enemies get nothing');
  B.x = 8; assert.strictEqual(R.warDrumsBonus(s, A), 0, 'out of reach at 3 tiles');
  B.traitTiers = { 'war drums': 3 }; assert.strictEqual(R.warDrumsBonus(s, A), 2, 'War Drums++ reaches 3 tiles, +2');
  // Reinforced Armor+: 2 more armor against the hit. attacker 9+2 = 11 vs 0: 17 dmg - (3+2) = 12
  const { r } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], (a, d) => { d.traitTiers = { 'reinforced armor': 2 }; });
  assert.strictEqual(r.casualtiesDefender, 12);
  // Sharpened Weapons++: damage +3. 6 + 3 + 11 margin = 20 - armor 3 = 17
  const sw = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], (a) => { a.traitTiers = { 'sharpened weapons': 3 }; });
  assert.strictEqual(sw.r.casualtiesDefender, 17);
});

test('Rallying Banner: adjacent allies gain 2/4/6 morale when the carrier ends its turn', () => {
  const s = setup(); plains(s); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const c = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 });
  const b = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 6, y: 5 });
  const far = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 8, y: 5 });
  const e = add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 });
  R.unitById(s, c).traitTiers = { 'rallying banner': 2 };   // Banner+: 4
  must(R.act(s, HOST, { type: 'startBattle' })); dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: c }));
  must(R.act(s, P1, { type: 'endTurn', unitId: c }));
  assert.strictEqual(R.unitById(s, b).morale, 54, 'adjacent ally +4');
  assert.strictEqual(R.unitById(s, far).morale, 50, 'not adjacent');
  assert.strictEqual(R.unitById(s, e).morale, 50, 'enemy next to it gets nothing');
  assert.strictEqual(R.unitById(s, c).morale, 50, 'not the carrier itself');
});

test('War Horn: Reinvigorate gives an adjacent ally that has acted a fresh turn at once, then recharges a round', () => {
  const s = setup(); plains(s); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const h = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 });
  const b = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 6, y: 5 });
  const e = add(s, { typeId: 'd', side: 'enemy', x: 11, y: 11 });
  R.unitById(s, h).traitTiers = { 'war horn': 1 };
  must(R.act(s, HOST, { type: 'startBattle' })); dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: b }));
  must(R.act(s, P1, { type: 'endTurn', unitId: b }));
  assert.ok(R.unitById(s, b).round.activated);
  must(R.act(s, HOST, { type: 'begin', unitId: e })); must(R.act(s, HOST, { type: 'endTurn', unitId: e })); // the enemy's officer-less turn
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: h }));
  assert.ok(R.actionMenu(s, R.unitById(s, h)).reinvigorate, 'the horn is offered');
  must(R.act(s, P1, { type: 'reinvigorate', unitId: h, targetId: b }));
  assert.ok(R.unitById(s, h).round.activated, "the horn unit's turn is over");
  assert.strictEqual(s.turn.activation?.unitId, b, 'the ally is active again right away');
  assert.ok(!R.unitById(s, b).round.attacked && !R.unitById(s, b).round.moved);
  assert.ok(!R.hornReady(s, R.unitById(s, h)), 'recharging');
  const hu = R.unitById(s, h), r0 = s.turn.round;
  for (const [d, ok] of [[1, false], [3, false], [4, true]]) { s.turn.round = r0 + d; assert.strictEqual(R.hornReady(s, hu), ok, `round +${d}`); }
});

test('Splash Attack: other enemies next to the defender take 2 casualties (Splash Attack+ 4) when the attack lands', async () => {
  const R = await import('../module/battle/engine.mjs');
  const run = (tier) => {
    const s = R.newState();
    s.library.unitTypes = [{ id: 'x', name: 'X', tier: 4, category: 'ranged', weapon: 'ranged', skill: 'gongshu', damage: 30, armor: 0, armorPen: 5, move: 3, rangeMin: 1, rangeMax: 3, unitValue: 0, formations: ['none'] }];
    const mk = (id, side, x, y) => ({ id, typeId: 'x', officerId: null, name: id, side, x, y, men: 100, maxMen: 100, morale: 60, status: 'active', facing: null, formation: 'none', traitTiers: {}, fx: {}, mods: [], round: { activated: false, moved: false, attacked: false }, xp: 0, level: 1 });
    const A = mk('a', 'player', 5, 2), D = mk('d', 'enemy', 5, 5), N = mk('n', 'enemy', 6, 5), F = mk('f', 'player', 4, 5), Far = mk('far', 'enemy', 7, 5);
    A.traitTiers = { 'splash attack': tier };
    s.units = [A, D, N, F, Far];
    R.resolveAttack(s, A, D, { movedThisActivation: false, tilesMoved: 0 });
    return { D, N, F, Far };
  };
  const one = run(1);
  assert.ok(one.D.men < 100, 'the target is hit');
  assert.strictEqual(one.N.men, 98, 'adjacent enemy: 2');
  assert.strictEqual(one.F.men, 100, 'allies are spared');
  assert.strictEqual(one.Far.men, 100, 'not adjacent: nothing');
  assert.strictEqual(run(2).N.men, 96, 'Splash Attack+: 4');
});

test('Cutthroat: winning the contested roll, attacking or defending, gains 1 / 2 / 3 morale', async () => {
  const R = await import('../module/battle/engine.mjs');
  R.setRng(Math.random); // earlier tests leave the dice fixed
  const fight = (tier, who, rolls) => {
    const s = R.newState();
    s.library.unitTypes = [{ id: 'x', name: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'chuishu', damage: 0, armor: 50, armorPen: 0, move: 3, rangeMin: 1, rangeMax: 1, unitValue: 0, formations: ['none'] }];
    const mk = (id, side, x) => ({ id, typeId: 'x', officerId: null, name: id, side, x, y: 5, men: 100, maxMen: 100, morale: 50, status: 'active', facing: null, formation: 'none', traitTiers: {}, fx: {}, mods: [], round: { activated: false, moved: false, attacked: false }, xp: 0, level: 1 });
    const A = mk('a', 'player', 5), D = mk('d', 'enemy', 6); s.units = [A, D];
    (who === 'a' ? A : D).traitTiers = { cutthroat: tier };
    R._setDice?.(rolls);
    const r = R.resolveAttack(s, A, D, { movedThisActivation: false, tilesMoved: 0 });
    return { A, D, r };
  };
  for (const tier of [1, 2, 3]) {
    let won = false;
    for (let i = 0; i < 200 && !won; i++) {
      const { A, r } = fight(tier, 'a');
      if (r.winner === 'attacker') { assert.strictEqual(A.morale, 50 + tier); won = true; }
    }
    assert.ok(won, 'the attacker won at least once in 200 tries');
  }
  let ok = false;
  for (let i = 0; i < 400 && !ok; i++) { const { D, r } = fight(2, 'd'); if (r.winner === 'defender') { assert.ok(D.morale >= 50 + 2 - 0, 'defender gains too'); ok = true; } }
  assert.ok(ok);
});

test('Misplaced Devotion: at 25 morale or less, no Demoralized; Attack +3, melee defense -3, ranged defense unchanged', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5, morale: 20 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'misplaced devotion': 1 };
  const atk = rollOf(s, A, 'attacker', D);
  assert.strictEqual(part(atk, /^Misplaced Devotion/), 3);
  assert.strictEqual(part(atk, /^Demoralized/), 0);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Misplaced Devotion/), -3);
  const shot = rollOf(s, A, 'defender', D, { ranged: true });
  assert.strictEqual(part(shot, /^Misplaced Devotion/), 0, 'ranged defense unchanged');
  assert.strictEqual(part(shot, /^Demoralized/), 0, 'and not Demoralized either');
  A.morale = 60;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Misplaced Devotion/), 0, 'only when low');
});

test('Ruthless Pursuit: Attack +2 against an enemy at 50 morale or less, only when attacking', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4, morale: 50 }));
  A.traitTiers = { 'ruthless pursuit': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Ruthless Pursuit/), 2);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Ruthless Pursuit/), 0, 'not when defending');
  D.morale = 51;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Ruthless Pursuit/), 0, 'not above 50');
});

test('Northern Steel: half morale loss from casualties; strength penalties still apply (2026-11-01)', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.men = 15; A.maxMen = 100;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^One soldier left/), -2, 'penalty without the trait');
  A.traitTiers = { 'northern steel': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^One soldier left/), -2, 'no longer ignored with Northern Steel');
  A.men = 30;
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Two soldiers left/), -1);
  A.fx = {}; A.men = 50;
  assert.strictEqual(R.checkpointMorale(A), 10, 'half checkpoint morale (2 checkpoints x 10 / 2)');
  D.fx = {}; D.men = 50; D.maxMen = 100;
  assert.strictEqual(R.checkpointMorale(D), 20, 'normal unit loses 10 per checkpoint (80% and 60% passed)');
});

test('Opportunists: Attack +2 against an enemy already next to another friendly unit, only when attacking', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 6 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { opportunists: 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Opportunists/), 0, 'no ally next to the enemy');
  add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 6, y: 4 });
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Opportunists/), 2);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Opportunists/), 0, 'not when defending');
});

test('Spear Crossbow: hybrid melee attacks take no Attack -2', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { hybrid: 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { hybridMelee: true }), /^Hybrid/), -2);
  A.traitTiers = { 'spear crossbow': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { hybridMelee: true }), /^Hybrid/), 0);
});

test('Ride Them Down: Attack +3 against an enemy at 25 morale or less, only when attacking', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4, morale: 25 }));
  A.traitTiers = { 'ride them down': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Ride Them Down/), 3);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Ride Them Down/), 0, 'not when defending');
  D.morale = 26;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Ride Them Down/), 0, 'not above 25');
});

test("Pretender's Guard: melee defense +2 next to an allied officer's unit; can't be surrounded", () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  const F = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 6, y: 5 }));
  A.traitTiers = { "pretender's guard": 1 };
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Pretender/), 0, 'ally has no officer');
  F.officerId = 'someone';
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Pretender/), 2);
  assert.strictEqual(part(rollOf(s, A, 'defender', D, { ranged: true }), /^Pretender/), 0, 'melee only');
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Pretender/), 0, 'not when attacking');
});

test('Pale Thunder: Attack +2 on a ranged attack; after firing, none until a charge, which gains +2', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'pale thunder': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { ranged: true }), /^Pale Thunder/), 2);
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { charge: true }), /^Pale Thunder/), 0, 'no charge bonus before a volley');
  A.fx = { paleFired: true };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { ranged: true }), /^Pale Thunder/), 0, 'spent after firing');
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { charge: true }), /^Pale Thunder/), 2);
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Pale Thunder/), 0, 'plain melee gets nothing');
  assert.strictEqual(part(rollOf(s, A, 'defender', D, { ranged: true }), /^Pale Thunder/), 0, 'not when defending');
});

test('Bonds of Brotherhood: Attack +2 against an enemy that attacked an allied unit this round', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const F = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 6, y: 4 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'bonds of brotherhood': 1 };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Bonds/), 0, 'enemy has attacked nobody');
  D.fx = { struck: { round: s.turn.round, hits: [{ id: A.id, side: 'player' }] } };
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Bonds/), 0, 'attacking this unit itself does not count');
  D.fx.struck.hits.push({ id: F.id, side: 'player' });
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Bonds/), 2);
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Bonds/), 0, 'not when defending');
  D.fx.struck.round = s.turn.round - 1;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Bonds/), 0, 'only this round');
});

test('Mountain Passes: melee and ranged defense +1 on a hill, forest, Trees or rocky ground; only when defending', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'mountain passes': 1 };
  s.map.tiles = s.map.tiles || {};
  s.map.tiles['5,5'] = { terrain: 'plains' };
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Mountain Passes/), 0, 'plains');
  for (const t of [{ terrain: 'forest' }, { terrain: 'rocky' }, { terrain: 'plains', overlays: ['hill'] }, { terrain: 'plains', overlays: ['trees'] }]) {
    s.map.tiles['5,5'] = t;
    assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Mountain Passes/), 1, JSON.stringify(t));
    assert.strictEqual(part(rollOf(s, A, 'defender', D, { ranged: true }), /^Mountain Passes/), 1, 'ranged too');
  }
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Mountain Passes/), 0, 'not when attacking');
});

test('Imperial Mandate: attack and defense +1 within 2 tiles of an allied Han or Imperial unit (Lu Zhi, 2026-11-02)', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a', { faction: 'lu-zhi' }), unitType('d'), unitType('h', { faction: 'han-empire' }), unitType('i', { faction: 'imperial' }), unitType('x', { faction: 'wei' }));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'imperial mandate': 1 };
  const X = R.unitById(s, add(s, { typeId: 'x', side: 'player', owner: 'p1', x: 6, y: 5 }));
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Imperial Mandate/), 0, 'a non-Han ally does not count');
  const H = R.unitById(s, add(s, { typeId: 'h', side: 'player', owner: 'p1', x: 7, y: 5 }));
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Imperial Mandate/), 1, 'Han ally 2 tiles away');
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Imperial Mandate/), 1, 'defense too');
  assert.strictEqual(part(rollOf(s, A, 'defender', D, { ranged: true }), /^Imperial Mandate/), 1, 'ranged defense too');
  H.x = 8;
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Imperial Mandate/), 0, '3 tiles: too far');
  const I = R.unitById(s, add(s, { typeId: 'i', side: 'player', owner: 'p1', x: 5, y: 6 }));
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Imperial Mandate/), 1, 'Imperial ally');
  I.side = 'enemy';
  assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Imperial Mandate/), 0, 'enemy Han units do not count');
});

test('Cornered Tiger: Attack +2 while below half health, only when attacking (Yan Baihu, 2026-11-02)', () => {
  const s = setup(); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const A = R.unitById(s, add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 }));
  A.traitTiers = { 'cornered tiger': 1 }; A.maxMen = 100;
  A.men = 50; assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Cornered Tiger/), 0, 'exactly half: no');
  A.men = 49; assert.strictEqual(part(rollOf(s, A, 'attacker', D), /^Cornered Tiger/), 2);
  assert.strictEqual(part(rollOf(s, A, 'attacker', D, { ranged: true }), /^Cornered Tiger/), 2, 'ranged attacks too');
  assert.strictEqual(part(rollOf(s, A, 'defender', D), /^Cornered Tiger/), 0, 'not when defending');
});

test('Deterrence: a unit hit by its ranged attack has Attack -2 on its next attack, then it is spent (Liu Chong, 2026-11-02)', () => {
  const bow = unitType('a', { weapon: 'ranged', rangeMax: 3 });
  const { s, A, D, r } = duel(bow, unitType('d', { armor: 0 }), [9, 0, 0, 0], traits({ deterrence: 1 }));
  assert.ok(r.casualtiesDefender > 0);
  assert.strictEqual(part(rollOf(s, D, 'attacker', A), /^Deterrence/), -2);
  assert.strictEqual(part(rollOf(s, D, 'defender', A), /^Deterrence/), 0, 'only its attacks');
  R.resolveAttack(s, D, A, { movedThisActivation: false, tilesMoved: 0 });
  assert.strictEqual(part(rollOf(s, D, 'attacker', A), /^Deterrence/), 0, 'spent after one attack');
  const melee = duel(unitType('m'), unitType('d', { armor: 0 }), [9, 0, 0, 0], traits({ deterrence: 1 }));
  assert.strictEqual(part(rollOf(melee.s, melee.D, 'attacker', melee.A), /^Deterrence/), 0, 'melee hits do not deter');
});

test('Jungle Warriors / + / ++: forest and marsh cost no extra movement; melee defense +1/+2/+3 there (Nanman, 2026-11-02)', () => {
  const s = setup(); plains(s, { '5,4': { terrain: 'forest' }, '5,3': { terrain: 'marsh' } });
  s.library.unitTypes.push(unitType('j', { move: 2 }), unitType('d'));
  const u = R.unitById(s, add(s, { typeId: 'j', side: 'player', owner: 'p1', x: 5, y: 5 }));
  const D = R.unitById(s, add(s, { typeId: 'd', side: 'enemy', x: 6, y: 4 }));
  assert.ok(!R.reachable(s, u, 2).has('5,3'), 'forest + marsh cost 5 normally');
  u.traitTiers = { 'jungle warriors': 1 };
  assert.strictEqual(R.reachable(s, u, 2).get('5,3'), 2);
  assert.strictEqual(part(rollOf(s, u, 'defender', D), /^Jungle Warriors/), 0, 'plains: no bonus');
  u.x = 5; u.y = 4;
  assert.strictEqual(part(rollOf(s, u, 'defender', D), /^Jungle Warriors/), 1, 'forest');
  u.traitTiers = { 'jungle warriors': 3 };
  assert.strictEqual(part(rollOf(s, u, 'defender', D), /^Jungle Warriors/), 3, '++');
  u.traitTiers = { 'jungle warriors': 2 }; u.y = 3;
  assert.strictEqual(part(rollOf(s, u, 'defender', D), /^Jungle Warriors/), 2, '+ in marsh');
  assert.strictEqual(part(rollOf(s, u, 'defender', D, { ranged: true }), /^Jungle Warriors/), 0, 'melee only');
  assert.strictEqual(part(rollOf(s, u, 'attacker', D), /^Jungle Warriors/), 0, 'only when attacked');
});

test('Colossal: loses at most 1 health to any one attack (War Elephants, 2026-11-03)', () => {
  const big = duel(unitType('a', { damage: 20 }), unitType('d', { armor: 0 }), [9, 0, 0, 0], (a, d) => { d.traitTiers = { colossal: 1 }; });
  assert.strictEqual(big.r.casualtiesDefender, 1);
  const plain = duel(unitType('a', { damage: 20 }), unitType('d', { armor: 0 }), [9, 0, 0, 0]);
  assert.ok(plain.r.casualtiesDefender > 1);
  const back = duel(unitType('a', { armor: 0 }), unitType('d', { damage: 20 }), [0, 0, 9, 0], (a) => { a.traitTiers = { colossal: 1 }; });
  assert.ok(back.r.casualtiesAttacker <= 1, 'strike back capped too');
});

test('Sharpened Weapons adds melee damage only, Fine Arrows ranged damage only (2026-11-12)', () => {
  const s = setup(); s.library.unitTypes.push(unitType('h', { weapon: 'ranged', rangeMax: 3, damage: 6 }));
  const U = R.unitById(s, add(s, { typeId: 'h', side: 'player', owner: 'p1', x: 5, y: 5 }));
  U.traitTiers = { 'sharpened weapons': 2, 'fine arrows': 3 };
  assert.strictEqual(R.damageValue(s, U, false), 8, 'melee: +2 from Sharpened Weapons+');
  assert.strictEqual(R.damageValue(s, U, true), 9, 'shooting: +3 from Fine Arrows++');
});

test('Rapid Reload: reloading in place of the move leaves the attack; after moving, reloading still ends the turn (David, 2026-11-30)', () => {
  const run = (tt, moveFirst) => {
    const s = setup(); plains(s);
    s.library.unitTypes.push(unitType('xb', { weapon: 'ranged', rangeMax: 3 }), unitType('d'));
    const a = add(s, { typeId: 'xb', side: 'player', owner: 'p1', x: 5, y: 7 }), d = add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 });
    const A = R.unitById(s, a); A.traitTiers = tt; A.fx = { ...(A.fx || {}), reload: 'empty' };
    must(R.act(s, HOST, { type: 'startBattle' })); dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    if (moveFirst) must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 6 }));
    must(R.act(s, P1, { type: 'reload', unitId: a }));
    return { s, a, d, ac: s.turn.activation };
  };
  let { s, a, d, ac } = run({ reload: 1, 'rapid reload': 1 }, false);
  assert.ok(ac && ac.unitId === a && ac.step === 'act', 'still its turn');
  assert.strictEqual(R.actionMenu(s, R.unitById(s, a)).attack, true);
  dice([9, 0, 0, 0]); must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  assert.ok(R.unitById(s, d).men < 100);
  ({ s, a, ac } = run({ reload: 1, 'rapid reload': 1 }, true));
  assert.ok(!ac || ac.unitId !== a, 'after a move, reloading ends the turn');
  ({ s, a, ac } = run({ reload: 1 }, false));
  assert.ok(!ac || ac.unitId !== a, 'without Rapid Reload, reloading ends the turn');
});

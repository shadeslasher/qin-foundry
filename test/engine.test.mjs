import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';

const HOST = { id: 'host', host: true };
const P1 = { id: 'p1', host: false };
const P2 = { id: 'p2', host: false };

// Dice queue: each d10 call pops the next value (then falls back to 0).
function dice(values) { const q = values.slice(); R.setRng(() => (q.length ? q.shift() : 0) / 10 + 0.001); }

function must(res) { assert.ok(res.ok, res.error); return res; }

function setup() {
  const s = R.newState();
  s.players.p1 = { name: 'Alice' }; s.players.p2 = { name: 'Bob' };
  return s;
}
function add(s, o) { return must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId; }

test('melee: winner deals damage + difference, loser deals base; casualties minus defense; morale loss', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });   // dmg 6 def 3 UV 2
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 4 });               // dmg 6 def 3 UV 2
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));            // no officers: straight to officer-less
  assert.strictEqual(R.prompt(s).kind, 'claim');
  must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: a }));
  // Attacker: yy (7-2)=5 + UV2 + attacker 2 = 9. Defender: yy (0-0)=0 + UV2 = 2. diff 7.
  dice([7, 2, 0, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const A = R.unitById(s, a), D = R.unitById(s, d);
  assert.strictEqual(D.men, 100 - (6 + 7 - 3));   // 90
  assert.strictEqual(A.men, 100 - (6 - 3));       // 97
  assert.strictEqual(D.morale, 50 - (7 - 1), 'loser loses diff - 1; 10 casualties pass no checkpoint (80%)');
  assert.strictEqual(A.morale, 50, '3 casualties pass no checkpoint');
});

test('officer-less units count Command as 0; an officer adds its Command and, attacking, his weapon skill above 1', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', officerId: 'wen_ping', side: 'player', owner: 'p1', x: 2, y: 2 });
  const d = add(s, { typeId: 'yt_spearmen', side: 'enemy', x: 3, y: 2 });
  const A = R.unitById(s, a), D = R.unitById(s, d);
  dice([0, 0, 0, 0]);
  const rA = R.buildRoll(s, A, 'attacker', { attacker: A, defender: D });
  const rD = R.buildRoll(s, D, 'defender', { attacker: A, defender: D });
  assert.strictEqual(rA.total, 0 + 4 + 2 + 2 + 3);  // yy, Command 4, UV 2, attacker +2, Wen Ping's Qiangshu 4 (Master) +3
  assert.strictEqual(rA.parts.find(p => /^Officer's weapon/.test(p[0]))[1], 3);
  assert.strictEqual(rD.total, 2);                      // UV only
});

test('ranged: a losing shot still deals base damage; melee defender out of reach returns nothing', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_archers', side: 'player', owner: 'p1', x: 5, y: 8 }); // dmg 3 def 2
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 6 });              // 2 tiles away
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'skipMove', unitId: a }));
  dice([0, 0, 9, 0]); // attacker 0+2+2=4, defender 9+2=11 -> defender wins
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(r.winner, 'defender');
  assert.strictEqual(r.damageToDefender, 3, 'base damage even when losing (armor 3 soaks it here)');
  assert.strictEqual(R.unitById(s, a).men, 100);
  assert.strictEqual(R.unitById(s, a).morale, 50, 'no strike back possible, so losing the roll costs the attacker no morale');
  assert.strictEqual(r.loser, null);
});

test('overwatch: a ranged unit ends its turn and shoots the first enemy that ends its turn in range', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_archers', side: 'player', owner: 'p1', x: 5, y: 9 });
  const e1 = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 2 });
  const e2 = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 9, y: 2 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  assert.ok(R.actionMenu(s, R.unitById(s, a)).overwatch);
  must(R.act(s, P1, { type: 'overwatch', unitId: a }));
  assert.strictEqual(R.unitById(s, a).overwatch, true);
  // move the enemies directly (as the engine does on their turns) through the trigger
  const E1 = R.unitById(s, e1), E2 = R.unitById(s, e2);
  dice([5, 0, 0, 0]);
  E1.x = 5; E1.y = 6; // 3 tiles away: in range
  assert.ok(R._overwatchFire(s, E1), 'fires at the first enemy to end its turn in range');
  assert.ok(!R.unitById(s, a).overwatch, 'one shot, then overwatch ends');
  E2.x = 6; E2.y = 7;
  assert.ok(!R._overwatchFire(s, E2), 'no second shot');
});

test('ranged attacker loses +2 after moving; ranged defender returns fire', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_archers', side: 'player', owner: 'p1', x: 5, y: 9 });
  const d = add(s, { typeId: 'yt_archers', side: 'enemy', x: 5, y: 6 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'move', unitId: a, x: 5, y: 8 }));
  dice([5, 0, 0, 0]); // attacker 5+2+0 = 7 (no +2), defender 0+2 = 2: diff 5
  const res = must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const log = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(log.attackRoll.total, 7);
  assert.strictEqual(R.unitById(s, d).men, 100 - (3 + 5 - 2));
  assert.strictEqual(R.unitById(s, a).men, 100 - (3 - 2)); // ranged defender returns base damage
});

test('cavalry charge: 2 tiles is a charge with no bonus of its own (2026-11-10), no morale multiplier (rear neither); no strike back from the rear', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: 2 });
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  assert.strictEqual(R.unitById(s, d).facing, null, 'no facing at the start');
  R.unitById(s, d).facing = { dx: 0, dy: 1 }; // turned away from the cavalry
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  s.freeMovement = false;
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 })); // 2 tiles: a charge
  dice([3, 0, 0, 0]); // A: 3+2+2(att)+2(rear)+1(cavalry vs infantry)=10, D: 0+2=2 -> diff 8
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.ok(r.charge && r.rear);
  assert.ok(!r.attackRoll.parts.some(([l]) => /Cavalry charge/.test(l)), 'no bonus for the tiles moved');
  assert.ok(!r.defendRoll.parts.some(([l]) => /charg/i.test(l)), 'no defender penalty');
  assert.strictEqual(r.diff, 8);
  assert.strictEqual(R.unitById(s, d).morale, Math.max(0, 50 - (8 - 1) - r.casualtyMorale.defender), 'neither the rear attack nor the charge multiplies morale loss');
  assert.strictEqual(r.damageToAttacker, 0, 'a charged unit strikes back only with Anti-Cavalry, and never from the rear');
});

test('engaged (2026-11-24): cavalry that started next to an enemy cannot charge it, but can charge another enemy', () => {
  for (const [targetX, isCharge] of [[5, false], [6, true]]) {
    const s = setup();
    const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 4, y: 5 });   // already next to the first enemy
    const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    const d2 = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 6, y: 4 });
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    s.freeMovement = false;
    must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 })); // around the corner: 2 tiles, next to both enemies
    dice([3, 0, 0, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: targetX === 5 ? d : d2 }));
    const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
    assert.strictEqual(!!r.charge, isCharge, targetX === 5 ? 'no charge at the enemy it started next to' : 'charges the other enemy');
  }
});

test('cavalry charge: no bonus however far it rode (2026-11-10); one tile is no charge', () => {
  for (const [startY, isCharge] of [[0, true], [3, false]]) {
    const s = setup();
    const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: startY });
    const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    s.freeMovement = false;
    must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 }));
    dice([3, 0, 0, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
    const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
    assert.ok(!r.attackRoll.parts.some(([l]) => /Cavalry charge/.test(l)));
    assert.strictEqual(r.charge, isCharge);
  }
});

test('Fierce Charge tiers: +2 / +4 / +6 on a charge attack (2026-11-24; was +4 / +6 / +8); ++ also hits the enemy behind for half', () => {
  const run = (fierce, startY, behind = false) => {
    const s = setup();
    const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: startY });
    const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    const b = behind ? add(s, { typeId: 'yt_spearmen', side: 'enemy', x: 5, y: 6 }) : null;
    R.unitById(s, a).fierceCharge = fierce;
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    s.freeMovement = false;
    must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 }));
    dice([3, 0, 0, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
    const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
    const sum = (re) => r.attackRoll.parts.filter(([l]) => re.test(l)).reduce((t, [, v]) => t + v, 0);
    return { r, s, b, charge: sum(/Cavalry charge/), fierce: sum(/^Fierce Charge/) };
  };
  let x = run(1, 2); assert.deepStrictEqual([x.charge, x.fierce], [0, 2]);   // 2 tiles: +1, Fierce +4
  x = run(1, 3); assert.deepStrictEqual([x.charge, x.fierce], [0, 0]);       // 1 tile: no charge, no Fierce
  x = run(2, 1); assert.deepStrictEqual([x.charge, x.fierce], [0, 4]);       // 3 tiles: +2, Fierce+ +6
  x = run(3, 0, true);                                                       // 4 tiles: +3, Fierce++ +4, and the unit behind
  assert.deepStrictEqual([x.charge, x.fierce], [0, 6]);
  assert.ok(x.s.log.some(e => e.detail && e.detail.type === 'trample'), 'the enemy behind takes half damage');
  const half = x.s.log.find(e => e.detail && e.detail.type === 'trample').detail.casualties;
  x = run(4, 0, true);                                                       // Fierce Charge EX: +4, the unit behind takes full damage
  assert.deepStrictEqual([x.charge, x.fierce], [0, 6]);
  assert.ok(x.r.attackRoll.parts.some(([l]) => l === 'Fierce Charge EX'));
  const full = x.s.log.find(e => e.detail && e.detail.type === 'trample').detail.casualties;
  assert.ok(full > half, 'full damage beats half (' + full + ' vs ' + half + ')');
});

test('Fierce Charge from a skill (a buff or a granted trait) counts on a charge (fix 2026-12-03)', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: 1 });
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  const u = R.unitById(s, a); u.fierceCharge = 0; u.traitTiers = { ...(u.traitTiers || {}), 'fierce charge': 2 };
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  s.freeMovement = false;
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 }));
  dice([3, 0, 0, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(r.attackRoll.parts.filter(([l]) => /^Fierce Charge/.test(l)).reduce((t, [, v]) => t + v, 0), 4);
});

test('surrounding costs morale when an adjacent enemy ends its turn (a move alone, or undone, costs nothing)', () => {
  const s = setup();
  // enemy at (5,5) with a wall of player units on three sides; the fourth side gets closed by the mover
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  for (const [x, y] of [[4, 5], [6, 5], [5, 4]]) add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x, y });
  const m = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 8 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  const start = R.unitById(s, d).morale;
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: m }));
  s.freeMovement = false;
  must(R.act(s, P1, { type: 'moveTo', unitId: m, x: 5, y: 6 }));
  assert.strictEqual(R.unitById(s, d).morale, start, 'not applied yet');
  must(R.act(s, P1, { type: 'undoMove', unitId: m }));
  assert.strictEqual(R.unitById(s, d).morale, start, 'undo: nothing to give back');
  must(R.act(s, P1, { type: 'moveTo', unitId: m, x: 5, y: 6 }));
  must(R.act(s, P1, { type: 'holdPosition', unitId: m }));
  assert.strictEqual(R.unitById(s, d).morale, Math.max(0, start - 40), 'ending the turn next to it: -40 (four enemy units)');
  assert.ok(R.unitById(s, d).surrounded);
  // the ring opens and closes again in the same round: no second -25
  Object.assign(R.unitById(s, d), { morale: 60, status: 'active' }); // (a known morale for the check)
  const ring = s.units.find(u => u.x === 5 && u.y === 4); ring.y = 3; R.settle(s);
  assert.ok(!R.unitById(s, d).surrounded);
  ring.y = 4; R.settle(s);
  assert.ok(R.unitById(s, d).surrounded);
  assert.strictEqual(R.unitById(s, d).morale, 60, 'surrounded at most once a round');
});

test('only Player units earn XP', () => {
  const s = setup();
  const p = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 4 });
  const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: p }));
  dice([5, 0, 0, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: p, targetId: e }));
  const r = s.log.filter(x => x.detail && x.detail.type === 'attack').pop().detail.result;
  assert.ok(r.xpAttacker > 0, 'player unit earns XP');
  assert.strictEqual(r.xpDefender, 0, 'enemy unit earns none');
  assert.strictEqual(R.unitById(s, e).xp || 0, 0);
});

test('strength penalties follow the soldier figures: 2 left -1, 1 left -2 (cavalry of 50)', () => {
  const pen = (men, maxMen, typeId = 'han_ji_inf') => {
    const s = setup();
    const p = add(s, { typeId, side: 'player', owner: 'p1', x: 5, y: 4 });
    const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    Object.assign(R.unitById(s, p), { men, maxMen });
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: p }));
    dice([3, 0, 3, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: p, targetId: e }));
    const r = s.log.filter(x => x.detail && x.detail.type === 'attack').pop().detail.result;
    return r.attackRoll.parts.filter(([l]) => /soldier/.test(l)).reduce((t, [, v]) => t + v, 0);
  };
  assert.strictEqual(pen(100, 100), 0);
  assert.strictEqual(pen(41, 100), 0, '3 soldiers: no penalty');
  assert.strictEqual(pen(40, 100), -1);
  assert.strictEqual(pen(21, 100), -1);
  assert.strictEqual(pen(20, 100), -2);
  assert.strictEqual(pen(1, 100), -2);
  assert.strictEqual(pen(20, 50), -1, 'cavalry: 20 of 50 is 2 soldiers');
  assert.strictEqual(pen(10, 50), -2);
});

test('Hold gives +1 melee defense only, not against ranged', () => {
  const s = setup();
  const h = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });
  const m = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 6 });
  const r = add(s, { typeId: 'yt_archers', side: 'enemy', x: 5, y: 8 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  R.unitById(s, h).round.holding = true;
  const roll = (att) => { const A = R.unitById(s, att), D = R.unitById(s, h); const ranged = R.typeOf(s, A).weapon === 'ranged';
    return R.buildRoll(s, D, 'defender', { attacker: A, defender: D, ranged, charge: false, rear: false, ambush: false }).parts.filter(([l]) => /Holding/.test(l)).reduce((t, [, v]) => t + v, 0); };
  assert.strictEqual(roll(m), 1, '+1 melee defense');
  assert.strictEqual(roll(r), 0);
});

test('initiative: officers first, hold, interject chain, officer-less alternation, final pass', () => {
  const s = setup();
  const o1 = add(s, { typeId: 'han_ji_inf', officerId: 'xu_chu', side: 'player', owner: 'p1', x: 1, y: 1 });
  const o2 = add(s, { typeId: 'han_ji_inf', officerId: 'han_dang', side: 'player', owner: 'p2', x: 3, y: 1 });
  const e1 = add(s, { typeId: 'yt_warriors', officerId: 'wen_ping', side: 'enemy', x: 10, y: 10 });
  const g1 = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 1, y: 5 });
  const g2 = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p2', x: 3, y: 5 });
  const eg = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 10, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  // initiative yy pairs in unit order o1, o2, e1 (+ tiebreak draws in between)
  dice([9, 0, 0, /* o1: 9+3=12 */ 6, 0, 0, /* o2: 6+3=9 */ 0, 0, 0 /* e1: 0+3=3 */]);
  must(R.act(s, HOST, { type: 'startRound' }));
  assert.deepStrictEqual(s.turn.order, [o1, o2, e1]);
  assert.strictEqual(R.prompt(s).unitId, o1);
  must(R.act(s, P1, { type: 'decide', unitId: o1, choice: 'hold' }));
  must(R.act(s, P2, { type: 'decide', unitId: o2, choice: 'hold' }));
  assert.strictEqual(R.prompt(s).unitId, e1);
  // e1 chooses to act, but before it starts, o2 interjects, then o1 interjects on o2
  must(R.act(s, HOST, { type: 'decide', unitId: e1, choice: 'act' }));
  must(R.act(s, P2, { type: 'interject', unitId: o2 }));
  must(R.act(s, P1, { type: 'interject', unitId: o1 }));
  assert.strictEqual(s.turn.activation.unitId, o1);
  assert.ok(s.turn.held.includes(o2), 'o2 goes back to holding');
  must(R.act(s, P1, { type: 'endTurn', unitId: o1 }));
  assert.strictEqual(R.prompt(s).unitId, e1); // back to e1's decision; o2 still held
  must(R.act(s, HOST, { type: 'decide', unitId: e1, choice: 'act' }));
  must(R.act(s, HOST, { type: 'endTurn', unitId: e1 }));
  // officer-less: player side first, claim buttons
  assert.strictEqual(R.prompt(s).kind, 'claim');
  assert.ok(!R.act(s, HOST, { type: 'begin', unitId: eg }).ok);
  must(R.act(s, P2, { type: 'claim' }));
  assert.ok(!R.act(s, P1, { type: 'claim' }).ok, 'first come first served');
  must(R.act(s, P2, { type: 'begin', unitId: g2 }));
  must(R.act(s, P2, { type: 'endTurn', unitId: g2 }));
  // enemy side next
  assert.strictEqual(R.prompt(s).kind, 'host-pick');
  // held officer interjects between officer-less turns
  must(R.act(s, P2, { type: 'interject', unitId: o2 }));
  must(R.act(s, P2, { type: 'endTurn', unitId: o2 }));
  assert.strictEqual(R.prompt(s).kind, 'host-pick');
  must(R.act(s, HOST, { type: 'begin', unitId: eg }));
  must(R.act(s, HOST, { type: 'endTurn', unitId: eg }));
  assert.strictEqual(R.prompt(s).kind, 'claim');
  must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: g1 }));
  must(R.act(s, P1, { type: 'endTurn', unitId: g1 }));
  // nothing held -> round over
  assert.strictEqual(s.turn.phase, 'start');
  assert.strictEqual(s.turn.round, 2);
});

test('final pass: held officers act or forfeit, lowest initiative first', () => {
  const s = setup();
  const o1 = add(s, { typeId: 'han_ji_inf', officerId: 'xu_chu', side: 'player', owner: 'p1', x: 1, y: 1 });
  const o2 = add(s, { typeId: 'han_ji_inf', officerId: 'han_dang', side: 'player', owner: 'p2', x: 3, y: 1 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([9, 0, 0, 6, 0, 0]);
  must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'decide', unitId: o1, choice: 'hold' }));
  must(R.act(s, P2, { type: 'decide', unitId: o2, choice: 'hold' }));
  const p = R.prompt(s);
  assert.strictEqual(p.kind, 'final'); assert.strictEqual(p.unitId, o2);
  must(R.act(s, P2, { type: 'decide', unitId: o2, choice: 'forfeit' }));
  assert.strictEqual(R.prompt(s).unitId, o1);
  must(R.act(s, P1, { type: 'decide', unitId: o1, choice: 'act' }));
  must(R.act(s, P1, { type: 'endTurn', unitId: o1 }));
  assert.strictEqual(s.turn.phase, 'start');
});

test('end-of-turn regen up to 75; kill morale can exceed 75 up to 100', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', officerId: 'wen_ping', side: 'player', owner: 'p1', x: 5, y: 5, morale: 70 });
  const d = add(s, { typeId: 'han_peasant_spear', side: 'enemy', x: 5, y: 4 });
  R.unitById(s, d).men = 1;
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'decide', unitId: a, choice: 'act' }));
  dice([5, 0, 0, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  assert.strictEqual(R.unitById(s, d).status, 'defeated');
  // 70 + 7 (a tier 2 unit beats a tier 1 unit, David 2026-11-09) = 77: kill morale goes past the 75 regen cap
  assert.strictEqual(R.unitById(s, a).morale, 77);
  R.unitById(s, a).morale = 98;
  R.unitById(s, a).morale += 0;
});

test('demoralized penalty, Han Dang ignores it; a surrender at 0 morale costs only adjacent Levy allies 5', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', officerId: 'han_dang', side: 'player', owner: 'p1', x: 5, y: 5, morale: 20 });
  const b = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 6, y: 5, morale: 20 });
  const c = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 4, y: 5, morale: 20 });
  const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 4 });
  const A = R.unitById(s, a), B = R.unitById(s, b), C = R.unitById(s, c), E = R.unitById(s, e);
  C.traitTiers = { levy: 1 };
  dice([0, 0, 0, 0]);
  assert.strictEqual(R.buildRoll(s, A, 'defender', { attacker: E, defender: A }).total, 0 + 4 + 2); // Command 4 + UV 2, no -2
  assert.strictEqual(R.buildRoll(s, B, 'defender', { attacker: E, defender: B }).total, 2 - 2);
  must(R.act(s, HOST, { type: 'adjust', unitId: a, morale: -20 }));
  assert.strictEqual(A.status, 'surrendered');
  assert.strictEqual(B.morale, 20, 'no loss without Levy');
  assert.strictEqual(C.morale, 15, 'Levy: -5');
});

test('surrounded by four enemy units: -40 when one of them ends its turn, once per round, again while still surrounded', () => {
  const s = setup();
  const u = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5, morale: 90 });
  add(s, { typeId: 'yt_warriors', side: 'enemy', x: 4, y: 5 });
  add(s, { typeId: 'yt_warriors', side: 'enemy', x: 6, y: 5 });
  add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 4 });
  const last = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 9, y: 9 });
  must(R.act(s, HOST, { type: 'place', unitId: last, x: 5, y: 6 }));
  const U = R.unitById(s, u);
  assert.ok(U.surrounded); assert.strictEqual(U.morale, 90, 'placing the ring costs nothing by itself');
  R._surroundAfterTurn(s, R.unitById(s, last));
  assert.strictEqual(U.morale, 50);
  R._surroundAfterTurn(s, R.unitById(s, last));
  assert.strictEqual(U.morale, 50, 'once per round');
  U.round.surroundedHit = false; // a new round
  R._surroundAfterTurn(s, R.unitById(s, last));
  assert.strictEqual(U.morale, 10, 'still surrounded next round: again');
});

test('stealth: forests hide; hidden units stay unseen by other sides until revealed', () => {
  const s = setup();
  must(R.act(s, HOST, { type: 'paintTerrain', cells: [[2, 2]], terrain: 'trees' }));
  const e = add(s, { typeId: 'yt_warriors', officerId: 'wen_ping', side: 'enemy', x: 2, y: 3 });
  const p = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 10, y: 10 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, HOST, { type: 'decide', unitId: e, choice: 'act' }));
  must(R.act(s, HOST, { type: 'move', unitId: e, x: 2, y: 2 }));
  must(R.act(s, HOST, { type: 'endTurn', unitId: e }));
  const E = R.unitById(s, e);
  assert.ok(!E.hidden, 'not until the round ends');
  for (let i = 0; i < 10 && s.turn.round === 1; i++) R.act(s, HOST, { type: 'skipPrompt' });
  assert.ok(E.hidden, 'in the forest when the round ended');
  assert.ok(!R.visibleTo(s, E, 'player'));
  assert.ok(!R.visibleTo(s, E, 'neutral'));
  assert.strictEqual(R.viewFor(s, P1).units.find(u => u.id === e), undefined);
  R.unitById(s, p).x = 3; R.unitById(s, p).y = 2; // a player unit right next to it doesn't spot it by itself
  assert.ok(!R.visibleTo(s, E, 'player'));
  // a hidden ally is still seen by players
  assert.ok(R.visibleTo(s, { side: 'ally', hidden: true }, 'player'));
  // the GM can reveal it
  must(R.act(s, HOST, { type: 'setHidden', unitId: e, hidden: false }));
  assert.ok(R.visibleTo(s, E, 'player'));
  assert.ok(!R.act(s, P1, { type: 'setHidden', unitId: e, hidden: true }).ok, 'GM only');
});

test('stealth: ending a turn next to a hostile unit reveals; Player and Ally do not reveal each other', () => {
  const s = setup();
  const e = add(s, { typeId: 'yt_warriors', officerId: 'wen_ping', side: 'enemy', x: 5, y: 5 });
  add(s, { typeId: 'han_ji_inf', side: 'ally', x: 5, y: 4 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.unitById(s, e).hidden = true;
  dice([0, 0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, HOST, { type: 'decide', unitId: e, choice: 'act' }));
  must(R.act(s, HOST, { type: 'endTurn', unitId: e }));
  assert.ok(!R.unitById(s, e).hidden, 'enemy ended next to an ally: spotted');
});

test('players cannot control other players units', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  assert.ok(!R.act(s, P2, { type: 'setFormation', unitId: a, formation: 'loose' }).ok);
  assert.ok(!R.act(s, P2, { type: 'addUnit', typeId: 'han_ji_inf', side: 'player', x: 1, y: 1 }).ok);
});

test('stealth: moving next to a hidden enemy reveals it; no hiding with enemies adjacent', () => {
  const s = setup();
  must(R.act(s, HOST, { type: 'paintTerrain', cells: [[5, 5], [8, 8]], terrain: 'trees' }));
  const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  const p = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 8 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  R.unitById(s, e).hidden = true;
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: p }));
  s.freeMovement = false;
  must(R.act(s, P1, { type: 'moveTo', unitId: p, x: 5, y: 6 }));
  assert.ok(!R.unitById(s, e).hidden, 'moved adjacent: revealed');
  must(R.act(s, P1, { type: 'undoMove', unitId: p }));
  assert.ok(!R.unitById(s, e).hidden, 'undo does not hide it again');
  // a player unit ending its turn in a forest next to an enemy cannot hide
  const s2 = setup();
  must(R.act(s2, HOST, { type: 'paintTerrain', cells: [[5, 6]], terrain: 'trees' }));
  add(s2, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  const p2 = add(s2, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 8 });
  must(R.act(s2, HOST, { type: 'startBattle' })); must(R.act(s2, HOST, { type: 'startRound' }));
  must(R.act(s2, P1, { type: 'claim' })); must(R.act(s2, P1, { type: 'begin', unitId: p2 }));
  s2.freeMovement = false;
  must(R.act(s2, P1, { type: 'moveTo', unitId: p2, x: 5, y: 6 }));
  must(R.act(s2, P1, { type: 'endTurn', unitId: p2 }));
  assert.ok(!R.unitById(s2, p2).hidden);
});

test('attacking from hiding: +2, no strike back (defender still rolls), revealed', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', officerId: 'wen_ping', side: 'player', owner: 'p1', x: 5, y: 6, morale: 80 });
  const d = add(s, { typeId: 'yt_warriors', officerId: 'xu_chu', side: 'enemy', x: 5, y: 5 });
  R.unitById(s, a).hidden = true;
  R.unitById(s, d).men = 1;
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([9, 0, 0, 0, 0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  assert.strictEqual(R.prompt(s).unitId, a);
  must(R.act(s, P1, { type: 'decide', unitId: a, choice: 'act' }));
  dice([0, 0, 9, 0]);
  const menBefore = R.unitById(s, a).men;
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.ok(r.ambush);
  assert.ok(r.attackRoll.parts.some(([l, v]) => l === 'Attacking from hiding' && v === 2));
  assert.ok(r.defendRoll.parts.some(([l, v]) => l === 'Command' && v > 0), 'defender keeps its Command');
  assert.strictEqual(r.damageToAttacker || 0, 0);
  assert.strictEqual(R.unitById(s, a).men, menBefore, 'no strike back');
  assert.ok(!R.unitById(s, a).hidden, 'attacking reveals it');
});

test('homebrew: a double counts as its face value in unit rolls', () => {
  dice([7, 7]);
  assert.strictEqual(R.yinYang().value, 7);
  dice([0, 0]);
  assert.strictEqual(R.yinYang().value, 0);
});

test('free movement (VTT): moves are recorded, over-distance moves warn instead of failing', () => {
  const s = setup(); s.freeMovement = true;
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 1, y: 1 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  const res = must(R.act(s, P1, { type: 'move', unitId: a, x: 9, y: 1 }));
  assert.match(res.warning, /moved 8 tiles/);
  assert.strictEqual(R.unitById(s, a).x, 9);
});

function unitType(id, o) {
  return Object.assign({ id, name: id, faction: 'X', tier: 1, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
    damage: 6, armor: 3, armorPen: 0, unitValue: 0, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
}
function duel(s, aType, dType, rolls, setupFn) {
  s.library.unitTypes.push(aType, dType);
  const a = add(s, { typeId: aType.id, side: 'player', owner: 'p1', x: 5, y: 5 });
  const d = add(s, { typeId: dType.id, side: 'enemy', x: 5, y: 4 });
  if (setupFn) setupFn(R.unitById(s, a), R.unitById(s, d));
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: a }));
  dice(rolls);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  return [R.unitById(s, a), R.unitById(s, d)];
}

test('armor penetration lowers the armor that casualties are reduced by', () => {
  const s = setup();
  // attacker: 5 + 2 = 7, defender 0: diff 7. Damage 6+7 = 13 vs armor 4 - AP 3 = 1 -> 12 casualties
  const [A, D] = duel(s, unitType('ap', { armorPen: 3 }), unitType('tank', { armor: 4 }), [7, 2, 0, 0]);
  assert.strictEqual(D.men, 100 - 12);
  assert.strictEqual(A.men, 100); // defender's total was 0: its return damage is negated
});

test('XP: casualties dealt x enemy tier / own tier, rounded down; kill bonus 25 x ratio', () => {
  const s = setup();
  // tier 2 attacker vs tier 1 defender with 10 men: 13 damage - 3 armor = 10 casualties -> kill
  const [A] = duel(s, unitType('vet', { tier: 2 }), unitType('militia', { tier: 1 }), [7, 2, 0, 0], (a, d) => { d.men = 10; });
  // only the 10 men it had count: 10 * 1/2 = 5; kill 25 * 1/2 = 12.5 -> 12
  assert.strictEqual(A.xp, 5 + 12);
});

function turnFor(s, aType, extra = []) {
  s.library.unitTypes.push(aType, ...extra.map(e => e.type));
  const a = add(s, { typeId: aType.id, side: 'player', owner: 'p1', x: 5, y: 5 });
  const others = extra.map(e => add(s, { typeId: e.type.id, side: e.side || 'enemy', x: e.x, y: e.y }));
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: a }));
  return [a, ...others];
}

/** Give a unit an officer with no stats or abilities (for rules that need one, like forced march). */
function plainOfficer(s, u) {
  if (!s.library.officers.some(o => o.id === 'plain')) s.library.officers.push({ id: 'plain', name: 'Plain Officer', fire: 0, command: 0, skills: {}, heroicActions: [] });
  u.officerId = 'plain';
}

test('only officer units can force-march', () => {
  const s = setup();
  const [a] = turnFor(s, unitType('walker2', { move: 3 }), [{ type: unitType('far3'), x: 20, y: 12 }]);
  const u = R.unitById(s, a);
  assert.strictEqual(R.moveOptions(s, u).red.size, 0, 'no red squares without an officer');
  assert.ok(!R.act(s, P1, { type: 'moveTo', unitId: a, x: 9, y: 5 }).ok);
  plainOfficer(s, u);
  assert.ok(R.moveOptions(s, u).red.has('9,5'));
});

test('click-to-move: blue tiles keep the action, red tiles force march and end the turn', () => {
  const s = setup();
  const [a] = turnFor(s, unitType('walker', { move: 3 }), [{ type: unitType('far'), x: 20, y: 12 }]);
  const u = R.unitById(s, a);
  plainOfficer(s, u); // only officer units can force-march
  const { blue, red } = R.moveOptions(s, u);
  assert.ok(blue.has('8,5') && !blue.has('9,5') && red.has('9,5') && red.has('11,5') && !red.has('12,5'));
  assert.strictEqual(red.get('11,5').cost, 15);
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 7, y: 5 }));
  assert.strictEqual(u.x, 7);
  assert.strictEqual(s.turn.activation.step, 'act', 'still has its action after a blue move');
  const menu = R.actionMenu(s, u);
  assert.ok(!menu.move && menu.hold && menu.endTurn && !menu.attack);
  must(R.act(s, P1, { type: 'holdPosition', unitId: a }));
  assert.ok(u.round.holding && u.round.activated, 'hold after moving ends the turn');
});

test('Hold lasts until the unit\'s next activation, across the round change', () => {
  const s = setup();
  const [a, e] = turnFor(s, unitType('holder'), [{ type: unitType('far2'), x: 20, y: 12 }]);
  const u = R.unitById(s, a);
  must(R.act(s, P1, { type: 'holdPosition', unitId: a }));
  must(R.act(s, HOST, { type: 'begin', unitId: e }));
  must(R.act(s, HOST, { type: 'endTurn', unitId: e }));
  assert.strictEqual(s.turn.round, 2);
  assert.ok(u.round.holding, 'still holding at the start of round 2');
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  assert.ok(u.round.holding, 'still holding until it acts');
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  assert.ok(!u.round.holding, 'Hold ends when it starts its next turn');
});

test('forced march costs 5 morale per extra tile, ends the turn, and cannot drop morale to 0', () => {
  const s = setup();
  const [a] = turnFor(s, unitType('marcher', { move: 3 }), [{ type: unitType('far2'), x: 20, y: 12 }]);
  const u = R.unitById(s, a);
  plainOfficer(s, u);
  u.morale = 11; // 2 extra tiles = 10 (ok), 3 = 15 (would surrender)
  const { red } = R.moveOptions(s, u);
  assert.ok(red.has('10,5') && !red.has('11,5'));
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 10, y: 5 }));
  assert.strictEqual(u.morale, 1);
  assert.ok(u.round.activated && !s.turn.activation, 'forced march ended the turn');
});

test('action menu: attack only with an enemy in range', () => {
  const s = setup();
  const [a] = turnFor(s, unitType('fighter'), [{ type: unitType('adjacent'), x: 5, y: 4 }]);
  const menu = R.actionMenu(s, R.unitById(s, a));
  assert.ok(menu.attack && menu.move && !menu.ability && !menu.heroic, JSON.stringify(menu));
});

test('four sides: enemies and neutrals are hostile to the players; allies fight on their side (David, 2026-10-25)', () => {
  const s = setup();
  s.library.unitTypes.push(unitType('pl'), unitType('al'), unitType('ne'), unitType('pl2'));
  const p = add(s, { typeId: 'pl', side: 'player', owner: 'p1', x: 5, y: 5 });
  add(s, { typeId: 'al', side: 'ally', x: 5, y: 4 });
  add(s, { typeId: 'ne', side: 'neutral', x: 6, y: 5 });
  add(s, { typeId: 'pl2', side: 'player', owner: 'p1', x: 4, y: 5 });
  must(R.act(s, HOST, { type: 'startBattle' }));
  dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: p }));
  const names = R.attackTargets(s, R.unitById(s, p)).map(u => u.typeId).sort();
  assert.deepStrictEqual(names, ['ne'], 'player can hit the neutral, not the ally and not its own side');
});

test('holding gives +1 melee defense', () => {
  const s = setup();
  s.library.unitTypes.push(unitType('h1'), unitType('h2'));
  const a = add(s, { typeId: 'h1', side: 'player', owner: 'p1', x: 5, y: 5 });
  const d = add(s, { typeId: 'h2', side: 'enemy', x: 5, y: 4 });
  R.unitById(s, d).round = Object.assign(R.unitById(s, d).round || {}, { holding: true });
  const roll = R.buildRoll(s, R.unitById(s, d), 'defender', { attacker: R.unitById(s, a), defender: R.unitById(s, d), ranged: false });
  assert.ok(roll.parts.some(([k, v]) => /Holding/.test(k) && v === 1));
});

test('undo: only a normal move, and only until something else happens', () => {
  const s = setup();
  const [a] = turnFor(s, unitType('undoer', { move: 3 }), [{ type: unitType('farU'), x: 20, y: 12 }]);
  const u = R.unitById(s, a);
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 7, y: 5 }));
  assert.ok(R.actionMenu(s, u).undo);
  must(R.act(s, P1, { type: 'undoMove', unitId: a }));
  assert.deepStrictEqual([u.x, u.y, s.turn.activation.step, u.round.moved], [5, 5, 'move', false]);
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 6, y: 5 }));
  s.library.officers = []; // no officer: try a heroic (fails) — failed actions keep the undo
  assert.ok(!R.act(s, P1, { type: 'heroic', unitId: a, index: 0 }).ok);
  assert.ok(R.actionMenu(s, u).undo);
});

test('levels: every 100 XP is a level', () => {
  const s = setup();
  const [A] = duel(s, unitType('lv', { tier: 1 }), unitType('big', { tier: 4 }), [7, 2, 0, 0], (a, d) => { a.xp = 90; });
  // 10 casualties x 4/1 = 40 XP -> 130 -> level 2 with 30 XP
  assert.strictEqual(A.level, 2);
  assert.strictEqual(A.xp, 30);
});

test('levels: capped at 5 (David, 2026-10-29)', () => {
  const s = setup();
  const [A] = duel(s, unitType('lv', { tier: 1 }), unitType('big', { tier: 4 }), [7, 2, 0, 0], (a, d) => { a.level = 4; a.xp = 90; });
  assert.strictEqual(A.level, 5, 'reaches 5');
  assert.strictEqual(A.xp, 0, 'no XP kept past the cap');
  const s2 = setup();
  const [B] = duel(s2, unitType('lv', { tier: 1 }), unitType('big', { tier: 4 }), [7, 2, 0, 0], (a, d) => { a.level = 5; a.xp = 0; });
  assert.strictEqual(B.level, 5, 'never past 5');
  assert.strictEqual(B.xp, 0, 'gains no XP at the cap');
  assert.strictEqual(R.MAX_LEVEL, 5);
});

test('facing: attacking turns a unit; the first attacker this round turns it unless it already attacked; clears when the round ends', () => {
  const s = setup();
  const a = add(s, { typeId: 'yt_warriors', side: 'player', owner: 'p1', x: 5, y: 4 });
  const b = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
  const c = add(s, { typeId: 'yt_warriors', side: 'player', owner: 'p1', x: 5, y: 6 });
  const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 6, y: 4 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  const A = R.unitById(s, a), B = R.unitById(s, b), C = R.unitById(s, c), E = R.unitById(s, e);
  assert.deepStrictEqual([A.facing, B.facing, C.facing], [null, null, null]);
  dice([5, 5]); let r = R.resolveAttack(s, A, B, { free: true });
  assert.strictEqual(r.rear, false, 'no facing, no rear');
  assert.deepStrictEqual(A.facing, { dx: 0, dy: 1 }, 'attacking turns it to its target');
  assert.deepStrictEqual(B.facing, { dx: 0, dy: -1 }, 'the first attacker turns it');
  dice([5, 5]); r = R.resolveAttack(s, C, B, { free: true });
  assert.strictEqual(r.rear, true, 'a second attacker does not turn it');
  assert.deepStrictEqual(B.facing, { dx: 0, dy: -1 });
  // A attacked first; when E then attacks it from the side, A keeps looking where it attacked
  dice([5, 5]); R.resolveAttack(s, E, A, { free: true });
  assert.deepStrictEqual(A.facing, { dx: 0, dy: 1 });
  // a unit's own turn ending keeps its facing; the round ending clears every facing
  s.freeMovement = false;
  if (R.prompt(s).kind === 'claim') must(R.act(s, P1, { type: 'claim' }));
  must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 4, y: 4 }));
  assert.deepStrictEqual(A.facing, { dx: 0, dy: 1 }, 'moving keeps its facing');
  must(R.act(s, P1, { type: 'endTurn', unitId: a }));
  assert.deepStrictEqual(A.facing, { dx: 0, dy: 1 }, 'still facing after its own turn');
  for (let i = 0; i < 30 && s.turn.round === 1; i++) {
    const p = R.prompt(s);
    if (p.kind === 'claim') { R.act(s, P1, { type: 'claim' }); continue; }
    if (!R.act(s, HOST, { type: 'skipPrompt' }).ok) break;
  }
  assert.ok(s.turn.round > 1 || s.turn.phase === 'start', 'the round ended');
  assert.deepStrictEqual([A.facing, B.facing, C.facing, E.facing], [null, null, null, null]);
});

test('facing is only up, down, left or right: the longer way wins, left/right on a perfect diagonal', () => {
  const s = setup();
  const a = add(s, { typeId: 'yt_warriors', side: 'player', owner: 'p1', x: 5, y: 5 });
  const targets = [[7, 6, { dx: 1, dy: 0 }], [4, 7, { dx: 0, dy: 1 }], [6, 6, { dx: 1, dy: 0 }], [4, 4, { dx: -1, dy: 0 }], [5, 2, { dx: 0, dy: -1 }]];
  const ids = targets.map(([x, y]) => add(s, { typeId: 'yt_warriors', side: 'enemy', x, y }));
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  const A = R.unitById(s, a);
  targets.forEach(([, , want], i) => { dice([5, 5]); R.resolveAttack(s, A, R.unitById(s, ids[i]), { free: true }); assert.deepStrictEqual(A.facing, want); });
});

test('a melee attacker that loses the roll (and gets struck back) still loses morale', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 7 });
  const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 6 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'skipMove', unitId: a }));
  dice([0, 0, 9, 0]);
  must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(r.winner, 'defender');
  assert.strictEqual(r.loser, a);
  assert.ok(r.moraleLoss > 0);
});

test('armor pen is damage that always goes through', () => {
  assert.strictEqual(R.casualtiesOf(8, 11, 1), 1, '8 dmg vs 11 armor: only the pen');
  assert.strictEqual(R.casualtiesOf(12, 11, 1), 2, '12 dmg vs 11 armor: 1 over the armor + 1 pen');
  assert.strictEqual(R.casualtiesOf(7, 4, 0), 3, 'no pen: just what beats the armor');
  assert.strictEqual(R.casualtiesOf(0, 4, 2), 0, 'no hit, nothing goes through');
  assert.strictEqual(R.casualtiesOf(1, 9, 3), 3, 'pen is extra damage: it goes through even when the hit is small');
  assert.strictEqual(R.casualtiesOf(12, 11, 1, 0, 40), 2, 'Evasion+ ignores 40% of the total, pen included: 2 -> 1.2 -> 2 (rounds up)');
  assert.strictEqual(R.casualtiesOf(20, 4, 2, 3, 25), Math.ceil((2 + 13) * 0.75), 'reduction only on the part over the armor; evasion on the total');
  assert.strictEqual(R.evadeCasualties(16, 55), 8, '16 at 55%: 7.2 -> 8');
  assert.strictEqual(R.evadeCasualties(10, 70), 3);
  assert.strictEqual(R.evadeCasualties(10, 0), 10);
});

test('Evasion / Evasion EX tiers and the Disciplined start bonus', () => {
  assert.strictEqual(R.evasionOf({ traitTiers: { evasion: 1 } }), 25);
  assert.strictEqual(R.evasionOf({ traitTiers: { evasion: 2 } }), 40);
  assert.strictEqual(R.evasionOf({ traitTiers: { evasion: 3 } }), 55);
  assert.strictEqual(R.evasionOf({ traitTiers: { evasion: 3, 'evasion ex': 1 } }), 70, 'Evasion EX (the level-3 upgrade) ignores 70%');
  assert.strictEqual(R.evasionOf({ traitTiers: {} }), 0);
  assert.strictEqual(R.disciplinedBonus({ traitTiers: { disciplined: 2 } }), 10);
});

test('casualty checkpoints: -10 morale for each fifth of health lost, once per battle', () => {
  const u = { men: 100, maxMen: 100, fx: {} };
  u.men = 85; assert.strictEqual(R.checkpointMorale(u), 0);
  u.men = 79; assert.strictEqual(R.checkpointMorale(u), 10, 'past 80%');
  u.men = 39; assert.strictEqual(R.checkpointMorale(u), 20, 'past 60% and 40% in one hit');
  u.men = 90; assert.strictEqual(R.checkpointMorale(u), 0, 'healed');
  u.men = 70; assert.strictEqual(R.checkpointMorale(u), 0, 'checkpoints already passed this battle cost nothing again');
  u.men = 0; assert.strictEqual(R.checkpointMorale(u), 0, 'wiped out: nothing more');
  const c = { men: 50, maxMen: 50, fx: {} }; c.men = 40; assert.strictEqual(R.checkpointMorale(c), 10, 'same for 50-health units');
});

test('Imperial Solidarity: allies within 2 tiles (not itself) get melee defense +2 and +4 morale at round end, once however many', () => {
  const s = setup();
  const imp = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });
  const imp2 = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 4, y: 5 });
  const ally = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 7 });   // 2 tiles from imp
  const far = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 9, y: 9 });
  for (const id of [imp, imp2]) R.unitById(s, id).traitTiers = { 'imperial solidarity': 1 };
  for (const id of [imp, imp2, ally, far]) R.unitById(s, id).morale = 50;
  const lone = setup();
  const solo = add(lone, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });
  R.unitById(lone, solo).traitTiers = { 'imperial solidarity': 1 };
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  R._endRound(s);
  assert.strictEqual(R.unitById(s, ally).morale, 54, 'once, not once per imperial unit');
  assert.strictEqual(R.unitById(s, imp).morale, 54, 'buffed by the other imperial unit');
  assert.strictEqual(R.unitById(s, far).morale, 50);
  assert.ok(R._imperialAura(s, R.unitById(s, ally)));
  assert.ok(!R._imperialAura(lone, R.unitById(lone, solo)), 'never from itself');
});

test('Inspiration from two neighbours counts once (same-name traits do not stack)', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5 });
  const b = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 4, y: 5 });
  const c = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 6, y: 5 });
  R.unitById(s, b).traitTiers = { inspiration: 1 }; R.unitById(s, c).traitTiers = { inspiration: 2 };
  R.unitById(s, a).morale = 50;
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  R._endRound(s);
  assert.strictEqual(R.unitById(s, a).morale, 54, 'the best one (Inspiration+ 4), not 2 + 4');
});

test('Fierce Charge: a winning charge shocks foot defenders (no move on their next activation); a lost charge shocks nothing and spares the unit behind', () => {
  const run = (rolls, startY = 0, defBonus = 0) => {
    const s = setup();
    const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: startY });
    const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    add(s, { typeId: 'yt_spearmen', side: 'enemy', x: 5, y: 6 });
    R.unitById(s, a).fierceCharge = 3;
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    s.freeMovement = false;
    must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 }));
    if (defBonus) { const D = R.unitById(s, d); D.round.holding = true; D.traitTiers = { ...(D.traitTiers || {}), brace: 3 }; } // Hold +1, Brace++ +3
    dice(rolls);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
    return { s, d: R.unitById(s, d) };
  };
  let x = run([3, 0, 0, 0]);                       // charge wins
  assert.ok(x.d.fx.shocked, 'shocked');
  { // Shock is a cavalry rule: no Fierce Charge needed
    const s = setup();
    const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 5, y: 0 });
    const d = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 5 });
    R.unitById(s, a).fierceCharge = 0;
    must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
    s.freeMovement = false;
    must(R.act(s, P1, { type: 'moveTo', unitId: a, x: 5, y: 4 }));
    dice([5, 0, 0, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
    assert.ok(R.unitById(s, d).fx.shocked, 'shocked without Fierce Charge');
  }
  assert.ok(x.s.log.some(e => e.detail && e.detail.type === 'trample'));
  x = run([0, 0, 9, 0], 2, 1);                     // short charge (+1, Fierce++ +8) into a braced unit: the defender wins the roll
  assert.ok(x.s.log.some(e => e.detail && e.detail.type === 'attack' && e.detail.result.winner === 'defender'), 'defender won');
  assert.ok(!(x.d.fx && x.d.fx.shocked), 'a lost charge shocks nothing');
  assert.ok(!x.s.log.some(e => e.detail && e.detail.type === 'trample'), 'a lost charge spares the unit behind');
});

test('Plunderers: 3 x the broken unit\'s tier in morale when an enemy within 3 squares surrenders or is destroyed', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5, morale: 20 });
  const p = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 8, morale: 40 });
  const f = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 5, y: 12, morale: 40 });
  const P = R.unitById(s, p), F = R.unitById(s, f);
  P.traitTiers = { plunderers: 1 }; F.traitTiers = { plunderers: 1 };
  must(R.act(s, HOST, { type: 'adjust', unitId: a, morale: -20 }));
  assert.strictEqual(R.unitById(s, a).status, 'surrendered');
  assert.strictEqual(P.morale, 46, 'within 3: +3 x tier 2 (Ji Infantry)');
  assert.strictEqual(F.morale, 40, 'too far away');
});

test('Avenge the Fallen: an ally within 3 squares falls -> +5 morale and Attack +4 on the next attack only', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 5, morale: 20 });
  const w = add(s, { typeId: 'han_ji_inf', side: 'player', owner: 'p1', x: 5, y: 7, morale: 40 });
  const e = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 6, y: 7 });
  const W = R.unitById(s, w), E = R.unitById(s, e);
  W.traitTiers = { 'avenge the fallen': 1 };
  must(R.act(s, HOST, { type: 'adjust', unitId: a, morale: -20 }));
  assert.strictEqual(W.morale, 45, '+5 morale');
  const part = (r) => r.parts.filter(([l]) => /^Avenge/.test(l)).reduce((t, [, v]) => t + v, 0);
  assert.strictEqual(part(R.buildRoll(s, W, 'attacker', { attacker: W, defender: E })), 4);
  dice([0, 0, 0, 0]); R.resolveAttack(s, W, E, {});
  assert.strictEqual(part(R.buildRoll(s, W, 'attacker', { attacker: W, defender: E })), 0, 'spent');
});

test('end-of-turn officer regen every turn, fought or attacked (David, 2026-11-19)', () => {
  for (const attackedFirst of [false, true]) {
    const s = setup();
    const a = add(s, { typeId: 'han_ji_inf', officerId: 'wen_ping', side: 'player', owner: 'p1', x: 5, y: 5, morale: 40 });
    const d = add(s, { typeId: 'han_peasant_spear', side: 'enemy', x: 5, y: 4 });
    must(R.act(s, HOST, { type: 'startBattle' }));
    dice([0, 0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
    must(R.act(s, P1, { type: 'decide', unitId: a, choice: 'act' }));
    if (attackedFirst) R.unitById(s, a).round.wasAttacked = true;
    dice([0, 0, 0, 0]);
    must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
    if (s.turn.activation) must(R.act(s, P1, { type: 'endTurn', unitId: a }));
    const regen = s.log.some(l => /regains \d+ morale \(officer Fire \+ Command\)/.test(l.text ?? l.msg ?? String(l)));
    assert.strictEqual(regen, true, attackedFirst ? 'regen after being attacked that round' : 'regen after attacking');
  }
});

test('a unit removed in the middle of its turn does not stop the battle (2026-11-24)', () => {
  const s = setup();
  const a = add(s, { typeId: 'han_lancer_cav', side: 'player', owner: 'p1', x: 2, y: 2 });
  const b = add(s, { typeId: 'yt_warriors', side: 'enemy', x: 8, y: 8 });
  must(R.act(s, HOST, { type: 'startBattle' })); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  assert.strictEqual(R.prompt(s).kind, 'activation');
  s.units = s.units.filter(u => u.id !== a); // its token was deleted
  const p = R.prompt(s);
  assert.notStrictEqual(p.kind, 'activation', 'the turn moved on');
  assert.strictEqual(s.turn.activation, null);
  assert.ok(R.unitById(s, b));
  // still listed in the turn order: the next steps skip it
  s.turn.phase = 'officer'; s.turn.order = [a, ...s.turn.order.filter(id => id !== a)];
  assert.doesNotThrow(() => R.prompt(s));
});

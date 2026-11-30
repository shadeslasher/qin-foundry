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
import { traitTiersOf } from '../module/battle/traits.mjs';

// David, 2026-10-29: EX tiers, Splash Attack++, Sunder++, Anti-Cavalry attacking cavalry, Charge Reflection cavalry-only
test('"Name EX" parses as tier 4 of Name', () => {
  const t = traitTiersOf('Disciplined EX\nCharging Strike EX - Attack +8\nEvasion EX');
  assert.strictEqual(t.disciplined, 4); assert.strictEqual(t['charging strike'], 4); assert.strictEqual(t.evasion, 4);
  assert.strictEqual(R.evasionOf({ traitTiers: t }), 70);
  assert.strictEqual(R.disciplinedBonus({ traitTiers: t }), 20);
});

test('Disciplined EX: no morale loss from casualties', () => {
  const u = { men: 100, maxMen: 100, fx: {}, traitTiers: { disciplined: 4 } };
  u.men = 39; assert.strictEqual(R.checkpointMorale(u), 0);
});

test('Charging Strike EX: Attack +8 after moving a single tile', () => {
  const s = setup(); plains(s); s.library.unitTypes.push(unitType('a'), unitType('d'));
  const a = add(s, { typeId: 'a', side: 'player', owner: 'p1', x: 5, y: 6 }), d = add(s, { typeId: 'd', side: 'enemy', x: 5, y: 4 });
  R.unitById(s, a).traitTiers = { 'charging strike': 4 };
  must(R.act(s, HOST, { type: 'startBattle' })); dice([0, 0]); must(R.act(s, HOST, { type: 'startRound' }));
  must(R.act(s, P1, { type: 'claim' })); must(R.act(s, P1, { type: 'begin', unitId: a }));
  must(R.act(s, P1, { type: 'move', unitId: a, x: 5, y: 5 }));
  dice([3, 0, 0, 0]); must(R.act(s, P1, { type: 'attack', unitId: a, targetId: d }));
  const r = s.log.filter(e => e.detail && e.detail.type === 'attack').pop().detail.result;
  assert.strictEqual(part(r.attackRoll, /^Charging Strike/), 8);
});

test('Anti-Cavalry: Attack +2/+4/+6 on its own attacks against cavalry (2026-11-24), nothing against infantry', () => {
  for (const [tier, want] of [[1, 2], [2, 4], [3, 6]]) {
    const { r } = duel(unitType('a'), unitType('d', { category: 'cavalry' }), [3, 0, 0, 0], traits({ 'anti-cavalry': tier }));
    assert.strictEqual(part(r.attackRoll, /^Anti-Cavalry: attacking/), want);
  }
  const { r } = duel(unitType('a'), unitType('d'), [3, 0, 0, 0], traits({ 'anti-cavalry': 3 }));
  assert.strictEqual(part(r.attackRoll, /^Anti-Cavalry/), 0);
});

test('Sunder++ lowers armor by 6', () => {
  const { D } = duel(unitType('a'), unitType('d'), [9, 0, 0, 0], traits({ sunder: 3 }));
  assert.strictEqual(D.fx.sunder, 6);
});

test('Splash Attack++: 6 casualties to each other enemy next to the defender', () => {
  const { s, r } = duel(unitType('a', { damage: 9 }), unitType('d', { armor: 0 }), [9, 0, 0, 0], traits({ 'splash attack': 3 }),
    [{ type: unitType('e', { armor: 0 }), side: 'enemy', x: 4, y: 4 }]);
  const sp = s.log.filter(e => e.detail && e.detail.type === 'splash').pop();
  assert.ok(sp, 'splash logged'); assert.strictEqual(sp.detail.casualties, 6);
});

test('Anti-Cavalry attack bonus is melee only', () => {
  const { r } = duel(unitType('a', { weapon: 'ranged', rangeMax: 3 }), unitType('d', { category: 'cavalry' }), [3, 0, 0, 0], traits({ 'anti-cavalry': 3 }));
  assert.strictEqual(part(r.attackRoll, /^Anti-Cavalry/), 0);
});

test('Throwing Axes: a range-2 unit fights adjacent enemies in melee without the Hybrid Attack -2', () => {
  const ax = duel(unitType('a', { weapon: 'ranged', rangeMax: 2 }), unitType('d'), [3, 0, 0, 0], traits({ 'throwing axes': 1 }));
  assert.strictEqual(ax.r.ranged, false, 'adjacent attack is melee');
  assert.strictEqual(part(ax.r.attackRoll, /^Hybrid/), 0);
  const hy = duel(unitType('a', { weapon: 'ranged', rangeMax: 2 }), unitType('d'), [3, 0, 0, 0], traits({ hybrid: 1 }));
  assert.strictEqual(part(hy.r.attackRoll, /^Hybrid/), -2);
});

test('Throwing Axes / Spear Crossbow: Attack -2 on ranged attacks only (David, 2026-11-25)', () => {
  for (const tr of ['throwing axes', 'spear crossbow']) {
    const far = duel(unitType('a', { weapon: 'ranged', rangeMax: 2 }), unitType('d'), [3, 0, 0, 0], traits({ [tr]: 1 }), [], (a, d) => { d.y = 3; });
    assert.strictEqual(far.r.ranged, true);
    assert.strictEqual(part(far.r.attackRoll, /: ranged attack$/), -2, tr + ' ranged');
    const near = duel(unitType('a', { weapon: 'ranged', rangeMax: 2 }), unitType('d'), [3, 0, 0, 0], traits({ [tr]: 1 }));
    assert.strictEqual(part(near.r.attackRoll, /: ranged attack$|^Hybrid/), 0, tr + ' melee');
  }
  const hy = duel(unitType('a', { weapon: 'ranged', rangeMax: 2 }), unitType('d'), [3, 0, 0, 0], traits({ hybrid: 1 }), [], (a, d) => { d.y = 3; });
  assert.strictEqual(part(hy.r.attackRoll, /: ranged attack$/), 0, 'plain Hybrid shots unchanged');
});

test('Shielded does not add Evasion (the Evasion trait already covers shields, 2026-10-30)', () => {
  const ev = (t) => R.evasionOf({ traitTiers: t });
  assert.strictEqual(ev({ shielded: 3 }), 0);
  assert.strictEqual(ev({ evasion: 1, shielded: 2 }), 25);
  assert.strictEqual(ev({ evasion: 2, shielded: 1 }), 40);
});

test('GM level-up: non-player units pick reached trait choices at random, and only those', async () => {
  const { pickRandomChoices } = await import('../module/battle/traits.mjs');
  const list = [{ name: 'Evasion', options: [] }, { level: 3, options: [{ name: 'A' }, { name: 'B' }], chosen: -1 },
    { level: 5, options: [{ name: 'C' }, { name: 'D' }], chosen: -1 }, { level: 3, options: [{ name: 'E' }, { name: 'F' }], chosen: 0 }];
  assert.deepStrictEqual(pickRandomChoices(list, 3, () => 0.99), ['B']);
  assert.strictEqual(list[1].chosen, 1); assert.strictEqual(list[2].chosen, -1, 'level 5 choice still locked'); assert.strictEqual(list[3].chosen, 0, 'made choices kept');
  assert.deepStrictEqual(pickRandomChoices(list, 5, () => 0), ['C']);
});

test('Shielded cuts ranged casualties by 25 / 40 / 55 / 70% (EX), rounded in its favour; melee hits unchanged (David, 2026-11-26)', () => {
  globalThis.__qinDefRoll = 'old'; // the casualty cut alone (the roll bonus of 2026-11-30 is tested elsewhere)
  try {
  const shot = (tier, ranged = true) => duel(ranged ? unitType('a', { weapon: 'ranged', rangeMax: 3, damage: 10, armorPen: 0 }) : unitType('a', { damage: 10, armorPen: 0 }),
    unitType('d', { armor: 0 }), [3, 0, 0, 0], tier ? (a, d) => { d.traitTiers = { shielded: tier }; } : null, [], ranged ? (a, d) => { d.y = 2; } : undefined).r.casualtiesDefender;
  const base = shot(0);
  assert.ok(base > 0, 'the plain shot hits');
  [25, 40, 55, 70].forEach((pct, i) => assert.strictEqual(shot(i + 1), Math.ceil(base * (100 - pct) / 100 - 1e-9), 'tier ' + (i + 1)));
  assert.strictEqual(shot(4, false), shot(0, false), 'melee unchanged');
  } finally { delete globalThis.__qinDefRoll; }
});

test('Deflect halves the casualties of the first 1 / 2 / 3 ranged attacks each round; it multiplies with Shielded; melee unchanged (David, 2026-11-26)', () => {
  globalThis.__qinDefRoll = 'old'; // the casualty cut alone (the roll bonus of 2026-11-30 is tested elsewhere)
  try {
  const hit = (tiers, taken = 0, ranged = true) => duel(ranged ? unitType('a', { weapon: 'ranged', rangeMax: 3, damage: 10, armorPen: 0 }) : unitType('a', { damage: 10, armorPen: 0 }),
    unitType('d', { armor: 0 }), [3, 0, 0, 0], (a, d) => { d.traitTiers = tiers; }, [], (a, d) => { if (ranged) d.y = 2; d.round.rangedTaken = taken; }).r.casualtiesDefender;
  const base = hit({}), half = Math.ceil(base / 2 - 1e-9);
  assert.strictEqual(hit({ deflect: 1 }), half, 'first shot');
  assert.strictEqual(hit({ deflect: 1 }, 1), base, 'Deflect: only the first ranged attack');
  assert.strictEqual(hit({ deflect: 2 }, 1), half, 'Deflect+: the second');
  assert.strictEqual(hit({ deflect: 2 }, 2), base);
  assert.strictEqual(hit({ deflect: 3 }, 2), half, 'Deflect++: the third');
  assert.strictEqual(hit({ deflect: 3 }, 3), base);
  const sh = Math.ceil(base * 45 / 100 - 1e-9);
  assert.strictEqual(hit({ shielded: 3, deflect: 1 }), Math.ceil(sh / 2 - 1e-9), 'Shielded++ then Deflect');
  assert.strictEqual(hit({ deflect: 3 }, 0, false), hit({}, 0, false), 'melee unchanged');
  } finally { delete globalThis.__qinDefRoll; }
});

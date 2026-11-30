// Battle AI (David, 2026-11-03).
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';

const HOST = { id: 'host', host: true };
const P1 = { id: 'p1', host: false };
function must(res) { assert.ok(res.ok, res.error); return res; }
function unitType(id, o) {
  return Object.assign({ id, name: id, faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu',
    damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1, formations: null }, o);
}
function battle(types, units) {
  const s = R.newState(); s.players.p1 = { name: 'Alice' };
  s.library.unitTypes.push(...types);
  const ids = units.map(o => must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId);
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  return { s, ids };
}
/** Let the AI play until it hands the turn back. Returns the actions it took. */
function runAI(s, sides, level) {
  const done = [];
  for (let i = 0; i < 12; i++) {
    const a = AI.aiStep(s, sides, { level }); if (!a) break;
    R.setRng(() => 0.5);
    must(R.act(s, HOST, a)); done.push(a);
  }
  return done;
}

test('AI: an enemy unit closes in on and attacks a player unit in reach', () => {
  const { s, ids } = battle([unitType('inf'), unitType('foe')], [
    { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 5 },
    { typeId: 'foe', side: 'enemy', x: 5, y: 8 },
  ]);
  must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
  const acts = runAI(s, { enemy: true }, 3);
  assert.strictEqual(acts[0].type, 'begin');
  assert.ok(acts.some(a => a.type === 'moveTo'), 'moves');
  assert.ok(acts.some(a => a.type === 'attack' && a.targetId === ids[0]), 'attacks: ' + JSON.stringify(acts));
  assert.strictEqual(AI.aiStep(s, { enemy: true }, {}), null, 'the turn is handed back');
});

test('AI: off for a side it does not control, and never moves a player-owned unit', () => {
  const { s, ids } = battle([unitType('inf'), unitType('foe')], [
    { typeId: 'inf', side: 'player', owner: 'p1', x: 5, y: 5 },
    { typeId: 'foe', side: 'enemy', x: 5, y: 8 },
  ]);
  assert.strictEqual(AI.aiStep(s, { enemy: true, ally: true }), null, "the player side's turn");
  must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
  assert.strictEqual(AI.aiStep(s, { ally: true }), null, 'enemy AI off');
});

test('AI: a foolish tactician charges cavalry into holding spears; a skilled one does not', () => {
  const spear = unitType('spear', { damage: 4, armor: 5, armorPen: 5 });
  const cav = unitType('cav', { category: 'cavalry', move: 5, damage: 5, armor: 4, armorPen: 5 });
  let charges = { 0: 0, 5: 0 };
  for (const level of [0, 5]) for (let trial = 0; trial < 4; trial++) {
    const { s, ids } = battle([spear, cav], [
      { typeId: 'spear', side: 'player', owner: 'p1', x: 5, y: 5 },
      { typeId: 'cav', side: 'enemy', x: 5, y: 9 },
    ]);
    const sp = R.unitById(s, ids[0]), cv = R.unitById(s, ids[1]);
    sp.traitTiers = { 'anti-cavalry': 2, 'charge reflection': 1, brace: 1 }; sp.maxMen = sp.men = 100;
    cv.traitTiers = { 'fierce charge': 1 }; cv.fierceCharge = 1; cv.maxMen = cv.men = 65;
    must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'holdPosition', unitId: ids[0] }));
    const acts = runAI(s, { enemy: true }, level, trial);
    if (acts.some(a => a.type === 'attack')) charges[level]++;
  }
  assert.ok(charges[0] >= 3, 'level 0 charges the holding spears: ' + charges[0] + '/4');
  assert.ok(charges[5] <= 1, 'level 5 keeps away: ' + charges[5] + '/4');
});

test('AI: profiles get sharper with Art of War, and the side level comes from its tactician', () => {
  assert.ok(AI.profile(0).naive && !AI.profile(2).naive);
  assert.ok(AI.profile(5).noise < AI.profile(1).noise && AI.profile(5).samples > AI.profile(2).samples);
  const s = R.newState(); s.tactics = { sides: { enemy: { aow: 4 } } };
  assert.strictEqual(AI.sideLevel(s, 'enemy'), 4);
  assert.strictEqual(AI.sideLevel(s, 'ally'), 1, 'no tactician plays as 1');
});

// ---- strategy: objectives, the clock, reinforcements, ground (David, 2026-11-04)
const strong = unitType('strong', { tier: 4, damage: 8, armor: 5, armorPen: 5 });
const weak = unitType('weak', { tier: 1, damage: 4, armor: 1, armorPen: 2 });
const foe = unitType('foe');
function strat(objectives, units, extra = {}) {
  const { s, ids } = battle([strong, weak, foe], units);
  s.objectives = { victory: [], defeat: [], extraction: [], ...objectives };
  Object.assign(s, extra);
  return { s, ids, S: AI.strategy(s, 'enemy') };
}
const army = [
  { typeId: 'foe', side: 'player', owner: 'p1', x: 5, y: 2 },
  { typeId: 'strong', side: 'enemy', x: 3, y: 9 },
  { typeId: 'weak', side: 'enemy', x: 5, y: 8 },
  { typeId: 'weak', side: 'enemy', x: 8, y: 9 },
];

test('AI strategy: players must seize a square: the enemy keeps it, its strongest unit anchors it, and it plays defensively', () => {
  const { ids, S } = strat({ victory: [{ id: 'v1', type: 'seize', x: 5, y: 9 }] }, army);
  assert.ok(['defensive', 'balanced'].includes(S.posture) && S.aggr < 0, 'leans defensive: ' + S.posture + ' ' + S.aggr);
  assert.deepStrictEqual(S.keep, [{ x: 5, y: 9 }]);
  const anchor = [...S.jobs].find(([, j]) => j.anchor)[0];
  assert.strictEqual(anchor, ids[1], 'the strong unit anchors, though a weaker one stands closer');
});

test('AI strategy: players only have to survive: the enemy attacks, harder as time runs out', () => {
  const a = strat({ victory: [{ id: 'v1', type: 'survive', rounds: 6 }] }, army).S;
  assert.strictEqual(a.posture, 'aggressive');
  const b = strat({ victory: [{ id: 'v1', type: 'survive', rounds: 6 }] }, army, { objState: { playerEnded: {}, enemyEnded: {}, roundsDone: 5, escaped: [] } }).S;
  assert.ok(b.aggr > a.aggr, 'more urgent late');
});

test('AI strategy: players racing a turn limit: the enemy plays defensively', () => {
  const { S } = strat({ defeat: [{ id: 'd1', type: 'turnLimit', rounds: 8 }] }, army);
  assert.ok(S.aggr < -0.2 && S.posture === 'defensive', S.posture);
});

test('AI strategy: reinforcements on the way: the enemy plays for time until they arrive', () => {
  const coming = { incoming: [{ side: 'enemy', round: 3, tier: 3 }, { side: 'enemy', round: 3, tier: 3 }] };
  const { S } = strat({}, army, coming);
  assert.strictEqual(S.posture, 'stall');
  assert.strictEqual(S.reinforceRound, 3);
  const later = strat({}, army, coming);
  const { s } = later; s.turn.round = 3;
  assert.notStrictEqual(AI.strategy(s, 'enemy').posture, 'stall', 'once they are due it fights normally');
  assert.notStrictEqual(strat({}, army, { incoming: [{ side: 'player', round: 3, tier: 3 }] }).S.posture, 'stall', "the players' reinforcements don't make it wait");
});

test('AI strategy: two squares to keep: each gets its own anchor and guards', () => {
  const { S } = strat({ victory: [{ id: 'v1', type: 'seize', x: 2, y: 9 }, { id: 'v2', type: 'burn', x: 9, y: 9 }] }, army);
  const byPt = new Map();
  for (const [id, j] of S.jobs) { const k = j.pt.x + ',' + j.pt.y; byPt.set(k, [...(byPt.get(k) || []), { id, anchor: j.anchor }]); }
  assert.strictEqual(byPt.size, 2, 'both squares covered');
  for (const list of byPt.values()) assert.ok(list.some(j => j.anchor), 'an anchor on each');
});

test('AI strategy: a Hold the players must keep is a square the enemy goes to take; units to rout are protected', () => {
  const { ids, S } = strat({
    victory: [{ id: 'h1', type: 'hold', x: 5, y: 4, rounds: 3 }, { id: 'r1', type: 'routUnit', unitIds: ['X'] }],
    defeat: [{ id: 'd1', type: 'tileSeized', x: 5, y: 4, pair: 'h1' }, { id: 'd2', type: 'unitRouted', unitIds: ['P'] }],
  }, army);
  assert.deepStrictEqual(S.take, [{ x: 5, y: 4 }]); assert.deepStrictEqual(S.keep, []);
  assert.ok(S.protect.has('X') && S.hunt.has('P'));
  void ids;
});

test('AI: good ground: a fort beats open plains, fire is bad', () => {
  const { s, ids } = battle([foe], [{ typeId: 'foe', side: 'enemy', x: 5, y: 5 }, { typeId: 'foe', side: 'player', owner: 'p1', x: 1, y: 1 }]);
  s.map.tiles = { '5,5': { terrain: 'plains', overlays: [] }, '6,5': { terrain: 'plains', overlays: ['fort'] }, '7,5': { terrain: 'plains', overlays: ['fire'] } };
  const u = R.unitById(s, ids[0]);
  assert.ok(AI.groundValue(s, u, 6, 5) > AI.groundValue(s, u, 5, 5));
  assert.ok(AI.groundValue(s, u, 7, 5) < AI.groundValue(s, u, 5, 5));
});

test('AI: the anchor of a square the players must seize stays on it instead of marching out', () => {
  let left = { on: 0, off: 0 };
  for (const withObj of [true, false]) {
    const { s, ids } = battle([strong, foe], [
      { typeId: 'foe', side: 'player', owner: 'p1', x: 5, y: 2 },
      { typeId: 'strong', side: 'enemy', x: 5, y: 8 },
    ]);
    if (withObj) s.objectives = { victory: [{ id: 'v1', type: 'seize', x: 5, y: 8 }], defeat: [], extraction: [] };
    must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
    runAI(s, { enemy: true }, 4);
    const u = R.unitById(s, ids[1]);
    left[withObj ? 'on' : 'off'] = R.manhattan(u, { x: 5, y: 8 });
  }
  assert.strictEqual(left.on, 0, 'stays on the square');
  assert.ok(left.off > 0, 'with nothing to keep it advances');
});

test('AI: waiting for reinforcements, it stays out of reach instead of walking into the enemy', () => {
  const dist = {};
  for (const wait of [true, false]) {
    const { s, ids } = battle([foe], [
      { typeId: 'foe', side: 'player', owner: 'p1', x: 5, y: 2 },
      { typeId: 'foe', side: 'enemy', x: 5, y: 9 },
    ]);
    if (wait) s.incoming = [{ side: 'enemy', round: 3, tier: 3 }, { side: 'enemy', round: 3, tier: 2 }];
    must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
    runAI(s, { enemy: true }, 4);
    dist[wait] = R.manhattan(R.unitById(s, ids[0]), R.unitById(s, ids[1]));
  }
  assert.ok(dist.true > dist.false, 'keeps its distance: ' + JSON.stringify(dist));
});

// ---- fighting: officers, mistakes, morale (David, 2026-11-04)
const off = (id, name, ctype, style, o) => ({ id, name, fire: 2, command: 3, skills: {}, heroicActions: [], ctype, style, ...o });
function withOfficers(units, officers, objectives) {
  const s = R.newState(); s.players.p1 = { name: 'Alice' };
  s.library.unitTypes.push(strong, weak, foe); s.library.officers.push(...officers);
  const ids = units.map(o => must(R.act(s, HOST, Object.assign({ type: 'addUnit' }, o))).unitId);
  if (objectives) s.objectives = { victory: [], defeat: [], extraction: [], ...objectives };
  must(R.act(s, HOST, { type: 'startBattle' }));
  R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  return { s, ids };
}

test('AI: battle styles read from the sheet text', () => {
  assert.deepStrictEqual([...AI.stylesOf('Rash, glory seeking; Cunning, nonsense')].sort(), ['cunning', 'glory-seeking', 'rash']);
  assert.strictEqual(AI.stylesOf('').size, 0);
});

test('AI: Strategists and the tactician are kept safer; Vanguards take risks', () => {
  const { s, ids } = withOfficers(army, [off('o1', 'Guo Jia', 'Strategist', ''), off('o2', 'Zhang Liao', 'Vanguard', '')]);
  R.unitById(s, ids[1]).officerId = 'o1'; R.unitById(s, ids[2]).officerId = 'o2';
  const S = AI.strategy(s, 'enemy'), P = AI.profile(5);
  const a = AI.mind(s, R.unitById(s, ids[1]), S, P), b = AI.mind(s, R.unitById(s, ids[2]), S, P);
  assert.ok(a.threat > 1.4 && b.threat < 1 && b.close > a.close);
  s.tactics = { sides: { enemy: { id: 'o1', name: 'Guo Jia', aow: 5 } } };
  assert.ok(AI.mind(s, R.unitById(s, ids[1]), S, P).threat > a.threat, 'the tactician himself even more so');
});

test('AI: poor tacticians make mistakes often, masters never', () => {
  const count = { 0: 0, 4: 0 };
  for (const lvl of [0, 4]) for (let round = 1; round <= 40; round++) {
    const { s, ids } = battle([foe], army.slice(0, 1).concat([{ typeId: 'foe', side: 'enemy', x: 5, y: 8 }]));
    s.turn.round = round;
    if (AI.mind(s, R.unitById(s, ids[1]), AI.strategy(s, 'enemy'), AI.profile(lvl)).mistake) count[lvl]++;
  }
  assert.ok(count[0] >= 10 && count[0] <= 28, 'level 0: ' + count[0] + '/40');
  assert.strictEqual(count[4], 0);
});

test('AI: a rash officer told to keep a square sometimes charges anyway, and says so; a steadfast one never leaves', () => {
  let wild = 0, notes = 0, steady = 0;
  for (let round = 1; round <= 30; round++) {
    const { s, ids } = withOfficers(army, [off('o1', 'Zhang Fei', 'Vanguard', 'Rash'), off('o2', 'Gao Shun', 'Champion', 'Steadfast')],
      { victory: [{ id: 'v1', type: 'seize', x: 3, y: 9 }, { id: 'v2', type: 'seize', x: 8, y: 9 }] });
    R.unitById(s, ids[1]).officerId = 'o1'; R.unitById(s, ids[3]).officerId = 'o2';
    s.turn.round = round;
    const S = AI.strategy(s, 'enemy');
    const m = AI.mind(s, R.unitById(s, ids[1]), S, AI.profile(2));
    if (m.disobey) { wild++; if (/Zhang Fei/.test(m.note)) notes++; }
    if (AI.mind(s, R.unitById(s, ids[3]), S, AI.profile(2)).ignoreJob) steady++;
  }
  assert.ok(wild >= 3 && wild <= 15, 'rash: ' + wild + '/30');
  assert.strictEqual(notes, wild, 'each time in the log');
  assert.strictEqual(steady, 0);
});

test('AI: an officer going his own way puts a line in the log first, once, then acts', () => {
  for (let round = 1; round <= 30; round++) {
    const { s, ids } = withOfficers([
      { typeId: 'foe', side: 'player', owner: 'p1', x: 5, y: 3 },
      { typeId: 'strong', side: 'enemy', x: 5, y: 9, officerId: 'o1' },
    ], [off('o1', 'Zhang Fei', 'Vanguard', 'Rash, Glory-seeking')], { victory: [{ id: 'v1', type: 'seize', x: 5, y: 9 }] });
    s.turn.round = round;
    const m = AI.mind(s, R.unitById(s, ids[1]), AI.strategy(s, 'enemy'), AI.profile(1));
    if (!m.disobey) continue;
    const acts = runAI(s, { enemy: true }, 1);
    const notes = acts.filter(a => a.type === 'aiNote');
    assert.strictEqual(notes.length, 1, JSON.stringify(acts));
    assert.ok(s.log.some(e => e.detail?.type === 'aiNote'));
    assert.ok(acts.findIndex(a => a.type === 'aiNote') < acts.findIndex(a => a.type === 'moveTo' || a.type === 'skipMove'));
    return;
  }
  assert.fail('never disobeyed in 30 rounds');
});

test('AI: a shaken unit with an officer steps out of reach to recover instead of fighting on', () => {
  const dist = {};
  for (const shaken of [true, false]) {
    const { s, ids } = withOfficers([
      { typeId: 'foe', side: 'player', owner: 'p1', x: 5, y: 3 },
      { typeId: 'foe', side: 'enemy', x: 5, y: 7, officerId: 'o1' },
    ], [off('o1', 'Li Dian', 'Commander', '')]);
    const u = R.unitById(s, ids[1]);
    if (shaken) u.morale = 22;
    runAI(s, { enemy: true }, 2);
    dist[shaken] = R.manhattan(R.unitById(s, ids[0]), R.unitById(s, ids[1]));
  }
  assert.ok(dist.true > dist.false, JSON.stringify(dist));
});

// ---- traits (David, 2026-11-04)
test('AI: levels 3+ play the danger out with the real rules: holding braced spears are safe from a cavalry charge', () => {
  const spear = unitType('spear', { damage: 4, armor: 5, armorPen: 5 });
  const cav = unitType('cav', { category: 'cavalry', move: 5, damage: 6, armor: 4, armorPen: 5 });
  const inf = unitType('inf2', { damage: 6, armor: 3, armorPen: 3 });
  const { s, ids } = battle([spear, cav, inf], [
    { typeId: 'spear', side: 'enemy', x: 5, y: 5 }, { typeId: 'cav', side: 'player', owner: 'p1', x: 5, y: 9 }, { typeId: 'inf2', side: 'player', owner: 'p1', x: 9, y: 5 },
  ]);
  const sp = R.unitById(s, ids[0]); sp.traitTiers = { 'anti-cavalry': 2, 'charge reflection': 1, brace: 1 };
  R.unitById(s, ids[1]).fierceCharge = 1;
  const open = AI._simThreat(s, ids[0], R.unitById(s, ids[1]), false, 3), held = AI._simThreat(s, ids[0], R.unitById(s, ids[1]), true, 3);
  assert.ok(open && held && held.harm <= open.harm, 'holding helps: ' + open.harm + ' -> ' + held.harm);
  // the raw numbers (what levels 0-1 believe): a 4-square Fierce Charge, damage 6 + 2 + 3 + 4 against armor 5
  const raw = R.casualtiesOf(15, 5, 5, 0, 0) / 100;
  assert.ok(held.harm < raw * 0.6, 'the real rules see the spears are much safer than the raw numbers say: ' + raw + ' vs ' + held.harm);
  // level 2's quick guess knows armor traits too
  sp.traitTiers['reinforced armor'] = 3;
  assert.ok(AI._traitHit(s, R.unitById(s, ids[2]), sp, 0, false) < R.casualtiesOf(8, 5, 3, 0, 0));
});

test('AI: Shield Battery / Range Up archers keep still when they can', () => {
  const bow = unitType('bow', { category: 'ranged', weapon: 'ranged', rangeMin: 2, rangeMax: 4, damage: 4, armor: 2 });
  const moved = {};
  for (const still of [true, false]) {
    const { s, ids } = battle([bow, unitType('slow', { move: 1 })], [
      { typeId: 'slow', side: 'player', owner: 'p1', x: 5, y: 2 },
      { typeId: 'bow', side: 'enemy', x: 5, y: 5 },
    ]);
    if (still) R.unitById(s, ids[1]).traitTiers = { 'shield battery': 1, 'range up': 1 };
    must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
    const acts = runAI(s, { enemy: true }, 4);
    moved[still] = acts.some(a => a.type === 'moveTo');
  }
  assert.deepStrictEqual(moved, { true: false, false: true }, 'stays put with the traits, steps back to full range without');
});

test('AI: Suppressing Fire goes for the braced spears when its cavalry is waiting to charge', () => {
  const bow = unitType('sup', { category: 'ranged', weapon: 'ranged', rangeMin: 2, rangeMax: 4, damage: 4, armor: 2 });
  const spear = unitType('spear', { damage: 4, armor: 4, armorPen: 4 });
  const cav = unitType('cav', { category: 'cavalry', move: 6, damage: 6, armor: 4, armorPen: 5 });
  let spearHits = 0;
  for (let t = 0; t < 4; t++) {
    const { s, ids } = battle([bow, spear, foe, cav], [
      { typeId: 'spear', side: 'player', owner: 'p1', x: 4, y: 2 },
      { typeId: 'foe', side: 'player', owner: 'p1', x: 7, y: 2 },
      { typeId: 'sup', side: 'enemy', x: 5 + (t % 2), y: 5 },
      { typeId: 'cav', side: 'enemy', x: 3, y: 8 },
    ]);
    R.unitById(s, ids[0]).traitTiers = { brace: 1, 'anti-cavalry': 1 }; R.unitById(s, ids[0]).round.holding = true;
    R.unitById(s, ids[2]).traitTiers = { 'suppressing fire': 1 };
    const S = AI.strategy(s, 'enemy');
    const f = AI.fork(s); f.turn.activation = { unitId: ids[2], step: 'move' };
    void S; void f;
    must(R.act(s, P1, { type: 'begin', unitId: ids[1] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[1] }));
    const acts = runAI(s, { enemy: true }, 4);
    const shot = acts.find(a => a.type === 'attack' && a.unitId === ids[2]);
    if (shot && shot.targetId === ids[0]) spearHits++;
  }
  assert.ok(spearHits >= 3, 'shoots the spears: ' + spearHits + '/4');
});

// ---- fire (David, 2026-11-04)
test('AI: puts out a fire next to a square it must keep, leaves a harmless one alone', () => {
  const acts = {};
  for (const guard of [true, false]) {
    const s = R.newState(); s.players.p1 = { name: 'Alice' };
    s.map.cols = 12; s.map.rows = 12; s.map.tiles = {};
    for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
    s.map.tiles['5,5'] = { terrain: 'forest' }; s.map.tiles['5,6'] = { terrain: 'tall-grass' };
    s.library.unitTypes.push(foe);
    const ids = [{ typeId: 'foe', side: 'player', owner: 'p1', x: 1, y: 1 }, { typeId: 'foe', side: 'enemy', x: 7, y: 7 }]
      .map(o => must(R.act(s, HOST, { type: 'addUnit', ...o })).unitId);
    if (guard) s.objectives = { victory: [{ id: 'v', type: 'burn', x: 5, y: 5 }], defeat: [], extraction: [] };
    must(R.act(s, HOST, { type: 'startBattle' })); R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
    s.siege = { ladders: [], dropped: [], gates: [], fires: { '5,6': { left: 3 } } };
    must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
    const run = runAI(s, { enemy: true }, 3); acts[guard] = run.map(a => a.type);
    // nothing at stake: a fire it puts out must be one right beside it (its own safety), never one it walks over to
    if (!guard) { const ex = run.find(a => a.type === 'extinguish'); if (ex) { const me = R.unitById(s, ids[1]); assert.ok(Math.max(Math.abs(me.x - ex.x), Math.abs(me.y - ex.y)) <= 1 && run.filter(a => a.type === 'extinguish').length === 1, 'nothing at stake: ' + acts.false); } }
  }
  assert.ok(acts.true.includes('extinguish'), 'guards the square the players must burn: ' + acts.true);
});

test('AI: with Set Aflame, it sets the grass alight next to enemies when the fire is worth more than its attack', () => {
  const still = unitType('still', { move: 0 });
  const s = R.newState(); s.players.p1 = { name: 'Alice' };
  s.map.cols = 12; s.map.rows = 12; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  for (const k of ['6,5', '7,5', '7,4', '7,6', '8,5']) s.map.tiles[k] = { terrain: 'tall-grass' };
  s.library.unitTypes.push(still, foe);
  const ids = [{ typeId: 'foe', side: 'player', owner: 'p1', x: 7, y: 5 }, { typeId: 'still', side: 'enemy', x: 5, y: 5 }]
    .map(o => must(R.act(s, HOST, { type: 'addUnit', ...o })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' })); R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  s.tactics = { phase: 'battle', sides: { player: null, ally: null, enemy: { name: 'Cao Cao', aow: 3 } }, placed: [{ id: 't1', key: 'setAflame', side: 'enemy', x: 5, y: 5, size: 1, state: 'hidden' }], nextId: 2 };
  must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
  const acts = runAI(s, { enemy: true }, 3);
  const set = acts.find(a => a.type === 'setFire');
  assert.ok(set && set.x === 6 && set.y === 5, 'sets the grass next to the enemy alight: ' + JSON.stringify(acts));
  assert.ok(s.siege.fires['6,5']);
});

// ---- several objectives: settled ones dropped, urgency, help for a threatened square (David, 2026-11-11)
test('AI strategy: a square already seized or burnt is dropped; its units go to the open one', () => {
  const objState = { playerEnded: { '2,9': true }, enemyEnded: {}, roundsDone: 0, escaped: [] };
  const { S } = strat({ victory: [{ id: 'v1', type: 'seize', x: 2, y: 9 }, { id: 'v2', type: 'seize', x: 9, y: 9 }] }, army, { objState });
  assert.deepStrictEqual(S.keep, [{ x: 9, y: 9 }]);
  for (const [, j] of S.jobs) assert.deepStrictEqual([j.pt.x, j.pt.y], [9, 9]);
  const b = strat({ victory: [{ id: 'v1', type: 'burn', x: 2, y: 9 }, { id: 'v2', type: 'seize', x: 9, y: 9 }] }, army, { siege: { burnt: { '2,9': true } } }).S;
  assert.deepStrictEqual(b.keep, [{ x: 9, y: 9 }]);
});

test('AI strategy: a Hold close to done is more urgent: more of the army is sent to it', () => {
  const at = (done) => {
    const objState = { playerEnded: {}, enemyEnded: {}, roundsDone: done, escaped: [] };
    const mid = [3, 4, 5, 6].map(x => ({ typeId: 'weak', side: 'enemy', x, y: 11 - x })); // as far from both squares
    const { S } = strat({ victory: [{ id: 'v1', type: 'seize', x: 2, y: 9 }, { id: 'h1', type: 'hold', x: 9, y: 2, rounds: 5 }],
      defeat: [{ id: 'd1', type: 'tileSeized', x: 9, y: 2, pair: 'h1' }] }, [...army, ...mid], { objState });
    return [...S.jobs.values()].filter(j => j.pt.x === 9 && j.pt.y === 2).length;
  };
  assert.ok(at(4) > at(0), `late ${at(4)} vs early ${at(0)}`);
});

function helpCase(aow) {
  // two squares to keep: one at the bottom left, quiet; one at the top right, with the player army next to it
  const units = [
    { typeId: 'foe', side: 'player', owner: 'p1', x: 9, y: 1 }, { typeId: 'foe', side: 'player', owner: 'p1', x: 8, y: 1 },
    { typeId: 'strong', side: 'enemy', x: 1, y: 9 }, { typeId: 'weak', side: 'enemy', x: 2, y: 9 }, { typeId: 'weak', side: 'enemy', x: 1, y: 8 },
    { typeId: 'weak', side: 'enemy', x: 9, y: 5 },
  ];
  const { s, ids } = battle([strong, weak, foe], units);
  s.objectives = { victory: [{ id: 'v1', type: 'seize', x: 1, y: 9 }, { id: 'v2', type: 'seize', x: 9, y: 3 }], defeat: [], extraction: [] };
  s.tactics = { sides: { enemy: { aow, name: 'T' } } };
  let helped = 0, rounds = 40;
  for (let r = 1; r <= rounds; r++) { s.turn.round = r; const S = AI.strategy(s, 'enemy'); if ([...S.jobs.values()].some(j => j.helping)) helped++; }
  return { helped, rounds, ids };
}

test('AI strategy: guards leave a quiet square to help one under attack, more often with a better Art of War', () => {
  const lo = helpCase(0), mid = helpCase(2), hi = helpCase(5);
  assert.strictEqual(lo.helped, 0, 'Art of War 0 never moves them');
  assert.ok(hi.helped === hi.rounds, 'Art of War 5 always sends help: ' + hi.helped);
  assert.ok(mid.helped > 0 && mid.helped < hi.helped, 'in between: ' + mid.helped);
});

// ---- combined moves and reading ahead (David, 2026-11-11)
const tough = unitType('tough', { armor: 4, tier: 3 });
const archer = unitType('archer', { weapon: 'ranged', rangeMax: 4, damage: 5 });
const footT = unitType('footT', { damage: 5 });
const horse = unitType('horse', { category: 'cavalry', move: 5, damage: 5 });
function teamCase(aow, far = false) {
  const off = far ? 5 : 0;
  const { s, ids } = battle([tough, archer, footT, horse], [
    { typeId: 'tough', side: 'player', owner: 'p1', x: 6, y: 3 },
    { typeId: 'horse', side: 'enemy', x: 6, y: 7 + off },
    { typeId: 'archer', side: 'enemy', x: 4, y: 6 + off },
    { typeId: 'footT', side: 'enemy', x: 8, y: 5 + off },
  ]);
  s.tactics = { sides: { enemy: { aow, name: 'T' } } };
  return { s, ids, T: AI.teamPlan(s, 'enemy') };
}

test('AI teamwork: Art of War 3+ picks a target several units can break together', () => {
  assert.strictEqual(teamCase(2).T.focus, null, 'Art of War 2 does not combine');
  const three = teamCase(3);
  assert.ok(three.T.focus && three.T.focus.targetId === three.ids[0], 'a combined attack on the player unit');
  assert.strictEqual(three.T.focus.members.length, 2, 'level 3 pairs two units');
  const five = teamCase(5).T.focus;
  assert.strictEqual(five.members.length, 3, 'level 5 takes all three');
  assert.deepStrictEqual(five.members.map(m => m.role).sort(), ['finish', 'pin', 'soften']);
});

test('AI teamwork: no set order: waiting is scored (the unit that could finish the target gains by going last)', () => {
  const { s, ids } = teamCase(5);
  R.unitById(s, ids[0]).men = 14; // worn down: one hit won't break it, three will
  const S = AI.strategy(s, 'enemy');
  assert.ok(S.focus && S.focus.members.length === 3, JSON.stringify(S.focus));
  const gain = (id) => AI._waitGain(s, id);
  assert.ok(gain(ids[1]) > 0, 'the cavalry gains by finishing it: ' + gain(ids[1]));
  const fresh = teamCase(5); // a fresh target nobody can finish: little to gain from any order
  assert.ok(Math.abs(AI._waitGain(fresh.s, fresh.ids[2])) < gain(ids[1]), 'the archers gain less');
});

test('AI reading ahead: Art of War 4+ gathers units that are out of reach to strike together later', () => {
  assert.strictEqual(teamCase(3, true).T.converge, null, 'level 3 does not plan ahead');
  const four = teamCase(4, true).T;
  assert.ok(four.converge && four.converge.members.size >= 2 && four.converge.ahead === 2, JSON.stringify(four.why));
  assert.strictEqual(teamCase(5, true).T.converge.ahead, 3, 'level 5 looks three rounds ahead');
});

test('AI teamwork: not forced: no combined attack when going in would cost more than it gains', () => {
  const brute = unitType('brute', { damage: 12, armorPen: 6, tier: 4 });
  const { s, ids } = battle([tough, archer, footT, horse, brute], [
    { typeId: 'tough', side: 'player', owner: 'p1', x: 6, y: 3 },
    { typeId: 'brute', side: 'player', owner: 'p1', x: 5, y: 3 }, { typeId: 'brute', side: 'player', owner: 'p1', x: 7, y: 3 },
    { typeId: 'brute', side: 'player', owner: 'p1', x: 6, y: 2 },
    { typeId: 'horse', side: 'enemy', x: 6, y: 7 }, { typeId: 'footT', side: 'enemy', x: 8, y: 5 },
  ]);
  s.tactics = { sides: { enemy: { aow: 5, name: 'T' } } };
  const f = AI.teamPlan(s, 'enemy').focus;
  assert.ok(!f || !f.members.some(m => m.role !== 'soften'), 'no melee sent into the brutes: ' + JSON.stringify(f));
  void ids;
});

// ---- the other side's reinforcements, memory of hidden units, writing off lost units, holding (David, 2026-11-11)
test("AI: the other side's reinforcements (zone shown) change its posture and keep it off their squares", () => {
  const base = strat({}, army).S;
  const ahead = strat({}, army, { incoming: [{ side: 'player', round: 2, tier: 2, shown: true, x: 5, y: 5 }] }).S;
  assert.ok(ahead.aggr > base.aggr, 'stronger now: strikes before they come');
  assert.deepStrictEqual(ahead.foeReinforce, [{ x: 5, y: 5, round: 2 }]);
  const hidden = strat({}, army, { incoming: [{ side: 'player', round: 2, tier: 2, shown: false, x: 5, y: 5 }] }).S;
  assert.strictEqual(hidden.aggr, base.aggr, 'a zone not shown is unknown to it');
});

test('AI: remembers where a unit that hid was last seen, longer with a better Art of War', () => {
  const run = (aow) => {
    const { s, ids } = battle([strong, weak, foe], army);
    s.tactics = { sides: { enemy: { aow, name: 'T' } } };
    R.unitById(s, ids[0]).hidden = true;
    s.aiSeen = { enemy: { [ids[0]]: { x: 5, y: 2, round: 0, typeId: 'foe' } }, player: {} };
    s.turn.round = 2;
    return AI.strategy(s, 'enemy').ghosts.length;
  };
  assert.strictEqual(run(1), 0, 'Art of War 1 forgets');
  assert.strictEqual(run(2), 0, 'Art of War 2 remembers only a round');
  assert.strictEqual(run(4), 1, 'Art of War 4 still remembers it two rounds later');
});

test('AI: the engine keeps where each side last saw the other', () => {
  const { s, ids } = battle([strong, weak, foe], army);
  must(R.act(s, P1, { type: 'begin', unitId: ids[0] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[0] }));
  assert.ok(s.aiSeen.enemy[ids[0]] && s.aiSeen.player[ids[1]], JSON.stringify(s.aiSeen));
});

test('AI: a unit that will be routed whatever it does is written off (Art of War 3+)', () => {
  const brute = unitType('brute', { damage: 12, armorPen: 8, tier: 4 });
  const mk = (aow) => {
    const { s, ids } = battle([brute, weak], [
      { typeId: 'brute', side: 'player', owner: 'p1', x: 5, y: 4 }, { typeId: 'brute', side: 'player', owner: 'p1', x: 6, y: 5 },
      { typeId: 'weak', side: 'enemy', x: 5, y: 6 }, { typeId: 'weak', side: 'enemy', x: 9, y: 12 },
    ]);
    R.unitById(s, ids[2]).men = 12;
    s.tactics = { sides: { enemy: { aow, name: 'T' } } };
    return { S: AI.strategy(s, 'enemy'), ids };
  };
  assert.strictEqual(mk(2).S.doomed.size, 0, 'Art of War 2 does not see it');
  const { S, ids } = mk(3);
  assert.ok(S.doomed.has(ids[2]) && !S.doomed.has(ids[3]), [...S.doomed].join());
});

test('AI: no Hold against enemies that can only shoot; Hold stays an option when a melee enemy can reach it (David, 2026-11-25)', () => {
  const archer = unitType('archer', { weapon: 'ranged', rangeMax: 3, damage: 8 }), spear = unitType('spear', { damage: 6 });
  const holds = (others) => {
    const { s, ids } = battle([spear, archer], [{ typeId: 'spear', side: 'enemy', x: 5, y: 5 }, ...others]);
    must(R.act(s, P1, { type: 'begin', unitId: ids[1] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[1] }));
    must(R.act(s, HOST, { type: 'begin', unitId: ids[0] }));
    return AI.plans(s, ids[0], { level: 2 }).some(pl => pl.actions.some(a => a.type === 'holdPosition'));
  };
  assert.strictEqual(holds([{ typeId: 'archer', side: 'player', owner: 'p1', x: 5, y: 9 }]), false, 'only a shooter nearby');
  assert.strictEqual(holds([{ typeId: 'spear', side: 'player', owner: 'p1', x: 5, y: 8 }]), true, 'a melee enemy can reach it');
});

test('AI: a melee unit out to defeat the enemy closes on far-off shooters instead of backing out of their range (David, 2026-11-25)', () => {
  const archer = unitType('archer', { weapon: 'ranged', rangeMax: 5, damage: 8 }), spear = unitType('spear', { damage: 6 });
  const { s, ids } = battle([spear, archer], [{ typeId: 'spear', side: 'enemy', x: 3, y: 5 }, { typeId: 'archer', side: 'player', owner: 'p1', x: 15, y: 5 }]);
  must(R.act(s, P1, { type: 'begin', unitId: ids[1] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[1] }));
  must(R.act(s, HOST, { type: 'begin', unitId: ids[0] }));
  for (const level of [2, 3]) {
    const best = AI.plans(s, ids[0], { level })[0], mv = best.actions.find(a => a.type === 'moveTo');
    assert.ok(mv && Math.abs(mv.x - 15) + Math.abs(mv.y - 5) < 12, 'level ' + level + ': moves toward the shooter, chose ' + JSON.stringify(best.actions));
  }
});

test('AI: cavalry follows up on a suppressed spear unit rather than an identical one that is not (David, 2026-11-29)', () => {
  const cav = unitType('cav', { category: 'cavalry', move: 5, damage: 7 }), spear = unitType('spear', { damage: 5 });
  const { s, ids } = battle([cav, spear], [
    { typeId: 'cav', side: 'enemy', x: 10, y: 5 },
    { typeId: 'spear', side: 'player', owner: 'p1', x: 13, y: 3 },
    { typeId: 'spear', side: 'player', owner: 'p1', x: 13, y: 7 },
  ]);
  for (const id of [ids[1], ids[2]]) { const u = R.unitById(s, id); u.traitTiers = { 'anti-cavalry': 1, brace: 1, 'charge reflection': 1 }; }
  const sup = R.unitById(s, ids[2]); sup.fx = { ...(sup.fx || {}), suppressed: true };
  must(R.act(s, P1, { type: 'begin', unitId: ids[1] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[1] }));
  must(R.act(s, HOST, { type: 'begin', unitId: ids[0] }));
  const best = AI.plans(s, ids[0], { level: 3 })[0], at = best.actions.find(a => a.type === 'attack');
  assert.ok(at && at.targetId === ids[2], 'attacks the suppressed spears, chose ' + JSON.stringify(best.actions));
});

test('AI: a Repeating unit with Suppressing Fire spends its second shot on a second braced enemy, not the one it just suppressed (David, 2026-11-30)', () => {
  const xb = unitType('xb', { weapon: 'ranged', rangeMax: 3, damage: 3 }), cav = unitType('cav', { category: 'cavalry', move: 6 }), spear = unitType('spear');
  const { s, ids } = battle([xb, cav, spear], [
    { typeId: 'xb', side: 'enemy', x: 10, y: 5 },
    { typeId: 'cav', side: 'enemy', x: 9, y: 2 },
    { typeId: 'spear', side: 'player', owner: 'p1', x: 12, y: 4 },
    { typeId: 'spear', side: 'player', owner: 'p1', x: 12, y: 6 },
  ]);
  R.unitById(s, ids[0]).traitTiers = { repeating: 1, 'suppressing fire': 1 };
  for (const id of [ids[2], ids[3]]) R.unitById(s, id).traitTiers = { brace: 1, 'anti-cavalry': 1 };
  must(R.act(s, P1, { type: 'begin', unitId: ids[2] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[2] }));
  must(R.act(s, HOST, { type: 'begin', unitId: ids[0] }));
  R.setRng(() => 0.99); must(R.act(s, HOST, { type: 'attack', unitId: ids[0], targetId: ids[2] }));
  assert.ok(R.unitById(s, ids[2]).fx.suppressed, 'first shot suppressed');
  assert.strictEqual(s.turn.activation.step, 'second');
  const a = AI.nextAction(s, ids[0], { level: 3 });
  assert.strictEqual(a.type, 'secondAttack'); assert.strictEqual(a.targetId, ids[3], 'shoots the other spears');
});

test('AI: a Rapid Reload unit reloads in place and shoots the same turn (David, 2026-11-30)', () => {
  const xb = unitType('xb', { weapon: 'ranged', rangeMax: 3, damage: 6 }), foe = unitType('foe');
  const { s, ids } = battle([xb, foe], [{ typeId: 'xb', side: 'enemy', x: 10, y: 5 }, { typeId: 'foe', side: 'player', owner: 'p1', x: 13, y: 5 }]);
  const u = R.unitById(s, ids[0]); u.traitTiers = { reload: 1, 'rapid reload': 1 }; u.fx = { ...(u.fx || {}), reload: 'empty' };
  must(R.act(s, P1, { type: 'begin', unitId: ids[1] })); must(R.act(s, P1, { type: 'endTurn', unitId: ids[1] }));
  must(R.act(s, HOST, { type: 'begin', unitId: ids[0] }));
  const best = AI.plans(s, ids[0], { level: 3 })[0];
  assert.deepStrictEqual(best.actions.map(a => a.type).slice(0, 2), ['reload', 'attack'], 'chose ' + JSON.stringify(best.actions));
});

// The battle AI and control skills (David, 2026-12-14): it values statuses it puts on enemies by what they take away
// (so it uses "can't attack" and "strip defenses", which it never did), and a side remembers enemy actives it has seen
// used — the stronger AI (level 3+) keeps clear of where one that is ready again would reach.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const NOATK = { pick: [{ id: 'e', side: 'enemies', range: 4, count: 3, upTo: true }], do: [{ status: 'cantAttack', who: { pick: 'e' }, for: { rounds: 1 } }] };
const STUN = { pick: [{ id: 'e', side: 'enemies', range: 4, count: 1 }], do: [{ status: 'cantMoveOrAttack', who: { pick: 'e' }, for: 'untilNextTurnEnd' }] };
const off = (id, name, active) => ({ id, name, command: 3, fire: 3, skills: {}, passive: { effects: {} }, skill: { name, text: 'x', moraleCost: 10, recharge: 6 }, battle: { active, activeName: name, passive: null, passiveName: '' } });
function setup(officers, units) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 14; s.map.rows = 10; s.map.tiles = {};
  for (let x = 0; x < 14; x++) for (let y = 0; y < 10; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(...officers);
  const ids = units.map(u => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', morale: 90, ...u })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' })); R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  return { s, ids, u: (i) => R.unitById(s, ids[i]) };
}
const turnOf = (s, id) => { const x = R.unitById(s, id); s.turn.activation = { unitId: id, step: 'move', started: false, tilesMoved: 0, from: { x: x.x, y: x.y } }; x.round.activated = false; x.round.skillUsed = false; };

test('control: "can\'t attack" on enemies still to act is worth something; on ones that have acted, nothing', () => {
  const { s, ids, u } = setup([off('c', 'Halt', NOATK)], [{ side: 'enemy', x: 5, y: 5, officerId: 'c' }, { side: 'player', owner: 'p1', x: 6, y: 5 }, { side: 'player', owner: 'p1', x: 5, y: 6 }]);
  turnOf(s, ids[0]);
  const g = JSON.parse(JSON.stringify(s));
  must(R.act(g, HOST, { type: 'useSkill', unitId: ids[0], picks: { e: [ids[1], ids[2]] } }));
  const fresh = AI._controlValue(s, g, u(0), { level: 3 });
  assert.ok(fresh.v > 0, 'two enemies that have not acted: worth something');
  for (const id of [ids[1], ids[2]]) R.unitById(g, id).round.activated = true;
  assert.strictEqual(AI._controlValue(s, g, u(0), { level: 3 }).v, 0, 'both already acted this round: worthless');
});

test('control: the AI now uses a "can\'t attack" active on enemies about to strike', () => {
  const { s, ids } = setup([off('c', 'Halt', NOATK)], [{ side: 'enemy', x: 5, y: 5, officerId: 'c' }, { side: 'player', owner: 'p1', x: 6, y: 5 }, { side: 'player', owner: 'p1', x: 5, y: 6 }, { side: 'player', owner: 'p1', x: 4, y: 5 }]);
  turnOf(s, ids[0]);
  const a = AI.nextAction(s, ids[0], { level: 3 });
  assert.strictEqual(a.type, 'useSkill');
});

test('memory: a side remembers an enemy active it saw; level 3+ keeps clear of it, level 2 does not, unseen ones are unknown', () => {
  const { s, ids, u } = setup([off('c', 'Stun', STUN)], [{ side: 'enemy', x: 5, y: 5, officerId: 'c' }, { side: 'player', owner: 'p1', x: 8, y: 5 }]);
  assert.strictEqual(AI._knownSkillThreat(s, u(1), { level: 5 }), 0, 'never seen: unknown');
  turnOf(s, ids[0]); must(R.act(s, HOST, { type: 'useSkill', unitId: ids[0], picks: { e: [ids[1]] } }));
  assert.ok(s.seenSkills.player[ids[0]] >= 1, 'the players saw it');
  // ready again (as far as the AI can tell: recharging is checked live) — clear the recharge for the test
  const fx = u(0).fx; delete fx.skillLast; u(0).round.skillUsed = false; u(0).morale = 90;
  assert.ok(R.skillCheck(s, u(0), R.officerOf(s, u(0))).ok, R.skillCheck(s, u(0), R.officerOf(s, u(0))).reason); {
    assert.strictEqual(AI._knownSkillThreat(s, u(1), { level: 2 }), 0, 'level 2 does not track enemy skills');
    assert.strictEqual(AI._knownSkillThreat(s, u(1), { level: 3 }), 0, 'level 3: area skills only (this one picks its target)');
    const l4 = AI._knownSkillThreat(s, u(1), { level: 4 }), l5 = AI._knownSkillThreat(s, u(1), { level: 5 });
    assert.ok(l4 > 0 && l5 > l4, 'level 4 knows it; level 5 weighs it more');
    u(1).x = 12; assert.strictEqual(AI._knownSkillThreat(s, u(1), { level: 5 }), 0, 'out of reach');
  }
});

test('held enemies: no reach for one that can\'t act next turn; only where it stands for one that can\'t move; gone once it has acted', () => {
  const { s, ids, u } = setup([off('c', 'Stun', STUN)], [{ side: 'player', owner: 'p1', x: 5, y: 5, officerId: 'c' }, { side: 'enemy', x: 8, y: 5 }]);
  const before = AI._foeArea(s, u(1));
  assert.ok(before.move.size > 0 && before.attack.size > 0);
  turnOf(s, ids[0]); must(R.act(s, HOST, { type: 'useSkill', unitId: ids[0], picks: { e: [ids[1]] } }));
  assert.ok(AI.heldNext(s, u(1))?.quiet, 'stunned until its next turn ends');
  const held = AI._foeArea(s, u(1));
  assert.strictEqual(held.move.size + held.attack.size, 0, 'nothing to fear from it');
  // can't move only: it can still strike next to where it stands
  u(1).fx.buffs.forEach(b => { if (b.status) b.status = 'cantMove'; });
  const still = AI._foeArea(s, u(1));
  assert.strictEqual(still.move.size, 0);
  assert.deepStrictEqual([...still.attack].sort(), ['7,5', '8,4', '8,6', '9,5'].sort());
  // once its next turn has ended, it counts as free again
  u(1).fx.acts = (u(1).fx.acts || 0) + 1;
  assert.strictEqual(AI.heldNext(s, u(1)), null);
});

test('control picks: the AI stuns the enemy that would hurt it most, not the weakest one', () => {
  const { s, ids, u } = setup([off('c', 'Stun', STUN)], [{ side: 'enemy', x: 5, y: 5, officerId: 'c' }, { side: 'player', owner: 'p1', x: 7, y: 5 }, { side: 'player', owner: 'p1', x: 5, y: 8 }]);
  u(1).men = 100; u(2).men = 20; // a fresh unit and a wrecked one, both in reach
  turnOf(s, ids[0]);
  const a = AI.nextAction(s, ids[0], { level: 3 });
  if (a.type === 'useSkill') assert.deepStrictEqual(a.picks.e, [ids[1]]);
  else assert.fail('expected the stun to be used, got ' + a.type);
});

test('move-or-attack: it can still move, but its blow reaches only from where it stands', () => {
  const { s, ids, u } = setup([off('c', 'Stun', STUN)], [{ side: 'player', owner: 'p1', x: 5, y: 5, officerId: 'c' }, { side: 'enemy', x: 8, y: 5 }]);
  turnOf(s, ids[0]); must(R.act(s, HOST, { type: 'useSkill', unitId: ids[0], picks: { e: [ids[1]] } }));
  u(1).fx.buffs.forEach(b => { if (b.status) b.status = 'moveOrAttack'; });
  const ar = AI._foeArea(s, u(1));
  assert.strictEqual(ar.move.size, 0);
  assert.deepStrictEqual([...ar.attack].sort(), ['7,5', '8,4', '8,6', '9,5'].sort());
  assert.ok(!AI.heldNext(s, u(1)).still, 'not stuck: surrounding it gets no extra');
});

// Kill seekers (David, 2026-12-25): an officer whose passive pays off on his own kills goes looking for easy kills.

import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
function setup(passive, style = '', objectives = null) {
  const s = R.newState(); s.players.p1 = { name: 'A' }; s.map.cols = 12; s.map.rows = 8; s.map.tiles = {};
  s.library.unitTypes.push(inf);
  s.library.officers.push({ id: 'g', name: 'G', command: 5, fire: 3, style, skills: {}, passive: { effects: {} }, skill: null, battle: { passive: passive || { mods: [] }, passiveName: 'P' } });
  const g = must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 9, y: 3, officerId: 'g', morale: 80 })).unitId;
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'enemy', x: 9, y: 4, morale: 70 }));
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 2, y: 3, morale: 70 }));
  must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', side: 'player', owner: 'p1', x: 2, y: 4, morale: 70 })); // even armies: no pressing
  if (objectives) s.objectives = typeof objectives === 'function' ? objectives(g) : objectives;
  must(R.act(s, HOST, { type: 'startBattle' }));
  return { s, g };
}
const P = { level: 3 };
test('stacks on kills or another turn on a kill make him a kill seeker', () => {
  const plain = setup(); const m0 = AI.mind(plain.s, R.unitById(plain.s, plain.g), AI.strategy(plain.s, 'enemy'), P);
  assert.ok(!m0.killSeeker);
  const st = setup({ mods: [{ stat: 'attack', value: 2, per: 'kills', max: 5, who: { self: true } }], triggers: [{ on: 'kill', do: [{ counter: 'kills', add: 1, who: { self: true } }] }] });
  const m1 = AI.mind(st.s, R.unitById(st.s, st.g), AI.strategy(st.s, 'enemy'), P);
  assert.ok(m1.killSeeker && m1.kill > m0.kill, JSON.stringify({ k0: m0.kill, k1: m1.kill }));
  const ex = setup({ triggers: [{ on: 'kill', limit: 'turn', do: [{ extraTurn: { self: true } }] }] });
  assert.ok(AI.mind(ex.s, R.unitById(ex.s, ex.g), AI.strategy(ex.s, 'enemy'), P).killSeeker, 'another turn on a kill');
});
test('allies save the finishing blow for a kill seeker who has not acted yet', () => {
  const st = setup({ mods: [{ stat: 'attack', value: 2, per: 'kills', max: 5, who: { self: true } }], triggers: [{ on: 'kill', do: [{ counter: 'kills', add: 1, who: { self: true } }] }] });
  const ally = st.s.units.find(u => u.side === 'enemy' && !u.officerId);
  const m = AI.mind(st.s, ally, AI.strategy(st.s, 'enemy'), P);
  assert.strictEqual(m.saveFor.length, 1, 'one kill seeker to save it for');
  R.unitById(st.s, st.g).round.activated = true;
  assert.strictEqual(AI.mind(st.s, ally, AI.strategy(st.s, 'enemy'), P).saveFor.length, 0, 'once he has acted, take the kill');
  const plain = setup(); const a2 = plain.s.units.find(u => u.side === 'enemy' && !u.officerId);
  assert.strictEqual(AI.mind(plain.s, a2, AI.strategy(plain.s, 'enemy'), P).saveFor.length, 0, 'no kill seeker, no saving');
});

// A general who goes in (David, 2026-12-20): lighter caution for the general, and a healthy general with a buff on his unit
// (or officers' attack / toughness bonuses) goes in for kills.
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
test('a general is a little careful; a strong, healthy general goes in for kills', () => {
  const a = setup(); const S = AI.strategy(a.s, 'enemy');
  const plain = AI.mind(a.s, R.unitById(a.s, a.g), S, P);
  assert.ok(plain.threat > 1 && plain.threat <= 1.2, 'general caution ' + plain.threat);
  const b = setup({ mods: [{ stat: 'attack', value: 4 }] }); const Sb = AI.strategy(b.s, 'enemy');
  const bold = AI.mind(b.s, R.unitById(b.s, b.g), Sb, P);
  assert.ok(bold.threat < plain.threat && bold.kill > plain.kill, JSON.stringify({ t: bold.threat, k: bold.kill }));
  const u = R.unitById(b.s, b.g); u.men = 45;
  assert.ok(AI.mind(b.s, u, Sb, P).boldGeneral, '45% of his men: still in');
  u.men = 35;
  assert.ok(!AI.mind(b.s, u, Sb, P).boldGeneral, 'under 40% of his men: careful again');
  u.men = 100; u.morale = 30;
  assert.ok(AI.mind(b.s, u, Sb, P).boldGeneral, 'morale 30: still in');
  u.morale = 20;
  assert.ok(!AI.mind(b.s, u, Sb, P).boldGeneral, 'under 25 morale: careful again');
});
test('temperament and objectives move the line', () => {
  const r = setup({ mods: [{ stat: 'attack', value: 4 }] }, 'Rash'); const u = R.unitById(r.s, r.g); u.men = 35;
  assert.ok(AI.mind(r.s, u, AI.strategy(r.s, 'enemy'), P).boldGeneral, 'rash: still in at 35%');
  const c = setup({ mods: [{ stat: 'attack', value: 4 }] }, 'Cautious'); const v = R.unitById(c.s, c.g); v.men = 45;
  assert.ok(!AI.mind(c.s, v, AI.strategy(c.s, 'enemy'), P).boldGeneral, 'cautious: back out under 50%');
  const h = setup({ mods: [{ stat: 'attack', value: 4 }] }, '', (g) => ({ victory: [{ id: 'v', type: 'routUnit', unitIds: [g] }], defeat: [], extraction: [] }));
  assert.ok(!AI.mind(h.s, R.unitById(h.s, h.g), AI.strategy(h.s, 'enemy'), P).boldGeneral, 'the players must rout him: he stays careful');
});

// Kill and win stacks, and Lu Bu's extra turn on a kill (David, 2026-12-15): the AI aims for the kills (and won fights)
// that build its officer's stacks or win it another turn, rather than these just happening.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as SK from '../module/battle/skills.mjs';
import * as AI from '../module/battle/ai.mjs';
const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const off = (id, passive) => ({ id, name: 'Officer ' + id, command: 3, fire: 3, skills: {}, passive: { effects: {} }, skill: null, battle: { passive, passiveName: 'P' } });
const XTURN = { triggers: [{ on: 'enemyFalls', range: 99, if: { myTurn: true }, limit: 'turn', do: [{ extraTurn: { self: true } }] }] };
const KILLSTACK = { mods: [{ stat: 'attack', value: 2, per: 'k', max: 5 }], triggers: [{ on: 'kill', do: [{ counter: 'k', add: 1, who: { self: true } }] }] };
const WINSTACK = { mods: [{ stat: 'attack', value: 2, per: 'w', max: 5 }], triggers: [{ on: 'attackWin', do: [{ counter: 'w', add: 1, who: { self: true } }] }, { on: 'defendWin', do: [{ counter: 'w', add: 1, who: { self: true } }] }] };
function setup(passive) {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 14; s.map.rows = 10; s.map.tiles = {};
  for (let x = 0; x < 14; x++) for (let y = 0; y < 10; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(off('o', passive));
  const ids = [{ side: 'enemy', x: 5, y: 5, officerId: 'o' }, { side: 'player', owner: 'p1', x: 6, y: 5 }, { side: 'player', owner: 'p1', x: 9, y: 5 }]
    .map(u => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', morale: 90, ...u })).unitId);
  must(R.act(s, HOST, { type: 'startBattle' })); R.setRng(() => 0.3); must(R.act(s, HOST, { type: 'startRound' }));
  R.unitById(s, ids[1]).men = 1; // one blow finishes it
  const x = R.unitById(s, ids[0]); s.turn.activation = { unitId: ids[0], step: 'move', started: false, tilesMoved: 0, from: { x: x.x, y: x.y } }; x.round.activated = false;
  return { s, ids };
}
const killScore = (passive) => { const { s, ids } = setup(passive); R.setRng(() => 0.3);
  const ps = AI.plans(s, ids[0], { level: 3 }).filter(p => p.actions.some(a => a.type === 'attack' && a.targetId === ids[1]));
  return Math.max(...ps.map(p => p.score)); };
test('counterStakes: a stack built on won fights is seen (win), one built on kills is not a win stack', () => {
  const { s, ids } = setup(WINSTACK); const [cs] = SK.counterStakes(s, R.unitById(s, ids[0]));
  assert.ok(cs.win > 0); assert.strictEqual(cs.kill, 0);
  const k = setup(KILLSTACK); const [ck] = SK.counterStakes(k.s, R.unitById(k.s, k.ids[0]));
  assert.ok(ck.kill > 0); assert.strictEqual(ck.win, 0);
});
test('extra turn on a kill: the AI scores the finishing blow higher when it wins another turn', () => {
  const plain = killScore({ mods: [] }), xt = killScore(XTURN);
  assert.ok(xt > plain, `with the extra turn ${xt} > ${plain}`);
});
test('kill stacks: the finishing blow is worth more to an officer who stacks on kills', () => {
  const plain = killScore({ mods: [] }), ks = killScore(KILLSTACK);
  assert.ok(ks > plain, `${ks} > ${plain}`);
});

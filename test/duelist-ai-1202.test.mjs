// Duelists (David, 2026-12-02): rash or glory-seeking Vanguards and Champions value hurting enemy officers' units more
// than the fair-play weight everyone else uses, and close on them.
import test from 'node:test';
import assert from 'node:assert';
import * as R from '../module/battle/engine.mjs';
import * as AI from '../module/battle/ai.mjs';

const HOST = { id: 'host', host: true };
function must(res) { assert.ok(res.ok, res.error); return res; }
const inf = { id: 'inf', name: 'Inf', faction: 'X', tier: 2, category: 'infantry', weapon: 'melee', skill: 'Qiangshu', damage: 6, armor: 3, armorPen: 3, unitValue: 2, move: 3, rangeMin: 1, rangeMax: 1 };
const off = (id, ctype, style) => ({ id, name: 'Officer ' + id, command: 3, fire: 2, ctype, style, skills: {}, passive: { effects: {} } });
function setup() {
  const s = R.newState(); s.players.p1 = { name: 'A' };
  s.map.cols = 12; s.map.rows = 12; s.map.tiles = {};
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) s.map.tiles[x + ',' + y] = { terrain: 'plains' };
  s.library.unitTypes.push(inf); s.library.officers.push(off('lb', 'Vanguard', 'Glory-seeking, Rash'), off('cc', 'Commander', 'Rash'), off('gy', 'Champion', 'Glory-seeking'), off('zy', 'Champion', 'Cautious'));
  const add = (o) => must(R.act(s, HOST, { type: 'addUnit', typeId: 'inf', ...o })).unitId;
  const ids = [add({ side: 'enemy', x: 1, y: 1, officerId: 'lb', morale: 80 }), add({ side: 'enemy', x: 1, y: 3, officerId: 'cc', morale: 80 }), add({ side: 'enemy', x: 1, y: 5, officerId: 'gy', morale: 80 }),
    add({ side: 'enemy', x: 1, y: 7, officerId: 'zy', morale: 80 }), add({ side: 'player', owner: 'p1', x: 10, y: 10 })];
  must(R.act(s, HOST, { type: 'startBattle' }));
  return { s, u: (i) => R.unitById(s, ids[i]) };
}
test('duelist officers (sim switch): rash or glory-seeking Vanguards and Champions only; off by default', () => {
  { const { s, u } = setup(); assert.ok(!AI.mind(s, u(0), AI.strategy(s, 'enemy'), AI.profile(3)).duelist, 'off unless switched on'); }
  globalThis.__qinDuelists = true;
  const { s, u } = setup(); const S = AI.strategy(s, 'enemy'), P = AI.profile(3);
  const m = (i) => AI.mind(s, u(i), S, P);
  assert.ok(m(0).duelist && m(0).officerW > 1, 'Lu Bu (Vanguard, Glory-seeking, Rash)');
  assert.ok(!m(1).duelist && m(1).officerW < 1, 'a rash Commander keeps fair play');
  assert.ok(m(2).duelist, 'a glory-seeking Champion');
  assert.ok(!m(3).duelist, 'a cautious Champion');
  delete globalThis.__qinDuelists;
});

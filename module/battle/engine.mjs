// Three Kingdoms Tactics rules engine. Pure game logic: no networking.
// All state lives in one plain object so it can be saved as JSON.

import * as data from './engine-data.mjs';
import * as SK from './skills.mjs';
import { deployMoveCheck, zoneSet } from './deploy-rules.mjs';
import { evaluateObjectives, freshObjState, emptyObjectives, areaOf, objKey } from './objectives.mjs';
import { catapultTileOk, siegeInUse, issuedNow, SIEGE_PLURAL } from './siege-deploy.mjs';

// Four sides. Any two different sides are hostile; units of the same side never attack each other.
const SIDES = ['player', 'enemy', 'ally', 'neutral'];
const MAX_LOG = 400;

// ---------------------------------------------------------------- state

function newState() {
  return {
    version: 1,
    map: { image: null, cols: 24, rows: 16, tile: 48, offsetX: 0, offsetY: 0, terrain: {} },
    library: {
      unitTypes: clone(data.UNIT_TYPES),
      officers: clone(data.OFFICERS),
    },
    players: {},       // playerId -> { name, color }
    units: [],
    nextUnitId: 1,
    turn: freshTurn('setup', 0),
    log: [],
    objectives: emptyObjectives(), // victory / defeat conditions (from the scene)
    objState: freshObjState(),     // what the battle has done towards them
    objEval: null,                 // where each condition stands (for the tracker)
    outcome: null,                 // { result: 'victory' | 'defeat', round, at } once the battle is decided
    duels: freshDuels(),           // officer duels: the one waiting or being fought, and officers who refused
  };
}

function freshDuels() { return { pending: null, refused: [] }; }
function duels(s) { if (!s.duels) s.duels = freshDuels(); if (!s.duels.refused) s.duels.refused = []; return s.duels; }

function freshTurn(phase, round) {
  return {
    phase,            // setup | start (round start, waiting for the GM) | officer | officerless | final
    round,
    order: [],        // officer unit ids, highest initiative first
    init: {},         // unitId -> { total, yin, yang, fire }
    decided: [],      // officer units that have used their slot (acted / held / forfeited)
    held: [],         // officer units currently holding
    sideIdx: 0,       // officerless rotation pointer into SIDES
    claim: null,      // player id that claimed the player-side officerless turn
    activation: null, // { unitId, step: 'move'|'act', started, startedHidden, charge, interject }
  };
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }

// ---------------------------------------------------------------- lookups

const typeOf = (s, u) => s.library.unitTypes.find(t => t.id === u.typeId) || null;
const officerOf = (s, u) => (u?.officerId ? s.library.officers.find(o => o.id === u.officerId) || null : null);
// Retreat (David, 2026-12-18): AI units near breaking, with no officer close by, under an unskilled tactician may break
// and run for their own map edge. Each side's edge is the one nearest where it deployed.
const EDGES = ['W', 'E', 'N', 'S'];
const edgeDist = (s, p, e) => (e === 'W' ? p.x : e === 'E' ? s.map.cols - 1 - p.x : e === 'N' ? p.y : s.map.rows - 1 - p.y);
/** The map edge a side falls back to: away from the enemy, as the armies stood when the battle started (the nearest
 *  edge when there's no enemy). */
export function homeEdge(s, side) {
  if (s.homeEdge?.[side]) return s.homeEdge[side];
  const mid = (us) => ({ x: us.reduce((t, u) => t + u.x, 0) / us.length, y: us.reduce((t, u) => t + u.y, 0) / us.length });
  const us = s.units.filter(u => u.side === side); if (!us.length) return 'W';
  const them = s.units.filter(u => alliance(u.side) !== alliance(side)), c = mid(us);
  if (them.length) { const o = mid(them), dx = c.x - o.x, dy = c.y - o.y; return Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'W' : 'E') : (dy < 0 ? 'N' : 'S'); }
  return EDGES.reduce((b, e) => edgeDist(s, c, e) < edgeDist(s, c, b) ? e : b, 'W');
}
export const toEdge = (s, u, p = u) => edgeDist(s, p, homeEdge(s, u.side));
const unitById = (s, id) => s.units.find(u => u.id === id) || null;
const alive = u => !!u && u.status === 'active'; // a unit deleted mid-battle may still be listed in the turn order (2026-11-24)
const liveUnits = s => s.units.filter(alive);
const alliance = side => (side === 'ally' ? 'player' : side) || 'player'; // Ally units fight on the players' side: never enemies, never targets (fixed 2026-10-25)
const hostile = (a, b) => alliance(a.side) !== alliance(b.side);
const friendly = (a, b) => !hostile(a, b);
const passive = (s, u) => { const o = officerOf(s, u); return (o && o.passive && o.passive.effects) || {}; };
const unitAt = (s, x, y) => liveUnits(s).find(u => u.x === x && u.y === y) || null;
const terrainAt = (s, x, y) => s.map.terrain[x + ',' + y] || 'flat';
// the battle area (David, 2026-12-14): its edge is the map's edge for the battle (state.area = {x0, y0, x1, y1}, inclusive)
const inBounds = (s, x, y) => x >= 0 && y >= 0 && x < s.map.cols && y < s.map.rows && (!s.area || (x >= s.area.x0 && y >= s.area.y0 && x <= s.area.x1 && y <= s.area.y1));
/**
 * A square's terrain effects from the battle map (terrain + overlays, added together), or null when the scene
 * has no battle map (then the older region-based terrain applies).
 */
const TRC = new WeakMap(); // speed-up (2026-11-24): a square's rules, remembered per map, while no fire, burnt square or gate can change them
function tileRules(s, x, y) {
  const sg = s.siege;
  if (!s.map.tiles || (sg && (sg.gates || (sg.fires && Object.keys(sg.fires).length) || (sg.burnt && Object.keys(sg.burnt).length)))) return tileRules0(s, x, y);
  let c = TRC.get(s.map.tiles); if (!c) { c = new Map(); TRC.set(s.map.tiles, c); }
  const k = x + ',' + y; let r = c.get(k);
  if (r === undefined) { r = tileRules0(s, x, y); if (r) { Object.freeze(r.names); Object.freeze(r); } c.set(k, r); }
  return r;
}
function tileRules0(s, x, y) {
  let tile = s.map.tiles && s.map.tiles[x + ',' + y];
  if (!tile) return null;
  tile = burnState(s, x, y, tile); // fire: a burning square has the Fire overlay; a burnt one has turned to scorched ground or ruins
  let overlays = tile.overlays || [];
  const gate = overlays.includes('city-gate') ? gateAt(s, x, y) : null;
  if (gate && gate.state === 'burned') overlays = overlays.map(o => (o === 'city-gate' ? 'ruins' : o)); // burned gates are ruins
  // a camp palisade or timber wall with a road running out through it is the camp's gate: open ground, no wall defense
  const isCampSq = (o) => o === 'camp' || (o || '').startsWith('camp-');
  const campGate = overlays.includes('road') && overlays.some(o => o === 'camp-palisade' || o === 'camp-wall')
    && ORTHO.some(([dx, dy]) => { const n = s.map.tiles[(x + dx) + ',' + (y + dy)]; const no = (n && n.overlays) || []; return n && no.includes('road') && !no.some(isCampSq); });
  if (campGate) overlays = overlays.map(o => (o === 'camp-palisade' || o === 'camp-wall' ? 'camp-gate' : o));
  const parts = [data.MAP_TERRAIN[tile.terrain] || { name: tile.terrain }, ...overlays.map(o => data.MAP_OVERLAYS[o] || { name: o })];
  const r = { move: 0, meleeDef: 0, rangedDef: 0, range: 0, atk: 0, downhill: 0, high: false, command: 0, moraleTurn: 0, healthTurn: 0, campDef: 0,
    hides: false, noSurround: false, wall: false, water: false, flammable: false, names: [], camp: overlays.some(o => o === 'camp' || o.startsWith('camp-')),
    campEdge: overlays.some(o => o === 'camp-palisade' || o === 'camp-wall') }; // a rampart square: entered from inside the camp only
  let none = false, noCav = false, bridge = false;
  for (const p of parts) {
    for (const k of ['move', 'meleeDef', 'rangedDef', 'range', 'atk', 'downhill', 'command', 'moraleTurn', 'healthTurn', 'campDef']) r[k] += p[k] || 0;
    if (p.high || (p.wall && !p.gate)) r.high = true; // hills, walls and towers are high ground; gates are ground level
    if (p.pass === 'none') none = true;
    if (p.gate && (!gate || gate.state === 'locked')) none = true; // a locked gate: no one stands in it
    if (p.pass === 'noCavalry') noCav = true;
    if (p.bridge) bridge = true;
    if (p.hides) r.hides = true;
    if (p.rough) r.rough = true;
    if (p.noSurround) r.noSurround = true;
    if (p.flammable) { r.flammable = true; r.fireRes = Math.min(r.fireRes ?? 99, p.fireRes || 0); }
    if (p.wall) r.wall = true;
    if (p.water) r.water = true;
    if (p.name) r.names.push(p.name);
  }
  // cover only counts on open ground: a road, watchtower or any other overlay in a forest leaves the unit in view
  // (a hill keeps its trees)
  if (r.hides && overlays.some(o => o !== 'hill' && !(data.MAP_OVERLAYS[o] || {}).hides)) r.hides = false;
  // a road or bridge through rough ground lets cavalry ride it normally
  if (r.rough && overlays.some(o => o === 'road' || o === 'bridge')) r.rough = false;
  // walls, gates and towers hold units, but units don't walk onto them (until ladders and gates are in)
  r.pass = (none && !bridge) || r.wall ? 'none' : noCav ? 'noCavalry' : 'all';
  return r;
}
/** Can a unit walk into this square? (u: the mover, for "not cavalry" squares) */
function passable(s, x, y, u) {
  if (!inBounds(s, x, y)) return false;
  if (u && s.siege && s.siege.gates) { const g = gateAt(s, x, y); if (g && g.skillOneSide && g.state === 'open' && alliance(u.side) !== g.skillOneSide) return false; } // a gate a skill opened for one side only
  const r = tileRules(s, x, y);
  if (r) return r.pass === 'all' || (r.pass === 'noCavalry' && !(u && (typeOf(s, u) || {}).category === 'cavalry'));
  return (data.TERRAIN[terrainAt(s, x, y)] || data.TERRAIN.flat).passable;
}
/** Can a unit be in this square at all? (walls, towers and camp ramparts hold units even though they can't be walked onto from outside) */
function standable(s, x, y) {
  if (!inBounds(s, x, y)) return false;
  const r = tileRules(s, x, y);
  return r ? r.pass !== 'none' || r.wall || r.campEdge : passable(s, x, y);
}
/** From a camp rampart square a unit only steps to other squares of the camp (not down to the outside). */
function campEdgeDrop(s, x, y, nx, ny) {
  const from = tileRules(s, x, y);
  if (!from || !from.campEdge) return false;
  const to = tileRules(s, nx, ny);
  return !(to && to.camp);
}
/** A camp's palisade or timber wall square can be stepped onto from any other square of that camp (its defenders man the rampart), never from outside. */
function campEdgeStep(s, x, y, nx, ny) {
  const to = tileRules(s, nx, ny);
  if (!to || !to.campEdge || !inBounds(s, nx, ny)) return false;
  const from = tileRules(s, x, y);
  return !!(from && from.camp);
}
/** Extra movement a square adds (its Move modifier, never below 0; Woodsmen ignore forest and trees).
 * Cavalry pay +1 more on rough ground (forest, trees, marsh, rocky, sand, ford, tall grass). */
function surcharge(s, x, y, u) {
  const r = tileRules(s, x, y);
  if (!r) return 0;
  let move = r.move;
  const tile = s.map.tiles && s.map.tiles[x + ',' + y];
  if (u && tile && trait(u, 'frontier riders')) { const f = frontierRules(tile); return Math.max(0, f.move) + (f.rough && isCavalry(s, u) ? 1 : 0); }
  if (u && tile && trait(u, 'jungle warriors')) { // Jungle Warriors (Nanman, David 2026-11-02): forest, trees and marsh cost no extra movement
    if (tile.terrain === 'forest') move -= (data.MAP_TERRAIN.forest.move || 0);
    if (tile.terrain === 'marsh') move -= (data.MAP_TERRAIN.marsh.move || 0);
    if (tile.overlays?.includes('trees')) move -= (data.MAP_OVERLAYS.trees.move || 0);
  } else if (u && tile && trait(u, 'woodsmen')) {
    if (tile.terrain === 'forest') move -= (data.MAP_TERRAIN.forest.move || 0);
    if (tile.overlays?.includes('trees')) move -= (data.MAP_OVERLAYS.trees.move || 0);
  }
  return Math.max(0, move) + (r.rough && isCavalry(s, u) ? 1 : 0);
}
const isCavalry = (s, u) => !!u && (typeOf(s, u) || {}).category === 'cavalry';
/** Rough ground for this unit: cavalry can't charge across or onto it (a road through it is clear). */
const roughFor = (s, x, y, u) => {
  if (!isCavalry(s, u)) return false;
  const tile = s.map.tiles && s.map.tiles[x + ',' + y];
  if (tile && trait(u, 'frontier riders')) return frontierRules(tile).rough;
  return !!(tileRules(s, x, y) || {}).rough;
};
/** Frontier Riders (Qiang, David 2026-10-31): sand, tall grass and rocky ground cost no extra movement and don't stop a
 *  charge. Movement and roughness of a square with those parts left out (other terrain and overlays still count). */
const FRONTIER = new Set(['sand', 'tall-grass', 'rocky']);
function frontierRules(tile) {
  const overlays = tile.overlays || [];
  const parts = [[tile.terrain, data.MAP_TERRAIN[tile.terrain]], ...overlays.map(o => [o, data.MAP_OVERLAYS[o]])].filter(([k, p]) => p && !FRONTIER.has(k));
  let move = 0, rough = false;
  for (const [, p] of parts) { move += p.move || 0; if (p.rough) rough = true; }
  if (rough && overlays.some(o => o === 'road' || o === 'bridge')) rough = false;
  return { move, rough };
}

// ---------------------------------------------------------------- walls and siege
// Wall level: city walls and fortress towers (units stand on top). Gates are ground level and can't be entered.
const overlaysAt = (s, x, y) => { const t = s.map.tiles && s.map.tiles[x + ',' + y]; return (t && t.overlays) || []; };
const isWallTop = (s, x, y) => overlaysAt(s, x, y).some(o => o === 'city-wall' || o === 'fortress-tower');
const isWallish = (s, x, y) => overlaysAt(s, x, y).some(o => o === 'city-wall' || o === 'fortress-tower' || o === 'city-gate');
const onWall = (s, u) => isWallTop(s, u.x, u.y);
/** Which way a newly placed catapult faces (1-8: 45° steps from east, clockwise, as the map drawing reads them):
 *  toward the middle of the other side's units, else toward the middle of the map. */
function catapultFacing(s, x, y, owner) {
  const mine = owner && owner !== 'host' ? alliance('player') : alliance('enemy');
  const foes = liveUnits(s).filter(u => Number.isFinite(u.x) && alliance(u.side) !== mine);
  const tx = foes.length ? foes.reduce((n, u) => n + u.x, 0) / foes.length : ((s.map && s.map.cols) || 0) / 2;
  const ty = foes.length ? foes.reduce((n, u) => n + u.y, 0) / foes.length : ((s.map && s.map.rows) || 0) / 2;
  if (tx === x && ty === y) return 7; // nowhere to look: north
  return ((Math.round(Math.atan2(ty - y, tx - x) / (Math.PI / 4)) % 8) + 8) % 8 + 1;
}
function siegeState(s) { if (!s.siege) s.siege = { ladders: [], dropped: [], gates: [] }; if (!s.siege.gates) s.siege.gates = []; return s.siege; }

// ---------------------------------------------------------------- fire
// A square that catches fire burns for its burn time (rounds, the longest of its flammable parts), then burns
// down: flammable parts turn into what they burn into (scorched ground, ruins, or nothing).
// Spreading (David, 2026-11-04): at the end of each round every square that was burning spreads to one adjacent
// flammable square (diagonals count), picked at random. A square's fire resistance is how many spreads it takes
// before it catches (0: the first); each spread (or Fire Arrows hit) that doesn't light it wears one off (siege.scorch).
// Crossing a burning square costs 5 morale; ending a turn in one costs 10 troops and 5 morale (the Fire overlay).
// Extinguish: a unit next to a fire (or in it) puts it out instead of attacking: it loses 11 minus a Yin/Yang roll
// in troops and as much morale, nothing if a water square is next to it.
//   siege.fires: { "x,y": { left } }   siege.burnt: { "x,y": true }   siege.scorch: { "x,y": spreads taken }
const burnPart = (id, kind) => (kind === 'terrain' ? data.MAP_TERRAIN[id] : data.MAP_OVERLAYS[id]) || null;
/** The square as fire has left it: burning adds the Fire overlay, burnt replaces its flammable parts. */
function burnState(s, x, y, tile) {
  const sg = s.siege, k = x + ',' + y;
  if (!sg || (!sg.burnt?.[k] && !sg.fires?.[k])) return tile;
  let terrain = tile.terrain, overlays = [...(tile.overlays || [])];
  if (sg.burnt?.[k]) {
    const tp = burnPart(terrain, 'terrain');
    if (tp?.flammable) terrain = tp.burnsInto && data.MAP_TERRAIN[tp.burnsInto] ? tp.burnsInto : terrain === 'forest' ? 'scorched' : terrain;
    const out = [];
    for (const o of overlays) {
      const op = burnPart(o, 'overlay');
      if (!op?.flammable) { out.push(o); continue; }
      const into = op.burnsInto;
      if (into && data.MAP_OVERLAYS[into]) out.push(into);
      else if (into && data.MAP_TERRAIN[into]) terrain = into;
    }
    overlays = out;
  }
  if (sg.fires?.[k] && !overlays.includes('fire')) overlays.push('fire');
  return { ...tile, terrain, overlays };
}
/** Is this square flammable, and how long does it burn? null when it can't burn (or already burnt). */
function burnInfo(s, x, y) {
  const k = x + ',' + y, tile = s.map.tiles && s.map.tiles[k];
  if (!tile || s.siege?.burnt?.[k]) return null;
  const parts = [burnPart(tile.terrain, 'terrain'), ...(tile.overlays || []).map(o => burnPart(o, 'overlay'))].filter(p => p?.flammable);
  if (!parts.length) return null;
  return { burnTime: Math.max(1, ...parts.map(p => p.burnTime || 1)), name: parts.map(p => p.name).join(', ') };
}
/** Set a square alight. Returns false if it can't burn or is already burning. */
function igniteTile(s, x, y, why) {
  const info = burnInfo(s, x, y), k = x + ',' + y;
  if (!info) return false;
  const sg = siegeState(s); sg.fires = sg.fires || {}; sg.burnt = sg.burnt || {};
  if (sg.fires[k]) return false;
  sg.fires[k] = { left: info.burnTime };
  log(s, (why ? why + ': ' : '') + 'the ' + info.name.toLowerCase() + ' at ' + k + ' catches fire (burns for ' + info.burnTime + ' round' + (info.burnTime === 1 ? '' : 's') + ').', { type: 'setFire', x, y });
  // one store: fire on any square of a large supply depot takes all of it
  if (overlaysAt(s, x, y).includes('supply-depot-large'))
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (overlaysAt(s, x + dx, y + dy).includes('supply-depot-large')) igniteTile(s, x + dx, y + dy, 'The stores burn');
  return true;
}
const ALL8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
/** Can spreading fire reach this square? Not open plains (David, 2026-11-17): only if something on it burns (trees,
 *  buildings, camps...). Plains can still be set alight on purpose. */
function spreadsTo(s, x, y) {
  const tile = s.map.tiles && s.map.tiles[x + ',' + y]; if (!tile) return false;
  if (tile.terrain !== 'plains') return true;
  return (tile.overlays || []).some(o => burnPart(o, 'overlay')?.flammable);
}
/** Burn objectives (David, 2026-11-17): flammable objective squares next to this unit that its side has to burn. */
function burnObjectiveTiles(s, u) {
  if (alliance(u.side) !== 'player') return [];
  const out = [];
  for (const c of (s.objectives && s.objectives.victory) || []) {
    if (c.type !== 'burn' || c.x == null || c.y == null) continue;
    for (const [x, y] of areaOf(c)) { // any square of the object will do: a large depot burns as one
      if (manhattan(u, { x, y }) !== 1 || !burnInfo(s, x, y) || s.siege?.fires?.[x + ',' + y]) continue;
      out.push([x, y]);
    }
  }
  return out;
}
/** The squares this unit can set alight now: next to it under a Set Aflame tactic, or a burn objective next to it. */
function setFireTiles(s, u) {
  const out = pendingTactic(s, u, 'setFire') ? [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => [u.x + dx, u.y + dy]).filter(([x, y]) => burnInfo(s, x, y) && !s.siege?.fires?.[x + ',' + y]) : [];
  for (const t of burnObjectiveTiles(s, u)) if (!out.some(([x, y]) => x === t[0] && y === t[1])) out.push(t);
  return out;
}
/** Fire reaching a square: it catches once its fire resistance is worn away, else loses one point of it. */
function scorchTile(s, x, y, why) {
  const k = x + ',' + y, sg = siegeState(s); sg.scorch = sg.scorch || {};
  const tr = tileRules(s, x, y);
  const left = Math.max(0, ((tr && tr.fireRes) || 0) - (sg.scorch[k] || 0));
  if (left <= 0) { delete sg.scorch[k]; return igniteTile(s, x, y, why); }
  sg.scorch[k] = (sg.scorch[k] || 0) + 1;
  log(s, 'Fire licks at the ' + (burnInfo(s, x, y)?.name || 'square').toLowerCase() + ' at ' + k + ' (burn resistance ' + (left - 1) + ' left).', { type: 'scorch', x, y });
  return false;
}
/** End of a round: every fire spreads to one random flammable neighbour, then fires burn down. */
function burnRound(s) {
  const sg = s.siege; if (!sg?.fires) return;
  const burning = Object.keys(sg.fires);
  for (const k of burning) {
    const [x, y] = k.split(',').map(Number);
    const near = ALL8.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => inBounds(s, nx, ny) && burnInfo(s, nx, ny) && spreadsTo(s, nx, ny) && !sg.fires[nx + ',' + ny]);
    if (!near.length) continue;
    const [nx, ny] = near[Math.floor(rng() * near.length) % near.length];
    scorchTile(s, nx, ny, 'The fire spreads');
  }
  for (const k of burning) {
    const f = sg.fires[k]; if (!f) continue;
    f.left -= 1;
    if (f.left > 0) continue;
    const [x, y] = k.split(',').map(Number), info = burnInfo(s, x, y);
    delete sg.fires[k]; sg.burnt = sg.burnt || {}; sg.burnt[k] = true;
    log(s, 'The ' + (info ? info.name.toLowerCase() : 'square') + ' at ' + k + ' burns down.', { type: 'burntDown', x, y, gate: !!gateAt(s, x, y) });
    strandedByFire(s, x, y);
  }
}
/** Heavy losses for a unit whose bridge or boat burns away under it (David, 2026-11-04): a quarter of its full health, and morale. */
const STRANDED_LOSS = 0.25, STRANDED_MORALE = 10;
/** A unit left on water when the bridge or boat under it burns away scrambles to the nearest dry square, with heavy losses. */
function strandedByFire(s, x, y) {
  const u = unitAt(s, x, y); if (!u || !alive(u) || passable(s, x, y, u)) return;
  // nearest free square it could stand on, by steps over open ground (ties: the first found)
  const seen = new Set([x + ',' + y]), q = [[x, y]];
  let to = null;
  while (q.length && !to) {
    const [cx, cy] = q.shift();
    for (const [dx, dy] of ALL8) {
      const nx = cx + dx, ny = cy + dy, nk = nx + ',' + ny;
      if (seen.has(nk) || !inBounds(s, nx, ny)) continue;
      seen.add(nk);
      if (passable(s, nx, ny, u) && !unitAt(s, nx, ny)) { to = { x: nx, y: ny }; break; }
      q.push([nx, ny]);
    }
  }
  const loss = colossalCap(u, Math.ceil(Math.max(1, u.maxMen || 100) * STRANDED_LOSS));
  u.men = Math.max(0, u.men - loss);
  u.morale = clamp(u.morale - STRANDED_MORALE, 0, 100);
  if (to) { u.x = to.x; u.y = to.y; }
  log(s, u.name + (to ? ' scrambles from the burning wreck to ' + to.x + ',' + to.y : ' is trapped on the burning wreck') + ': -' + loss + ' troops, -' + STRANDED_MORALE + ' morale.', { type: 'stranded', unit: u.id, loss, to });
  settle(s);
}
/** City gates: { id, squares: [[x, y]...], owner: 'friendly' | 'enemy', state: 'locked' | 'open' | 'broken' | 'burned' }. */
const gateAt = (s, x, y) => (s.siege && s.siege.gates ? s.siege.gates.find(g => g.squares.some(([gx, gy]) => gx === x && gy === y)) : null) || null;
const gateBlocks = (g) => !g || g.state === 'locked';
/** A gate's hit points (David, 2026-11-01): 80 per gate square, so a double gate has 160. Set on first use. */
const GATE_HP = 80;
function gateHp(g) { if (!g) return null; if (!(g.maxHp > 0)) g.maxHp = GATE_HP * (g.squares ? g.squares.length : 1); if (g.hp == null) g.hp = g.maxHp; return g; }
/** May this unit attack that gate? Only units of the other side, while the gate still stands (locked or open). */
function gateHostile(u, g) {
  if (!g || !(g.state === 'locked' || g.state === 'open')) return false;
  const side = alliance(u.side);
  return g.owner === 'enemy' ? side === 'player' : side === 'enemy';
}
/** Catapults (David, 2026-11-04; reworked 2026-11-20): a ranged unit on a catapult square works it. Every shot it makes is a
 *  catapult shot: range 12 flat (no other range bonus), Damage 12, Pen 12 (were 10), Attack +6, a base Splash Attack; the officer's
 *  Command and weapon skill and the unit's traits don't count; unit tier and battlefield-skill auras do. Splash Attack+
 *  (4 to each enemy next to the target). It bombards enemy gates up to 12 away: its attack roll + Damage 10 + Pen 10 (David, 2026-11-20). */
// 2026-12-02 (David): Damage and Pen 12, and Siege Stones: its shots ignore Shielded and Deflect (their casualty cuts and ranged defense)
const CATAPULT = { range: 12, damage: 12, pen: 12, attack: 6, splash: 2 };
const CATAPULT_RANGE = CATAPULT.range, CATAPULT_REACH = CATAPULT.range + 0.5;
/** Firing arcs (David, 2026-12-02): a catapult shoots only into the quarter circle it faces: within 12.5 squares in a straight
 *  line and within 45° of its facing (the edge lines count), never at a square next to it. Facing: a crew's turn in battle
 *  (siege.catTurn), else the catapult set up at deployment, else the map's drawing; none known: every way. */
function catapultDir(s, x, y) {
  const k = x + ',' + y, sg = s.siege, t = sg && sg.catTurn && sg.catTurn[k];
  if (t) return t;
  const c = sg && (sg.catapults || []).find(c => c.x === x && c.y === y); if (c && c.dir) return c.dir;
  const tile = s.map && s.map.tiles && s.map.tiles[k];
  return tile && Number.isFinite(tile.facingDeg) ? ((Math.round(tile.facingDeg / 45) % 8) + 8) % 8 + 1 : 0;
}
function inCatapultArc(s, u, tx, ty) {
  const dx = tx - u.x, dy = ty - u.y;
  if (Math.abs(dx) + Math.abs(dy) < 2 || dx * dx + dy * dy > CATAPULT_REACH * CATAPULT_REACH) return false;
  const d = catapultDir(s, u.x, u.y); if (!d) return true;
  const fa = (d - 1) * Math.PI / 4, fx = Math.cos(fa), fy = Math.sin(fa);
  return dx * fx + dy * fy >= Math.SQRT1_2 * Math.hypot(dx, dy) - 1e-9;
}
const onCatapult = (s, u) => overlaysAt(s, u.x, u.y).includes('catapult') && !(s.siege && s.siege.burnt && s.siege.burnt[u.x + ',' + u.y]) && (typeOf(s, u) || {}).weapon === 'ranged'; // only ranged units work a catapult (David, 2026-11-04)
const gateDist = (g, u) => Math.min(...g.squares.map(([x, y]) => Math.abs(x - u.x) + Math.abs(y - u.y)));
const gateTargets = (s, u) => (onCatapult(s, u) || SK.flag(s, u, 'gateRange')
  ? (s.siege && s.siege.gates ? s.siege.gates.filter(g => (onCatapult(s, u) && g.squares.some(([x, y]) => inCatapultArc(s, u, x, y))) || gateDist(g, u) <= (Number(SK.flag(s, u, 'gateRange')) || 0)) : [])
  : gatesNear(s, u)).filter(g => gateHostile(u, g));
/** Gates next to the unit. */
const gatesNear = (s, u) => (s.siege && s.siege.gates ? s.siege.gates.filter(g => g.squares.some(([x, y]) => Math.abs(x - u.x) + Math.abs(y - u.y) === 1)) : []);
/** May this unit open or close that gate? Its owners from either side; anyone from inside the city. */
function gateKeyHolder(s, u, g) {
  if (insideCity(s, u.x, u.y)) return true;
  const side = alliance(u.side);
  return g.owner === 'enemy' ? side === 'enemy' : side === 'player' || side === 'ally';
}
const hasLadder = (s, x, y) => !!(s.siege && s.siege.ladders.includes(x + ',' + y));
/** Stairs (David, 2026-11-01): a square beside a wall that units walk up from, onto the wall and back down. */
const stairsAt = (s, x, y) => overlaysAt(s, x, y).includes('stairs');
/** Squares inside the city walls: everything the map edge can't reach without crossing a wall, gate or tower. */
function insideSet(s) {
  if (s._inside) return s._inside;
  // gates that say which way they face (David, 2026-12-02): inside is what the gate's inner side reaches without crossing a
  // wall, gate or tower (so cities that run to the map's edge still have an inside); a gate whose two sides join is ignored
  const faced = (s.siege?.gates ?? []).filter(g => g.facing && (g.facing.dx || g.facing.dy));
  if (faced.length && s.map.tiles) {
    const reach = (starts) => { const seen = new Set(), q = [...starts];
      while (q.length) { const [x, y] = q.pop(), k = x + ',' + y; if (seen.has(k) || !inBounds(s, x, y) || isWallish(s, x, y)) continue; seen.add(k); for (const [dx, dy] of ORTHO) q.push([x + dx, y + dy]); }
      return seen; };
    const inside = new Set();
    for (const g of faced) {
      const ins = reach(g.squares.map(([x, y]) => [x - g.facing.dx, y - g.facing.dy])), outs = g.squares.map(([x, y]) => (x + g.facing.dx) + ',' + (y + g.facing.dy));
      if (outs.some(k => ins.has(k))) continue;
      for (const k of ins) inside.add(k);
    }
    if (inside.size) return (s._inside = inside);
  }
  const out = new Set();
  if (!s.map.tiles || !Object.values(s.map.tiles).some(t => (t.overlays || []).some(o => o === 'city-wall' || o === 'city-gate' || o === 'fortress-tower'))) return (s._inside = out);
  const { cols, rows } = s.map, seen = new Set(), q = [];
  for (let x = 0; x < cols; x++) for (const y of [0, rows - 1]) q.push([x, y]);
  for (let y = 0; y < rows; y++) for (const x of [0, cols - 1]) q.push([x, y]);
  while (q.length) {
    const [x, y] = q.pop(), k = x + ',' + y;
    if (seen.has(k) || !inBounds(s, x, y) || isWallish(s, x, y)) continue;
    seen.add(k);
    for (const [dx, dy] of ORTHO) q.push([x + dx, y + dy]);
  }
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) { const k = x + ',' + y; if (!seen.has(k) && !isWallish(s, x, y)) out.add(k); }
  return (s._inside = out);
}
const insideCity = (s, x, y) => insideSet(s).has(x + ',' + y);
/**
 * Can these two adjacent units fight in melee? Same level always; a wall top and the city inside always;
 * a wall top and the ground outside only where a ladder stands on that wall square.
 */
function meleeLevelOk(s, a, b) {
  const wa = onWall(s, a), wb = onWall(s, b);
  if (wa === wb) return true;
  const g = wa ? b : a, w = wa ? a : b;
  return insideCity(s, g.x, g.y) || hasLadder(s, w.x, w.y) || stairsAt(s, g.x, g.y);
}
/** A ranged shot from the ground stops at the walls: any wall, gate or tower between the two squares blocks it. */
function wallBlocksShot(s, a, d) {
  if (!s.map.tiles || onWall(s, a)) return false;
  const n = Math.max(Math.abs(d.x - a.x), Math.abs(d.y - a.y)) * 4;
  for (let i = 1; i < n; i++) {
    const x = Math.round(a.x + (d.x - a.x) * i / n), y = Math.round(a.y + (d.y - a.y) * i / n);
    if ((x === a.x && y === a.y) || (x === d.x && y === d.y)) continue;
    if (isWallTop(s, x, y) || (overlaysAt(s, x, y).includes('city-gate') && gateBlocks(gateAt(s, x, y)))) return true;
  }
  return false;
}
/** Behind a mountain (David, 2026-11-16): a ranged attack can't hit a unit from directly across the mountain square next
 *  to it, i.e. when the attacker is in the same row or column and the defender's neighbouring square toward the attacker
 *  is a mountain. */
function mountainShields(s, a, d) {
  if (!s.map.tiles || (a.x !== d.x && a.y !== d.y)) return false;
  const nx = d.x + Math.sign(a.x - d.x), ny = d.y + Math.sign(a.y - d.y);
  if (nx === a.x && ny === a.y) return false;
  return (s.map.tiles[nx + ',' + ny] || {}).terrain === 'mountain';
}
/** What siege equipment a unit carries: 'ladders' | 'engine' | null. */
const carrying = (u) => (u && u.carry) || null;
/** Drop a unit's equipment on its square (by choice, or when it falls). */
function dropEquipment(s, u, why) {
  const kind = carrying(u); if (!kind) return;
  siegeState(s).dropped.push({ x: u.x, y: u.y, kind });
  u.carry = null;
  log(s, u.name + (why || ' drops its ') + (kind === 'ladders' ? 'siege ladders' : 'siege engine') + '.', { type: 'dropEquipment', x: u.x, y: u.y, kind });
}
/** Pick up equipment lying on the unit's square (only with empty hands). */
function pickUpEquipment(s, u) {
  if (carrying(u) || !s.siege) return;
  const i = s.siege.dropped.findIndex(d => d.x === u.x && d.y === u.y);
  if (i < 0) return;
  const [d] = s.siege.dropped.splice(i, 1);
  u.carry = d.kind;
  log(s, u.name + ' picks up the ' + (d.kind === 'ladders' ? 'siege ladders' : 'siege engine') + '.', { type: 'pickUpEquipment', x: u.x, y: u.y, kind: d.kind });
}
/** Empty wall squares with a ladder next to the unit that it may climb (not cavalry, nor units carrying equipment). */
function climbTiles(s, u) {
  if (!s.siege || onWall(s, u) || carrying(u) || (typeOf(s, u) || {}).category === 'cavalry') return [];
  return ORTHO.map(([dx, dy]) => [u.x + dx, u.y + dy]).filter(([x, y]) => hasLadder(s, x, y) && !unitAt(s, x, y));
}
/** Wall squares next to the unit where it could set a ladder (carrying ladders, from the ground). */
function ladderTiles(s, u) {
  if (carrying(u) !== 'ladders' || onWall(s, u)) return [];
  return ORTHO.map(([dx, dy]) => [u.x + dx, u.y + dy]).filter(([x, y]) => isWallTop(s, x, y) && !hasLadder(s, x, y));
}
const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const sign = n => (n > 0 ? 1 : n < 0 ? -1 : 0);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function log(s, text, detail) {
  s.log.push({ t: Date.now(), round: s.turn.round, text, detail: detail || null });
  if (s.log.length > MAX_LOG) s.log.splice(0, s.log.length - MAX_LOG);
}

/**
 * Can this unit use its officer's battlefield active now? (David, 2026-10-26)
 * - one officer skill per turn; the unit must have MORE morale than the cost (paying can't take it to 0)
 * - recharge: turns (battle rounds) to wait after a use, so used in round R with recharge N it is ready in R+N;
 *   perBattle: once per battle
 * - lastStand: only usable at 25 morale or less (no other morale requirement)
 * - every other active needs at least 75 morale (David, 2026-11-09), unless its own rule caps morale lower,
 *   or the unit is Readied (a battlefield skill reset its active); an enemy skill may raise the 75 (skillMinUp)
 *   (an automated active whose require has moraleBelow, e.g. a desperate or last-stand skill)
 */
const ACTIVE_MIN_MORALE = 75, LAST_STAND_MAX_MORALE = 25;
function skillCheck(s, u, o) {
  const sk = o && o.skill;
  if (!sk) return { ok: false, reason: 'No officer skill' };
  if (u.round && u.round.skillUsed) return { ok: false, reason: 'Officer skill already used this turn' };
  if (SK.status(s, u, 'noSkills')) return { ok: false, reason: "Can't use battlefield actives now" };
  { const why = SK.activeBlocked(s, u); if (why) return { ok: false, reason: why }; }
  const cost = Number(sk.moraleCost) || 0, round = (s.turn && s.turn.round) || 0;
  if (sk.perBattle && fx(u).skillLast != null) return { ok: false, reason: 'Already used this battle' };
  const n = Number(sk.recharge) || 0;
  if (n && fx(u).skillLast != null && round < fx(u).skillLast + n) {
    const left = fx(u).skillLast + n - round;
    return { ok: false, reason: 'Recharging: ' + left + ' turn' + (left === 1 ? '' : 's'), left };
  }
  const free = !!(s.units && SK.flag(s, u, 'freeActive')); // Heaven-Sent Talent: no cost, no minimum (David, 2026-11-19)
  if (sk.lastStand) { if (u.morale > LAST_STAND_MAX_MORALE) return { ok: false, reason: 'Last stand: only at ' + LAST_STAND_MAX_MORALE + ' morale or less' }; }
  else if (SK.activeMoraleCap(s, u) == null && !free && !(s.units && SK.flag(s, u, 'readied'))) { // Readied (a skill reset it): no minimum this time
    const min = ACTIVE_MIN_MORALE + ((s.units && Number(SK.stat(s, u, 'skillMinUp'))) || 0); // an enemy skill may raise it
    if (u.morale < min) return { ok: false, reason: 'Needs at least ' + min + ' morale' };
  }
  if (cost && !free && u.morale <= cost) return { ok: false, reason: 'Needs more than ' + cost + ' morale' };
  return { ok: true, reason: '' };
}

/** An enemy officer's passive "no rear attacks near me": attackers within 2 tiles of that unit get no rear bonus. */
function rearDenied(s, attacker) {
  return liveUnits(s).some(o => hostile(o, attacker) && passive(s, o).noRearNearby && manhattan(o, attacker) <= 2);
}

function moraleState(m) {
  if (m <= 0) return 'Surrendered';
  if (m <= 25) return 'Demoralized';
  if (m >= 75) return 'Encouraged';
  return 'Neutral';
}

// ---------------------------------------------------------------- traits
// A unit's traits come from its Traits tab as { "base name": tier }, tier 1 = base, 2 = "+", 3 = "++".
function trait(u, base) { if (u && u._catShot) return 0; /* a catapult shot: the crew's traits don't count (David, 2026-11-20) */ const t = u && u.traitTiers; const v = (t && t[base]) || 0; return u && u.fx ? SK.traitTier(u, base, v) : v; } // battlefield skills may grant, raise or take traits
/** Suppressing Fire (David, 2026-10-29): movement -1 (min 1; was -2 until 2026-12-02); a suppressed unit loses Hold, Brace, Anti-Cavalry and Charge Reflection until it wears off. */
const suppressed = (u) => !!(u && u.fx && u.fx.suppressed);
/** Suppressing Fire's roll penalties: Attack −2, melee and ranged defense −2 (David, 2026-11-30; was Attack −1, melee defense −1).
 *  Sims can still set globalThis.__qinSuppressRule = 'old'. */
const suppressRule = () => globalThis.__qinSuppressRule || 'new';
/** Hybrid, or Throwing Axes (Hybrid without the melee Attack -2: David, 2026-10-29): a ranged unit that also fights adjacent enemies in melee. */
/** A Hybrid's melee roll modifiers (attack: its own melee attacks; defense: when it is attacked in melee). Sims may override with globalThis.__qinHybridMelee. */
const HYBRID_MELEE = { attack: -2, defense: 0 };
/** How Shielded works: 'pct' (the rule since 2026-11-26, David's option 1) = ranged attacks inflict 25 / 40 / 55 / 70% (EX) fewer casualties;
 *  'roll' = the old ranged defense +2 / +4 / +6 / +8 on the roll; 'dmg' = only the damage-over-armor part is cut. Sims set globalThis.__qinShieldMode. */
const shieldMode = () => globalThis.__qinShieldMode || 'pct';
const SHIELD_PCT = [25, 40, 55, 70];
const DEFLECT_PCT = 50;
const hybridMods = () => globalThis.__qinHybridMelee || HYBRID_MELEE;
/** Throwing Axes / Spear Crossbow: Attack -2 on their ranged attacks (they fight in melee without a penalty; David, 2026-11-25). Sims may override with globalThis.__qinThrowRanged. */
const THROW_RANGED = -2; // David, 2026-11-25
const throwRanged = () => globalThis.__qinThrowRanged ?? THROW_RANGED;
const hybridOf = (u) => !!(trait(u, 'hybrid') || trait(u, 'throwing axes') || trait(u, 'spear crossbow'));
const holdingNow = (u) => !!(u && u.round && u.round.holding) && !suppressed(u) && !SK.status(null, u, 'stripDefenses');
/** Colossal (War Elephants, David 2026-11-03): the unit loses at most 1 health to any one attack (or other hit). */
const colossalCap = (u, n) => (n > 0 && trait(u, 'colossal') ? 1 : n);
const tierVal = (tier, vals) => (tier ? vals[Math.min(tier, vals.length) - 1] : 0);
/** Lasting per-unit battle effects (poison, sunder, reload, slowed, stood still last turn). */
function fx(u) { if (!u.fx) u.fx = {}; return u.fx; }
/** A hill, forest (or Trees) or rocky square, as it stands now (burnt forest no longer counts): Mountain Passes. */
/** Jungle Warriors ground: forest, Trees or marsh. */
function jungleGround(s, x, y) {
  let t = s.map && s.map.tiles && s.map.tiles[x + ',' + y];
  if (!t) return false;
  t = burnState(s, x, y, t);
  return t.terrain === 'forest' || t.terrain === 'marsh' || (t.overlays || []).includes('trees');
}
function mountainGround(s, x, y) {
  let t = s.map && s.map.tiles && s.map.tiles[x + ',' + y];
  if (!t) return false;
  t = burnState(s, x, y, t);
  const o = t.overlays || [];
  return t.terrain === 'forest' || t.terrain === 'rocky' || o.includes('hill') || o.includes('trees');
}
/** Scholar's Peace (Liu Biao, David 2026-11-01): while above 50 morale, the first morale loss each round is 3 smaller. */
function peaceCut(s, u, n) {
  if (!(n > 0) || !trait(u, "scholar's peace") || !(u.morale > 50)) return n;
  const r = (s.turn && s.turn.round) || 0;
  if (fx(u).peaceRound === r) return n;
  fx(u).peaceRound = r;
  log(s, u.name + " loses 3 less morale (Scholar's Peace).", { type: 'scholarsPeace', unit: u.id });
  return Math.max(0, n - 3);
}
/** Extra range from Range Up (if the unit stood still on its last turn). */
function rangeBonus(s, u) { return (fx(u).stillLast ? tierVal(trait(u, 'range up'), [1, 2]) : 0) + SK.stat(s, u, 'range'); }

// ---------------------------------------------------------------- tactics
// Placed before initiative by each side's tactician; hidden until they fire (once), then active for their duration.
const TACTIC_SIDES = ['player', 'ally', 'enemy'];
const SIDE_LABEL = { player: 'Player', ally: 'Ally', enemy: 'Enemy', neutral: 'Neutral' };
const tacticDef = key => data.TACTICS.find(t => t.key === key) || null;
const inTacticArea = (t, u) => Math.abs(u.x - t.x) <= t.size && Math.abs(u.y - t.y) <= t.size;
const tacticLive = (s, t) => t.state === 'active' && (t.untilRound === undefined || s.turn.round <= t.untilRound);
/** Active tactics of these keys helping unit u right now (only ever units of the side that placed them). */
function tacticsOn(s, u, keys) {
  const T = s.tactics; if (!T || !u) return [];
  const ks = [].concat(keys);
  return T.placed.filter(t => ks.includes(t.key) && t.side === u.side && tacticLive(s, t) &&
    (tacticDef(t.key).bound ? t.unitId === u.id : inTacticArea(t, u)));
}
const hasTactic = (s, u, k) => tacticsOn(s, u, k).length > 0;
/** A hidden tactic of u's side with this trigger that covers u (it would fire). */
const pendingTactic = (s, u, trigger) => !!(s.tactics && s.tactics.phase === 'battle' && s.tactics.placed.some(t =>
  t.state === 'hidden' && t.side === u.side && tacticDef(t.key).trigger === trigger && (t.key === 'raiseFlag' ? t.x === u.x && t.y === u.y : inTacticArea(t, u))));

function triggerTactic(s, t, u) {
  { const c = SK.cancelsTactic(s, t.side); if (c) { t.state = 'spent'; log(s, SIDE_LABEL[t.side] + ' tactic ' + (tacticDef(t.key) || {}).name + ' comes to nothing (' + c.by + ').', { type: 'tactic', cancelled: true }); return; } }
  const def = tacticDef(t.key);
  t.state = def.turns ? 'active' : 'spent';
  t.firedRound = s.turn.round;
  t.untilRound = def.turns ? s.turn.round + def.turns - 1 : s.turn.round;
  if (def.bound && u) t.unitId = u.id;
  log(s, SIDE_LABEL[t.side] + ' tactic: ' + def.name + '!' + (t.tactician ? ' (' + t.tactician + ')' : '') + ' ' + def.text,
    { type: 'tactic', tactic: { id: t.id, key: t.key, name: def.name, side: t.side, x: t.x, y: t.y, size: t.size, tactician: t.tactician || null } });
}
/** Fire every hidden tactic of u's side whose trigger is `event` and whose square holds u. */
function fireTactics(s, event, u) {
  const T = s.tactics;
  if (!T || T.phase !== 'battle' || !u) return [];
  if (SK.status(s, u, 'noTactics')) return []; // a battlefield skill: it can't set off tactics
  const fired = [];
  for (const t of T.placed) {
    if (t.state !== 'hidden' || t.side !== u.side) continue;
    const def = tacticDef(t.key);
    if (!def || def.trigger !== event) continue;
    if (t.key === 'raiseFlag' ? !(u.x === t.x && u.y === t.y) : !inTacticArea(t, u)) continue;
    triggerTactic(s, t, u);
    fired.push(t);
  }
  return fired;
}
/** The officer's skill in the unit's weapon; two-weapon units (skill2, e.g. Azure Dragons) use the higher (David, 2026-10-28). */
function officerWeaponLevel(o, t) {
  if (!o || !t) return 0;
  const sk = o.skills || {}, get = (k) => Number(sk[k] ?? sk[String(k || '').toLowerCase()]) || 0;
  return Math.max(get(t.skill), t.skill2 ? get(t.skill2) : 0);
}
const heroOfficer = (s, u) => { const o = officerOf(s, u), t = typeOf(s, u); return !!(o && t && officerWeaponLevel(o, t) >= 5); };

function movementOf(s, u) {
  const t = typeOf(s, u);
  const slowed = fx(u).slow ? 1 : 0; // Barbed Arrows
  const load = carrying(u) === 'engine' ? 1 : 0; // a siege engine is heavy; ladders cost nothing (David, 2026-11-04)
  const saddle = saddleOf(s, u) >= 3 ? 1 : 0; // Saddle++: movement +1
  // whatever slows it, a unit can always move at least 1 tile (David, 2026-10-25)
  const supp = suppressed(u) ? 1 : 0; // Suppressing Fire: movement -1 (still at least 1; was -2 until David, 2026-12-02)
  let m = Math.max(1, (t ? t.move : 4) + (passive(s, u).moveBonus || 0) - slowed - load + saddle - supp + SK.stat(s, u, 'move'));
  const free = SK.flag(s, u, 'ignoreMoveLimits'); // enemy effects that halve or stop its movement don't apply
  if (!free && SK.status(s, u, 'halfMove')) m = Math.max(1, Math.floor(m / 2)); // officers' battlefield skills (David, 2026-11-05)
  if (!free && SK.status(s, u, 'maxMove1')) m = 1;
  if (u.round && u.round.shocked) m = 1; // shocked by a charge: 1 tile this turn (David, 2026-11-10; was no movement)
  return m;
}

/** Heroic actions in battles are off for now (David, 2026-10-25); the code stays for later. */
const HEROIC_ENABLED = false;

function newRoundFlags() {
  return { activated: false, moved: false, cannotMove: false, holding: false, attacked: false,
    skillUsed: false, heroicUsed: false, meleeTarget: null, meleeAttacker: null,
    madeAttack: false, wasAttacked: false, // for facing: has it attacked / been attacked this round
    attacksTaken: 0, rangedTaken: 0, shocked: false }; // attacks against it this round; ranged ones for Deflect
}

// ---------------------------------------------------------------- dice

let rng = Math.random;
function setRng(fn) { rng = fn; }
function d10() { return Math.floor(rng() * 10); }
// Campaign homebrew: a double counts as its face value (double 8 = 8), not 0.
function yinYang() { const yin = d10(), yang = d10(); return { yin, yang, value: yin === yang ? yin : Math.abs(yin - yang) }; }

// ---------------------------------------------------------------- movement

/** Could `u` step from (x,y) to (nx,ny) as far as the ground goes (other units ignored)? Wall tops: along the wall,
 * and to and from the city inside (not down to the outside); camp ramparts only from inside the camp. */
function terrainStep(s, u, x, y, nx, ny) {
  const fromWall = isWallTop(s, x, y), toWall = isWallTop(s, nx, ny);
  const ok = fromWall && toWall ? true : fromWall ? (insideCity(s, nx, ny) || stairsAt(s, nx, ny)) && passable(s, nx, ny, u)
    : toWall ? insideCity(s, x, y) || stairsAt(s, x, y) : passable(s, nx, ny, u) || campEdgeStep(s, x, y, nx, ny);
  return ok && !campEdgeDrop(s, x, y, nx, ny);
}

// Tiles reachable by `u` with `budget` movement. Units block movement.
// Campaign rule (David, 2026-10-27): a move costs 1 per square walked plus the single biggest surcharge
// on the path, paid once (three forest squares cost 3 + 1 = 4, not 6).
/** A road (or the bridge that carries it) on this square: a move that passes through or ends on one gets 1 extra square. */
const ROAD_BONUS = 1;
function onRoad(s, x, y) { const t = s.map.tiles && s.map.tiles[x + ',' + y]; return !!t && (t.overlays || []).some(o => o === 'road' || o === 'bridge'); }
function reachable(s, u, budget) {
  // Units may move through friendly units (not stop on them); Heavy units, and all enemies, block.
  // Roads (David, 2026-11-05): a move that passes through or ends on a road square costs 1 less, once (like the
  // single biggest surcharge it pays); starting on one doesn't count. Road and forest on the same path cancel out.
  // The cheapest path wins; on a tie, one clear of rough ground, then the longer walk (for a charge).
  // out: "x,y" -> movement spent (empty squares only); out.steps: squares walked; out.rough: keys whose path crossed or ended on rough ground.
  const out = new Map(), steps = new Map(), rough = new Set(), fire = new Map(); const key = (x, y) => x + ',' + y;
  const burningAt = (x, y) => !!(s.siege && s.siege.fires && s.siege.fires[key(x, y)]);
  const start = key(u.x, u.y);
  const seen = new Map(); // "x,y,m,r" -> fewest squares walked to reach that square with max surcharge m and rough flag r
  const bestAt = new Map(); // "x,y" -> [cost, rough, steps, fires] of the best path so far
  // cheapest first; then through the fewest fires; then clear of rough ground; then the longer walk
  const better = (a, b) => !b || a[0] < b[0] || (a[0] === b[0] && (a[3] < b[3] || (a[3] === b[3] && (a[1] < b[1] || (a[1] === b[1] && a[2] > b[2])))));
  bestAt.set(start, [0, 0, 0, 0]); steps.set(start, 0);
  const rd0 = 0; // starting on a road doesn't count: the move must enter a road square (David, 2026-11-05)
  const nodes = [[u.x, u.y, -1]], node = new Map(); // squares walked, for the path each best square was reached by
  const q = [[u.x, u.y, 0, 0, 0, 0, rd0, 0]]; // x, y, squares walked, max surcharge, rough, burning squares passed through, road used, path node
  seen.set(start + ',0,0,0,' + rd0, 0);
  const costOf = (e) => e[2] + e[3] - (e[6] ? ROAD_BONUS : 0);
  // officers' battlefield skills (David, 2026-11-05)
  const ign = SK.flag(s, u, 'ignoreTerrainCost'), ignAll = Array.isArray(ign) && ign.includes('all');
  const ignored = (x, y) => !!ign && (ignAll || (Array.isArray(ign) && SK.onTerrain(s, x, y, ign)));
  const through = SK.flag(s, u, 'passThroughEnemies'), wet = SK.flag(s, u, 'crossWater');
  const stopOn = SK.flag(s, u, 'stopOn');
  const occ = new Map(); for (const v of s.units) if (alive(v)) { const kk = v.x + ',' + v.y; if (!occ.has(kk)) occ.set(kk, v); } // who stands where, once (speed-up 2026-12-02; same as unitAt)
  const mustStop = (x, y) => (x !== u.x || y !== u.y) && Array.isArray(stopOn) && SK.onTerrain(s, x, y, stopOn); // zone of control removed (David, 2026-12-01)
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (costOf(q[i]) < costOf(q[bi])) bi = i;
    const [x, y, n, m, rf, fc, rd, ni] = q.splice(bi, 1)[0];
    if (seen.get(key(x, y) + ',' + m + ',' + rf + ',' + fc + ',' + rd) < n) continue;
    if (mustStop(x, y)) continue; // on ground it must stop on: no further
    for (const [dx, dy] of ORTHO) {
      const nx = x + dx, ny = y + dy, k = key(nx, ny);
      if (k === start) continue;
      if (!terrainStep(s, u, x, y, nx, ny) && !(wet && inBounds(s, nx, ny) && SK.onTerrain(s, nx, ny, ['water']))) continue;
      const nn = n + 1, nm = Math.max(m, ignored(nx, ny) ? 0 : surcharge(s, nx, ny, u)), nr = rf || (!ignored(nx, ny) && roughFor(s, nx, ny, u) ? 1 : 0);
      const nrd = rd || (onRoad(s, nx, ny) ? 1 : 0);
      const cost = nn + nm - (nrd ? ROAD_BONUS : 0);
      if (cost > budget) continue;
      const fcThrough = Math.min(6, fc + (burningAt(x, y) && key(x, y) !== start ? 1 : 0)); // fires walked through (not where it stops)
      const sk = k + ',' + nm + ',' + nr + ',' + fcThrough + ',' + nrd;
      if (seen.has(sk) && seen.get(sk) <= nn) continue;
      const o = occ.get(k) || null;
      if (o && (trait(o, 'heavy') || !stealthFriends(alliance(o.side), alliance(u.side))) && !(through && hostile(o, u))) continue;
      seen.set(sk, nn); nodes.push([nx, ny, ni]); const nni = nodes.length - 1; q.push([nx, ny, nn, nm, nr, fcThrough, nrd, nni]);
      if (o) continue; // pass through friends, never stop on them
      const cand = [cost, nr, nn, fcThrough];
      if (better(cand, bestAt.get(k))) {
        bestAt.set(k, cand); out.set(k, cand[0]); steps.set(k, nn); node.set(k, nni);
        if (nr) rough.add(k); else rough.delete(k);
        if (fcThrough) fire.set(k, fcThrough); else fire.delete(k);
      }
    }
  }
  out.steps = steps; out.rough = rough; out.fire = fire;
  // the squares walked to reach a square, start excluded, end included (David, 2026-11-18: tokens follow it)
  out.path = (k) => { const path = []; for (let i = node.get(k); i > 0; i = nodes[i][2]) path.unshift({ x: nodes[i][0], y: nodes[i][1] }); return node.has(k) ? path : null; };
  return out;
}

/**
 * Everywhere a unit threatens this turn: tiles it can move to (normal move), plus the tiles it could attack
 * from any of them (range bonuses, minimum range and Hybrid melee included). Keys are "x,y".
 */
// Speed-up (2026-12-02): a unit's threat area depends only on its own square, movement, range, ground rules and traits and
// on who stands within its reach, so it is remembered per map under exactly those (not when a siege can change the ground).
const TAC = new WeakMap();
function threatArea(s, u) {
  if (s.siege || !s.map) return threatArea0(s, u);
  const move = movementOf(s, u), t = typeOf(s, u) || {}, ranged = t.weapon === 'ranged';
  const fl = ['ignoreTerrainCost', 'passThroughEnemies', 'crossWater', 'stopOn'].map(f => JSON.stringify(SK.flag(s, u, f) ?? null)).join('|');
  const hi = ranged && onCatapult(s, u) ? 'C' + catapultDir(s, u.x, u.y) : (t.rangeMax || 1) + (ranged ? rangeBonus(s, u) : 0);
  let k = u.id + '|' + u.typeId + '|' + u.side + '|' + u.x + ',' + u.y + '|' + move + '|' + hi + '|' + (t.rangeMin || 1) + '|' + (ranged && hybridOf(u) ? 1 : 0) + '|' + fl + '|' + JSON.stringify(u.traitTiers || null) + '|' + JSON.stringify(u.fx || null);
  const far = move + 1;
  for (const o of s.units) if (alive(o) && o !== u && Math.abs(o.x - u.x) + Math.abs(o.y - u.y) <= far) k += ';' + o.x + ',' + o.y + alliance(o.side)[0] + (trait(o, 'heavy') ? 'h' : '');
  let c = TAC.get(s.map); if (!c) { c = new Map(); TAC.set(s.map, c); }
  let r = c.get(k);
  if (!r) { if (c.size > 200000) c.clear(); r = threatArea0(s, u); c.set(k, r); }
  return r;
}
function threatArea0(s, u) {
  const key = (x, y) => x + ',' + y;
  const move = movementOf(s, u);
  const moveSet = new Set(move ? reachable(s, u, move).keys() : []);
  const t = typeOf(s, u), ranged = t.weapon === 'ranged';
  const bands = [[t.rangeMin || 1, ranged && onCatapult(s, u) ? CATAPULT.range : (t.rangeMax || 1) + (ranged ? rangeBonus(s, u) : 0)]];
  if (ranged && hybridOf(u)) bands.push([1, 1]);
  const attack = new Set();
  const origins = [[u.x, u.y], ...[...moveSet].map(k => k.split(',').map(Number))];
  for (const [ox, oy] of origins) for (const [lo, hi] of bands) {
    for (let dx = -hi; dx <= hi; dx++) {
      const r = hi - Math.abs(dx);
      for (let dy = -r; dy <= r; dy++) {
        if (Math.abs(dx) + Math.abs(dy) < lo) continue;
        const x = ox + dx, y = oy + dy, k = key(x, y);
        if (standable(s, x, y) && !moveSet.has(k)) attack.add(k);
      }
    }
  }
  attack.delete(key(u.x, u.y));
  return { move: moveSet, attack };
}

/**
 * Where a unit can go this turn. blue: normal move (keeps its action). red: forced march
 * (another move's worth, 5 morale per extra tile, never down to 0 morale; ends the turn).
 */
function moveOptions(s, u) {
  const blue = new Map(), red = new Map(), climb = new Set(), rough = new Set(), fire = new Map();
  const ac = s.turn.activation;
  if (!u || !ac || ac.unitId !== u.id || ac.step !== 'move' || u.round.cannotMove) return { blue, red, climb, rough, fire };
  const move = movementOf(s, u);
  if (!move) return { blue, red, climb, rough, fire };
  // up a ladder onto an empty wall square: takes all its movement
  for (const [x, y] of climbTiles(s, u)) { blue.set(x + ',' + y, 1); climb.add(x + ',' + y); }
  const canForce = !!officerOf(s, u); // only units led by an officer can force-march
  // battlefield skills: extra squares only when moving away from the enemy, or only if it then doesn't attack
  const away = SK.stat(s, u, 'moveAway'), noAtk = SK.stat(s, u, 'moveNoAttack');
  const reach = reachable(s, u, Math.max(canForce ? move * 2 : move, move + away + noAtk));
  const noAttack = new Set();
  const foes = liveUnits(s).filter(o => hostile(o, u) && visibleTo(s, o, alliance(u.side)));
  const nearest = (x, y) => Math.min(99, ...foes.map(o => manhattan(o, { x, y })));
  const d0 = nearest(u.x, u.y);
  const pinner = (s.units || []).find(o => alive(o) && (u.fx && u.fx.buffs || []).some(b => b.status === 'cantMoveAway' && b.src === o.id));
  const keepOff = (s.units || []).filter(o => alive(o) && (u.fx && u.fx.buffs || []).some(b => b.status === 'cantApproachSource' && b.src === o.id)); // can't come closer to these
  for (const [k, d] of reach) {
    const n = reach.steps.get(k);
    const burn = (reach.fire.get(k) || 0) * FIRE_CROSS_MORALE;
    const [kx, ky] = k.split(',').map(Number);
    if (pinner && manhattan({ x: kx, y: ky }, pinner) > manhattan(u, pinner)) continue; // can't move away from the unit holding it
    if (keepOff.some(o => manhattan({ x: kx, y: ky }, o) < manhattan(u, o))) continue; // can't move closer to the unit that warned it off
    const extraOk = d <= move || (d <= move + away && nearest(kx, ky) > d0) || (d <= move + noAtk);
    if (d > move && extraOk && !(d <= move + away && nearest(kx, ky) > d0)) noAttack.add(k);
    if (extraOk) { blue.set(k, n); if (reach.rough.has(k)) rough.add(k); if (burn) fire.set(k, burn); continue; }
    if (d <= move) { blue.set(k, n); if (reach.rough.has(k)) rough.add(k); if (burn) fire.set(k, burn); }
    else if (canForce) {
      const cost = forcedMarchCost(s, u) * Math.ceil(d - move);
      if (u.morale - cost - burn > 0) red.set(k, { dist: n, cost: cost + burn, fire: burn });
    }
  }
  // rough: blue squares whose path crosses or ends on rough ground (no charge); fire: morale the path's fires cost
  return { blue, red, climb, rough, fire, noAttack, path: reach.path };
}

const FIRE_CROSS_MORALE = 5; // morale for each burning square a unit walks through (David, 2026-11-04)
/** Burning squares this unit can put out: next to it (diagonals count) or under it. */
function extinguishTiles(s, u) {
  const f = s.siege && s.siege.fires; if (!f || !u) return [];
  return [[0, 0], ...ALL8].map(([dx, dy]) => [u.x + dx, u.y + dy]).filter(([x, y]) => f[x + ',' + y]);
}
/** Is there water (lake, river, ford...) next to the unit? Then putting out a fire costs it nothing. */
function waterNear(s, u) {
  return [[0, 0], ...ALL8].some(([dx, dy]) => {
    const x = u.x + dx, y = u.y + dy, t = s.map.tiles && s.map.tiles[x + ',' + y];
    if (!t) return false;
    const r = tileRules(s, x, y);
    return !!(r && r.water) || t.terrain === 'river' || t.terrain === 'lake';
  });
}
/** Morale per extra tile of forced march: 5, or 2 under Rapid Advance, Swift Retreat (active, or about to fire). */
function forcedMarchCost(s, u) { return Math.max(0, (hasTactic(s, u, 'rapidAdvance') || pendingTactic(s, u, 'forcedMarch') ? 2 : 5) - SK.stat(s, u, 'forcedMarchCost')); }

/** Enemy units this unit could attack right now. */
/** Rapid Reload: the unit hasn't moved (or used its move) this turn, so reloading can take the place of the move. */
function rapidReloadOk(u, ac) { return !!trait(u, 'rapid reload') && !!ac && ac.step === 'move' && !ac.movedThisActivation && !u.round.moved; }
function attackTargets(s, u) {
  return liveUnits(s).filter(d => hostile(u, d) && visibleTo(s, d, alliance(u.side)) && rangeOk(s, u, d) && !SK.cantAttackReason(s, u, d));
}

/** Outrider: after a normal move, the empty tiles it could ride on to (1, Outrider+ 2) instead of attacking. */
function outriderTiles(s, u) {
  const ac = s.turn.activation, n = trait(u, 'outrider');
  if (!n || !ac || ac.unitId !== u.id || !ac.movedThisActivation || ac.forcedMarched || u.round.attacked || ac.outrode) return [];
  const reach = reachable(s, u, n >= 2 ? 2 : 1);
  return [...reach.keys()].map(k => k.split(',').map(Number)).filter(([x, y]) => !(x === u.x && y === u.y) && !unitAt(s, x, y));
}

/** What the Fire Emblem-style action menu may offer the active unit. */
// ---------------------------------------------------------------- officer duels (David, 2026-10-28)
// An officer unit next to an enemy officer unit can challenge it instead of attacking (it may move first).
// The challenged side accepts or refuses. Refusing: its unit loses 15 morale and can't be challenged again this
// battle. Accepting: the two officers fight one round of personal combat, mounted (actions from their weapon
// skill, whatever their Horsemanship), outside the engine; the result comes back as duelResult.
const DUEL_REFUSE_MORALE = 15, DUEL_LOSE_MORALE = 25, DUEL_WIN_MORALE = 15, DUEL_DEATH_MORALE = 50, DUEL_KILL_MORALE = 25;

/** Enemy officer units this unit's officer can challenge now. */
/** Commanders and Strategists don't fight duels: they can't challenge or be challenged (David, 2026-11-17). */
const NO_DUEL_TYPES = /^(commander|strategist)$/i;
function noDuels(s, u) { const o = officerOf(s, u); return !!o && NO_DUEL_TYPES.test(String(o.ctype || '').trim()); }
function duelTargets(s, u) {
  if (!hasOfficer(u) || noDuels(s, u)) return [];
  const D = duels(s);
  return liveUnits(s).filter(d => hostile(u, d) && hasOfficer(d) && !noDuels(s, d) && manhattan(u, d) === 1 && visibleTo(s, d, alliance(u.side)) && !D.refused.includes(d.id));
}

function actionMenu(s, u) {
  const ac = s.turn.activation;
  const none = { move: false, attack: false, hold: false, ability: false, heroic: false, endTurn: false };
  if (!u || !ac || ac.unitId !== u.id || !alive(u)) return none;
  const o = officerOf(s, u);
  const opts = moveOptions(s, u);
  const canStillAct = !u.round.attacked && !ac.forcedMarched;
  const reloading = !!fx(u).reload;
  const skillOk = !!(o && o.skill && skillCheck(s, u, o).ok);
  return {
    move: opts.blue.size + opts.red.size > 0,
    attack: canStillAct && !reloading && attackTargets(s, u).length > 0, reloading,
    reload: reloading && !u.round.attacked, rapidReload: reloading && !u.round.attacked && rapidReloadOk(u, ac),
    raiseFlag: canStillAct && pendingTactic(s, u, 'raiseFlag'),
    placeLadder: canStillAct && ladderTiles(s, u).length > 0,
    drop: !!carrying(u),
    reinvigorate: canStillAct && hornReady(s, u) && hornTargets(s, u).length > 0,
    tend: canStillAct && medTargets(s, u).length > 0,
    turnCatapult: canStillAct && onCatapult(s, u),
    pickUp: canStillAct && !carrying(u) && !isCavalry(s, u) && !!(s.siege && s.siege.dropped.some(d => d.x === u.x && d.y === u.y)),
    openGate: canStillAct && gatesNear(s, u).some(g => g.state === 'locked' && gateKeyHolder(s, u, g)),
    closeGate: canStillAct && gatesNear(s, u).some(g => g.state === 'open' && gateKeyHolder(s, u, g) && !g.squares.some(([x, y]) => unitAt(s, x, y))),
    attackGate: canStillAct && gateTargets(s, u).length > 0,
    setFire: canStillAct && (pendingTactic(s, u, 'setFire') || burnObjectiveTiles(s, u).length > 0),
    extinguish: canStillAct && extinguishTiles(s, u).length > 0,
    hold: canStillAct,
    duel: canStillAct && duelTargets(s, u).length > 0,
    outrider: canStillAct && outriderTiles(s, u).length > 0,
    overwatch: canStillAct && !reloading && typeOf(s, u).weapon === 'ranged',
    ability: skillOk, skill: skillOk,
    heroic: HEROIC_ENABLED && !!(o && (o.heroicActions || []).length && !u.round.heroicUsed && (u.heroicUsed || 0) < (o.fire || 0)),
    undo: !!ac.undo,
    takeBack: !!ac.takeBack,
    endTurn: true,
  };
}

// ---------------------------------------------------------------- facing

/** Turn to face a target: only up, down, left or right. Off the straight lines the longer way wins
 * (2 right, 1 down = right; 2 down, 1 left = down); on a perfect diagonal, left or right. */
function faceToward(u, target) {
  const ddx = target.x - u.x, ddy = target.y - u.y;
  if (!ddx && !ddy) return;
  u.facing = Math.abs(ddx) >= Math.abs(ddy) ? { dx: sign(ddx), dy: 0 } : { dx: 0, dy: sign(ddy) };
}

// Facing: a unit has no facing until it attacks (it turns to its target) or is first attacked in a round before
// it has attacked (it turns to that attacker). Moving doesn't turn it; every facing clears when the round ends.
// Rear: the attacker is behind the defender relative to its facing (never when it has no facing).
function isRear(s, attacker, defender) {
  const f = defender.facing;
  if (!f) return false;
  const dot = (attacker.x - defender.x) * f.dx + (attacker.y - defender.y) * f.dy;
  return dot < 0;
}
function isFront(s, attacker, defender) {
  const f = defender.facing;
  if (!f) return true; // no facing yet: whoever comes at it is in front of it
  return (attacker.x - defender.x) * f.dx + (attacker.y - defender.y) * f.dy > 0;
}

// ---------------------------------------------------------------- visibility

// Can units of alliance `viewerAlliance` see unit `u`?
function visibleTo(s, u, viewerAlliance) {
  // Hidden units can't be seen by other sides (players and their NPC allies share what they see).
  // They're only revealed by attacking, ending their turn next to a hostile unit, or an ability/the GM.
  if (stealthFriends(alliance(u.side), viewerAlliance)) return true;
  if (u.hidden) return false;
  if (!fogOn(s) || !Number.isFinite(u.x)) return true;
  if (u.spotted === ((s.turn && s.turn.round) || 0)) return true; // it attacked this round: its targets' side knows where it is
  return fogSees(s, viewerAlliance, u.x, u.y);
}

// ---------------------------------------------------------------- fog of war (David, 2026-11-30)
// A scene setting. Each side sees every square its units have a clear line to, however far, and shares it
// (players with their allies). Lines are blocked by forest, mountains, city walls, fortress towers and closed
// gates; units on a wall can be seen (the wall only blocks what lies past it) and see over it; units in forest or mountains
// can't, except by an enemy right next to them (Scouts: within 3). A unit that attacks is seen by everyone
// for the rest of the round.
const fogOn = (s) => !!(s && s.fog && s.map && s.map.tiles);
function sightTile(s, x, y) { const t = s.map.tiles && s.map.tiles[x + ',' + y]; return t ? burnState(s, x, y, t) : null; }
/** Does this square stop sight passing through it? */
function sightBlocks(s, x, y, fromWall = false) {
  const t = sightTile(s, x, y); if (!t) return false;
  if (t.terrain === 'forest' || t.terrain === 'mountain') return true;
  const o = t.overlays || [];
  if (fromWall) return false; // from the wall walk, the rest of the wall is no obstacle
  if (o.includes('city-wall') || o.includes('fortress-tower')) return true;
  if (o.includes('city-gate')) { const g = gateAt(s, x, y); return !(g && g.state === 'burned') && gateBlocks(g); }
  return false;
}
/** Units in this square are out of sight except to enemies right next to them. */
function sightCover(s, x, y) { const t = sightTile(s, x, y); return !!t && (t.terrain === 'forest' || t.terrain === 'mountain'); }
// Sight from one square to every square of the map, worked out once per square and map (and while the same gates and
// burnt squares stand), then shared by every state and every AI look-ahead: a viewer moving only costs its own square.
const SIGHT = new WeakMap();
function sightDyn(s) { const sg = s.siege; return sg ? (sg.gates || []).map(g => g.state).join(',') + '|' + Object.keys(sg.burnt || {}).join(';') : ''; }
/** Is the straight line between the two squares' centres clear? Walks the squares it crosses (a line grazing a corner isn't stopped). */
function lineClearRaw(s, ax, ay, bx, by, fromWall) {
  const dx = bx - ax, dy = by - ay, n = Math.max(Math.abs(dx), Math.abs(dy));
  if (n <= 1) return true;
  let x = ax, y = ay;
  const sx = Math.sign(dx), sy = Math.sign(dy), tdx = dx ? Math.abs(1 / dx) : Infinity, tdy = dy ? Math.abs(1 / dy) : Infinity;
  let tx = dx ? 0.5 * tdx : Infinity, ty = dy ? 0.5 * tdy : Infinity;
  for (;;) {
    if (Math.abs(tx - ty) < 1e-9) { tx += tdx; ty += tdy; x += sx; y += sy; }  // through a corner exactly: grazes both sides
    else if (tx < ty) { tx += tdx; x += sx; } else { ty += tdy; y += sy; }
    if (x === bx && y === by) return true;
    if (sightBlocks(s, x, y, fromWall)) return false;
  }
}
function sightFrom(s, vx, vy) {
  const dyn = sightDyn(s);
  let c = SIGHT.get(s.map.tiles); if (!c || c.dyn !== dyn) { c = { dyn, m: new Map() }; SIGHT.set(s.map.tiles, c); }
  const key = vx * 4096 + vy; let a = c.m.get(key); if (a) return a;
  a = { vx, vy, fromWall: isWallTop(s, vx, vy), v: new Uint8Array(s.map.cols * s.map.rows) }; // 0 = not worked out yet, 1 = clear, 2 = blocked
  c.m.set(key, a); return a;
}
/** Clear line from the viewer square to square index i (worked out on first ask, then remembered). */
function sightAt(s, a, i) {
  let r = a.v[i]; if (r) return r === 1;
  const C = s.map.cols; r = lineClearRaw(s, a.vx, a.vy, i % C, (i / C) | 0, a.fromWall) ? 1 : 2; a.v[i] = r; return r === 1;
}
function lineClear(s, ax, ay, bx, by) {
  if (!(s.map.cols > 0) || !inBounds(s, ax, ay) || !inBounds(s, bx, by)) return lineClearRaw(s, ax, ay, bx, by, isWallTop(s, ax, ay));
  return sightAt(s, sightFrom(s, ax, ay), by * s.map.cols + bx);
}
const FOGU = new WeakMap(); // what each side sees, per state, while nobody has moved
function fogGrid(s, al) {
  const viewers = liveUnits(s).filter(v => Number.isFinite(v.x) && stealthFriends(alliance(v.side), al));
  const sig = al + '|' + sightDyn(s) + '|' + viewers.map(v => v.x + ',' + v.y + (trait(v, 'scouts') ? 's' : '')).join(';');
  let c = FOGU.get(s); if (c && c.sig === sig) return c.g;
  const C = s.map.cols, R = s.map.rows, g = new Uint8Array(C * R);
  for (const v of viewers) { if (!inBounds(s, v.x, v.y)) continue; const a = sightFrom(s, v.x, v.y); for (let i = 0; i < g.length; i++) if (!g[i] && sightAt(s, a, i)) g[i] = 1; g[v.y * C + v.x] = 1; }
  // units in forest or mountains: only seen from next to them (Scouts: within 3)
  for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) if (sightCover(s, x, y))
    g[y * C + x] = viewers.some(v => (v.x === x && v.y === y) || manhattan(v, { x, y }) <= (trait(v, 'scouts') ? 3 : 1)) ? 1 : 0;
  FOGU.set(s, { sig, g }); return g;
}
function fogSees(s, al, x, y) {
  if (!(s.map.cols > 0) || !inBounds(s, x, y)) return false;
  // one square at a time (the AI asks about a few squares in very many look-ahead states): each viewer's sight map is shared
  const viewers = liveUnits(s).filter(v => Number.isFinite(v.x) && stealthFriends(alliance(v.side), al) && inBounds(s, v.x, v.y)), i = y * s.map.cols + x;
  if (sightCover(s, x, y)) return viewers.some(v => (v.x === x && v.y === y) || manhattan(v, { x, y }) <= (trait(v, 'scouts') ? 3 : 1));
  return viewers.some(v => (v.x === x && v.y === y) || sightAt(s, sightFrom(s, v.x, v.y), i));
}
/** Every square this alliance can see right now (for drawing the fog): a Set of "x,y". */
function fogSquares(s, al) {
  const out = new Set();
  if (!s.map || !(s.map.cols > 0)) return out;
  const g = fogOn(s) ? fogGrid(s, al) : null;
  for (let y = 0; y < s.map.rows; y++) for (let x = 0; x < s.map.cols; x++) if (!g || g[y * s.map.cols + x]) out.add(x + ',' + y);
  return out;
}
/** Sides that share sight and don't reveal each other: the same side, or Player with Ally. */
function stealthFriends(a, b) {
  if (a === b) return true;
  return (a === 'player' && b === 'ally') || (a === 'ally' && b === 'player');
}
/** A unit that moves next to hidden hostile units reveals them (Scouts: within 3 tiles). */
function revealAround(s, u) {
  const reach = trait(u, 'scouts') ? 3 : 1; // Scouts: 3 tiles (David, 2026-10-30; was 2)
  for (const o of liveUnits(s)) {
    if (o.hidden && !stealthFriends(alliance(o.side), alliance(u.side)) && manhattan(o, u) <= reach) {
      o.hidden = false;
      log(s, o.name + ' is spotted by ' + u.name + '.', { type: 'revealed', unit: o.id });
    }
  }
}
/** Scouts: hostile Scouts within 3 tiles of this unit (they reveal it, and it can't hide there). */
function scoutNear(s, u) {
  return liveUnits(s).find(o => o !== u && trait(o, 'scouts') && !stealthFriends(alliance(o.side), alliance(u.side)) && manhattan(o, u) <= 3) || null;
}
/** Scouts reveal every hidden enemy within 3 tiles of them. */
function scoutSweep(s) {
  for (const u of liveUnits(s)) {
    if (!u.hidden) continue;
    const sc = scoutNear(s, u);
    if (sc) { u.hidden = false; log(s, u.name + ' is spotted by ' + sc.name + ' (Scouts).', { type: 'revealed', unit: u.id }); }
  }
}
/** Hostile troops next to this unit (they stop it hiding and reveal it at the end of its turn). */
function hostileAdjacent(s, u) {
  return liveUnits(s).some(o => o !== u && !stealthFriends(alliance(o.side), alliance(u.side)) && manhattan(o, u) === 1);
}
/** Other enemies next to the unit it can see (Dual Weapons' second attack). */
function secondTargets(s, u, first) {
  return liveUnits(s).filter(o => o !== first && hostile(u, o) && manhattan(o, u) === 1 && visibleTo(s, o, alliance(u.side))).map(o => o.id);
}
/** Empty, passable tiles next to the defender (Wedge's follow-up move). */
function repositionTiles(s, d, u) {
  const out = [];
  for (const [dx, dy] of ORTHO) {
    const x = d.x + dx, y = d.y + dy;
    if (!passable(s, x, y)) continue;
    const o = unitAt(s, x, y);
    if (o && o !== u) continue;
    if (o === u) continue; // already there
    out.push([x, y]);
  }
  return out;
}
/** Stalk (David, 2026-10-30): the unit can also hide in tall grass, plains and farmland (open squares with no road or building on them). */
const STALK_TERRAIN = new Set(['tall-grass', 'plains', 'farmland']);
/** Does terrain hide a unit that ends its turn there? (forests, tall grass; Stalk adds plains and farmland) */
function hidesIn(s, u) {
  if (SK.flag(s, u, 'hideAnywhere')) return true; // a battlefield skill: it hides even on open ground
  const r = tileRules(s, u.x, u.y);
  if (r ? r.hides : terrainAt(s, u.x, u.y) === 'trees') return true;
  if (!trait(u, 'stalk')) return false;
  const t = s.map.tiles && s.map.tiles[u.x + ',' + u.y];
  if (!t) return false;
  const now = burnState(s, u.x, u.y, t);
  return STALK_TERRAIN.has(now.terrain) && !(now.overlays || []).length;
}

// ---------------------------------------------------------------- combat

function rangeOk(s, attacker, defender) {
  const t = typeOf(s, attacker); const d = manhattan(attacker, defender);
  const asR = t.weapon !== 'ranged' ? Number(SK.flag(s, attacker, 'asRanged')) || 0 : 0; // a battlefield skill: a melee unit's attack at range
  if (asR && d >= 1 && d <= asR) return !(d > 1 && mountainShields(s, attacker, defender));
  const tr = t.weapon === 'ranged' ? tileRules(s, attacker.x, attacker.y) : null;
  const bonus = t.weapon === 'ranged' ? rangeBonus(s, attacker) + (tr ? tr.range : 0) : 0;
  // Hybrid units may fight next to them in melee
  if (d === 1 && t.weapon === 'ranged' && hybridOf(attacker)) return meleeLevelOk(s, attacker, defender);
  if (onCatapult(s, attacker) && inCatapultArc(s, attacker, defender.x, defender.y)) return !wallBlocksShot(s, attacker, defender) && !mountainShields(s, attacker, defender); // a catapult shot: its firing arc (outside it, the unit's own attack)
  if (!(d >= (t.rangeMin || 1) && d <= Math.max(1, (t.rangeMax || 1) + bonus))) return false;
  if (t.weapon !== 'ranged') return meleeLevelOk(s, attacker, defender); // walls: melee needs the same level or a ladder
  return !wallBlocksShot(s, attacker, defender) && !mountainShields(s, attacker, defender);
}

/**
 * Casualty checkpoints (David, 2026-10-24): every fifth of a unit's full health lost costs 5 morale, once per battle
 * per checkpoint (80%, 60%, 40%, 20%; a unit wiped out loses nothing more). Call after its health has changed;
 * returns the morale to take off and remembers the checkpoints passed (fx.checkpoints).
 */
const CHECKPOINT_MORALE = 10; // 10 per fifth of health lost (David, 2026-11-01; was 5, then 8)
/** Morale lost when surrounded by four enemy units; 10 less for each side closed by impassable ground instead
 * (David, 2026-10-27; 50 until v0.53.0, 25 with four enemy units only until v0.79.0). */
const SURROUND_MORALE = 40;
const SURROUND_PER_BLOCK = 10;
function checkpointsPassed(u) {
  const full = u.maxMen || 100, men = Math.max(0, u.men);
  if (men <= 0) return 4;
  return [0.8, 0.6, 0.4, 0.2].filter(t => men <= t * full).length;
}
function checkpointMorale(u) {
  const now = Math.min(4, checkpointsPassed(u)), before = fx(u).checkpoints || 0;
  if (now <= before) return 0;
  fx(u).checkpoints = now;
  if (trait(u, 'disciplined') >= 4) return 0; // Disciplined EX: no morale loss from casualties (David, 2026-10-29)
  if (u.men <= 0) return 0;
  const loss = (now - before) * CHECKPOINT_MORALE;
  return trait(u, 'northern steel') ? Math.floor(loss / 2) : loss; // Northern Steel (David 2026-11-01): half morale loss from casualties
}

/**
 * Casualties from one hit (David, 2026-10-25, Total War style): armor pen is extra damage that always goes through;
 * the hit's damage (base + the roll margin) gets through only where it beats the armor.
 *   casualties = pen + max(0, damage - armor), then Evasion ignores a share of it (melee only).
 *   8 dmg, pen 1, armor 11 -> 1;  12 dmg, pen 1, armor 11 -> 1 (over the armor) + 1 (pen) = 2.
 * No damage at all (a negated roll) means no pen either.
 */
function casualtiesOf(dmg, armor, pen, reduce, evade) {
  if (!(dmg > 0)) return 0;
  const over = Math.max(0, dmg - Math.max(0, armor || 0) - (reduce || 0));
  return evadeCasualties(Math.max(0, pen || 0) + over, evade);
}
/** Evasion: the share of melee casualties ignored — 25% / 40% / 55%, Evasion EX 70%. */
const EVASION_PCT = [0, 25, 40, 55, 70];
/** Evasion step from the unit's Evasion trait. Shielded adds nothing here: the Evasion trait already accounts for the unit's
 * shield (David, 2026-10-30); Shielded only gives ranged defense. `breaker` is kept for callers and ignored. */
function evasionOf(u, breaker) { return EVASION_PCT[trait(u, 'evasion ex') ? 4 : Math.min(4, trait(u, 'evasion'))]; }
/** What is left of a hit after Evasion ignores `pct` percent of it; the damage taken rounds up. */
function evadeCasualties(cas, pct) { return pct > 0 && cas > 0 ? Math.ceil(cas * (100 - pct) / 100 - 1e-9) : cas; }

// ---- Equipment (David, 2026-10-25): carried pieces are read like traits
/** War Drums: the best Command bonus from allied drummers within reach (2 tiles, 3 for +/++; +1, ++ gives +2), the carrier included. */
function warDrumsBonus(s, u) {
  let best = 0;
  for (const o of liveUnits(s)) {
    const d = trait(o, 'war drums'); if (!d || !friendly(o, u)) continue;
    const reach = d >= 2 ? 3 : 2, bonus = d >= 3 ? 2 : 1;
    if (manhattan(o, u) <= reach) best = Math.max(best, bonus);
  }
  return best;
}
/** Rallying Banner: at the end of the carrier's turn, adjacent allies gain 2 / 4 / 6 morale (David, 2026-11-12; was 1 / 2 / 3). */
/** Imperial Solidarity (David, 2026-10-31): another allied unit with the trait within 2 tiles gives melee defense +2,
 *  pen +1 and +4 morale at the end of the round. Never from itself; several imperial units nearby count once. */
function imperialAura(s, u) {
  return liveUnits(s).find(o => o !== u && friendly(o, u) && trait(o, 'imperial solidarity') && manhattan(o, u) <= 2) || null;
}
/** Imperial Mandate: an allied Han or Imperial unit within 2 tiles (not the unit itself). */
function imperialMandate(s, u) {
  return liveUnits(s).some(o => o !== u && friendly(o, u) && manhattan(o, u) <= 2 && /^(han|imperial)\b/i.test(String(typeOf(s, o)?.faction || '')));
}
const penOf = (s, t, u) => (t.armorPen || 0) + (imperialAura(s, u) ? 1 : 0);

function rallyingBanner(s, u) {
  const lv = trait(u, 'rallying banner'); if (!lv || !alive(u)) return;
  const b = tierVal(lv, [2, 4, 6]);
  for (const o of liveUnits(s)) if (o !== u && friendly(o, u) && manhattan(o, u) === 1 && o.morale < 100) {
    o.morale = Math.min(100, o.morale + b);
    log(s, o.name + ' gains ' + b + ' morale (Rallying Banner of ' + u.name + ').');
  }
}
/** Saddle: Attack +1; Saddle+ also melee defense +1; Saddle++ also movement +1. Cavalry only (David, 2026-11-12). */
const saddleOf = (s, u) => (typeOf(s, u)?.category === 'cavalry' ? trait(u, 'saddle') : 0);
/** War Horn: may this unit sound it now? (one use, then 3 rounds to recharge: David, 2026-11-13) */
function hornReady(s, u) {
  if (!trait(u, 'war horn')) return false;
  const used = fx(u).hornRound;
  return used === undefined || s.turn.round - used >= HORN_RECHARGE + 1;
}
const HORN_RECHARGE = 3;
/**
 * Medical Supplies (David, 2026-11-09): the Tend the Wounded action heals the unit or an adjacent ally by a share of its
 * full health (15% / 15% / 20% for base / + / ++), never above what it had when the battle began; 2 / 3 / 3 uses a battle.
 * Not while an enemy is next to the unit using it; it takes the unit's turn. Checkpoint morale already lost isn't lost again.
 */
const MED_USES = [2, 3, 3], MED_PCT = [15, 15, 20];
function medLeft(u) { const t = trait(u, 'medical supplies'); return t ? MED_USES[Math.min(3, t) - 1] - (fx(u).medUsed || 0) : 0; }
function medHeal(u, t) {
  const tier = Math.min(3, trait(u, 'medical supplies') || 1), cap = Math.min(t.maxMen || t.men, fx(t).startMen ?? t.maxMen ?? t.men);
  return Math.max(0, Math.min(Math.max(1, Math.round((t.maxMen || 100) * MED_PCT[tier - 1] / 100)), cap - t.men));
}
/** Units the Medical Supplies of `u` can tend now: itself or an adjacent ally that has lost troops this battle. */
function medTargets(s, u) {
  if (medLeft(u) <= 0 || hostileAdjacent(s, u)) return [];
  return liveUnits(s).filter(o => (o === u || (friendly(o, u) && manhattan(o, u) === 1)) && medHeal(u, o) > 0);
}
/** Allies next to `u` that have already taken their turn this round (Reinvigorate targets). */
function hornTargets(s, u) {
  return liveUnits(s).filter(o => o !== u && friendly(o, u) && manhattan(o, u) === 1 && o.round.activated && !(s.turn.activation && s.turn.activation.unitId === o.id));
}

/** Disciplined: the unit's resting morale is 50 + 5/10/15 (set on the sheet; the engine doesn't add it). */
function disciplinedBonus(u) { return tierVal(trait(u, 'disciplined'), [5, 10, 15, 20]); }

// Build one side's roll. role: 'attacker' | 'defender'.
function buildRoll(s, unit, role, ctx) {
  const t = typeOf(s, unit), o = officerOf(s, unit), p = passive(s, unit);
  const other = role === 'attacker' ? ctx.defender : ctx.attacker;
  let dice = yinYang(), diceNote = '';
  // Best / worst of two (officers' battlefield passives, David, 2026-11-11): Zhang Fei's attacks roll twice and keep the
  // higher; an attack on Sun Jian's unit rolls twice and keeps the lower. Both at once cancel out.
  if (role === 'attacker') {
    const best = SK.flag(s, unit, 'bestOfTwoAttack', { role: 'attacker', ranged: ctx.ranged, charge: ctx.charge, other }), worst = !!other && SK.flag(s, other, 'worstOfTwoAgainst', { role: 'defender', ranged: ctx.ranged, charge: ctx.charge, other: unit });
    if (best !== worst && (best || worst)) {
      const d2 = yinYang(), keep = best ? (d2.value > dice.value ? d2 : dice) : (d2.value < dice.value ? d2 : dice);
      diceNote = (best ? ', best of ' : ', worst of ') + dice.value + ' and ' + d2.value; dice = keep;
    }
  }
  const parts = [['Yin/Yang (' + dice.yin + ' vs ' + dice.yang + diceNote + ')', dice.value]];
  const catShot = role === 'attacker' && !!ctx.catapult; // a catapult shot: no Command, weapon skill or skill bonuses
  parts.push(catShot && o ? ['Command (not on a catapult shot)', 0] : ['Command', o ? o.command : 0]); // the officer's Command at full value (Fire and weapon skill don't add to the roll)
  parts.push(['Unit Value', t.unitValue || 0]);

  if (role === 'attacker') {
    if (ctx.ranged && unit.round.moved && !trait(unit, 'moving shot')) parts.push(['Attacker bonus (lost: moved before shooting)', 0]);
    else parts.push(['Attacker bonus', 2]);
    // Officer leading with his own weapon (David, 2026-10-28; above Apprentice since 2026-11-03): Attack +1 per level of the unit's weapon skill above Apprentice (1):
    // Competent +1, Expert +2, Master +3, Legendary +4, Godlike +5. Two-weapon units use his higher skill. Only on the unit's own attacks.
    if (catShot) parts.push(['Catapult', CATAPULT.attack]);
    if (o && !catShot) { const lv = officerWeaponLevel(o, t); if (lv > 1) parts.push(["Officer's weapon (" + (lv === officerWeaponLevel(o, { skill: t.skill }) ? t.skill : t.skill2) + ' ' + lv + ')', lv - 1]); }
    // a charge's bonus comes only from Fierce Charge (David, 2026-11-10: no more +1 per tile moved)
    if (ctx.charge && ctx.fierceBonus) parts.push([FIERCE_NAMES[Math.min(4, ctx.fierce)], ctx.fierceBonus]);
    if (ctx.charge && p.chargeAttackBonus && !catShot) parts.push(['Officer passive: charge', p.chargeAttackBonus]);
    if (saddleOf(s, unit)) parts.push(['Saddle', 1]);
    // Charging Strike +2/+4/+6 after moving 2+ tiles; Charging Strike EX +8 after moving 1+ tile (David, 2026-10-29)
    if (!ctx.ranged && trait(unit, 'charging strike') && ctx.tilesMoved >= (trait(unit, 'charging strike') >= 4 ? 1 : 2)) parts.push(['Charging Strike (moved ' + ctx.tilesMoved + (ctx.tilesMoved === 1 ? ' tile)' : ' tiles)'), tierVal(trait(unit, 'charging strike'), [2, 4, 6, 8])]);
    if (ctx.hybridMelee && !trait(unit, 'throwing axes') && !trait(unit, 'spear crossbow')) parts.push(['Hybrid: melee attack', hybridMods().attack]); // Throwing Axes: no penalty
    if (ctx.second) parts.push(['Second attack (Dual Weapons)', -2]);
    if (trait(unit, 'hefty weapon') && unit.round.moved) parts.push(['Hefty Weapon (moved)', -2]);
    if (ctx.ranged && !ctx.catapult && throwRanged() && (trait(unit, 'throwing axes') || trait(unit, 'spear crossbow'))) parts.push([(trait(unit, 'throwing axes') ? 'Throwing Axes' : 'Spear Crossbow') + ': ranged attack', throwRanged()]);
    // Precision: ranged attacks only (not a Hybrid's melee attack), when the unit hasn't moved; Precision++ +6 (David, 2026-10-28/29)
    if (ctx.ranged && !unit.round.moved && trait(unit, 'precision')) parts.push(['Precision', tierVal(trait(unit, 'precision'), [2, 4, 6])]);
    if (trait(unit, 'swarm') && liveUnits(s).some(o => o !== unit && friendly(o, unit) && manhattan(o, other) === 1))
      parts.push(['Swarm', tierVal(trait(unit, 'swarm'), [1, 2])]);
    // Volley Fire: +1 against a unit already shot at this round. Volley Fire+ (David, 2026-10-28): its ranged attacks get
    // Attack +1 for every ranged attack already made on the defender this round
    if (trait(unit, 'volley fire') >= 2) { const n = ctx.ranged ? (other.round?.rangedTaken || 0) : 0; if (n) parts.push(['Volley Fire+ (' + n + ' shot' + (n > 1 ? 's' : '') + ' before)', n]); }
    else if (trait(unit, 'volley fire') && other.round && other.round.hitByRanged) parts.push(['Volley Fire', 1]);
    if (ctx.rear) parts.push(['Rear attack', 2]);
    if (ctx.ambush) parts.push(trait(unit, 'ambusher') ? ['Attacking from hiding (Ambusher)', 4] : ['Attacking from hiding', 2]);
    if (trait(unit, 'shock troop') && !fx(unit).attackedOnce) parts.push(['Shock Troop (first attack of the battle)', tierVal(trait(unit, 'shock troop'), [2, 4, 6, 8])]);
    if (fx(unit).suppressed) parts.push(['Suppressed (Suppressing Fire)', suppressRule() === 'new' ? -2 : -1]);
    for (const tc of tacticsOn(s, unit, ['attack', 'flanking', 'ambush'])) parts.push(['Tactic: ' + tacticDef(tc.key).name, 2]);
    // Cavalry Charge: only an attack that is a cavalry charge gains it
    if (ctx.charge) for (const tc of tacticsOn(s, unit, ['cavalryCharge'])) parts.push(['Tactic: ' + tacticDef(tc.key).name + ' (charging)', 4]);
    if (ctx.ranged && hasTactic(s, unit, 'divineWinds')) parts.push(['Tactic: Divine Winds', 2]);
    if (unit.round.moved && hasTactic(s, unit, 'clearPath')) parts.push(['Tactic: Clear a Path (attacking after moving)', 8]);
    if (ctx.phoenixWon) parts.push(['Tactic: Fury of a Phoenix (won the first attack)', 1]);
  } else {
    // Defense bonuses: everything that makes a unit harder to hit is added to the defender's roll
    if (!ctx.ranged && holdingNow(unit)) parts.push(['Holding: melee defense', 1]); // +1 (David, 2026-10-30; was +2). Hold doesn't help against ranged attacks
    if (!ctx.ranged && holdingNow(unit) && trait(unit, 'brace')) parts.push(['Brace' + '+'.repeat(Math.min(2, trait(unit, 'brace') - 1)) + ': melee defense', tierVal(trait(unit, 'brace'), [1, 2, 3])]); // Brace +1, Brace+ +2, Brace++ +3 (David, 2026-10-30)
    if (!ctx.ranged && suppressed(unit)) parts.push(['Suppressed: melee defense (Hold, Brace, Anti-Cavalry and Charge Reflection lost)', suppressRule() === 'new' ? -2 : -1]);
    if (ctx.ranged && suppressed(unit) && suppressRule() === 'new') parts.push(['Suppressed: ranged defense', -2]);
    // Hold the Line (trait): an adjacent allied unit that is holding gives infantry Melee defense +1/+2 (the best one counts)
    if (!ctx.ranged && t.category === 'infantry') {
      const htl = Math.max(0, ...liveUnits(s).filter(o => o !== unit && friendly(o, unit) && manhattan(o, unit) === 1 && holdingNow(o))
        .map(o => tierVal(trait(o, 'hold the line'), [1, 2])));
      if (htl) parts.push(['Hold the Line (holding ally): melee defense', htl]);
    }
    if (!ctx.ranged && imperialAura(s, unit)) parts.push(['Imperial Solidarity (' + imperialAura(s, unit).name + '): melee defense', 2]);
    if (trait(unit, 'shielded') && ctx.ranged && !ctx.catapult && shieldMode() === 'roll') parts.push(['Shielded: ranged defense', tierVal(trait(unit, 'shielded'), [2, 4, 6, 8])]); // ranged defense only; in melee the unit's Evasion trait already covers its shield (2026-10-30)
    if (ctx.ranged && trait(unit, 'shield battery') && fx(unit).stillLast) parts.push(['Shield Battery: ranged defense', 2]);
    if (!ctx.ranged && saddleOf(s, unit) >= 2) parts.push(['Saddle+: melee defense', 1]);
    // Deflect no longer adds ranged defense: it halves the casualties of the first 1 / 2 / 3 ranged attacks each round (see resolveAttack, David 2026-11-26)
    // David, 2026-11-30: Deflect also gives ranged defense +2 on the shots it covers, and Shielded / + / ++ / EX ranged defense
    // +1 / +2 / +3 / +4, both on top of their casualty cuts (so heavy shield units stop losing most rolls, and so most morale, to massed
    // archers). Sims can set globalThis.__qinDefRoll = 'old' for the rule before.
    if (ctx.ranged && !ctx.catapult && globalThis.__qinDefRoll !== 'old') { // Siege Stones: a catapult shot ignores both
      if (trait(unit, 'shielded') && shieldMode() !== 'roll') parts.push(['Shielded: ranged defense', tierVal(trait(unit, 'shielded'), [1, 2, 3, 4])]);
      if (trait(unit, 'deflect') && (unit.round?.rangedTaken || 0) < tierVal(trait(unit, 'deflect'), [1, 2, 3])) parts.push(['Deflect: ranged defense', 2]);
    }
    if (fx(unit).poison) parts.push(['Poisoned: melee & ranged defense', -fx(unit).poison]);
    if (hasTactic(s, unit, 'defend')) parts.push(['Tactic: Defend (melee & ranged defense)', 2]);
    if (ctx.ranged && t.weapon === 'ranged' && hasTactic(s, unit, 'divineWinds')) parts.push(['Tactic: Divine Winds (ranged defense)', 2]);
    if (holdingNow(unit) && s.tactics && s.tactics.placed.some(tc => tc.key === 'holdTheLine' && tc.side === unit.side && tacticLive(s, tc) &&
      tc.anchor && (tc.anchor === unit.id || (unitById(s, tc.anchor) && manhattan(unitById(s, tc.anchor), unit) === 1))))
      parts.push(['Tactic: Hold the Line (' + (ctx.ranged ? 'ranged' : 'melee') + ' defense)', ctx.ranged ? 2 : 3]);
  }
  { const wd = warDrumsBonus(s, unit); if (wd) parts.push(['War Drums', wd]); }
  if (hasTactic(s, unit, 'heroNeeded')) parts.push(['Tactic: A Hero is Needed', 4]);
  if (hasTactic(s, unit, 'warrior1000')) parts.push(['Tactic: A Warrior Worth 1000', 5]);
  if (hasTactic(s, unit, 'fear')) parts.push(['Tactic: Surrounded by Fear', 4]);

  const oc = (typeOf(s, other) || {}).category;
  // Cavalry: Command +1 in melee against infantry, attacking or defending (David, 2026-10-25)
  if (!ctx.ranged && t.category === 'cavalry' && oc === 'infantry') parts.push(['Cavalry vs infantry', 1]);
  // Anti-Cavalry (David, 2026-10-28): Defense +2 / +4 / +6 when cavalry attack it in melee from the front or sides (never the rear);
  // no bonus on its own attacks. Anti-Infantry (+1/+2/+4) only counts on the unit's own attacks.
  if (role === 'defender' && oc === 'cavalry' && !ctx.ranged && !ctx.rear && trait(unit, 'anti-cavalry') && !suppressed(unit) && !SK.status(null, unit, 'stripDefenses'))
    parts.push(['Anti-Cavalry: defense against cavalry', tierVal(trait(unit, 'anti-cavalry'), [2, 4, 6])]);
  // ...and Attack +1 / +2 / +3 on its own melee attacks against cavalry (David, 2026-10-29)
  if (role === 'attacker' && oc === 'cavalry' && !ctx.ranged && trait(unit, 'anti-cavalry') && !suppressed(unit)) // melee only
    parts.push(['Anti-Cavalry: attacking cavalry', tierVal(trait(unit, 'anti-cavalry'), [2, 4, 6])]); // +2 / +4 / +6 (David, 2026-11-24; was +1 / +2 / +3)
  // Shield Breaker (David, 2026-11-24): Attack +2 / +4 / +6 / +6 (EX) on its own attacks against a unit with a shield; EX also ignores all its armor
  if (role === 'attacker' && other && (typeOf(s, other) || {}).shield && trait(unit, 'shield breaker'))
    parts.push(['Shield Breaker (target has shields)', tierVal(trait(unit, 'shield breaker'), [2, 4, 6, 6])]);
  if (role === 'attacker' && oc === 'infantry' && trait(unit, 'anti-infantry')) parts.push(['Anti-Infantry', tierVal(trait(unit, 'anti-infantry'), [1, 2, 4])]);
  // Ruthless Pursuit (Wei, David 2026-11-01): Attack +2 against an enemy at 50 morale or less
  // Opportunists (Xianbei, David 2026-11-01): Attack +2 against an enemy already next to another friendly unit
  if (role === 'attacker' && trait(unit, 'opportunists') && other && liveUnits(s).some(f => f.id !== unit.id && friendly(f, unit) && manhattan(f, other) === 1))
    parts.push(['Opportunists (enemy already engaged)', 2]);
  // Ride Them Down (Xiliang, David 2026-11-01): Attack +3 against a Demoralized enemy (25 morale or less)
  if (role === 'attacker' && trait(unit, 'ride them down') && other && (other.morale ?? 100) <= 25) parts.push(['Ride Them Down (target Demoralized)', 3]);
  // Avenge the Fallen (Wu, David 2026-11-01): Attack +4 on the next attack after a nearby ally fell
  if (role === 'attacker' && fx(unit).avenge) parts.push(['Avenge the Fallen', 4]);
  // Bonds of Brotherhood (Liu Bei, David 2026-11-01): Attack +2 against an enemy that attacked an allied unit this round
  if (role === 'attacker' && other && trait(unit, 'bonds of brotherhood')) {
    const st = other.fx && other.fx.struck;
    if (st && st.round === s.turn.round && st.hits.some(h => h.side === unit.side && h.id !== unit.id)) parts.push(['Bonds of Brotherhood (it attacked an ally this round)', 2]);
  }
  // Pale Thunder (Gongsun Zan, David 2026-11-01): Attack +2 on a ranged attack; once fired, the bonus is gone until the unit
  // makes a charge attack, and that charge gains Attack +2 (then the ranged bonus is back)
  if (role === 'attacker' && trait(unit, 'pale thunder')) {
    if (ctx.ranged && !fx(unit).paleFired) parts.push(['Pale Thunder (ranged)', 2]);
    if (ctx.charge && fx(unit).paleFired) parts.push(['Pale Thunder (charge after a volley)', 2]);
  }
  // Mountain Passes (Liu Yan, David 2026-11-01): melee and ranged defense +1 on a hill, forest (or Trees) or rocky ground
  if (role === 'defender' && trait(unit, 'mountain passes') && mountainGround(s, unit.x, unit.y)) parts.push(['Mountain Passes (hill, forest or rocky ground)', 1]);
  if (role === 'defender' && !ctx.ranged && hybridMods().defense && (typeOf(s, unit) || {}).weapon === 'ranged' && trait(unit, 'hybrid') && !trait(unit, 'throwing axes') && !trait(unit, 'spear crossbow')) parts.push(['Hybrid: melee defense', hybridMods().defense]);
  if (role === 'defender' && !ctx.ranged && trait(unit, 'defend the homeland')) parts.push(['Defend the Homeland: melee defense', 1]); // Tao Qian (David, 2026-11-02)
  // Jungle Warriors / + / ++ (Nanman, David 2026-11-02): melee defense +1 / +2 / +3 on forest, Trees or marsh
  if (role === 'defender' && !ctx.ranged && trait(unit, 'jungle warriors') && jungleGround(s, unit.x, unit.y)) parts.push(['Jungle Warriors' + '+'.repeat(Math.min(2, trait(unit, 'jungle warriors') - 1)) + ' (forest or marsh)', tierVal(trait(unit, 'jungle warriors'), [1, 2, 3])]);
  // Imperial Mandate (Lu Zhi, David 2026-11-02): attack and defense +1 within 2 tiles of an allied Han or Imperial unit
  if (trait(unit, 'imperial mandate') && imperialMandate(s, unit)) parts.push(['Imperial Mandate (near a Han or Imperial ally)', 1]);
  // Cornered Tiger (Yan Baihu, David 2026-11-02): Attack +2 while below half health
  if (role === 'attacker' && trait(unit, 'cornered tiger') && unit.maxMen > 0 && unit.men < unit.maxMen / 2) parts.push(['Cornered Tiger (below half health)', 2]);
  // Deterrence (Liu Chong, David 2026-11-02): a unit hit by a Deterrence unit's ranged attack has Attack -2 on its next attack
  if (role === 'attacker' && fx(unit).deterred) parts.push(['Deterrence (hit by Chen crossbows)', -2]);
  // Pretender's Guard (Yuan Shu, David 2026-11-01): melee defense +2 while next to an allied unit led by an officer
  if (role === 'defender' && !ctx.ranged && trait(unit, "pretender's guard") && liveUnits(s).some(f => f.id !== unit.id && friendly(f, unit) && f.officerId && manhattan(f, unit) === 1))
    parts.push(["Pretender's Guard (next to an officer's unit)", 2]);
  if (role === 'attacker' && trait(unit, 'ruthless pursuit') && (other.morale ?? 100) <= 50) parts.push(['Ruthless Pursuit (target at 50 morale or less)', 2]);
  let ms = moraleState(unit.morale);
  if (ms === 'Surrendered' && trait(unit, 'fanatic')) ms = 'Demoralized'; // Fanatic: fights on at 0 morale
  if (ms === 'Encouraged') parts.push(['Encouraged', 1]); // +1 (David, 2026-11-09; was +2): a battlefield active should be worth more than staying Encouraged
  const steady = p.ignoreMoralePenalty ? 'officer passive' : trait(unit, 'unwavering') ? 'Unwavering' : SK.flag(s, unit, 'ignoreLowMorale') ? 'battlefield skill' : null;
  // Misplaced Devotion (Qingzhou, David 2026-10-31): at 25 morale or less the unit ignores Demoralized and instead
  // gets Attack +3 on its own attacks and melee defense -3 (ranged defense unchanged)
  if (ms === 'Demoralized' && trait(unit, 'misplaced devotion')) {
    if (role === 'attacker') parts.push(['Misplaced Devotion (morale 25 or less): attack', 3]);
    else if (!ctx.ranged) parts.push(['Misplaced Devotion (morale 25 or less): melee defense', -3]);
  } else if (ms === 'Demoralized' && trait(unit, 'zealot')) parts.push(['Zealot (morale 25 or less)', tierVal(trait(unit, 'zealot'), [1, 2, 3])]);
  else if (ms === 'Demoralized') parts.push(['Demoralized' + (steady ? ' (ignored: ' + steady + ')' : ''), steady ? 0 : -2]);
  // Strength penalties scale with the unit's full health (cavalry have 50)
  const full = unit.maxMen || 100;
  // Strength penalties follow the soldier figures on the token (one per 20% of full strength):
  // 2 soldiers left (21-40%) -1, 1 soldier left (1-20%) -2
  const figures = soldierFigures(unit.men, full);
  // (Northern Steel no longer ignores these: David, 2026-11-01)
  const strong = SK.flag(s, unit, 'ignoreStrength'); // an officer's battlefield skill
  if (strong) { /* strength penalties ignored */ } else if (figures === 1) parts.push(['One soldier left (1-20% strength)', -2]);
  else if (figures === 2) parts.push(['Two soldiers left (21-40% strength)', -1]);
  for (const pp of SK.rollParts(s, unit, role, ctx)) parts.push(pp); // officers' battlefield skills (passives, buffs)
  // terrain of the square the unit stands on
  const tr = tileRules(s, unit.x, unit.y);
  if (tr) {
    const where = tr.names.join(', ');
    if (tr.command) parts.push(['Terrain (' + where + '): command', tr.command]);
    const atk = tr.atk; // the catapult's own Attack +6 is a roll part of its shots (above)
    if (role === 'attacker' && atk) parts.push(['Terrain (' + where + '): attack', atk]);
    if (tr.downhill) { // on a hill against a lower unit, attacking or attacked (not against units on a hill, wall or tower)
      const dr = tileRules(s, other.x, other.y);
      if (!(dr && dr.high)) parts.push(['Terrain (' + where + '): ' + (role === 'attacker' ? 'attacking downhill' : 'attacked from below'), tr.downhill]);
    }
    if (role === 'defender' && !SK.flag(s, ctx.attacker, 'noTileDefense')) {
      const def = ctx.ranged ? tr.rangedDef : tr.meleeDef;
      if (def < 0 && SK.penaltyWaived(s, unit, unit.x, unit.y)) { /* Zhou Yu: no ford penalty (2026-12-16) */ }
      else if (def) parts.push(['Terrain (' + where + '): ' + (ctx.ranged ? 'ranged' : 'melee') + ' defense', def]);
      const ar = tileRules(s, other.x, other.y);
      if (tr.campDef && !(ar && ar.camp)) parts.push(['Camp defences (attacked from outside)', tr.campDef]);
    }
  }
  for (const m of unit.mods || []) parts.push(['Modifier: ' + m.label, Number(m.value) || 0]);

  const total = parts.reduce((a, [, v]) => a + v, 0);
  return { total, parts, dice };
}

const FIERCE_NAMES = ['', 'Fierce Charge', 'Fierce Charge+', 'Fierce Charge++', 'Fierce Charge EX'];

/** Soldier figures a unit shows: one per 20% of its full strength (matches the token). */
function soldierFigures(men, full) {
  if (!(men > 0)) return 0;
  return Math.max(1, Math.min(5, Math.ceil((5 * men) / (full || 100) - 1e-9)));
}

function damageValue(s, u, ranged = false) {
  // Sharpened Weapons: melee damage +1 / +2 / +3; Fine Arrows: ranged damage +1 / +2 / +3 (David, 2026-11-12). Hybrids can carry both.
  const up = ranged ? (trait(u, 'fine arrows') ? tierVal(trait(u, 'fine arrows'), [1, 2, 3]) : 0)
    : (trait(u, 'sharpened weapons') ? tierVal(trait(u, 'sharpened weapons'), [1, 2, 3]) : 0);
  return Math.max(0, (typeOf(s, u).damage || 0) + up);
}

// Resolve an attack. Returns a result object (also logged). Mutates state.
/** A catapult shot (David, 2026-11-17): a ranged unit on a catapult square attacking past the range it would have without
 *  the catapult. Its officer's Command and weapon skill, and battlefield-skill bonuses (passives, actives, allies' auras),
 *  don't count for it; penalties enemies put on it still do. */
function catapultShot(s, attacker, defender) {
  // every shot from a catapult (David, 2026-11-20); a Hybrid crew's melee blow at an adjacent enemy isn't a shot
  return onCatapult(s, attacker) && inCatapultArc(s, attacker, defender.x, defender.y);
}
// Repeating (David, 2026-11-29): the unit's attack action is two shots, each doing half its final casualties (rounded up). After
// the first, it picks a second target in range, the same one or another, or skips (offerSecond, kind 'repeat'). Both come from
// the same square and it reloads once. Other attacks it makes (free attacks from skills, striking back) are single and whole.
function resolveAttack(s, attacker, defender, opts = {}) { return resolveAttackOnce(s, attacker, defender, opts); }
function resolveAttackOnce(s, attacker, defender, opts) {
  const cat = catapultShot(s, attacker, defender), was = s.catapultShot;
  if (cat) { s.catapultShot = attacker.id; attacker._catShot = true; }
  try {
    const r = resolveAttackNow(s, attacker, defender, opts);
    if (cat && r) r.catapult = true;
    return r;
  } finally { if (was === undefined) delete s.catapultShot; else s.catapultShot = was; if (attacker) delete attacker._catShot; }
}
function resolveAttackNow(s, attacker, defender, opts) {
  { // officers' battlefield skills: an attack may be lost to a challenge, or drawn onto another unit
    const at0 = typeOf(s, attacker) || {};
    const bh = SK.beforeAttack(s, attacker, defender, { ranged: at0.weapon === 'ranged' && manhattan(attacker, defender) > 1, forced: !!opts.forced, overwatch: !!opts.overwatch });
    if (bh && bh.cancel) {
      if (!opts.free) attacker.round.attacked = true;
      settle(s);
      return { attacker: attacker.id, defender: defender.id, cancelled: true, winner: null, casualtiesDefender: 0, casualtiesAttacker: 0, moraleLoss: 0, loser: null, casualtyMorale: { defender: 0, attacker: 0 } };
    }
    if (bh && bh.redirect) defender = bh.redirect;
  }
  const at = typeOf(s, attacker), dt = typeOf(s, defender);
  // Hybrid: a ranged unit may fight an adjacent enemy in melee (Attack -2)
  const hybridMelee = at.weapon === 'ranged' && !!hybridOf(attacker) && manhattan(attacker, defender) === 1;
  const asR = at.weapon !== 'ranged' ? Number(SK.flag(s, attacker, 'asRanged')) || 0 : 0;
  const ranged = (at.weapon === 'ranged' && !hybridMelee) || (asR > 0 && manhattan(attacker, defender) > 1) || (asR > 0 && SK.flag(s, attacker, 'asRangedAlways')); // a skill's ranged attack
  // Charge: a cavalry unit's melee attack after moving 2+ tiles is a charge (shock, Charged!, Fierce Charge, charge
  // reflection...). It gets no bonus of its own: only Fierce Charge adds to it (David, 2026-11-10; was +1 per tile past the first).
  const tilesMoved = opts.movedThisActivation ? (opts.tilesMoved || 0) : 0;
  // Fierce Charge trait on a charge attack: Fierce Charge +4, Fierce Charge+ +6, Fierce Charge++ +8 and the enemy behind takes half damage
  const fierce = Math.max(attacker.fierceCharge || 0, trait(attacker, 'fierce charge')); // a skill that grants or steps Fierce Charge counts too (fix 2026-12-03: it used to be ignored)
  const chargeBase = !ranged && (at.category === 'cavalry' || SK.flag(s, attacker, 'asCharge')) && !SK.flag(s, defender, 'noChargeAgainst') ? Math.max(SK.flag(s, attacker, 'asCharge') ? 1 : 0, tilesMoved - 1) : 0;
  const fierceBonus = chargeBase > 0 ? [0, 2, 4, 6, 6][Math.min(4, fierce)] : 0; // +2 / +4 / +6, EX +6 and the unit behind takes full damage (David, 2026-11-24; was +4 / +6 / +8 from 2026-11-01)
  const chargeBonus = fierceBonus;      // what a charge adds to the attack (and what Charge Reflection turns back)
  const charge = chargeBase > 0;
  let rear = (isRear(s, attacker, defender) || !!SK.flag(s, attacker, 'asRear')) && !passive(s, defender).noRearAgainst && !SK.flag(s, defender, 'noRearAgainst') && !rearDenied(s, attacker);
  if (rear && SK.flag(s, attacker, 'noRearNearby')) rear = false; // an enemy officer nearby denies rear attacks
  const m0a = attacker.morale, m0d = defender.morale; // for morale caps per attack
  if (SK.flag(s, attacker, 'ignoreDefensiveTraits')) fx(defender).traitsOff = true; // its defensive traits don't count this attack
  else { const ig = SK.flag(s, attacker, 'ignoreTraits', { role: 'attacker', ranged: at.weapon === 'ranged' }); if (Array.isArray(ig) && ig.length) fx(defender).traitsOff = ig; } // or only these
  const ambush = !!opts.ambush;
  const free = !!opts.free; // a tactic's free attack: no strike back, doesn't use the unit's action
  const ctx = { catapult: s.catapultShot === attacker.id, attacker, defender, ranged, charge, chargeBonus, chargeBase, fierceBonus, tilesMoved, fierce, rear, ambush, hybridMelee, second: !!opts.second, phoenixWon: !!opts.phoenixWon, overwatch: !!opts.overwatch };
  const skc = (u) => ({ role: u === attacker ? 'attacker' : 'defender', ranged, charge, overwatch: !!opts.overwatch, tilesMoved, other: u === attacker ? defender : attacker, ambush: u === attacker && ambush, attackerUnit: attacker }); // for battlefield skills
  // Tactics this attack sets off (they count for this attack already)
  let allOut = [];
  if (!opts.noTactics) {
    fireTactics(s, 'attack', attacker);
    fireTactics(s, 'attacked', defender);
    fireTactics(s, ranged ? 'rangedAttack' : 'meleeAttack', attacker);
    if (rear) fireTactics(s, 'rearAttack', attacker);
    if (ambush) fireTactics(s, 'ambush', attacker);
    if (charge) fireTactics(s, 'charge', attacker);
    if (heroOfficer(s, attacker)) fireTactics(s, 'heroAttack', attacker);
    if (liveUnits(s).some(o => o !== attacker && o.side === attacker.side && manhattan(o, defender) === 1)) allOut = fireTactics(s, 'flankedAttack', attacker);
  }

  let A = buildRoll(s, attacker, 'attacker', ctx);
  if (fx(attacker).avenge) delete fx(attacker).avenge; // Avenge the Fallen: the bonus is spent on this attack
  if (fx(attacker).deterred) delete fx(attacker).deterred; // Deterrence: spent on this attack
  { // remember whom this unit attacked this round (Bonds of Brotherhood)
    const f = fx(attacker); if (!f.struck || f.struck.round !== s.turn.round) f.struck = { round: s.turn.round, hits: [] };
    f.struck.hits.push({ id: defender.id, side: defender.side });
  }
  if (trait(attacker, 'pale thunder')) { if (ranged) fx(attacker).paleFired = true; else if (charge) delete fx(attacker).paleFired; }
  const D = buildRoll(s, defender, 'defender', ctx);
  // Reroll (an officer's battlefield skill): once per turn, a lost attack is rolled again and the higher roll kept
  if (A.total < D.total && fx(attacker).rerollRound !== s.turn.round && SK.flag(s, attacker, 'reroll', skc(attacker))) {
    fx(attacker).rerollRound = s.turn.round;
    const A2 = buildRoll(s, attacker, 'attacker', ctx);
    log(s, attacker.name + ' rolls again (battlefield skill): ' + A.total + ' → ' + A2.total + (A2.total > A.total ? '' : ', the first roll stands') + '.', { type: 'skill', unit: attacker.id });
    if (A2.total > A.total) A = A2;
  }
  const diff = Math.abs(A.total - D.total);
  const winner = A.total > D.total ? 'attacker' : D.total > A.total ? 'defender' : null;
  const aNeg = A.total <= 0, dNeg = D.total <= 0;

  // Who deals damage
  let dmgToDef = 0, dmgToAtt = 0, canCounter = false; // canCounter: the defender may strike back at all
  const base = (u, shot = false) => Math.max(0, (u === attacker && ctx.catapult ? CATAPULT.damage : damageValue(s, u, shot)) + SK.stat(s, u, 'damage', skc(u))); // a catapult shot: Damage 10
  const winBonus = (side) => (winner === side ? diff : 0);
  if (!ranged) {
    if (!aNeg) dmgToDef = base(attacker) + winBonus('attacker');
    // ranged defenders deal no return damage against melee attackers
    canCounter = (dt.weapon !== 'ranged' || !!hybridOf(defender)) && meleeLevelOk(s, defender, attacker);
    if (!dNeg && canCounter) dmgToAtt = base(defender) + winBonus('defender');
    if (ambush) { dmgToAtt = 0; canCounter = false; } // attacked from hiding: the defender rolls but can't strike back
  } else {
    if (!aNeg) dmgToDef = base(attacker, true) + winBonus('attacker'); // like melee: base damage, + the difference on a win
    const canReturn = dt.weapon === 'ranged' ? rangeOk(s, defender, attacker) && !trait(defender, 'reload') // crossbows (Reload) never shoot back
      : manhattan(attacker, defender) === 1 && meleeLevelOk(s, defender, attacker);
    canCounter = !!canReturn;
    if (!dNeg && canReturn) dmgToAtt = base(defender, dt.weapon === 'ranged') + winBonus('defender');   // shooting back, or striking an adjacent shooter
    if (ambush) { dmgToAtt = 0; canCounter = false; }
  }
  if (free) { dmgToAtt = 0; canCounter = false; }
  // A charged unit can't strike back unless it has Anti-Cavalry; never against a charge into its rear
  if (charge && (rear || !trait(defender, 'anti-cavalry') || suppressed(defender))) { dmgToAtt = 0; canCounter = false; }
  // Winning the exchange while defending: Counter-Attack and Charge Reflection hit back harder
  if (winner === 'defender' && dmgToAtt > 0) {
    dmgToAtt += tierVal(trait(defender, 'counter-attack'), [2, 4]);
  }
  // Defend the Homeland (Tao Qian, David 2026-11-02): the defender's strike back (melee or shooting back) deals +1 damage
  if (dmgToAtt > 0 && trait(defender, 'defend the homeland')) dmgToAtt += 1;
  // Charge Reflection (David, 2026-10-30; works without holding since 2026-11-24): a unit charged by cavalry adds the charge bonus to its strike back, win or lose,
  // whenever it can strike back at all (never in the rear; Anti-Cavalry needed to strike back at a charge; not while Suppressed or stripped of its defenses)
  let reflected = 0;
  if (charge && at.category === 'cavalry' && canCounter && dmgToAtt > 0 && !suppressed(defender) && !SK.status(null, defender, 'stripDefenses') && trait(defender, 'charge reflection')) { dmgToAtt += chargeBonus; reflected = chargeBonus; }
  if (trait(attacker, 'duelist')) { dmgToAtt = 0; canCounter = false; } // Duelist: ignores counter-strike damage
  if (SK.flag(s, attacker, 'noStrikeBack', skc(attacker)) || SK.flag(s, attacker, 'noCounterDamage', skc(attacker))) { dmgToAtt = 0; canCounter = false; } // officers' battlefield skills
  if (winner === 'attacker' && SK.flag(s, attacker, 'noStrikeBackIfWin', skc(attacker))) { dmgToAtt = 0; }

  // Casualties = armor pen + what the damage leaves after armor, less Evasion in melee.
  // Armor is lowered by Sunder. Shield Breaker EX ignores all the armor of a unit with a shield (David, 2026-11-24;
  // Shield Breaker / + / ++ no longer ignore armor: they give Attack instead, see buildRoll)
  const armorOf = (t, u, breaker) => (breaker >= 4 && t.shield) ? 0 : Math.max(0, (t.armor ?? t.defense ?? 0) + tierVal(trait(u, 'reinforced armor'), [1, 2, 3]) - (fx(u).sunder || 0) + (u === attacker || u === defender ? SK.stat(s, u, 'armor', skc(u)) : 0));
  const penA = Math.max(0, (ctx.catapult ? CATAPULT.pen + (imperialAura(s, attacker) ? 1 : 0) : penOf(s, at, attacker)) + SK.stat(s, attacker, 'pen', skc(attacker))), penD = Math.max(0, penOf(s, dt, defender) + SK.stat(s, defender, 'pen', skc(defender)));
  const evDef = ranged || SK.flag(s, attacker, 'ignoreEvasion', skc(attacker)) ? 0 : evasionOf(defender, trait(attacker, 'shield breaker')); // ignoreEvasion: Guan Yu (David, 2026-11-19)
  const returnRanged = dt.weapon === 'ranged' && !(!ranged && hybridOf(defender)); // a ranged unit's strike back is a shot, unless it's a Hybrid in melee
  const evAtt = returnRanged || SK.flag(s, defender, 'ignoreEvasion', skc(defender)) ? 0 : evasionOf(attacker, trait(defender, 'shield breaker'));
  // a battlefield skill can make all of a unit's damage ignore armor, its strike back included (Guan Yu, David 2026-11-19)
  const noArmorA = SK.flag(s, attacker, 'ignoreArmor', skc(attacker)), noArmorD = SK.flag(s, defender, 'ignoreArmor', skc(defender));
  // Shielded on ranged hits (David, 2026-11-26): 'pct' takes 25/40/55/70% (EX) off the casualties; 'dmg' takes it off the damage that gets past armor only (pen untouched)
  const shPct = ranged && !ctx.catapult && shieldMode() !== 'roll' ? tierVal(trait(defender, 'shielded'), SHIELD_PCT) : 0;
  const hitDef = (dmg, pen) => { const arm = noArmorA ? 0 : armorOf(dt, defender, trait(attacker, 'shield breaker'));
    if (shPct && shieldMode() === 'dmg') { if (!(dmg > 0)) return 0; const over = Math.max(0, dmg - Math.max(0, arm || 0)); return Math.max(0, pen || 0) + evadeCasualties(over, shPct); }
    return casualtiesOf(dmg, arm, pen, 0, 0); };
  let casDef = evadeCasualties(hitDef(dmgToDef, penA), evDef);
  if (shPct && shieldMode() === 'pct') casDef = evadeCasualties(casDef, shPct);
  // Deflect (David, 2026-11-26; was ranged defense +3): 50% fewer casualties from the first ranged attack each round, Deflect+ the first two,
  // Deflect++ the first three. After Shielded, so the two multiply (Shielded++ and Deflect: 77.5% fewer).
  if (ranged && !ctx.catapult && trait(defender, 'deflect') && (defender.round.rangedTaken || 0) < tierVal(trait(defender, 'deflect'), [1, 2, 3])) casDef = evadeCasualties(casDef, DEFLECT_PCT);
  if (ranged && casDef > 0 && trait(attacker, 'deterrence') && alive(defender)) fx(defender).deterred = true; // Deterrence (Liu Chong)
  let casAtt = casualtiesOf(dmgToAtt, noArmorD ? 0 : armorOf(at, attacker, trait(defender, 'shield breaker')), penD, 0, evAtt);
  casDef = colossalCap(defender, casDef); casAtt = colossalCap(attacker, casAtt); // Colossal (War Elephants): at most 1 per attack
  // officers' battlefield skills: damage taken (−N, at least 1), half casualties, damage dealt back to melee attackers
  const lessHurt = (u, c) => { if (c <= 0) return c; const dt2 = SK.stat(s, u, 'damageTaken', skc(u)); if (dt2) c = Math.max(1, c + dt2); if (SK.flag(s, u, 'casualtyHalf', skc(u))) c = Math.ceil(c / 2); return c; };
  casDef = lessHurt(defender, casDef); casAtt = lessHurt(attacker, casAtt);
  if (opts.repeatShot && casDef > 0) casDef = Math.ceil(casDef / 2); // Repeating: each of its two attacks does half its final casualties
  if (!ranged) { const refl = SK.stat(s, defender, 'reflectMelee', skc(defender)); if (refl > 0) { casAtt += refl; log(s, defender.name + ' deals ' + refl + ' damage back to ' + attacker.name + ' (battlefield skill).', { type: 'skill', unit: defender.id }); } }

  // Morale loss for the loser
  // An attacker that can't be struck back (ranged out of reach, charges, Duelist, ambushes...) loses no morale for losing the roll
  let moraleLoss = 0, mult = 1, loser = null;
  if (winner && !(winner === 'defender' && !canCounter)) {
    loser = winner === 'attacker' ? defender : attacker;
    const base = Math.max(0, diff - 1); // the loser of the roll loses the difference - 1 (the half rule of 0.188.0 was undone, David 2026-11-17)
    moraleLoss = base;
    if (winner === 'attacker') {
      mult = 1; // charges and rear attacks don't multiply morale loss
      moraleLoss = base * mult + (passive(s, attacker).extraMoraleLossOnWin || 0);
      const terror = trait(defender, 'four generations') || trait(defender, 'confucian discipline') ? 0 : trait(attacker, 'terror'); // Terror: +2 morale loss; Terror+: double it. Four Generations (Song) and Confucian Discipline (Kong Rong): immune
      if (terror === 1) moraleLoss += 2; else if (terror >= 2) moraleLoss *= 2;
      if (ranged && trait(attacker, 'fire arrows')) moraleLoss += 3; // Fire Arrows: a hit costs 3 more morale
      // Trample: a winning charge against infantry costs the defender 5 more morale
      if (charge && trait(attacker, 'trample') && dt.category === 'infantry') moraleLoss += 5;
      // Breakthrough (Lu Bu, David 2026-11-01): a melee attack that wins the roll costs the defender 3 more morale
      if (!ranged && trait(attacker, 'breakthrough')) moraleLoss += 3;
      if (rear && trait(defender, 'cowardly')) moraleLoss *= 2; // Cowardly: rear attacks cause double morale loss
    } else {
      moraleLoss = base + (passive(s, defender).extraMoraleLossOnWin || 0);
    }
    // Fragile -5 / Fragile- -4 / Fragile-- -3 extra morale on losing a contested roll (the strongest one counts)
    { const fr = trait(loser, 'fragile') ? 5 : trait(loser, 'fragile-') ? 4 : trait(loser, 'fragile--') ? 3 : 0; moraleLoss += fr; }
    // Confucian Discipline (Kong Rong, David 2026-11-02): no morale lost for losing a ranged exchange
    if (ranged && trait(loser, 'confucian discipline')) moraleLoss = 0;
    // officers' battlefield skills: the winner makes it cost more, the loser's officer makes it cost less
    const w = loser === attacker ? defender : attacker;
    moraleLoss += SK.stat(s, w, 'enemyLoss', skc(w)) + (w === attacker ? SK.stat(s, w, 'enemyLossAtk', skc(w)) : 0);
    moraleLoss = Math.max(0, moraleLoss - SK.stat(s, loser, 'moraleLossLess', skc(loser)) - SK.stat(s, loser, 'anyLossLess', skc(loser)));
  }

  // Apply simultaneously
  const menBefore = { d: defender.men, a: attacker.men };
  defender.men = Math.max(0, defender.men - casDef);
  attacker.men = Math.max(0, attacker.men - casAtt);
  // Fierce Charge++: the enemy unit right behind the defender (in the charge's direction) takes half the damage
  let trample = null;
  // Shock (David, 2026-10-31, a cavalry rule): any cavalry charge that wins the roll against foot troops leaves them
  // shocked: they can move only 1 tile on their next activation (David, 2026-11-10; was no movement).
  if (charge && winner === 'attacker' && dt.category !== 'cavalry' && alive(defender) && !fx(defender).shocked && !holdingNow(defender)) { // a holding unit isn't shocked (David, 2026-11-24)
    fx(defender).shocked = true;
    log(s, defender.name + ' is shocked by the charge and can move only 1 tile on its next activation.', { type: 'shocked', unit: defender.id });
  }
  // Fierce Charge++ / EX: only a successful charge (the attacker wins the roll) hits the unit behind (David, 2026-10-31)
  if (charge && fierce >= 3 && winner === 'attacker' && dmgToDef > 0) {
    const ddx = defender.x - attacker.x, ddy = defender.y - attacker.y;
    const dir = Math.abs(ddx) >= Math.abs(ddy) ? { x: sign(ddx), y: 0 } : { x: 0, y: sign(ddy) };
    const b = unitAt(s, defender.x + dir.x, defender.y + dir.y);
    if (b && b !== attacker && alive(b) && hostile(attacker, b)) {
      const bt = typeOf(s, b);
      const full = fierce >= 4; // Fierce Charge EX (David, 2026-10-31): full damage instead of half; armor and Evasion still apply
      const cas = colossalCap(b, casualtiesOf(full ? dmgToDef : Math.floor(dmgToDef / 2), noArmorA ? 0 : armorOf(bt, b, false), full ? penOf(s, at, attacker) : Math.floor(penOf(s, at, attacker) / 2), 0, evasionOf(b)));
      b.men = Math.max(0, b.men - cas);
      b.morale = clamp(b.morale - checkpointMorale(b), 0, 100);
      trample = { unit: b.id, casualties: cas };
      log(s, (full ? 'Fierce Charge EX: ' : 'Fierce Charge++: ') + b.name + ', behind ' + defender.name + ', takes ' + (full ? 'the full' : 'half the') + ' damage (-' + cas + ').', { type: 'trample', unit: b.id, casualties: cas });
    }
  }
  // Splash Attack (David, 2026-10-28): when the attack lands, every other enemy unit next to the defender takes
  // 2 casualties (Splash Attack) or 4 (Splash Attack+), flat
  const splash = ctx.catapult ? CATAPULT.splash : trait(attacker, 'splash attack'); // a catapult's stones splash (base Splash Attack)
  if (splash && casDef > 0) {
    const n = tierVal(splash, [2, 4, 6]); // Splash Attack++ 6 (David, 2026-10-29)
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const b = unitAt(s, defender.x + dx, defender.y + dy);
      if (!b || b === attacker || b === defender || !alive(b) || !hostile(attacker, b)) continue;
      const cas = colossalCap(b, Math.min(n, b.men));
      b.men = Math.max(0, b.men - cas);
      b.morale = clamp(b.morale - checkpointMorale(b), 0, 100);
      log(s, ('Splash Attack' + '+'.repeat(Math.min(2, splash - 1)) + ': ') + b.name + ', next to ' + defender.name + ', takes ' + cas + ' casualties.', { type: 'splash', unit: b.id, casualties: cas });
    }
  }
  if (loser) { moraleLoss = peaceCut(s, loser, moraleLoss); loser.morale = clamp(loser.morale - moraleLoss, 0, 100); }
  // Cutthroat (bandits, David 2026-10-28): the unit that wins the contested roll, attacking or defending, gains 1 / 2 / 3 morale
  if (winner) { const w = winner === 'attacker' ? attacker : defender, bl = trait(w, 'cutthroat'); if (bl) w.morale = clamp(w.morale + tierVal(bl, [1, 2, 3]), 0, 100); }
  // casualties cost morale at checkpoints: -5 the first time each fifth of the unit's health is lost this battle
  const cpLess = (u) => SK.stat(s, u, 'checkpointLess', skc(u)) + SK.stat(s, u, 'anyLossLess', skc(u));
  const cpHalf = (u, n) => (SK.flag(s, u, 'checkpointHalf', skc(u)) ? Math.floor(n / 2) : n);
  const cmD = Math.max(0, cpHalf(defender, peaceCut(s, defender, checkpointMorale(defender))) - cpLess(defender)), cmA = Math.max(0, cpHalf(attacker, peaceCut(s, attacker, checkpointMorale(attacker))) - cpLess(attacker));
  if (cmD) defender.morale = clamp(defender.morale - cmD, 0, 100);
  if (cmA) attacker.morale = clamp(attacker.morale - cmA, 0, 100);

  let suppressedNow = false; // Suppressing Fire landed: the UI plays the Suppressed animation
  // Lasting effects of a successful attack (the attacker won the roll)
  if (winner === 'attacker') {
    const pz = trait(attacker, 'poison'), sd = trait(attacker, 'sunder');
    if (pz) fx(defender).poison = Math.max(fx(defender).poison || 0, tierVal(pz, [1, 2]));   // doesn't stack; Poison+ replaces Poison
    if (sd) fx(defender).sunder = Math.max(fx(defender).sunder || 0, tierVal(sd, [2, 4, 6]));   // doesn't stack; Sunder+ / Sunder++ (-6, David 2026-10-29) replace Sunder
    // Suppressing Fire (ranged): Attack -2, melee and ranged defense -2, movement -1 (min 1), no Hold/Brace/Anti-Cavalry/Charge Reflection until the end of its next turn
    if (ranged && trait(attacker, 'suppressing fire')) { fx(defender).suppressed = true; suppressedNow = true; }
  }
  fx(attacker).attackedOnce = true;                                                        // Shock Troop: only the first attack of the battle
  if (casDef > 0 && trait(attacker, 'barbed arrows')) fx(defender).slow = true;          // -1 movement on its next turn
  if (ranged) defender.round.hitByRanged = true;                                          // for Volley Fire
  // Fire Arrows, on a hit: the target's flammable square loses 1 burn resistance, or catches fire once it has none left
  if (ranged && winner === 'attacker' && trait(attacker, 'fire arrows')) {
    const tr = tileRules(s, defender.x, defender.y), key = defender.x + ',' + defender.y;
    if (tr && tr.flammable) {
      const sg = siegeState(s); sg.scorch = sg.scorch || {};
      const left = Math.max(0, (tr.fireRes || 0) - (sg.scorch[key] || 0));
      if (left <= 0) { delete sg.scorch[key]; igniteTile(s, defender.x, defender.y, attacker.name + "'s fire arrows"); }
      else { sg.scorch[key] = (sg.scorch[key] || 0) + 1; log(s, attacker.name + "'s fire arrows scorch " + defender.name + "'s square (burn resistance " + (left - 1) + ' left).', { type: 'scorch', x: defender.x, y: defender.y }); }
    }
  }
  if (trait(attacker, 'reload')) fx(attacker).reload = 'empty';                           // must take the Reload action before attacking again

  // Facing and memory for this round (a free attack doesn't use up the unit's attack)
  if (!free) attacker.round.attacked = true;
  attacker.round.attackedId = defender.id; // the AI's combined attacks count partners who already struck (2026-11-11)
  if (!ranged) {
    attacker.round.meleeTarget = defender.id;
    defender.round.meleeAttacker = attacker.id;
  }
  // attacking turns a unit to its target; being attacked turns it to the attacker only the first time this round,
  // and only if it hasn't attacked this round itself (then it keeps looking where it attacked)
  faceToward(attacker, defender);
  if (!defender.round.wasAttacked && !defender.round.madeAttack) faceToward(defender, attacker);
  attacker.round.madeAttack = true;
  defender.round.wasAttacked = true;
  defender.round.attacksTaken = (defender.round.attacksTaken || 0) + 1;
  if (ranged) defender.round.rangedTaken = (defender.round.rangedTaken || 0) + 1;
  if (attacker.hidden) attacker.hidden = false;
  if (fogOn(s)) attacker.spotted = (s.turn && s.turn.round) || 0; // fog: an attacker gives itself away for the round

  const result = {
    attacker: attacker.id, defender: defender.id, ranged, charge, rear, ambush, suppressed: suppressedNow,
    attackRoll: A, defendRoll: D, diff, winner,
    damageToDefender: dmgToDef, damageToAttacker: dmgToAtt,
    casualtiesDefender: casDef, casualtiesAttacker: casAtt,
    moraleLoss, moraleMultiplier: mult, loser: loser ? loser.id : null, casualtyMorale: { defender: cmD, attacker: cmA },
  };
  const tags = [ranged ? 'ranged' : 'melee', charge && 'cavalry charge', rear && 'rear', ambush && 'from hiding', free && 'free attack'].filter(Boolean).join(', ');
  const wtxt = winner ? (winner === 'attacker' ? attacker.name : defender.name) + ' wins by ' + diff : 'Tie';
  log(s, attacker.name + ' attacks ' + defender.name + ' (' + tags + '): ' + A.total + ' vs ' + D.total + '. ' + wtxt +
    '. Casualties: ' + defender.name + ' -' + casDef + ', ' + attacker.name + ' -' + casAtt +
    (loser ? '. ' + loser.name + ' loses ' + moraleLoss + ' morale' + (mult > 1 ? ' (x' + mult + ')' : '') : '') +
    (cmD || cmA ? '. Losses cost morale: ' + [cmD && defender.name + ' -' + cmD, cmA && attacker.name + ' -' + cmA].filter(Boolean).join(', ') : '') +
    (reflected ? '. Charge Reflection: +' + reflected + ' to the strike back' : '') + '.',
    { type: 'attack', result });

  // XP: casualties inflicted x (enemy tier / own tier), rounded down
  // (only the men the enemy actually had count)
  result.xpAttacker = gainXp(s, attacker, (menBefore.d - defender.men) * (dt.tier || 1) / (at.tier || 1), 'casualties dealt');
  result.xpDefender = gainXp(s, defender, (menBefore.a - attacker.men) * (at.tier || 1) / (dt.tier || 1), 'casualties dealt');
  // Killing blows: XP 25 x (enemy tier / own tier). The morale for beating a unit (destroyed or surrendered) comes in settle (killGain).
  fx(defender).lastHitBy = attacker.id;
  if (casAtt > 0 || loser === attacker) fx(attacker).lastHitBy = defender.id;
  if (defender.men <= 0 && attacker.men > 0) { result.killedBy = attacker.id; result.xpAttacker += gainXp(s, attacker, 25 * (dt.tier || 1) / (at.tier || 1), 'killing blow'); }
  if (result.killedBy === attacker.id) killTactics(s, attacker, defender);
  if (attacker.men <= 0 && defender.men > 0) { result.killedBy = defender.id; result.xpDefender += gainXp(s, defender, 25 * (at.tier || 1) / (dt.tier || 1), 'killing blow'); }
  if (result.killedBy === defender.id) killTactics(s, defender, attacker);
  delete fx(defender).traitsOff;
  SK.capAttack(s, attacker, m0a); SK.capAttack(s, defender, m0d);
  { const nx = (attacker.fx?.buffs ?? []).filter(b => b.until?.kind === 'attack').map(b => b.name); if (nx.length) result.nextAttack = nx; } // skills spent on this attack (their animations key off it)
  SK.onAttack(s, attacker, defender, { ...result, ranged }); // officers' battlefield skills: triggers, follow-ups, splash
  settle(s);
  for (const [v, k] of [[defender, attacker], [attacker, defender]]) { // morale for beating the other unit in this attack (for the floats)
    const kg = fx(v).killGain; if (kg && kg.by === k.id && !result.killMorale) { result.killMorale = kg.gain; result.killMoraleBy = k.id; }
  }
  // All Out Attack: every unit of the side in the area that can reach the enemy attacks it for free
  for (const tc of allOut) {
    for (const o of liveUnits(s)) {
      if (!alive(defender)) break;
      if (o === attacker || o.side !== tc.side || !inTacticArea(tc, o) || !rangeOk(s, o, defender) || !visibleTo(s, defender, alliance(o.side))) continue;
      resolveAttack(s, o, defender, { free: true, noTactics: true });
    }
  }
  return result;
}

/** Tactics set off when `killer` destroys `victim`: Brutalize, Inspiring the Army. */
function killTactics(s, killer, victim) {
  for (const tc of fireTactics(s, 'destroy', killer)) {
    for (const o of liveUnits(s)) if (o.men > 0 && alliance(o.side) !== alliance(tc.side) && inTacticArea(tc, o)) o.morale = clamp(o.morale - 25, 0, 100);
    log(s, 'Brutalize: enemy units in the area lose 25 morale.');
  }
  if (killer.officerId && victim.officerId) for (const tc of fireTactics(s, 'officerKill', killer)) {
    for (const o of liveUnits(s)) if (o.men > 0 && o.side === tc.side) o.morale = clamp(o.morale + 25, 0, 100);
    log(s, 'Inspiring the Army: every ' + SIDE_LABEL[tc.side].toLowerCase() + ' unit gains 25 morale.');
  }
}

const XP_PER_LEVEL = 100;
export const MAX_LEVEL = 5; // level cap (David, 2026-10-29)
function gainXp(s, u, amount, why) {
  if (u.side !== 'player' || trait(u, 'mercenary')) return 0; // only Player units earn XP; Mercenaries never do
  if ((u.level || 1) >= MAX_LEVEL) return 0;                  // level 5 is the cap: no more XP
  const n = Math.floor(amount);
  if (n <= 0) return 0;
  u.xp = (u.xp || 0) + n;
  log(s, u.name + ' gains ' + n + ' XP (' + why + ').', { type: 'xp', unit: u.id, amount: n });
  // Every 100 XP is a level (tier doesn't change; levels feed the promotion tree later)
  while (u.xp >= XP_PER_LEVEL && (u.level || 1) < MAX_LEVEL) {
    u.xp -= XP_PER_LEVEL;
    u.level = (u.level || 1) + 1;
    log(s, u.name + ' reaches level ' + u.level + '!', { type: 'levelUp', unit: u.id, level: u.level });
  }
  if ((u.level || 1) >= MAX_LEVEL) u.xp = 0; // at the cap the bar stays empty
  return n;
}

/**
 * Morale for beating an enemy unit (destroyed or surrendered), by the tier difference (David, 2026-11-09):
 * same tier +10; +5 for each tier the enemy is above (at most +25); -3 for each tier it is below (at least +2).
 */
export function killGain(killerTier, foeTier) {
  const d = (Number(foeTier) || 1) - (Number(killerTier) || 1);
  return d >= 0 ? Math.min(25, 10 + 5 * d) : Math.max(2, 10 - 3 * -d);
}
function gainMorale(s, u, n, why) {
  const before = u.morale;
  u.morale = clamp(u.morale + n, 0, 100); // kill morale may exceed the 75 regen cap
  log(s, u.name + ' gains ' + (u.morale - before) + ' morale (' + why + ').', { type: 'moraleGain', unit: u.id });
  return u.morale - before;
}

// Apply defeats, surrenders, adjacency penalties and encirclement until stable.
function settle(s, opts = {}) {
  s._settleDepth = (s._settleDepth || 0) + 1;
  try { settleLoop(s, opts); } finally { s._settleDepth--; }
  if (!s._settleDepth) { processFear(s); delete s._settleDepth; SK.onSettle(s); checkOutcome(s); }
}

// ---------------------------------------------------------------- victory and defeat
const objState = (s) => { if (!s.objState) s.objState = freshObjState(); return s.objState; };
const BATTLE_PHASES = ['tactics', 'start', 'officer', 'officerless', 'final'];
/** A unit's turn ends: the square counts as seized by its side; a unit that must escape leaves from an extraction square. */
function trackEndOfTurn(s, u) {
  if (!alive(u)) return;
  const st = objState(s), k = u.x + ',' + u.y, al = alliance(u.side);
  const rd = Math.max(1, s.turn?.round || 1); // the round it happened (conditions added mid-battle count from their own round)
  if (al === 'player') st.playerEnded[k] = rd; // players and their allies
  if (al === 'enemy') st.enemyEnded[k] = rd;
  // objects bigger than a square: seized when a unit ends its turn inside with no hostile unit inside (David, 2026-11-30)
  for (const c of [...(s.objectives?.victory ?? []), ...(s.objectives?.defeat ?? [])]) {
    if (!c.area?.length || !c.area.some(([x, y]) => x === u.x && y === u.y)) continue;
    const inside = liveUnits(s).filter(o => c.area.some(([x, y]) => x === o.x && y === o.y));
    if (inside.some(o => hostile(o, u))) continue;
    if (al === 'player') st.playerEnded[objKey(c)] = rd;
    if (al === 'enemy') st.enemyEnded[objKey(c)] = rd;
  }
  // a retreating unit that ends its turn on its own map edge leaves the battle: beaten for this battle, but it lives on
  if (u.retreating && toEdge(s, u) === 0) {
    u.status = 'escaped'; u.fled = true; delete u.retreating;
    removeFromTurn(s, u.id);
    log(s, u.name + ' flees the battlefield.', { type: 'fled', unit: u.id });
    return;
  }
  const mustEscape = (s.objectives?.victory ?? []).some(c => c.type === 'escape' && (c.unitIds ?? []).includes(u.id));
  if (mustEscape && (s.objectives?.extraction ?? []).includes(k)) {
    u.status = 'escaped';
    if (!st.escaped.includes(u.id)) st.escaped.push(u.id);
    removeFromTurn(s, u.id);
    log(s, u.name + ' escapes the battlefield.', { type: 'escaped', unit: u.id });
  }
}
/** Re-check every condition; once the battle is decided it ends (phase 'over'). */
function checkOutcome(s) {
  if (s.outcome || !BATTLE_PHASES.includes(s.turn.phase)) return;
  const ev = evaluateObjectives(s.objectives, s.units.map(u => ({ id: u.id, side: u.side, status: u.status })), objState(s),
    { burnt: s.siege?.burnt ?? {}, fires: s.siege?.fires ?? {} });
  s.objEval = ev;
  if (!ev.result) return;
  s.outcome = { result: ev.result, round: s.turn.round, at: Date.now() };
  log(s, ev.result === 'victory' ? 'Victory! Every victory condition is met.' : 'Defeat.', { type: 'outcome', result: ev.result });
  s.turn = freshTurn('over', s.turn.round);
}
function settleLoop(s, opts) {
  for (let guard = 0; guard < 50; guard++) {
    let changed = false;
    for (const u of liveUnits(s)) {
      let ended = null;
      { const fl = u.men > 0 ? SK.stat(s, u, 'moraleFloor') : 0; if (fl && u.morale < fl) u.morale = fl; } // a battlefield skill: morale can't fall below N
      if (u.men <= 0) { u.status = 'defeated'; ended = 'is destroyed'; }
      // Surrounded by Fear and Fanatic: never surrenders (it fights until destroyed)
      else if (u.morale <= 0 && !hasTactic(s, u, 'fear') && !trait(u, 'fanatic') && !SK.flag(s, u, 'noSurrender')) { u.status = 'surrendered'; ended = 'surrenders'; }
      if (!ended) continue;
      changed = true;
      log(s, u.name + ' ' + ended + '.', { type: 'defeat', unit: u.id });
      // the unit that beat it (its last attacker, or the unit it last fought) gains morale by tier (David, 2026-11-09)
      { const k = fx(u).lastHitBy ? unitById(s, fx(u).lastHitBy) : null;
        if (k && alive(k) && k.men > 0 && hostile(k, u) && !trait(u, 'expendable')) {
          const g = killGain((typeOf(s, k) || {}).tier, (typeOf(s, u) || {}).tier);
          fx(u).killGain = { by: k.id, gain: gainMorale(s, k, g, ended === 'surrenders' ? 'enemy surrendered' : 'killing blow') };
        } }
      if (u.status === 'surrendered') surrenderTactics(s, u);
      if (carrying(u)) dropEquipment(s, u, ' falls, leaving its ');
      for (const tc of s.tactics ? s.tactics.placed : []) if (tc.key === 'fear' && tc.unitId === u.id && tc.state === 'active') tc.state = 'spent';
      removeFromTurn(s, u.id);
      SK.onFall(s, u); // officers' battlefield skills: allyFalls / enemyFalls
      // Levy: loses 5 morale when an adjacent ally surrenders or is destroyed (other units don't)
      for (const n of liveUnits(s)) {
        if (trait(n, 'levy') && friendly(n, u) && manhattan(n, u) === 1 && !(SK.flag(s, n, 'routLossNear') && manhattan(n, u) > Number(SK.flag(s, n, 'routLossNear')))) {
          n.morale = clamp(n.morale - 5, 0, 100);
          log(s, n.name + ' loses 5 morale (Levy: adjacent ally ' + ended.replace('is ', '') + ').');
        }
      }
      // Avenge the Fallen (Wu, David 2026-11-01): an allied unit within 3 squares surrenders or is destroyed -> +5 morale, Attack +4 on the next attack
      for (const n of liveUnits(s)) {
        if (n !== u && trait(n, 'avenge the fallen') && friendly(n, u) && manhattan(n, u) <= 3) {
          n.morale = clamp(n.morale + 5, 0, 100); fx(n).avenge = true;
          log(s, n.name + ' swears vengeance: +5 morale, Attack +4 on its next attack (Avenge the Fallen).', { type: 'avenge', unit: n.id });
        }
      }
      // Plunderers (Xiongnu, David 2026-11-01): when an enemy unit within 3 squares surrenders or is destroyed, gain 3 x that unit's tier in morale
      const loot = 3 * (Number(typeOf(s, u)?.unitValue) || 1);
      for (const n of liveUnits(s)) {
        if (trait(n, 'plunderers') && !friendly(n, u) && manhattan(n, u) <= 3) {
          n.morale = clamp(n.morale + loot, 0, 100);
          log(s, n.name + ' gains ' + loot + ' morale (Plunderers: enemy ' + ended.replace('is ', '') + ' nearby).', { type: 'plunderers', unit: n.id, gain: loot });
        }
      }
    }
    // a normal (undoable) move waits: encirclement is only applied once the move is committed
    if (!opts.deferEncirclement && checkEncirclement(s)) changed = true;
    if (!changed) return;
  }
}

/** Surround the Enemy: a surrender in its square costs every enemy unit 5 morale (10 if it had an officer). */
function surrenderTactics(s, v) {
  const T = s.tactics; if (!T || T.phase !== 'battle') return;
  for (const tc of T.placed) {
    if (tc.key !== 'surround' || alliance(tc.side) === alliance(v.side) || !inTacticArea(tc, v)) continue;
    if (tc.state === 'hidden') triggerTactic(s, tc, null); else if (!tacticLive(s, tc)) continue;
    const n = v.officerId ? 10 : 5;
    for (const o of liveUnits(s)) if (alliance(o.side) !== alliance(tc.side)) o.morale = clamp(o.morale - n, 0, 100);
    log(s, 'Surround the Enemy: every enemy unit loses ' + n + ' morale.');
  }
}

/** Surrounded by Fear: the unit strikes its attackers for free until one of them is destroyed. */
function processFear(s) {
  const q = s._fearQueue; delete s._fearQueue;
  for (const id of q || []) {
    const u = unitById(s, id);
    for (let i = 0; i < 12 && u && alive(u); i++) {
      const foes = liveUnits(s).filter(o => hostile(o, u) && manhattan(o, u) === 1).sort((a, b) => a.men - b.men);
      if (!foes.length) break;
      resolveAttack(s, u, foes[0], { free: true, noTactics: true });
      if (!alive(foes[0])) {
        for (const tc of s.tactics.placed) if (tc.key === 'fear' && tc.unitId === u.id) tc.state = 'spent';
        log(s, u.name + ' breaks out: Surrounded by Fear ends.');
        break;
      }
    }
  }
}

/**
 * Surrounding (David, 2026-10-27): every side of the unit is an enemy unit or ground it couldn't step onto
 * (river, cliffs, walls from the ground, a locked gate...), with at least one enemy unit. Allied units and the
 * map edge break the ring. Stalwart units and units on forts, command tents or town halls can't be surrounded.
 * Returns { surrounded, enemies, blocked }.
 */
function surroundInfo(s, u) {
  const none = { surrounded: false, enemies: 0, blocked: 0 };
  if (trait(u, 'stalwart') || trait(u, "pretender's guard")) return none; // Pretender's Guard (Yuan Shu): can't be surrounded
  const tr = tileRules(s, u.x, u.y);
  if (tr && tr.noSurround) return none;
  let enemies = 0, blocked = 0;
  for (const [dx, dy] of ORTHO) {
    const nx = u.x + dx, ny = u.y + dy;
    if (!inBounds(s, nx, ny)) return none;                 // the map edge never closes a ring
    const o = unitAt(s, nx, ny);
    if (o) { if (hostile(o, u)) { enemies++; continue; } return none; } // an ally next to it keeps the ring open
    if (terrainStep(s, u, u.x, u.y, nx, ny)) return none;  // open ground
    blocked++;
  }
  return { surrounded: enemies >= 1, enemies, blocked };
}

/** Keeps each unit's surrounded status up to date (the icon, and Surrounded by Fear). Morale is lost in surroundAfterTurn. */
function checkEncirclement(s) {
  for (const u of liveUnits(s)) {
    const now = surroundInfo(s, u).surrounded && !SK.flag(s, u, 'cantBeSurrounded');
    if (now && !u.surrounded) {
      u.surrounded = true;
      if (fireTactics(s, 'surrounded', u).length) {
        log(s, u.name + ' is surrounded but will not surrender!');
        (s._fearQueue = s._fearQueue || []).push(u.id);
      }
    } else if (!now && u.surrounded) u.surrounded = false;
  }
  return false;
}

/**
 * When a unit ends its turn, each enemy unit next to it that is surrounded (or still surrounded) loses
 * 40 morale, 10 less per side closed by impassable ground. At most once per round per unit.
 */
function surroundAfterTurn(s, actor) {
  if (!actor) return;
  let hit = false;
  for (const v of liveUnits(s)) {
    if (!hostile(v, actor) || manhattan(v, actor) !== 1 || v.round.surroundedHit) continue;
    const info = surroundInfo(s, v);
    if (!info.surrounded) continue;
    v.round.surroundedHit = true;
    if (hasTactic(s, v, 'fear')) { log(s, v.name + ' is surrounded but will not surrender!'); continue; }
    if (passive(s, v).ignoreEncirclement || SK.flag(s, v, 'cantBeSurrounded')) { log(s, v.name + ' is surrounded but its officer ignores the morale loss.'); continue; }
    const loss = Math.max(0, SURROUND_MORALE - SURROUND_PER_BLOCK * info.blocked - SK.stat(s, v, 'surroundLossLess'));
    v.morale = clamp(v.morale - loss, 0, 100); hit = true;
    log(s, v.name + ' is surrounded' + (info.blocked ? ' (' + info.enemies + ' enemy unit' + (info.enemies === 1 ? '' : 's') + ', ' + info.blocked + ' side' + (info.blocked === 1 ? '' : 's') + ' blocked)' : ' on all four sides') + ': -' + loss + ' morale.', { type: 'surrounded', unit: v.id, loss });
  }
  if (hit) settle(s);
}

function removeFromTurn(s, id) {
  const t = s.turn;
  t.held = t.held.filter(x => x !== id);
  if (t.activation && t.activation.unitId === id) { t.activation = null; t.pendingFinish = id; }
}

// ---------------------------------------------------------------- turn system

function hasOfficer(u) { return !!u.officerId; }
function rankOf(s, id) { const i = s.turn.order.indexOf(id); return i < 0 ? Infinity : i; }

function rollInitiative(s) {
  const t = s.turn; t.init = {};
  const officers = liveUnits(s).filter(hasOfficer);
  for (const u of officers) {
    const o = officerOf(s, u); const d = yinYang();
    t.init[u.id] = { total: d.value + (o ? o.fire : 0), yin: d.yin, yang: d.yang, fire: o ? o.fire : 0, tiebreak: rng() };
  }
  const sideRank = u => (u.side === 'player' ? 0 : 1);
  officers.sort((a, b) => {
    const A = t.init[a.id], B = t.init[b.id];
    return (B.total - A.total) || (B.fire - A.fire) || (sideRank(a) - sideRank(b)) || (A.tiebreak - B.tiebreak);
  });
  t.order = officers.map(u => u.id);
  SK.orderAtInitiative(s); // battlefield skills: units told to act first this round
  log(s, 'Round ' + t.round + ' initiative: ' + officers.map(u => u.name + ' ' + t.init[u.id].total).join(', ') +
    (officers.length ? '' : '(no officers)') + '.');
}

// What the game is waiting for right now.
// Returns { kind, unitId?, side?, rank } where kind is one of:
//  'setup' | 'start' | 'decide' (act/hold) | 'final' (act/forfeit) |
//  'claim' (player side officerless) | 'host-pick' (enemy/ally officerless) |
//  'pick' (claimer picks a unit) | 'activation' | 'idle'
function prompt(s) {
  const t = s.turn;
  if (t.phase === 'setup') return { kind: 'setup', rank: -1 };
  if (t.phase === 'tactics') return { kind: 'tactics', rank: -1 };
  if (t.phase === 'formations') t.phase = 'start'; // battles saved before formations were removed (2026-10-29)
  if (t.phase === 'start') return { kind: 'start', rank: -1 };
  if (t.phase === 'over') return { kind: 'over', rank: -1 }; // decided: victory or defeat
  if (t.activation && !unitById(s, t.activation.unitId)) t.activation = null; // its unit was removed mid-turn (token or actor deleted): move on (2026-11-24)
  if (t.activation) {
    const u = unitById(s, t.activation.unitId);
    return { kind: 'activation', unitId: t.activation.unitId, rank: hasOfficer(u) ? rankOf(s, u.id) : Infinity };
  }
  if (t.phase === 'officer') {
    const id = t.order.find(id => !t.decided.includes(id) && alive(unitById(s, id)));
    if (id !== undefined) return { kind: 'decide', unitId: id, rank: rankOf(s, id) };
    return { kind: 'idle', rank: Infinity };
  }
  if (t.phase === 'officerless') {
    const side = currentOfficerlessSide(s);
    if (!side) return { kind: 'idle', rank: Infinity };
    if (side === 'player') return t.claim ? { kind: 'pick', side, player: t.claim, rank: Infinity } : { kind: 'claim', side, rank: Infinity };
    return { kind: 'host-pick', side, rank: Infinity };
  }
  if (t.phase === 'final') {
    const id = finalQueue(s)[0];
    if (id !== undefined) return { kind: 'final', unitId: id, rank: rankOf(s, id) };
    return { kind: 'idle', rank: Infinity };
  }
  return { kind: 'idle', rank: Infinity };
}

function officerlessRemaining(s, side) {
  return liveUnits(s).filter(u => !hasOfficer(u) && u.side === side && !u.round.activated);
}
function currentOfficerlessSide(s) {
  for (let i = 0; i < SIDES.length; i++) {
    const side = SIDES[(s.turn.sideIdx + i) % SIDES.length];
    if (officerlessRemaining(s, side).length) return side;
  }
  return null;
}
function finalQueue(s) {
  // held officers, lowest initiative first
  return s.turn.held.filter(id => alive(unitById(s, id))).sort((a, b) => rankOf(s, b) - rankOf(s, a));
}

// Move the turn forward through empty phases.
function advance(s) {
  const t = s.turn;
  if (t.phase === 'over') return;
  for (let guard = 0; guard < 20; guard++) {
    if (t.activation) return;
    const p = prompt(s);
    if (p.kind !== 'idle') return;
    if (t.phase === 'officer') { t.phase = 'officerless'; t.sideIdx = 0; t.claim = null; log(s, 'Officer-less phase.'); continue; }
    if (t.phase === 'officerless') { t.phase = 'final'; if (t.held.length) log(s, 'Final pass for held officers.'); continue; }
    if (t.phase === 'final') { endRound(s); return; }
    return;
  }
}

function endRound(s) {
  const next = s.turn.round + 1;
  objState(s).roundsDone = s.turn.round; // rounds survived / held / used up
  burnRound(s); // fires burn down
  for (const u of s.units) u.facing = null; // every unit's facing clears when the round ends
  // Inspiration: at the end of the round, allied units next to it gain 2 morale; Inspiration+ 4 (David, 2026-10-28).
  // Traits of the same name don't stack (David, 2026-10-31): a unit next to several inspiring units gains once, the best.
  // Imperial Solidarity: allies within 2 tiles of another unit with it gain 4 morale (once, however many are near).
  for (const o of liveUnits(s)) {
    let best = 0, from = null;
    for (const u of liveUnits(s)) if (u !== o && friendly(o, u) && manhattan(o, u) === 1 && trait(u, 'inspiration') && !SK.cutOff(o, u)) {
      const g = tierVal(trait(u, 'inspiration'), [2, 4]); if (g > best) { best = g; from = u; }
    }
    if (best && o.morale < 100) { o.morale = Math.min(100, o.morale + best); log(s, o.name + ' gains ' + best + ' morale (Inspiration' + (best > 2 ? '+' : '') + ' from ' + from.name + ').'); }
    const imp = imperialAura(s, o);
    if (imp && o.morale < 100) { o.morale = Math.min(100, o.morale + 4); log(s, o.name + ' gains 4 morale (Imperial Solidarity from ' + imp.name + ').'); }
  }
  // Hiding: a unit in cover (forest, tall grass) at the end of the round hides, unless an enemy is next to it
  for (const u of liveUnits(s)) if (!u.hidden && hidesIn(s, u) && !hostileAdjacent(s, u) && !scoutNear(s, u)) {
    u.hidden = true;
    log(s, u.name + ' disappears into cover.', { type: 'hidden', unit: u.id });
  }
  log(s, 'Round ' + s.turn.round + ' ends.');
  for (const tc of s.tactics ? s.tactics.placed : []) if (tc.state === 'active' && tc.untilRound !== undefined && tc.untilRound < next) tc.state = 'spent';
  SK.onRoundEnd(s); // battlefield skills: roundEnd triggers; buffs for this round end
  s.turn = freshTurn('start', next);
  // Hold lasts until the unit's next activation (David, 2026-10-27), so it carries over the round change
  for (const u of s.units) u.round = Object.assign(newRoundFlags(), { holding: !!(u.round && u.round.holding) });
  log(s, 'Round ' + next + ' begins.');
  checkOutcome(s); // rounds survived / time limits / holds
}

function startActivation(s, u, extra) {
  if (u.round && u.round.holding) u.round.holding = false; // Hold ends when the unit acts again
  if (u.fx && u.fx.shocked) { // shocked by a charge: 1 tile of movement this activation
    delete u.fx.shocked; u.round.shocked = true;
    log(s, u.name + ' is shocked and can move only 1 tile this turn.', { type: 'shocked', unit: u.id });
  }
  if (u.overwatch) { delete u.overwatch; log(s, u.name + ' stands down from overwatch.', { type: 'overwatch', unit: u.id, on: false }); }
  s.turn.activation = Object.assign({ unitId: u.id, step: 'move', started: false, startedHidden: !!u.hidden,
    movedThisActivation: false, tilesMoved: 0, roughPath: false, forcedMarched: false, interject: false, from: { x: u.x, y: u.y } }, extra || {});
  // officers' battlefield skills: turnStart triggers, statuses (skip turn, can't move...)
  if (SK.onActivationStart(s, u) === 'skip') {
    u.round.cannotMove = true; s.turn.activation.noAttack = true;
    log(s, u.name + ' loses its turn (battlefield skill).', { type: 'skillStatus', unit: u.id });
  }
}

/** Tiles that count for a charge. Any cavalry that moved 2+ tiles and attacks charges, even if it started next to
 *  the target (David, 2026-10-30, for clarity; replaces the "no stepping out and back in" rule). */
function chargeTiles(ac, target, s, u) { // eslint-disable-line no-unused-vars
  if (ac.roughPath) return 0; // cavalry that rode across or onto rough ground get no charge
  // Engaged (David, 2026-11-24): cavalry that started this activation next to an enemy can't charge that enemy; it has to
  // break away for a turn first (it can still charge a different enemy). Charging Strike on foot isn't affected.
  if (s && u && target && ac.from && manhattan(ac.from, target) === 1 && (typeOf(s, u) || {}).category === 'cavalry') return 0;
  return ac.tilesMoved || 0;
}

function finishActivation(s, u, opts) {
  const t = s.turn;
  // End-of-turn morale regen for units with an officer: Fire + Command at the end of every turn, up to 75, fought or not (David, 2026-11-19)
  const o = officerOf(s, u);
  let regenCap = Math.max(75, alive(u) ? SK.stat(s, u, 'regenCap') : 0); // a battlefield skill may raise the cap
  if (alive(u) && SK.flag(s, u, 'regenToResting')) regenCap = Math.min(regenCap, 50 + disciplinedBonus(u));
  if (o && alive(u) && u.morale < regenCap) {
    const before = u.morale;
    u.morale = Math.min(regenCap, u.morale + o.fire + o.command);
    if (u.morale !== before) log(s, u.name + ' regains ' + (u.morale - before) + ' morale (officer Fire + Command).');
  }
  // terrain where it ends its turn: command tents and supply depots lift morale, fire burns
  const tr = alive(u) ? tileRules(s, u.x, u.y) : null;
  if (tr && (tr.moraleTurn || tr.healthTurn)) {
    const burning = !!(s.siege && s.siege.fires && s.siege.fires[u.x + ',' + u.y]);
    if (tr.moraleTurn) u.morale = clamp(u.morale + (tr.moraleTurn < 0 && burning ? Math.min(0, tr.moraleTurn + SK.stat(s, u, 'fireLossLess')) : tr.moraleTurn), 0, 100);
    let healed = 0;
    // a burning square burns at the fire's full rate: a depot's healing doesn't soften it (2026-11-30)
    const hTurn = burning ? Math.min(tr.healthTurn, (data.MAP_OVERLAYS.fire && data.MAP_OVERLAYS.fire.healthTurn) || tr.healthTurn) : tr.healthTurn;
    if (hTurn > 0) { const before = u.men; u.men = Math.min(u.maxMen || u.men, u.men + hTurn); healed = u.men - before; } // supply depots: slow healing, never past full
    else if (hTurn < 0) u.men = Math.max(0, u.men - colossalCap(u, Math.round(-hTurn * (burning ? 1 + SK.stat(s, u, 'fireCasualties') / 100 : 1))));
    log(s, u.name + ' ends its turn on ' + tr.names.join(', ') + ':' + (tr.moraleTurn ? ' ' + (tr.moraleTurn > 0 ? '+' : '') + tr.moraleTurn + ' morale' : '') +
      (hTurn < 0 ? ' ' + hTurn + ' troops' : healed ? ' +' + healed + ' troops' : '') + '.');
  }
  rallyingBanner(s, u);
  if (alive(u)) {
    const f = fx(u);
    f.stillLast = !u.round.moved;                       // Shield Battery, Range Up: "ended its last turn without moving"
    delete f.slow;                                      // Barbed Arrows lasts one turn
  }
  // Stealth: ending the turn in a forest hides the unit; ending it next to a hostile unit reveals it
  if (alive(u)) {
    if (u.hidden && hostileAdjacent(s, u)) {
      u.hidden = false;
      log(s, u.name + ' is spotted (ended its turn next to an enemy).', { type: 'revealed', unit: u.id });
    } else if (u.hidden && !hidesIn(s, u)) { // left its cover: out in the open, it's seen
      u.hidden = false;
      log(s, u.name + ' leaves cover and is seen.', { type: 'revealed', unit: u.id });
    }
  } else u.hidden = false;
  scoutSweep(s); // Scouts: hidden enemies within 2 tiles of a scout are revealed
  // Suppressing Fire lasts until the end of the suppressed unit's next turn
  if (alive(u) && fx(u).suppressed) { delete fx(u).suppressed; }
  // Overwatch: enemy ranged units watching shoot a unit that ends its turn in their range
  if (alive(u)) overwatchFire(s, u);
  if (alive(u)) SK.onActivationEnd(s, u); // battlefield skills: turnEnd / enemyEndsAdjacent triggers, buffs that end now
  if (t.pendingFinish === u.id) t.pendingFinish = null;
  bookkeep(s, u);
  t.activation = null;
  if (alive(u)) log(s, u.name + ' ends its turn.');
  trackEndOfTurn(s, u); // seizing squares, escaping
  t.endingUnit = u.id; // routs settled now still count as happening on its turn (skills' myTurn)
  settle(s);
  delete t.endingUnit;
  if (alive(u)) surroundAfterTurn(s, u); // enemies it leaves surrounded lose morale
  if (opts && opts.noAdvance) return;
  if (skillTurns(s)) return; // a battlefield skill gave a unit a short extra turn, or another turn
  advance(s);
}

/**
 * Turns that battlefield skills hand out between the normal ones (David, 2026-11-05), in order:
 *  - a trigger's free move or attack: a short turn for that unit, limited to the skill's move / attack; it may pass
 *  - an active's "takes another turn": a full fresh turn (or a free move)
 * Returns true when one has started (the battle waits on it).
 */
function skillTurns(s) {
  if (s.turn.phase === 'over' || s.outcome) return false;
  while (s.skillInterjects && s.skillInterjects.length) {
    const x = s.skillInterjects.shift(), v = unitById(s, x.unitId);
    if (!v || !alive(v)) continue;
    s.turn.activation = { unitId: v.id, step: 'skill', skillOnly: true, started: true, movedThisActivation: false, tilesMoved: 0,
      from: { x: v.x, y: v.y }, skillQueue: x.choices.map(c => ({ ...c })), skillRun: x.run || undefined };
    SK.pruneChoices(s);
    if (!s.turn.activation.skillQueue.length) { // nothing it could do: the rest of the skill still happens
      const run = s.turn.activation.skillRun; s.turn.activation = null;
      if (run && run.rest.length) { const src = unitById(s, run.ctx.src); if (src) SK.runSteps(s, run.rest, { src, target: run.ctx.target ? unitById(s, run.ctx.target) : null, picks: run.ctx.picks, name: run.ctx.name, auto: true }); settle(s); }
      continue;
    }
    const first = s.turn.activation.skillQueue[0];
    log(s, v.name + ' may ' + (first.kind === 'attack' ? 'attack' : 'move up to ' + first.budget + (first.mode === 'away' ? ' away from the enemy' : first.mode === 'toward' ? ' toward its target' : '')) + ' (' + x.name + '), or pass.', { type: 'skillTurn', unit: v.id });
    return true;
  }
  while (s.skillNow && s.skillNow.length) { // units a skill sends in right away, ahead of the order; this uses their normal turn
    const v = unitById(s, s.skillNow.shift());
    if (v && alive(v) && !v.round.activated) { startActivation(s, v); log(s, v.name + ' takes its turn now (battlefield skill).', { type: 'skill', unit: v.id }); return true; }
  }
  { const id = SK.orderAfterTurn(s), v = id && unitById(s, id); // an officerless unit a skill sends in right after
    if (v && alive(v) && !v.round.activated) { startActivation(s, v); log(s, v.name + ' takes its turn now (battlefield skill).', { type: 'skill', unit: v.id }); return true; } }
  while (s.skillExtra && s.skillExtra.length) {
    const x = s.skillExtra.shift(), v = unitById(s, x.unitId);
    if (!v || !alive(v)) continue;
    v.round = Object.assign(newRoundFlags(), { wasAttacked: v.round.wasAttacked, activated: v.round.activated });
    startActivation(s, v, { interject: true, noAttack: !!x.moveOnly });
    log(s, v.name + ' takes ' + (x.moveOnly ? 'a free move' : 'another turn') + ' (battlefield skill).', { type: 'skill', unit: v.id });
    return true;
  }
  return false;
}
/** A skill's short extra turn is over: the next one, or back to the normal order. */
function endInterject(s) {
  s.turn.activation = null;
  settle(s);
  if (!skillTurns(s)) advance(s);
}

// Mark a unit's turn as used and move the rotation on.
function bookkeep(s, u) {
  const t = s.turn;
  u.round.activated = true;
  if (hasOfficer(u)) {
    if (!t.decided.includes(u.id)) t.decided.push(u.id);
    t.held = t.held.filter(x => x !== u.id);
  } else {
    t.sideIdx = (SIDES.indexOf(u.side) + 1) % SIDES.length;
    t.claim = null;
  }
}

// ---------------------------------------------------------------- actions

// actor: { id: playerId | 'host', host: bool }
function controls(s, actor, u) {
  if (!u) return false;
  if (actor.host) return true;
  return u.owner === actor.id;
}

const ok = (extra) => Object.assign({ ok: true }, extra || {});
const err = (error) => ({ ok: false, error });

/**
 * Where each side last saw every enemy unit (David, 2026-11-11): s.aiSeen = { player|enemy: { unitId: { x, y, round } } }.
 * Updated after every action while the unit is in sight; kept as it was once it hides; dropped when it's out of the fight.
 * The battle AI uses it to remember hidden units (better tacticians remember longer).
 */
function noteSightings(s) {
  if (!s.units) return;
  const seen = s.aiSeen || (s.aiSeen = { player: {}, enemy: {} });
  const round = (s.turn && s.turn.round) || 0;
  for (const al of ['player', 'enemy']) {
    const m = seen[al] || (seen[al] = {});
    for (const u of s.units) {
      if (alliance(u.side) === al) continue;
      if (u.status !== 'active') { delete m[u.id]; continue; }
      if (visibleTo(s, u, al)) m[u.id] = { x: u.x, y: u.y, round, typeId: u.typeId };
    }
  }
}

const SKILL_WAIT_OK = new Set(['skillChoose']);
function act(s, actor, a) {
  try {
    const fn = ACTIONS[a && a.type];
    if (!fn) return err('Unknown action');
    const hostOnly = HOST_ONLY.has(a.type);
    if (hostOnly && !actor.host) return err('Only the host can do that');
    if (s.duels && s.duels.pending && !DUEL_ACTIONS.has(a.type) && !actor.host) return err('Waiting for the duel to finish');
    if (SK.pendingChoice(s) && !SKILL_WAIT_OK.has(a.type) && !hostOnly) return err('Finish the battlefield skill first (choose or skip)');
    // Take back: starting a unit's turn (Take turn, or Act for an officer) can be taken back until the unit does anything
    const starting = a.type === 'begin' || (a.type === 'decide' && a.choice === 'act');
    const snap = starting ? takeBackSnapshot(s) : null;
    // Take back survives a move that is then undone (David, 2026-11-01): the move keeps it, Undo move gives it back
    const acBefore = s.turn.activation;
    const tbBefore = acBefore && acBefore.takeBack;
    const tbFromUndo = a.type === 'undoMove' && acBefore && acBefore.undo ? acBefore.undo.takeBack : null;
    const res = fn(s, actor, a) || ok();
    const keepsUndo = a.type === 'aiNote'; // a line in the log changes nothing on the map
    if (res.ok && s.turn.activation && a.type !== 'moveTo' && a.type !== 'undoMove' && !keepsUndo) delete s.turn.activation.undo;
    if (res.ok && s.turn.activation && a.type !== 'takeBack' && !keepsUndo) delete s.turn.activation.takeBack;
    if (res.ok && snap && s.turn.activation) s.turn.activation.takeBack = snap;
    if (res.ok && a.type === 'moveTo' && tbBefore && s.turn.activation && s.turn.activation.undo) s.turn.activation.undo.takeBack = tbBefore;
    if (res.ok && tbFromUndo && s.turn.activation) s.turn.activation.takeBack = tbFromUndo;
    if (res.ok) noteSightings(s);
    // A unit that died during its own turn still hands the turn on.
    if (s.turn.pendingFinish) {
      const u = unitById(s, s.turn.pendingFinish); s.turn.pendingFinish = null;
      if (u) bookkeep(s, u);
      advance(s);
    }
    return res;
  } catch (e) {
    return err('Rules error: ' + e.message);
  }
}

/** What a Take back restores: everything the rules change, not the map or the library (too big, never changed by starting a turn). */
const TAKE_BACK_KEYS = ['units', 'turn', 'tactics', 'siege', 'objState', 'objEval', 'outcome', 'aiSeen'];
function takeBackSnapshot(s) {
  const o = {};
  for (const k of TAKE_BACK_KEYS) if (s[k] !== undefined) o[k] = JSON.parse(JSON.stringify(s[k]));
  return o;
}

const DUEL_ACTIONS = new Set(['duelAnswer', 'duelResult', 'duelCancel']);
const HOST_ONLY = new Set(['setFog', 'skillReveal', 'duelResult', 'duelCancel', 'triggerAllTactics', 'setGate', 'setHidden', 'setMap', 'paintTerrain', 'setLibrary', 'addUnit', 'editUnit', 'removeUnit',
  'startBattle', 'resetBattle', 'startRound', 'skipPrompt', 'addMod', 'removeMod', 'adjust', 'setFacing',
  'setTactician', 'finishTactics', 'skipTactics', 'declareOutcome', 'aiNote']);

const ACTIONS = {
  // ---------- host / GM
  setMap(s, actor, a) {
    const m = s.map;
    for (const k of ['image', 'cols', 'rows', 'tile', 'offsetX', 'offsetY']) if (a[k] !== undefined) m[k] = a[k];
    m.cols = clamp(Math.round(m.cols) || 1, 1, 200); m.rows = clamp(Math.round(m.rows) || 1, 1, 200);
    m.tile = clamp(Number(m.tile) || 48, 8, 400);
  },
  paintTerrain(s, actor, a) {
    if (!data.TERRAIN[a.terrain]) return err('Unknown terrain');
    for (const [x, y] of a.cells || []) {
      if (!inBounds(s, x, y)) continue;
      if (a.terrain === 'flat') delete s.map.terrain[x + ',' + y]; else s.map.terrain[x + ',' + y] = a.terrain;
    }
  },
  setLibrary(s, actor, a) {
    if (!['unitTypes', 'officers'].includes(a.key) || !Array.isArray(a.data)) return err('Bad library data');
    for (const item of a.data) if (!item || typeof item.id !== 'string') return err('Every entry needs a string "id"');
    s.library[a.key] = a.data;
    log(s, 'Host updated the ' + a.key + ' library.');
  },
  addUnit(s, actor, a) {
    const t = s.library.unitTypes.find(x => x.id === a.typeId); if (!t) return err('Unknown unit type');
    if (a.officerId && !s.library.officers.find(o => o.id === a.officerId)) return err('Unknown officer');
    if (!SIDES.includes(a.side)) return err('Bad side');
    if (!inBounds(s, a.x, a.y) || unitAt(s, a.x, a.y)) return err('Tile is occupied or off the map');
    const o = a.officerId ? s.library.officers.find(o => o.id === a.officerId) : null;
    const u = {
      id: 'u' + s.nextUnitId++, typeId: t.id, officerId: a.officerId || null,
      name: a.name || (o ? o.name + "'s " : '') + t.name,
      side: a.side, owner: a.owner || null, x: a.x, y: a.y, men: 100,
      morale: a.morale !== undefined ? clamp(a.morale, 0, 100) : 50,
      facing: null, hidden: false,
      status: 'active', mods: [], heroicUsed: 0, lastHeroic: null, surrounded: false, round: newRoundFlags(),
    };
    s.units.push(u);
    log(s, 'Host placed ' + u.name + ' (' + u.side + ').');
    return ok({ unitId: u.id });
  },
  editUnit(s, actor, a) {
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    const p = a.patch || {};
    for (const k of ['name', 'typeId', 'officerId', 'side', 'owner', 'men', 'morale', 'hidden', 'status']) {
      if (p[k] !== undefined) u[k] = p[k];
    }
    u.men = clamp(Number(u.men) || 0, 0, 999); u.morale = clamp(Number(u.morale) || 0, 0, 100);
    if (u.officerId === '') u.officerId = null;
    if (u.owner === '') u.owner = null;
    settle(s);
  },
  removeUnit(s, actor, a) {
    const i = s.units.findIndex(u => u.id === a.unitId); if (i < 0) return err('No such unit');
    removeFromTurn(s, a.unitId); s.turn.order = s.turn.order.filter(x => x !== a.unitId);
    log(s, 'Host removed ' + s.units[i].name + '.');
    s.units.splice(i, 1); advance(s);
  },
  adjust(s, actor, a) {
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    if (a.men) u.men = clamp(u.men + a.men, 0, 999);
    if (a.morale) u.morale = clamp(u.morale + a.morale, 0, 100);
    log(s, 'Host adjusted ' + u.name + (a.men ? ' men ' + (a.men > 0 ? '+' : '') + a.men : '') +
      (a.morale ? ' morale ' + (a.morale > 0 ? '+' : '') + a.morale : '') + (a.reason ? ' (' + a.reason + ')' : '') + '.');
    settle(s);
  },
  addMod(s, actor, a) {
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    u.mods.push({ id: 'm' + Date.now() + Math.floor(rng() * 1000), label: String(a.label || 'Modifier'), value: Number(a.value) || 0 });
    log(s, u.name + ' gains roll modifier ' + a.label + ' ' + (a.value > 0 ? '+' : '') + a.value + '.');
  },
  removeMod(s, actor, a) {
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    u.mods = u.mods.filter(m => m.id !== a.modId);
  },
  setFacing(s, actor, a) {
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    u.facing = { dx: sign(a.dx), dy: sign(a.dy) };
  },
  place(s, actor, a) { // sandbox placement: host any time; players their own units onto free deployment squares during the tactics phase
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    if (!inBounds(s, a.x, a.y)) return err('Off the map');
    const o = unitAt(s, a.x, a.y);
    if (!actor.host) {
      if (!controls(s, actor, u)) return err('You can only place your own units');
      const chk = deployMoveCheck({ phase: s.turn.phase, isGM: false, zones: zoneSet(s.deployZones), occupied: !!(o && o !== u),
        vanguard: !!trait(u, 'vanguard'), enemies: liveUnits(s).filter(d => hostile(u, d)) }, a.x, a.y);
      if (!chk.ok) return err(chk.reason);
    }
    if (o && o !== u) return err('Tile occupied');
    u.x = a.x; u.y = a.y; settle(s);
  },
  // ---------- siege equipment during deployment (David, 2026-11-13): the GM allows it; players hand out their stock
  allowSiege(s, actor, a) {
    if (!actor.host) return err('Only the GM can allow siege equipment');
    if (s.turn.phase !== 'tactics') return err('Siege equipment is handed out during deployment');
    s.siegeDeploy = !!a.on;
    if (!a.on) { // locked again: the players' ladders, engines and catapults go back to their stock (David, 2026-12-01)
      for (const u of s.units) if (u.owner && u.owner !== 'host') u.carry = null;
      const sg = s.siege, gone = ((sg && sg.catapults) || []).filter(c => c.owner && c.owner !== 'host');
      for (const c of gone) { const k = c.x + ',' + c.y, o = s.tileOverrides && s.tileOverrides[k]; if (o) { s.map.tiles = { ...s.map.tiles, [k]: o.before }; delete s.tileOverrides[k]; } }
      if (gone.length) sg.catapults = sg.catapults.filter(c => !gone.includes(c));
    }
    log(s, a.on ? 'The GM allows siege equipment: hand out ladders and engines, and place catapults.' : 'Siege equipment is locked: everything handed out goes back to stock.', { type: 'siegeDeploy', on: !!a.on });
  },
  assignSiege(s, actor, a) { // a.kind: 'ladders' | 'engine' | null
    const u = unitById(s, a.unitId); if (!u) return err('No such unit');
    const kind = a.kind || null;
    if (kind && kind !== 'ladders' && kind !== 'engine') return err('Ladders or a siege engine?');
    if (!actor.host) {
      if (!controls(s, actor, u)) return err('You can only equip your own units');
      if (s.turn.phase !== 'tactics') return err('Siege equipment is handed out during deployment');
      if (!s.siegeDeploy) return err('The GM hasn\'t allowed siege equipment yet');
    }
    if ((u.carry || null) === kind) return;
    if (kind && isCavalry(s, u)) return err('Cavalry can\'t carry siege equipment');
    if (kind && u.owner && u.owner !== 'host' && s.siegeStock) {
      const have = (s.siegeStock[u.owner] || {})[kind] || 0, used = siegeInUse(s, u.owner)[kind];
      if (used >= have) return err(have ? 'All your ' + SIEGE_PLURAL[kind] + ' are handed out' : 'You have no ' + SIEGE_PLURAL[kind] + ' in stock');
    }
    u.carry = kind;
  },
  placeCatapult(s, actor, a) {
    const k = a.x + ',' + a.y;
    if (!s.map.tiles) return err('Catapults need an imported battle map');
    const owner = actor.host ? (a.owner || 'host') : actor.id;
    if (!actor.host) {
      if (s.turn.phase !== 'tactics') return err('Catapults are placed during deployment');
      if (!s.siegeDeploy) return err('The GM hasn\'t allowed siege equipment yet');
      if (!zoneSet(s.deployZones).has(k)) return err('Place catapults inside your deployment zone');
    }
    const chk = catapultTileOk(s.map.tiles[k]); if (!chk.ok) return err(chk.reason);
    if (owner !== 'host' && s.siegeStock) {
      const have = (s.siegeStock[owner] || {}).catapult || 0;
      if (siegeInUse(s, owner).catapult >= have) return err(have ? 'All your catapults are placed' : 'You have no catapults in stock');
    }
    const sg = siegeState(s), before = s.map.tiles[k], now = JSON.parse(JSON.stringify(before));
    now.overlays = [...(now.overlays || []), 'catapult'];
    s.map.tiles = { ...s.map.tiles, [k]: now };
    (s.tileOverrides ||= {})[k] = { tile: now, before: JSON.parse(JSON.stringify(before)), until: null, catapult: true };
    (sg.catapults ||= []).push({ x: a.x, y: a.y, owner, dir: catapultFacing(s, a.x, a.y, owner) });
    log(s, (s.players[owner]?.name || 'The GM') + ' sets up a catapult.', { type: 'catapult', x: a.x, y: a.y });
  },
  turnCatapult(s, actor, a) { // turn a placed catapult 45° (a.step: 1 clockwise, -1 the other way) (David, 2026-12-01)
    if (a.unitId) { // in battle: the crew on a catapult (placed or the map's) turns it 45°, as its action for the turn (David, 2026-12-02)
      const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
      const { u, act: ac } = r;
      if (!onCatapult(s, u)) return err('This unit isn\'t working a catapult');
      if (u.round.attacked || ac.forcedMarched) return err('Turning the catapult is the unit\'s action for the turn');
      const sg = siegeState(s), d0 = catapultDir(s, u.x, u.y) || 1, step = Number(a.step) < 0 ? -1 : 1, d = ((d0 - 1 + step) % 8 + 8) % 8 + 1;
      const c = (sg.catapults || []).find(c => c.x === u.x && c.y === u.y);
      if (c) c.dir = d; else (sg.catTurn ||= {})[u.x + ',' + u.y] = d;
      log(s, u.name + ' turns its catapult to face ' + ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'][d - 1] + '.', { type: 'catapultTurn', unit: u.id, x: u.x, y: u.y, dir: d });
      u.round.attacked = true;
      finishActivation(s, u);
      return;
    }
    const c = s.siege && (s.siege.catapults || []).find(c => c.x === a.x && c.y === a.y); if (!c) return err('No placed catapult there');
    if (!actor.host) {
      if (c.owner !== actor.id) return err('That catapult isn\'t yours');
      if (s.turn.phase !== 'tactics' || !s.siegeDeploy) return err('Catapults can only be turned during deployment');
    }
    const d0 = c.dir || catapultFacing(s, c.x, c.y, c.owner), step = Number(a.step) < 0 ? -1 : 1;
    c.dir = ((d0 - 1 + step) % 8 + 8) % 8 + 1;
  },
  removeCatapult(s, actor, a) {
    const sg = s.siege, k = a.x + ',' + a.y;
    const c = sg && (sg.catapults || []).find(c => c.x === a.x && c.y === a.y); if (!c) return err('No placed catapult there');
    if (!actor.host) {
      if (c.owner !== actor.id) return err('That catapult isn\'t yours');
      if (s.turn.phase !== 'tactics' || !s.siegeDeploy) return err('Catapults can only be taken down during deployment');
    }
    sg.catapults = sg.catapults.filter(x => x !== c);
    const o = s.tileOverrides && s.tileOverrides[k];
    if (o) { s.map.tiles = { ...s.map.tiles, [k]: o.before }; delete s.tileOverrides[k]; }
  },
  startBattle(s) {
    if (s.turn.phase !== 'setup') return err('Battle already started');
    s.duels = freshDuels();
    // Tactics come first: before initiative or anything else
    s.turn = freshTurn('tactics', 1);
    s.tactics = { phase: 'setup', sides: { player: null, ally: null, enemy: null }, placed: [], nextId: 1 };
    s.siegeDeploy = false; // the GM switches siege equipment on during deployment (David, 2026-11-13)
    for (const u of s.units) u.round = newRoundFlags();
    for (const u of s.units) u.facing = null; // no facing until a unit attacks or is attacked
    log(s, 'Battle begins. Tacticians, choose your tactics.');
    for (const u of s.units) { if (u.fx) { delete u.fx.checkpoints; delete u.fx.medUsed; } fx(u).checkpoints = Math.min(4, checkpointsPassed(u)); fx(u).startMen = u.men; } // checkpoints already passed before the battle don't cost morale
    s.homeEdge = {}; for (const sd of SIDES) if (s.units.some(u => u.side === sd)) s.homeEdge[sd] = homeEdge(s, sd);
    s.objState = freshObjState(); s.outcome = null; s.objEval = null; s.aiSeen = null;
    s.introAt = Date.now(); // every client plays the tour of the conditions once
    checkOutcome(s); // the tracker starts with every condition open
  },
  resetBattle(s) {
    s.turn = freshTurn('setup', 0);
    s.duels = freshDuels();
    s.tactics = null;
    s.objState = freshObjState(); s.outcome = null; s.objEval = null; s.aiSeen = null;
    for (const u of s.units) u.round = newRoundFlags();
    delete s.skillsBegun; delete s.skillExtra; delete s.skillNow; delete s.skillInterjects; delete s.revealPicks; for (const u of s.units) SK.resetUnit(u);
    s.siegeDeploy = false; delete s.siegeIssued;
    for (const u of s.units) if (u.owner && u.owner !== 'host') u.carry = null; // players' siege equipment back to stock
    for (const c of (s.siege && s.siege.catapults) || []) { const k = c.x + ',' + c.y, o = s.tileOverrides && s.tileOverrides[k]; if (o) { s.map.tiles = { ...s.map.tiles, [k]: o.before }; delete s.tileOverrides[k]; } }
    if (s.siege) s.siege.catapults = [];
    log(s, 'Host returned to setup.');
  },
  startRound(s, actor) {
    if (s.turn.phase === 'tactics') ACTIONS.finishTactics(s, actor); // starting the round ends the tactics phase as it stands
    if (s.turn.phase === 'formations') s.turn.phase = 'start'; // saved before formations were removed
    if (s.turn.phase !== 'start') return err('Not at the start of a round');
    s.turn.phase = 'officer'; s.turn.decided = []; s.turn.held = [];
    // retreating units rally when an officer of their side is within 3 squares or their morale is back to 40
    for (const u of s.units) if (u.retreating && alive(u) && (u.morale >= 40 || s.units.some(o => o !== u && alive(o) && o.officerId && alliance(o.side) === alliance(u.side) && manhattan(o, u) <= 3))) {
      delete u.retreating; log(s, u.name + ' rallies and stops retreating.', { type: 'rallied', unit: u.id });
    }
    if (!s.skillsBegun) { s.skillsBegun = true; SK.onBattleStart(s); } // officers' battlefield skills
    SK.onRoundStart(s);
    settle(s);
    rollInitiative(s);
    if (!skillTurns(s)) advance(s);
  },
  gmSetFire(s, actor, a) { // GM test control: set any flammable square alight
    if (!actor.host) return err('Only the GM can start a fire');
    if (!inBounds(s, a.x, a.y)) return err('Off the map');
    if (!igniteTile(s, a.x, a.y, 'GM')) return err("That square can't burn, or is already burning");
    settle(s);
  },
  declareOutcome(s, actor, a) { // the GM ends the battle at once with a victory or a defeat
    if (!['victory', 'defeat', 'stalemate'].includes(a.result)) return err('Victory, defeat or stalemate?');
    if (s.outcome) return err('The battle is already over');
    if (!BATTLE_PHASES.includes(s.turn.phase)) return err('No battle is running');
    s.outcome = { result: a.result, round: s.turn.round, at: Date.now(), declared: true };
    log(s, { victory: 'Victory! The GM ends the battle.', defeat: 'Defeat. The GM ends the battle.', stalemate: 'Stalemate. The GM ends the battle.' }[a.result], { type: 'outcome', result: a.result });
    s.turn = freshTurn('over', s.turn.round);
  },
  aiNote(s, actor, a) { // the battle AI says what an officer does on his own (David, 2026-11-04): once per unit per round
    const u = unitById(s, a.unitId); if (!u) return err('Unknown unit');
    u.round.aiNoted = true;
    log(s, String(a.text || '').slice(0, 240), { type: 'aiNote', unit: u.id });
  },
  skipPrompt(s) { // host safety valve: skip whoever the game is waiting on
    const p = prompt(s), t = s.turn;
    if (p.kind === 'activation') { const u = unitById(s, p.unitId); log(s, 'Host ended ' + u.name + "'s turn."); finishActivation(s, u); return; }
    if (p.kind === 'decide') { t.decided.push(p.unitId); t.held.push(p.unitId); log(s, 'Host made ' + unitById(s, p.unitId).name + ' hold.'); }
    else if (p.kind === 'final') { const u = unitById(s, p.unitId); u.round.activated = true; t.held = t.held.filter(x => x !== u.id); log(s, 'Host forfeited ' + u.name + "'s turn."); }
    else if (p.kind === 'claim' || p.kind === 'pick' || p.kind === 'host-pick') {
      for (const u of officerlessRemaining(s, p.side)) u.round.activated = true;
      t.claim = null; log(s, 'Host skipped the remaining ' + p.side + ' officer-less turns.');
    } else return err('Nothing to skip');
    advance(s);
  },

  // ---------- tactics phase (before the first round)
  setTactician(s, actor, a) { // a.tactician: { id, name, img, aow, kind: 'player'|'officer', userId } or null
    const T = s.tactics;
    if (!T || T.phase !== 'setup') return err('Tacticians are chosen before the battle starts');
    if (!TACTIC_SIDES.includes(a.side)) return err('Bad side');
    const tac = a.tactician || null;
    if (tac && a.side === 'player' && !(Number(tac.aow) >= 1)) return err(tac.name + ' has no Art of War, so cannot lead the player tactics');
    T.sides[a.side] = tac ? { id: tac.id, name: tac.name, img: tac.img || null, aow: Number(tac.aow) || 0, kind: tac.kind || 'officer', userId: tac.userId || null, ...(a.ai ? { ai: true } : {}) } : null;
    T.placed = T.placed.filter(p => p.side !== a.side); // a new tactician starts with a clean slate
  },
  placeTactic(s, actor, a) { // a: { side, key, x, y, id? (move an existing one), highGround? }
    const T = s.tactics;
    if (!T || T.phase !== 'setup') return err('Tactics are placed before the battle starts');
    if (!TACTIC_SIDES.includes(a.side)) return err('Bad side');
    const tac = T.sides[a.side], def = tacticDef(a.key);
    if (!def) return err('Unknown tactic');
    if (!tacticPlacer(s, actor, a.side)) return err('Only the tactician places these tactics');
    if (!inBounds(s, a.x, a.y)) return err('Off the map');
    const existing = a.id ? T.placed.find(p => p.id === a.id && p.side === a.side) : null;
    if (a.side === 'player' && !(actor.host && !tac)) { // the GM may place player tactics freely with no tactician (testing)
      if (!tac) return err('Choose a tactician first');
      if (def.aow > tac.aow) return err(def.name + ' needs Art of War ' + def.aow);
      const others = T.placed.filter(p => p.side === 'player' && p !== existing);
      if (others.length >= tac.aow + 1 + SK.extraTactics(s, a.side)) return err('No tactics left to place (Art of War ' + tac.aow + ' + 1' + (SK.extraTactics(s, a.side) ? ' + 1 from a battlefield skill' : '') + ')');
      if (others.some(p => p.key === a.key)) return err(def.name + ' is already placed');
    }
    if (def.highGround && !a.highGround) return err(def.name + ' must be placed on high ground (hill, city wall, fort or command tent)');
    if (existing) { existing.x = a.x; existing.y = a.y; return ok({ tacticId: existing.id }); }
    const id = 't' + T.nextId++;
    T.placed.push({ id, key: a.key, side: a.side, x: a.x, y: a.y, size: def.size, state: 'hidden', tactician: tac ? tac.name : null, ...(a.ai ? { ai: true } : {}) });
    // the battle AI's last placement for a side: it's done, and leaves whatever the GM changes afterwards alone
    if (a.ai && a.last && actor.host && tac) tac.aiDone = true;
    return ok({ tacticId: id });
  },
  removeTactic(s, actor, a) {
    const T = s.tactics;
    if (!T || T.phase !== 'setup') return err('Tactics are placed before the battle starts');
    const p = T.placed.find(x => x.id === a.id); if (!p) return err('No such tactic');
    if (!tacticPlacer(s, actor, p.side)) return err('Only the tactician places these tactics');
    T.placed = T.placed.filter(x => x !== p);
  },
  finishTactics(s) {
    const T = s.tactics;
    if (s.turn.phase !== 'tactics' || !T) return err('Not in the tactics phase');
    T.phase = 'battle';
    s.turn.phase = 'start';
    s.siegeDeploy = false; s.siegeIssued = issuedNow(s); // what each player handed out: losses are counted against it
    const n = T.placed.length;
    log(s, n ? n + ' tactic' + (n === 1 ? ' is' : 's are') + ' set. Round 1 is ready to start.' : 'No tactics placed. Round 1 is ready to start.');
  },
  skipTactics(s) {
    const T = s.tactics;
    if (s.turn.phase !== 'tactics' || !T) return err('Not in the tactics phase');
    T.placed = []; T.phase = 'battle';
    s.turn.phase = 'start';
    s.siegeDeploy = false; s.siegeIssued = issuedNow(s);
    log(s, 'Tactics skipped. Round 1 is ready to start.');
  },

  // ---------- GM: set off every tactic still waiting, now
  // Area tactics take effect for their duration; tactics tied to one unit go to the side's unit nearest the
  // centre of the area; Brutalize and Inspiring the Army take effect at once. Raise Flag and Set Aflame stay
  // waiting: they are used by taking their action.
  triggerAllTactics(s) {
    const T = s.tactics;
    if (!T || T.phase !== 'battle') return err('Tactics can be set off once the battle has started');
    const waiting = T.placed.filter(t => t.state === 'hidden' && !['raiseFlag', 'setAflame'].includes(t.key));
    if (!waiting.length) return err('No tactics are waiting to be set off');
    for (const t of waiting) {
      const def = tacticDef(t.key);
      const holder = def.bound ? liveUnits(s).filter(u => u.side === t.side && inTacticArea(t, u))
        .sort((a, b) => manhattan(a, t) - manhattan(b, t))[0] || null : null;
      triggerTactic(s, t, holder);
      if (t.key === 'brutalize') {
        for (const o of liveUnits(s)) if (o.men > 0 && alliance(o.side) !== alliance(t.side) && inTacticArea(t, o)) o.morale = clamp(o.morale - 25, 0, 100);
        log(s, 'Brutalize: enemy units in the area lose 25 morale.');
      } else if (t.key === 'inspiring') {
        for (const o of liveUnits(s)) if (o.men > 0 && o.side === t.side) o.morale = clamp(o.morale + 25, 0, 100);
        log(s, 'Inspiring the Army: every ' + SIDE_LABEL[t.side].toLowerCase() + ' unit gains 25 morale.');
      } else if (def.bound && !holder) log(s, def.name + ': no ' + SIDE_LABEL[t.side].toLowerCase() + ' unit in its area to take it.');
    }
    log(s, 'The GM sets off every waiting tactic.');
    settle(s);
  },

  // ---------- GM: hide or reveal a unit (abilities, landmarks, rulings)
  setFog(s, actor, a) { // fog of war switched on or off (the scene flag holds the setting; this redraws the units and notes it)
    s.fog = !!a.on;
    log(s, 'Fog of war is ' + (s.fog ? 'on' : 'off') + '.', { type: 'fog' });
  },
  setHidden(s, actor, a) {
    const u = unitById(s, a.unitId);
    if (!u || !alive(u)) return err('No such unit');
    u.hidden = !!a.hidden;
    log(s, u.name + (u.hidden ? ' is now hidden.' : ' is revealed.'), { type: u.hidden ? 'hidden' : 'revealed', unit: u.id });
  },

  // ---------- turn order
  decide(s, actor, a) {
    const p = prompt(s), t = s.turn, u = unitById(s, a.unitId);
    if (!controls(s, actor, u)) return err('Not your unit');
    if (p.kind === 'decide' && p.unitId === u.id) {
      if (a.choice === 'act') { startActivation(s, u); return; }
      if (a.choice === 'hold') { t.decided.push(u.id); t.held.push(u.id); log(s, u.name + ' holds its turn.'); advance(s); return; }
    }
    if (p.kind === 'final' && p.unitId === u.id) {
      if (a.choice === 'act') { startActivation(s, u); return; }
      if (a.choice === 'forfeit') { u.round.activated = true; t.held = t.held.filter(x => x !== u.id); log(s, u.name + ' gives up its turn.'); advance(s); return; }
    }
    return err("It isn't that unit's decision right now");
  },
  takeBack(s, actor, a) { // undo Take turn / Act before the unit has done anything
    const ac = s.turn.activation, u = ac && unitById(s, ac.unitId);
    if (!ac || !ac.takeBack || (a.unitId && a.unitId !== ac.unitId)) return err('This turn can no longer be taken back');
    if (!controls(s, actor, u)) return err('Not your unit');
    const snap = ac.takeBack;
    for (const k of TAKE_BACK_KEYS) if (snap[k] !== undefined) s[k] = snap[k];
    log(s, u.name + ': turn taken back.');
  },
  claim(s, actor) {
    const p = prompt(s);
    if (p.kind !== 'claim') return err('No player-side turn to claim right now');
    const mine = officerlessRemaining(s, 'player').filter(u => controls(s, { id: actor.id, host: false }, u) || (actor.host && !u.owner));
    if (!mine.length) return err('You have no officer-less units left to move');
    s.turn.claim = actor.id;
    log(s, (actor.host ? 'Host' : (s.players[actor.id] || {}).name || 'A player') + ' claims the player-side turn.');
  },
  begin(s, actor, a) { // pick which officer-less unit takes the turn
    let p = prompt(s); const u = unitById(s, a.unitId);
    if (!u || hasOfficer(u) || u.round.activated || !alive(u)) return err('Pick an officer-less unit that has not acted');
    // the player-side turn goes to whoever takes a turn with one of their units first (no separate claim)
    if (p.kind === 'claim' && u.side === 'player' && (u.owner === actor.id || (actor.host && !u.owner))) {
      s.turn.claim = actor.id;
      p = prompt(s);
    }
    if (p.kind === 'pick') {
      if (actor.id !== s.turn.claim) return err('Another player claimed this turn');
      if (u.side !== 'player' || !(u.owner === actor.id || (actor.host && !u.owner))) return err('Pick one of your own units');
    } else if (p.kind === 'host-pick') {
      if (!actor.host) return err('The host moves ' + p.side + ' units');
      if (u.side !== p.side) return err('It is the ' + p.side + " side's turn");
    } else return err('Not an officer-less turn');
    startActivation(s, u);
  },
  interject(s, actor, a) {
    const t = s.turn, u = unitById(s, a.unitId);
    if (!controls(s, actor, u)) return err('Not your unit');
    if (!t.held.includes(u.id) || u.round.activated) return err('Only a held officer can interject');
    if (t.activation && t.activation.started) return err('Wait until the current unit finishes its turn');
    const p = prompt(s);
    if (!['decide', 'final', 'claim', 'pick', 'host-pick', 'activation'].includes(p.kind)) return err('Nothing to interject before');
    if (!(rankOf(s, u.id) < p.rank)) return err(u.name + ' does not have higher initiative than the unit about to act');
    if (t.activation) { // the unit about to act hasn't started: it waits
      const waiting = unitById(s, t.activation.unitId);
      if (t.activation.interject) { t.held.push(waiting.id); }
      t.activation = null;
      log(s, waiting.name + ' waits.');
    }
    t.held = t.held.filter(x => x !== u.id);
    log(s, u.name + ' interjects!');
    startActivation(s, u, { interject: true });
  },

  // ---------- officer duels
  duel(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Already acted this turn');
    const d = unitById(s, a.targetId);
    if (!d || !duelTargets(s, u).includes(d)) return err("Can't challenge that unit");
    const D = duels(s);
    if (D.pending) return err('A duel is already under way');
    u.round.attacked = true; ac.started = true; ac.step = 'duel';
    D.pending = { from: u.id, to: d.id, stage: 'asked', round: s.turn.round };
    const on = officerOf(s, u), dn = officerOf(s, d);
    log(s, (on ? on.name : u.name) + ' challenges ' + (dn ? dn.name : d.name) + ' to a duel!', { type: 'duel', stage: 'asked', from: u.id, to: d.id });
  },
  duelAnswer(s, actor, a) {
    const D = duels(s), p = D.pending;
    if (!p || p.stage !== 'asked') return err('No duel is waiting for an answer');
    const u = unitById(s, p.from), d = unitById(s, p.to);
    if (!controls(s, actor, d)) return err('Only the challenged side can answer');
    const dn = officerOf(s, d);
    if (!a.accept && SK.flag(s, d, 'cantRefuseDuel')) return err("This officer can't refuse a duel (battlefield skill)");
    if (!a.accept) {
      d.morale = clamp(d.morale - DUEL_REFUSE_MORALE, 0, 100);
      D.refused.push(d.id);
      D.pending = null;
      SK.onDuel(s, d, 'refused', u);
      log(s, (dn ? dn.name : d.name) + ' refuses the duel: ' + d.name + ' loses ' + DUEL_REFUSE_MORALE + ' morale, and no one can challenge it again this battle.', { type: 'duel', stage: 'refused', from: p.from, to: p.to });
      settle(s);
      if (alive(u) && s.turn.activation && s.turn.activation.unitId === u.id) finishActivation(s, u);
      return;
    }
    p.stage = 'fighting';
    log(s, (dn ? dn.name : d.name) + ' accepts the duel!', { type: 'duel', stage: 'accepted', from: p.from, to: p.to });
  },
  /** The duel's outcome: Breath of Life levels each officer dropped, and whether either died. */
  duelResult(s, actor, a) {
    const D = duels(s), p = D.pending;
    if (!p || p.stage !== 'fighting') return err('No duel is being fought');
    const u = unitById(s, p.from), d = unitById(s, p.to);
    const on = officerOf(s, u), dn = officerOf(s, d);
    const name = (unit, o) => (o ? o.name : unit.name);
    const shift = (unit, n, why) => { if (!n || !unit) return; unit.morale = clamp(unit.morale + n, 0, 100); log(s, unit.name + ' ' + (n > 0 ? 'gains ' : 'loses ') + Math.abs(n) + ' morale (' + why + ').', { type: 'duel', stage: 'morale', unit: unit.id, change: n }); };
    const fromDead = !!a.fromDead, toDead = !!a.toDead;
    if (fromDead || toDead) {
      if (fromDead) { shift(u, -DUEL_DEATH_MORALE, name(u, on) + ' fell in the duel'); u.officerId = null; }
      if (toDead) { shift(d, -DUEL_DEATH_MORALE, name(d, dn) + ' fell in the duel'); d.officerId = null; }
      if (fromDead && !toDead) shift(d, DUEL_KILL_MORALE, name(d, dn) + ' slew ' + name(u, on));
      if (toDead && !fromDead) shift(u, DUEL_KILL_MORALE, name(u, on) + ' slew ' + name(d, dn));
      if (fromDead && !toDead) SK.onDuel(s, d, 'slew', u); if (toDead && !fromDead) SK.onDuel(s, u, 'slew', d);
    } else {
      const f = Math.max(0, a.fromDrop || 0), t = Math.max(0, a.toDrop || 0);
      if (f === t) log(s, 'The duel ends even: ' + name(u, on) + ' and ' + name(d, dn) + ' part with neither gaining the upper hand.', { type: 'duel', stage: 'even', from: p.from, to: p.to });
      else {
        const [win, wo, lose, lo] = f < t ? [u, on, d, dn] : [d, dn, u, on];
        log(s, name(win, wo) + ' wins the duel against ' + name(lose, lo) + '.', { type: 'duel', stage: 'won', winner: win.id, loser: lose.id });
        shift(lose, -DUEL_LOSE_MORALE, 'lost the duel');
        shift(win, DUEL_WIN_MORALE, 'won the duel');
        SK.onDuel(s, win, 'won', lose); SK.onDuel(s, lose, 'lost', win);
      }
    }
    D.pending = null;
    settle(s);
    if (u && alive(u) && s.turn.activation && s.turn.activation.unitId === u.id) finishActivation(s, u);
  },
  /** The GM calls the duel off: nobody gains or loses anything; the challenger's turn ends. */
  duelCancel(s) {
    const D = duels(s), p = D.pending;
    if (!p) return err('No duel to cancel');
    D.pending = null;
    log(s, 'The duel is called off.', { type: 'duel', stage: 'cancelled' });
    const u = unitById(s, p.from);
    if (u && alive(u) && s.turn.activation && s.turn.activation.unitId === u.id) finishActivation(s, u);
  },

  // ---------- activation steps
  move(s, actor, a) { return doMove(s, actor, a, false); },
  moveTo(s, actor, a) { // click-to-move: blue tile = move, red tile = forced march (ends the turn)
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    const k = a.x + ',' + a.y;
    const { blue, red, climb, rough, fire, noAttack, path: pathTo } = moveOptions(s, u);
    const forced = !blue.has(k) && red.has(k);
    if (!blue.has(k) && !forced) return err("Can't move there");
    const from = { x: u.x, y: u.y };
    // the squares it walks (the cheapest path, as the move tiles were worked out): tokens follow it (David, 2026-11-18)
    const walk = climb && climb.has(k) ? null : ((pathTo && pathTo(k)) || null);
    const prevFacing = u.facing ? { ...u.facing } : null, prevHidden = !!u.hidden, prevStarted = !!ac.started, prevCarry = carrying(u);
    // Backs Turned: enemies it leaves behind may strike it as it goes
    const struck = backsTurned(s, u, { x: a.x, y: a.y });
    if (!alive(u)) return;
    if (forced) fireTactics(s, 'forcedMarch', u);
    u.x = a.x; u.y = a.y; u.round.moved = true;
    ac.started = true; ac.movedThisActivation = true; ac.step = 'act';
    if (walk && walk.length) log(s, '', { type: 'walk', unit: u.id, path: [[from.x, from.y], ...walk.map(p => [p.x, p.y])], quiet: true });
    revealAround(s, u);
    if (heroOfficer(s, u)) fireTactics(s, 'heroMove', u);
    SK.onPath(s, u, walk);
    if (!alive(u) || u.men <= 0) { settle(s); if (alive(u)) finishActivation(s, u); return; }
    if (forced) {
      const { cost, dist, fire: burnt } = red.get(k);
      ac.forcedMarched = true;
      u.morale = clamp(u.morale - cost, 0, 100);
      log(s, u.name + ' force-marches ' + dist + ' tiles (-' + cost + ' morale' + (burnt ? ', ' + burnt + ' of it from the flames' : '') + ').');
      settle(s);
      if (alive(u)) finishActivation(s, u);
      return;
    }
    ac.tilesMoved = blue.get(k); ac.roughPath = rough.has(k);
    if (noAttack && noAttack.has(k)) ac.noAttack = true; // used the extra squares a skill gives only if it doesn't attack
    SK.onMoved(s, u, from);
    if (climb && climb.has(k)) {
      ac.tilesMoved = 0; // climbing is no charge, and can't be taken back
      log(s, u.name + ' climbs the ladder onto the wall.', { type: 'climb', unit: u.id });
      settle(s);
      return;
    }
    const burnt = fire.get(k) || 0;
    if (burnt) { u.morale = clamp(u.morale - burnt, 0, 100); ac.fireMorale = burnt; }
    if (!struck) ac.undo = { from, facing: prevFacing, hidden: prevHidden, started: prevStarted, morale: burnt };
    log(s, u.name + ' moves ' + blue.get(k) + ' tile' + (blue.get(k) === 1 ? '' : 's') + (burnt ? ' through the flames (-' + burnt + ' morale)' : '') + '.');

    settle(s, { deferEncirclement: true });
  },
  undoMove(s, actor, a) { // only a normal (blue) move, and only if nothing else happened since
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (!ac.undo) return err('Nothing to undo');
    if (unitAt(s, ac.undo.from.x, ac.undo.from.y) && unitAt(s, ac.undo.from.x, ac.undo.from.y) !== u) return err('Its old tile is taken');
    u.x = ac.undo.from.x; u.y = ac.undo.from.y; u.facing = ac.undo.facing; u.hidden = ac.undo.hidden;
    if (ac.undo.morale) u.morale = clamp(u.morale + ac.undo.morale, 0, 100);
    u.round.moved = false; ac.step = 'move'; ac.movedThisActivation = false; ac.tilesMoved = 0; ac.roughPath = false; ac.started = ac.undo.started;
    delete ac.undo;
    log(s, u.name + ' takes back its move.');
  },
  forcedMarch(s, actor, a) { return doMove(s, actor, a, true); },
  skipMove(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    if (r.act.step !== 'move') return err('Already past movement');
    r.act.step = 'act'; r.act.started = true;
  },
  swap(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r; const o = unitById(s, a.targetId);
    if (ac.step !== 'move') return err('Swapping replaces movement');
    if (!o || !alive(o) || !friendly(u, o) || manhattan(u, o) !== 1) return err('Pick an adjacent allied unit');
    if (u.round.moved || o.round.moved) return err('Both units must not have moved this round');
    [u.x, o.x] = [o.x, u.x]; [u.y, o.y] = [o.y, u.y];
    u.round.moved = o.round.moved = true; u.round.cannotMove = o.round.cannotMove = true;
    ac.step = 'act'; ac.started = true;
    log(s, u.name + ' swaps places with ' + o.name + '.');
    revealAround(s, u); revealAround(s, o);
    settle(s);
  },
  overwatch(s, actor, a) { // ranged: end the turn, and shoot the first enemy that ends its turn in range before its next turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (typeOf(s, u).weapon !== 'ranged') return err('Only ranged units can overwatch');
    if (u.round.attacked || ac.forcedMarched) return err('Too late to overwatch this turn');
    if (fx(u).reload) return err('Reload first');
    u.overwatch = true;
    log(s, u.name + ' takes up overwatch.', { type: 'overwatch', unit: u.id, on: true });
    finishActivation(s, u);
  },
  outrider(s, actor, a) { // Outrider: after moving, ride on 1 tile (Outrider+ 2) instead of attacking; ends the turn after
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (!trait(u, 'outrider')) return err('Only Outrider units can ride on');
    if (!ac.movedThisActivation) return err('Outrider rides on after a move');
    if (u.round.attacked || ac.forcedMarched || ac.outrode) return err('Too late to ride on this turn');
    const tiles = outriderTiles(s, u);
    if (!tiles.length) return err('No empty tile to ride on to');
    settle(s); // riding on commits the first move
    if (!alive(u)) return;
    delete ac.undo;
    ac.outrode = true; u.round.attacked = true; // instead of attacking
    ac.step = 'reposition'; ac.reposition = { skirmish: true, outrider: true, tiles };
    log(s, u.name + ' may ride on: move up to ' + (trait(u, 'outrider') >= 2 ? 2 : 1) + ' more tile' + (trait(u, 'outrider') >= 2 ? 's' : '') + '.');
  },
  retreat(s, actor, a) { // the AI's units only (players decide for their own)
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    if (r.u.owner && r.u.owner !== 'host') return err("Players' units don't retreat on their own");
    if (r.u.retreating) return err('Already retreating');
    r.u.retreating = true;
    log(s, r.u.name + ' breaks and retreats!', { type: 'retreat', unit: r.u.id });
  },
  holdPosition(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    if (r.u.round.attacked || r.act.forcedMarched) return err('Too late to hold this turn');
    r.u.round.holding = true;
    fx(r.u).holdRound = s.turn.round; // Charge Reflection counts only a Hold made this round (David, 2026-11-01)
    log(s, r.u.name + ' holds position (+1 melee defense until its next turn).');
    for (const tc of fireTactics(s, 'hold', r.u)) tc.anchor = r.u.id; // Hold the Line: this unit and adjacent holders
    finishActivation(s, r.u);
  },
  attack(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r; const d = unitById(s, a.targetId);
    if (ac.forcedMarched) return err('A forced march replaces the attack');
    if (u.retreating) return err('Retreating: it only runs');
    if (u.round.attacked) return err('Already attacked');
    if (fx(u).reload) return err('This unit must reload before it can attack again');
    { const why = ac.noAttack ? 'This unit can only move this turn' : d ? SK.cantAttackReason(s, u, d) : null; if (why) return err(why); }
    if (!d || !alive(d) || !hostile(u, d)) return err('Pick an enemy unit');
    if (!visibleTo(s, d, alliance(u.side))) return err('You cannot see that unit');
    if (!rangeOk(s, u, d)) return err(mountainShields(s, u, d) && typeOf(s, u).weapon === 'ranged' ? 'A mountain shields that unit from this side' : 'Target out of range');
    // attacking commits the move: apply any encirclement it caused first
    settle(s);
    if (!alive(d)) { log(s, d.name + ' gave up before the attack landed.'); if (alive(u)) finishActivation(s, u); return; }
    ac.lastTargetId = d.id; // Hit and Fade rides away from this unit
    const rep = !!trait(u, 'repeating'); if (rep) ac.repeatLeft = trait(u, 'repeating') >= 2 ? 2 : 1; // Repeating: 1 more shot, Repeating+: 2 more
    const res = resolveAttack(s, u, d, { movedThisActivation: ac.movedThisActivation, tilesMoved: chargeTiles(ac, d, s, u), ambush: (!!u.hidden || (fogOn(s) && !visibleTo(s, u, alliance(d.side)))) && !SK.flag(s, d, 'cantBeAmbushed'), ...(rep ? { repeatShot: 1 } : {}) });
    if (!alive(u)) return;
    if (SK.pendingChoice(s)) { ac.skillResume = true; return; } // a battlefield skill's follow-up waits for a choice; the turn ends after it
    // Clear a Path: destroying an enemy after moving lets the unit move and attack again
    if (res && res.killedBy === u.id && ac.movedThisActivation && hasTactic(s, u, 'clearPath')) {
      u.round.attacked = false; u.round.moved = false;
      Object.assign(ac, { step: 'move', movedThisActivation: false, tilesMoved: 0, roughPath: false, forcedMarched: false, from: { x: u.x, y: u.y } }); // a fresh move: it may charge again
      log(s, u.name + ' clears a path: it may move and attack again.');
      return;
    }
    if (offerSecond(s, u, ac, d, res.winner === 'attacker', !res.ranged)) return;
    endAfterAttack(s, u, ac);
  },
  secondAttack(s, actor, a) { // Dual Weapons follow-up: attack one of the offered enemies, or skip (no targetId)
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (ac.step !== 'second' || !ac.second) return err('No second attack available');
    const kind = ac.second.kind || 'dual';
    let won = false, melee = true, target = null;
    if (a.targetId) {
      if (!ac.second.targets.includes(a.targetId)) return err('Pick one of the marked enemies');
      target = unitById(s, a.targetId);
      if (target && alive(target)) {
        const res = resolveAttack(s, u, target, kind === 'phoenix'
          ? { phoenixWon: !!ac.second.won, movedThisActivation: ac.movedThisActivation, tilesMoved: chargeTiles(ac, target, s, u) }
          : kind === 'repeat' ? { repeatShot: 2, noTactics: true, movedThisActivation: ac.movedThisActivation, tilesMoved: 0 } // each later shot: half casualties, no tactics
          : { second: true, movedThisActivation: ac.movedThisActivation, tilesMoved: chargeTiles(ac, target, s, u) });
        won = res.winner === 'attacker'; melee = !res.ranged;
      }
    }
    delete ac.second;
    if (kind === 'dual') ac.dualDone = true;
    if (kind === 'repeat' && !a.targetId) ac.repeatLeft = 0; // skipping a shot ends the volley
    if (alive(u) && (kind === 'dual' || kind === 'repeat') && offerSecond(s, u, ac, target, won, melee)) return;
    if (alive(u)) endAfterAttack(s, u, ac);
  },
  reposition(s, actor, a) { // Wedge follow-up: pick one of the offered tiles, or stay (no x/y)
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (ac.step !== 'reposition' || !ac.reposition) return err('Nothing to reposition');
    if (a.x !== undefined && a.y !== undefined) {
      if (!ac.reposition.tiles.some(([x, y]) => x === a.x && y === a.y)) return err('Pick one of the marked tiles');
      u.x = a.x; u.y = a.y;
      log(s, u.name + (ac.reposition.outrider ? ' rides on.' : ac.reposition.fade ? ' fades away.' : ac.reposition.skirmish ? ' skirmishes back.' : ' moves up beside the enemy.'));
      revealAround(s, u);
    }
    const { targetId, won, melee, skirmish } = ac.reposition;
    delete ac.reposition;
    if (skirmish) { settle(s); if (alive(u)) finishActivation(s, u); return; }
    // Wedge + Dual Weapons (or Fury of a Phoenix): after moving up, the next attack comes from the new tile
    if (offerSecond(s, u, ac, unitById(s, targetId), won, melee !== false)) return;
    endAfterAttack(s, u, ac);
  },
  reload(s, actor, a) { // Reload trait: reloads the weapon; allowed after moving, ends the turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (!fx(u).reload) return err('Nothing to reload');
    if (u.round.attacked) return err('Already attacked this turn');
    delete fx(u).reload;
    // Rapid Reload (David, 2026-11-30): reloading in place of the move, the unit can still attack this turn (not after moving)
    if (rapidReloadOk(u, ac)) {
      u.round.moved = true; u.round.cannotMove = true; ac.step = 'act'; ac.started = true; ac.rapidReloaded = true;
      log(s, u.name + ' reloads quickly and can still attack.', { type: 'reload', unit: u.id, rapid: true });
      return;
    }
    log(s, u.name + ' reloads.', { type: 'reload', unit: u.id });
    finishActivation(s, u);
  },
  placeLadder(s, actor, a) { // Siege Ladders: set a ladder against an adjacent city wall square; ends the turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Placing a ladder is the unit\'s action for the turn');
    if (carrying(u) !== 'ladders') return err('This unit has no siege ladders');
    if (!ladderTiles(s, u).some(([x, y]) => x === a.x && y === a.y)) return err('Pick a city wall square next to the unit without a ladder');
    const sg = siegeState(s); sg.ladders.push(a.x + ',' + a.y);
    // which side it leans from, who set it and when: the map draws it against that edge, the tooltip names them (David, 2026-12-02)
    (sg.ladderInfo ||= {})[a.x + ',' + a.y] = { dx: Math.sign(u.x - a.x), dy: Math.sign(u.y - a.y), by: u.name, round: s.turn.round };
    u.carry = null; // the ladders are up
    u.round.attacked = true;
    log(s, u.name + ' sets ladders against the wall.', { type: 'ladder', x: a.x, y: a.y });
    finishActivation(s, u);
  },
  pickUpEquipment(s, actor, a) { // the unit's action: take up equipment lying on its square (empty-handed); ends the turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Picking up equipment is the unit\'s action for the turn');
    if (carrying(u)) return err('This unit already carries siege equipment');
    if (isCavalry(s, u)) return err('Cavalry can\'t carry siege equipment'); // (David, 2026-12-02)
    if (!(s.siege && s.siege.dropped.some(d => d.x === u.x && d.y === u.y))) return err('Nothing to pick up here');
    pickUpEquipment(s, u);
    u.round.attacked = true;
    finishActivation(s, u);
  },
  openGate(s, actor, a) { return gateAction(s, actor, a, 'open'); },
  attackGate(s, actor, a) { // a unit of the other side batters an adjacent gate: its action for the turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err("Attacking a gate is the unit's action for the turn");
    const g = gateTargets(s, u).find(x => !a.gateId || x.id === a.gateId);
    if (!g) return err(onCatapult(s, u) ? 'No gate of the other side within the catapult\'s range' : 'No gate of the other side next to this unit');
    gateHp(g);
    // an uncontested roll: Yin/Yang + the officer's Command + the unit's damage + its pen; a siege engine doubles it.
    // From a catapult (David, 2026-11-20): the catapult's attack roll (as against a unit: Yin/Yang, unit tier, Attack +6,
    // skill effects; no officer Command, weapon skill or traits) + Damage 10 + Pen 10.
    const dice = yinYang(), o = officerOf(s, u), t = typeOf(s, u) || {};
    const engine = carrying(u) === 'engine' && gateDist(g, u) === 1, cat = onCatapult(s, u);
    let dmg, how;
    if (cat) {
      const was = s.catapultShot; s.catapultShot = u.id; u._catShot = true;
      let A; try { A = buildRoll(s, u, 'attacker', { catapult: true, ranged: true, attacker: u, defender: u, tilesMoved: 0 }); }
      finally { if (was === undefined) delete s.catapultShot; else s.catapultShot = was; delete u._catShot; }
      dmg = Math.max(0, A.total + CATAPULT.damage + CATAPULT.pen);
      how = 'catapult roll ' + A.total + ' + damage ' + CATAPULT.damage + ' + pen ' + CATAPULT.pen;
    } else {
      const cmd = o ? o.command || 0 : 0, dmgBase = t.damage || 0, pen = penOf(s, t, u); // + the unit's pen (David, 2026-11-20)
      dmg = Math.max(0, dice.value + cmd + dmgBase + pen);
      if (engine) dmg *= 2; // battering with a siege engine
      how = 'Yin/Yang ' + dice.value + (cmd ? ' + Command ' + cmd : '') + ' + damage ' + dmgBase + (pen ? ' + pen ' + pen : '') + (engine ? ', doubled by the siege engine' : '');
    }
    const skillDouble = !!SK.flag(s, u, 'gateDouble'); if (skillDouble) dmg *= 2; // a battlefield skill
    if (skillDouble) SK.consumeNextAttack(u);
    g.hp = Math.max(0, g.hp - dmg);
    log(s, u.name + (cat ? ' bombards the gate for ' : ' batters the gate for ') + dmg + ' (' + how + (skillDouble ? ', doubled by a skill' : '') + '): ' + g.hp + '/' + g.maxHp + ' left.',
      { type: 'gateHit', gate: g.id, by: u.id, damage: dmg, hp: g.hp, maxHp: g.maxHp, dice });
    if (g.hp <= 0) { g.state = 'broken'; log(s, 'The gate gives way and breaks open!', { type: 'gate', gate: g.id, state: 'broken', by: u.id }); }
    u.round.attacked = true;
    finishActivation(s, u);
  },
  closeGate(s, actor, a) { return gateAction(s, actor, a, 'locked'); },
  setGate(s, actor, a) { // GM: who owns a gate, and its state (locked, open, broken, burned)
    const g = s.siege && s.siege.gates.find(x => x.id === a.gateId); if (!g) return err('No such gate');
    const was = g.state;
    if (a.owner) { if (!['friendly', 'enemy'].includes(a.owner)) return err('Bad owner'); g.owner = a.owner; }
    if (a.state) { if (!['locked', 'open', 'broken', 'burned'].includes(a.state)) return err('Bad state'); g.state = a.state; gateHp(g); if ((was === 'broken' || was === 'burned') && (a.state === 'locked' || a.state === 'open')) g.hp = g.maxHp; if (a.state === 'broken' || a.state === 'burned') g.hp = 0; }
    if (a.hp !== undefined) { gateHp(g); g.hp = clamp(Math.round(Number(a.hp) || 0), 0, g.maxHp); if (g.hp <= 0 && (g.state === 'locked' || g.state === 'open')) g.state = 'broken'; }
    log(s, 'GM: gate ' + g.id + ' is ' + g.state + ' (' + g.owner + ').', { type: 'gate', gate: g.id, state: g.state, was, gm: true });
    settle(s);
  },
  reinvigorate(s, actor, a) { // War Horn: an adjacent ally that has acted takes another turn at once; this unit's turn ends
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Sounding the horn replaces the attack');
    if (!hornReady(s, u)) return err('The war horn is still recharging');
    const targets = hornTargets(s, u);
    const target = targets.find(o => o.id === a.targetId) || (targets.length === 1 ? targets[0] : null);
    if (!target) return err(targets.length ? 'Pick which adjacent ally to reinvigorate' : 'No adjacent ally has taken its turn yet');
    fx(u).hornRound = s.turn.round;
    log(s, u.name + ' sounds the war horn: ' + target.name + ' is reinvigorated and acts again!', { type: 'reinvigorate', unit: u.id, target: target.id });
    u.round.attacked = true;
    finishActivation(s, u, { noAdvance: true }); // the round must not roll over before the ally's extra turn
    if (s.turn.phase === 'over' || !alive(target)) { advance(s); return; }
    // a fresh turn for the ally, right now
    target.round = Object.assign(newRoundFlags(), { wasAttacked: target.round.wasAttacked });
    startActivation(s, target, { interject: true });
  },
  tendWounded(s, actor, a) { // Medical Supplies: heal this unit or an adjacent ally; takes the turn
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Tending the wounded takes the whole turn');
    if (medLeft(u) <= 0) return err('No medical supplies left');
    if (hostileAdjacent(s, u)) return err("Can't tend the wounded with an enemy next to the unit");
    const targets = medTargets(s, u);
    const t = targets.find(o => o.id === a.targetId) || (targets.length === 1 ? targets[0] : null);
    if (!t) return err(targets.length ? 'Pick which unit to tend' : 'No unit here has lost troops this battle');
    const n = medHeal(u, t);
    t.men += n; fx(u).medUsed = (fx(u).medUsed || 0) + 1;
    log(s, u.name + ' tends the wounded' + (t === u ? '' : ' of ' + t.name) + ': +' + n + ' health (Medical Supplies, ' + medLeft(u) + ' left).', { type: 'tend', unit: u.id, target: t.id, gain: n });
    u.round.attacked = true;
    finishActivation(s, u);
  },
  dropEquipment(s, actor, a) { // free: put down siege ladders or a siege engine on the unit's square
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    if (!carrying(r.u)) return err('Nothing to drop');
    dropEquipment(s, r.u);
  },
  raiseFlag(s, actor, a) { // Raise Flag tactic: instead of attacking, from the tactic's centre tile
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Raising the flag replaces the attack');
    const fired = fireTactics(s, 'raiseFlag', u);
    if (!fired.length) return err('No Raise Flag tactic on this tile');
    for (const tc of fired) {
      const reach = tacticDef(tc.key).reach ?? tc.size; // the flag stands on one tile; its rally covers a wider square
      for (const o of liveUnits(s)) if (o.side === tc.side && Math.abs(o.x - tc.x) <= reach && Math.abs(o.y - tc.y) <= reach && o.morale < 50) o.morale = 50;
    }
    log(s, u.name + ' raises the flag: allied units around it below 50 morale rally to 50.');
    u.round.attacked = true;
    finishActivation(s, u);
  },
  setFire(s, actor, a) { // Set Aflame tactic: instead of attacking, set an adjacent flammable tile alight
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Setting a fire replaces the attack');
    if (Math.abs(a.x - u.x) + Math.abs(a.y - u.y) !== 1) return err('Pick a tile next to the unit');
    if (!burnInfo(s, a.x, a.y) || s.siege?.fires?.[a.x + ',' + a.y]) return err("That tile can't catch fire");
    // a burn objective next to it needs no tactic; otherwise Set Aflame must cover the unit
    const objective = burnObjectiveTiles(s, u).some(([x, y]) => x === a.x && y === a.y);
    if (objective && !pendingTactic(s, u, 'setFire')) igniteTile(s, a.x, a.y, u.name + ' (burn objective)');
    else {
      if (!fireTactics(s, 'setFire', u).length) return err('No Set Aflame tactic covers this unit');
      igniteTile(s, a.x, a.y, u.name + ' (Set Aflame)');
    }
    u.round.attacked = true;
    finishActivation(s, u);
  },
  extinguish(s, actor, a) { // put out a fire next to (or under) the unit, instead of attacking (David, 2026-11-04)
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const { u, act: ac } = r;
    if (u.round.attacked || ac.forcedMarched) return err('Putting out a fire replaces the attack');
    if (!extinguishTiles(s, u).some(([x, y]) => x === a.x && y === a.y)) return err('Pick a burning square next to the unit');
    const k = a.x + ',' + a.y, sg = siegeState(s);
    delete sg.fires[k];
    if (sg.scorch) delete sg.scorch[k];
    if (waterNear(s, u)) {
      log(s, u.name + ' puts out the fire at ' + k + ' with water from close by (no losses).', { type: 'extinguish', unit: u.id, x: a.x, y: a.y });
    } else {
      const d = yinYang(), loss = Math.max(0, 11 - d.value);
      u.men = Math.max(0, u.men - colossalCap(u, loss));
      u.morale = clamp(u.morale - loss, 0, 100);
      log(s, u.name + ' puts out the fire at ' + k + ' (Yin/Yang ' + d.value + '): -' + loss + ' troops, -' + loss + ' morale.', { type: 'extinguish', unit: u.id, x: a.x, y: a.y, roll: d, loss });
    }
    u.round.attacked = true;
    settle(s);
    if (alive(u)) finishActivation(s, u);
  },
  endTurn(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    finishActivation(s, r.u);
  },
  useSkill(s, actor, a) {
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const o = officerOf(s, r.u); if (!o || !o.skill) return err('No officer skill');
    const chk = skillCheck(s, r.u, o); if (!chk.ok) return err(chk.reason);
    if (SK.pendingChoice(s)) return err('Finish the skill already in progress first');
    const sp = SK.specsOf(s, r.u), auto = !!(sp && sp.active);
    if (auto) { const bad = SK.checkPicks(s, r.u, a); if (bad) return err(bad); } // wrong picks: nothing is paid
    const free = SK.flag(s, r.u, 'freeActive'); // made free by another officer's skill (Heaven-Sent Talent): used up below
    const cost = free ? 0 : Math.max(0, (Number(o.skill.moraleCost) || 0) + SK.skillTax(s, r.u)); // a battlefield skill may make it cost more
    r.u.morale -= cost; r.u.round.skillUsed = true; fx(r.u).skillLast = (s.turn && s.turn.round) || 0; r.act.started = true;
    log(s, r.u.name + ' uses ' + o.skill.name + (cost ? ' (-' + cost + ' morale)' : free ? ' (free)' : '') + (auto ? '.' : ': ' + o.skill.text), { type: 'skill', unit: r.u.id, text: o.skill.text, active: true, skill: o.skill.name, picks: a.picks ?? null });
    SK.usedActive(r.u);
    // the other sides remember an active they saw used (David, 2026-12-14): the stronger AI keeps clear of it after
    for (const al of ['player', 'enemy', 'neutral']) if (al !== alliance(r.u.side) && visibleTo(s, r.u, al)) ((s.seenSkills ||= {})[al] ||= {})[r.u.id] = (s.turn && s.turn.round) || 0;
    if (auto) SK.useActive(s, r.u, a);
    settle(s);
  },
  skillReveal(s, actor, a) { // pick the hidden enemy a battle-start reveal shows (GM, or the AI for an AI side): { pickId, targetId } | { pickId, skip }
    const e = SK.answerReveal(s, a); if (e) return err(e);
    settle(s);
  },
  skillChoose(s, actor, a) { // answer a battlefield active's pending choice: { x, y } | { targetId } | { skip: true }
    const ac = s.turn && s.turn.activation; if (!ac) return err('No unit is acting');
    const owner = unitById(s, ac.unitId); if (!owner || !controls(s, actor, owner)) return err('Not your unit');
    const e = SK.answer(s, a); if (e) return err(e);
  },
  heroic(s, actor, a) {
    if (!HEROIC_ENABLED) return err('Heroic actions are not used in battles for now');
    const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
    const o = officerOf(s, r.u); const h = o && o.heroicActions && o.heroicActions[a.index];
    if (!h) return err('No such heroic action');
    if (r.u.heroicUsed >= o.fire) return err('No heroic actions left (limit = Fire ' + o.fire + ')');
    if (r.u.round.heroicUsed) return err('Only one heroic action per turn');
    if (r.u.lastHeroic === h.name) return err("Can't use the same heroic action twice in a row");
    r.u.heroicUsed++; r.u.lastHeroic = h.name; r.u.round.heroicUsed = true; r.act.started = true;
    log(s, r.u.name + ' heroic action: ' + h.name + ' (' + r.u.heroicUsed + '/' + o.fire + '). ' + (h.text || ''), { type: 'heroic' });
    fireTactics(s, 'heroic', r.u);
  },
};

/** May this participant place/move/remove tactics for that side? The GM always; a player only for themselves. */
function tacticPlacer(s, actor, side) {
  if (actor.host) return true;
  const tac = s.tactics && s.tactics.sides[side];
  return side === 'player' && !!tac && tac.kind === 'player' && tac.userId === actor.id;
}

/** Overwatch: enemy ranged units on overwatch shoot `u` when it ends its turn in their range (one shot each,
 *  then the overwatch ends). Returns true if any fired. */
function overwatchFire(s, u) {
  let fired = false;
  for (const h of liveUnits(s)) {
    if (!alive(u) || u.hidden) break;
    if (!h.overwatch || !hostile(h, u) || SK.status(s, u, 'noOverwatchAgainst') || SK.flag(s, u, 'noOverwatchAgainst')) continue;
    if (!rangeOk(s, h, u)) continue;
    if (!visibleTo(s, u, alliance(h.side))) continue; // fog: it can't fire on what its side can't see
    delete h.overwatch;
    log(s, h.name + ' fires on overwatch: ' + u.name + ' ended its turn in range!', { type: 'overwatch', unit: h.id, on: false, fired: true });
    resolveAttack(s, h, u, { free: true, overwatch: true, ambush: !!h.hidden || (fogOn(s) && !visibleTo(s, h, alliance(u.side))), noTactics: true });
    fired = true;
  }
  return fired;
}

/** Backs Turned: hostile units next to `u` that it moves away from strike it for free. Returns true if any did. */
function backsTurned(s, u, to) {
  let struck = false;
  for (const h of liveUnits(s)) {
    if (!alive(u)) break;
    if (!hostile(h, u) || manhattan(h, u) !== 1 || manhattan(h, to) <= 1) continue;
    if (!hasTactic(s, h, 'backsTurned') && !fireTactics(s, 'backsTurned', h).length) continue;
    log(s, h.name + ' strikes as ' + u.name + ' turns its back!');
    resolveAttack(s, h, u, { free: true, noTactics: true });
    struck = true;
  }
  return struck;
}

/** The end of an attacking turn: Skirmisher (move 1 tile, Skirmisher+ 2) after attacking, else the turn ends. */
function endAfterAttack(s, u, ac) {
  // Hit and Fade (Xianbei, David 2026-11-01): after attacking, the unit may use its remaining movement,
  // as long as it ends farther from the enemy it attacked. Replaces Skirmisher when it reaches farther.
  if (alive(u) && trait(u, 'hit and fade') && !ac.faded) {
    ac.faded = true;
    const left = Math.max(0, movementOf(s, u) - (ac.movedThisActivation ? (ac.tilesMoved || 0) : 0));
    const t = unitById(s, ac.lastTargetId);
    if (left > 0) {
      const reach = reachable(s, u, left);
      const from = t ? manhattan(u, t) : 0;
      const tiles = [...reach.keys()].map(k => k.split(',').map(Number))
        .filter(([x, y]) => !(x === u.x && y === u.y) && !unitAt(s, x, y) && (!t || !alive(t) || Math.abs(x - t.x) + Math.abs(y - t.y) > from));
      if (tiles.length) {
        ac.skirmished = true;
        ac.step = 'reposition'; ac.reposition = { skirmish: true, fade: true, tiles };
        log(s, u.name + ' may hit and fade: ride up to ' + left + ' tile' + (left === 1 ? '' : 's') + ' away.');
        return;
      }
    }
  }
  const sk = trait(u, 'skirmisher');
  if (alive(u) && sk && !ac.skirmished) {
    ac.skirmished = true;
    const reach = reachable(s, u, sk >= 2 ? 2 : 1);
    const tiles = [...reach.keys()].map(k => k.split(',').map(Number)).filter(([x, y]) => !(x === u.x && y === u.y) && !unitAt(s, x, y));
    if (tiles.length) {
      ac.step = 'reposition'; ac.reposition = { skirmish: true, tiles };
      log(s, u.name + ' may skirmish: move up to ' + (sk >= 2 ? 2 : 1) + ' tile' + (sk >= 2 ? 's' : '') + '.');
      return;
    }
  }
  finishActivation(s, u);
}

/** After an attack: Dual Weapons (once), then Fury of a Phoenix (once a round). Sets up the 'second' step. */
function offerSecond(s, u, ac, first, won, melee) {
  if (!alive(u)) return false;
  if (ac.repeatLeft > 0) { // Repeating: another shot, at any enemy in range (the last target again included)
    ac.repeatLeft--;
    const targets = attackTargets(s, u).map(o => o.id);
    if (targets.length) { ac.step = 'second'; ac.second = { targets, kind: 'repeat', first: first && first.id }; log(s, u.name + ' may shoot again (' + (trait(u, 'repeating') >= 2 ? 'Repeating+' : 'Repeating') + ').'); return true; }
    ac.repeatLeft = 0;
  }
  if (trait(u, 'dual weapons') && !ac.dualDone) {
    const targets = secondTargets(s, u, first);
    if (targets.length) { ac.step = 'second'; ac.second = { targets, kind: 'dual' }; log(s, u.name + ' may strike a second enemy.'); return true; }
  }
  if (melee && !u.round.phoenixUsed && hasTactic(s, u, 'phoenix')) {
    const targets = liveUnits(s).filter(o => hostile(o, u) && manhattan(o, u) === 1 && visibleTo(s, o, alliance(u.side))).map(o => o.id);
    if (targets.length) {
      u.round.phoenixUsed = true;
      ac.step = 'second'; ac.second = { targets, kind: 'phoenix', won: !!won };
      log(s, u.name + ' may make a second melee attack (Fury of a Phoenix).');
      return true;
    }
  }
  return false;
}

/** Open or close (lock) a gate next to the unit: its action for the turn. */
function gateAction(s, actor, a, to) {
  const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
  const { u, act: ac } = r;
  if (u.round.attacked || ac.forcedMarched) return err('Working a gate is the unit\'s action for the turn');
  const g = gatesNear(s, u).find(x => !a.gateId || x.id === a.gateId);
  if (!g) return err('No gate next to this unit');
  if (!gateKeyHolder(s, u, g)) return err("This side can't work that gate from outside the city");
  if (to === 'open' && g.state !== 'locked') return err('The gate is already open');
  if (to === 'locked') {
    if (g.state !== 'open') return err(g.state === 'locked' ? 'The gate is already shut' : 'The gate is ' + g.state + ' and can no longer be shut');
    if (g.squares.some(([x, y]) => unitAt(s, x, y))) return err('Units are in the gateway');
  }
  g.state = to;
  log(s, u.name + (to === 'open' ? ' opens the gate.' : ' shuts the gate.'), { type: 'gate', gate: g.id, state: to, by: u.id });
  u.round.attacked = true;
  finishActivation(s, u);
}

function activeUnit(s, actor, unitId) {
  const ac = s.turn.activation;
  if (!ac || ac.unitId !== unitId) return err("It isn't that unit's turn");
  const u = unitById(s, unitId);
  if (!controls(s, actor, u)) return err('Not your unit');
  return { u, act: ac };
}

/**
 * A move the mover's side thought clear, blocked by an enemy it couldn't see (fog or hiding): where it stops (the last
 * empty square before the first unseen enemy on the way) and who it ran into; null if that isn't why the move fails.
 */
function unseenBump(s, u, budget, tx, ty) {
  const al = alliance(u.side);
  const unseen = liveUnits(s).filter(o => hostile(o, u) && !visibleTo(s, o, al));
  if (!unseen.length) return null;
  const known = Object.assign({}, s, { units: s.units.filter(o => !unseen.includes(o)) });
  const r = reachable(known, u, budget), path = r.has(tx + ',' + ty) ? r.path(tx + ',' + ty) : null;
  if (!path) return null;
  let stop = { x: u.x, y: u.y };
  for (const p of path) {
    const o = unitAt(s, p.x, p.y);
    if (o && unseen.includes(o)) return { x: stop.x, y: stop.y, by: o };
    if (!o) stop = p; // friends are passed through, never stopped on
  }
  return null;
}
function doMove(s, actor, a, forced) {
  const r = activeUnit(s, actor, a.unitId); if (r.error) return r;
  const { u, act: ac } = r;
  if (forced) {
    if (!officerOf(s, u)) return err('Only units led by an officer can force-march');
    if (ac.step !== 'act' || u.round.attacked || ac.forcedMarched) return err('Forced march comes after moving, instead of attacking');
  } else if (ac.step !== 'move') return err('Already moved');
  if (u.round.cannotMove) return err('This unit cannot move this round');
  const budget = movementOf(s, u);
  let warning = null;
  if (s.freeMovement) {
    // On a virtual tabletop the token has already been dragged: record it, warn if too far.
    const dist = Math.abs(a.x - u.x) + Math.abs(a.y - u.y);
    if (dist > budget) warning = u.name + ' moved ' + dist + ' tiles; its movement is ' + budget + '.';
  } else {
    const reach = reachable(s, u, budget);
    if (!reach.has(a.x + ',' + a.y)) {
      // fog (and hiding): the way looked clear to this side but an unseen enemy stands on it; the unit stops short
      const bump = unseenBump(s, u, budget, a.x, a.y);
      if (!bump) return err('Out of movement range or blocked');
      log(s, u.name + ' runs into ' + bump.by.name + ', unseen until now, and stops short.', { type: 'revealed', unit: bump.by.id });
      if (bump.by.hidden) bump.by.hidden = false;
      if (bump.x === u.x && bump.y === u.y) { u.round.moved = true; ac.started = true; ac.movedThisActivation = true; ac.tilesMoved = 0; ac.step = forced ? ac.step : 'act'; revealAround(s, u); settle(s); if (forced && alive(u)) finishActivation(s, u); return ok({ bumped: bump.by.id }); }
      a = { ...a, x: bump.x, y: bump.y };
    }
  }
  backsTurned(s, u, { x: a.x, y: a.y });
  if (!alive(u)) return ok();
  if (forced) fireTactics(s, 'forcedMarch', u);
  const from = { x: u.x, y: u.y };
  const path = s.freeMovement ? null : reachable(s, u, budget), pk = a.x + ',' + a.y;
  const tiles = path ? (path.steps.get(pk) ?? 0) : Math.abs(a.x - u.x) + Math.abs(a.y - u.y);
  const roughPath = path ? path.rough.has(pk) : roughFor(s, a.x, a.y, u); // dragged token: only the end square is known
  u.x = a.x; u.y = a.y; u.round.moved = true;
  ac.started = true; ac.movedThisActivation = true;
  revealAround(s, u);
  SK.onPath(s, u, path ? path.path(pk) : [{ x: a.x, y: a.y }]);
  if (!forced) { ac.tilesMoved = tiles; ac.roughPath = roughPath; }
  if (forced) {
    ac.forcedMarched = true;
    const fc = forcedMarchCost(s, u);
    u.morale = clamp(u.morale - fc, 0, 100);
    log(s, u.name + ' force-marches (-' + fc + ' morale).');
  } else ac.step = 'act';
  if (warning) log(s, 'Warning: ' + warning, { type: 'warning' });
  settle(s);
  if (forced && alive(u)) finishActivation(s, u);
  return ok(warning ? { warning } : {});
}

// ---------------------------------------------------------------- views

// State as seen by one participant: hidden enemy units are removed.
function viewFor(s, viewer) {
  const v = clone(s);
  if (!viewer.host) {
    v.units = v.units.filter(u => visibleTo(s, unitById(s, u.id), 'player'));
    // Never leak hidden-unit details through the log
    const hiddenIds = new Set(s.units.filter(u => !visibleTo(s, u, 'player')).map(u => u.id));
    v.log = v.log.filter(e => !(e.detail && e.detail.unit && hiddenIds.has(e.detail.unit)));
  }
  v.prompt = prompt(s);
  if (v.prompt.rank === Infinity) v.prompt.rank = 1e9; // JSON has no Infinity
  return v;
}

export { setFireTiles, movementOf as _movementOf, endRound as _endRound, imperialAura as _imperialAura, hidesIn as _hidesIn, officerWeaponLevel, casualtiesOf, evasionOf, evadeCasualties, disciplinedBonus, warDrumsBonus, hornReady, hornTargets, medLeft, medTargets, medHeal, checkpointMorale, checkpointsPassed, overwatchFire as _overwatchFire, surroundAfterTurn as _surroundAfterTurn,
  catapultDir, inCatapultArc, moveOptions, attackTargets, actionMenu, threatArea, extinguishTiles, waterNear, TACTIC_SIDES, tileRules, ladderTiles, climbTiles, insideCity, isWallTop, gateAt, gateHp, gateTargets, stairsAt,
  newState, act, viewFor, prompt, reachable, duelTargets, movementOf, moraleState, visibleTo, rangeOk, mountainShields, fogOn, fogSees, fogSquares, sightBlocks,
  resolveAttack, buildRoll, skillCheck, ACTIVE_MIN_MORALE, LAST_STAND_MAX_MORALE, setRng, yinYang, typeOf, officerOf, unitById, SIDES, settle, advance,
  liveUnits, hostile, alliance, manhattan, unitAt, alive, trait as unitTrait, TAKE_BACK_KEYS, damageValue,
  log as _log, igniteTile as _ignite, inBounds as _inBounds, passable as _passable, endAfterAttack as _endAfterAttack, finishActivation as _finishActivation, trackEndOfTurn as _trackEndOfTurn, endInterject as _endInterject, isRear as _isRear, isFront as _isFront, newRoundFlags,
};

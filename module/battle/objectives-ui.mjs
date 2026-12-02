// Victory and defeat conditions in Foundry: the GM's setup (battle panel card, picking units and tiles, the
// extraction brush), the markers on the map (labels on hover), the tracker at the top right of the screen,
// and the Victory / Defeat banner everyone sees when the battle is decided. Rules: objectives.mjs + engine.mjs.
import { uiScale } from "../ui-scale.mjs";
import { playMoment } from "../sound.mjs";
import { SYSTEM_ID } from "../config.mjs";
import { getBattle } from "./adapter.mjs";
import { decodeTiles, FLAG as MAP_FLAG } from "./battlemap.mjs";
import { MAP_TERRAIN, MAP_OVERLAYS } from "./engine-data.mjs";
import { OBJECTIVES_FLAG, VICTORY_TYPES, DEFEAT_TYPES, emptyObjectives, evaluateObjectives, freshObjState, describe, hasObjectives, conditionUnitName, areaOf } from "./objectives.mjs";

const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");
const hex = (n) => "#" + Number(n).toString(16).padStart(6, "0");
const gridSize = () => canvas.scene?.grid?.size ?? 100;
const EXTRACT = { fill: 0xff4fa8, line: 0xffd6ec, shadow: 0x5a1238 };
/** End-of-battle band: "open" (opens from a line across the middle) or "sides" (comes in from both sides). */
const BAND_STYLE = "open";

/**
 * The whole object a square belongs to, from the battle map's structures (David, 2026-11-30): a 2x2 fort or supply
 * depot, a town hall, a camp or a double gate. Returns its squares (first square first) when it's bigger than one, else null.
 */
const AREA_TYPES = new Set(["fort", "supply-depot", "town-hall", "camp", "city-gate"]);
function objectAt(scene, x, y) {
  const flag = scene?.getFlag?.(SYSTEM_ID, MAP_FLAG);
  for (const st of flag?.structures ?? []) {
    if (!AREA_TYPES.has(st.type)) continue;
    let sq = st.squares?.length ? st.squares.map(([a, b]) => [a, b]) : null;
    if (!sq && Number.isFinite(st.w)) { sq = []; for (let j = 0; j < st.h; j++) for (let i = 0; i < st.w; i++) sq.push([st.x + i, st.y + j]); }
    if (!sq || sq.length < 2 || !sq.some(([a, b]) => a === x && b === y)) continue;
    sq.sort((p, q) => p[1] - q[1] || p[0] - q[0]);
    return { type: st.type, squares: sq };
  }
  return null;
}
const AREA_NAMES = { fort: "Fort", "supply-depot": "Large supply depot", "town-hall": "Town hall", camp: "Camp", "city-gate": "City gate" };

let onChange = () => {};
export function setObjectivesChangeHandler(fn) { onChange = fn; }

/* ------------------------------------------------------------ data */

export function objectivesOf(scene = canvas.scene) {
  const o = foundry.utils.deepClone(scene?.getFlag?.(SYSTEM_ID, OBJECTIVES_FLAG) ?? emptyObjectives());
  o.victory ??= []; o.defeat ??= []; o.extraction ??= [];
  return o;
}
async function saveObjectives(o, scene = canvas.scene) {
  if (!game.user.isGM || !scene) return;
  if (midBattle(scene)) { draft = { sceneId: scene.id, o }; onChange(); return; } // held until the GM announces it (2026-12-02)
  await scene.update({ [`flags.${SYSTEM_ID}.${OBJECTIVES_FLAG}`]: o });
  drawObjectiveMarkers(); renderTracker(); onChange();
}

/* ------------------------------------------------------------ changing objectives mid-battle (David, 2026-12-02) */
// The GM edits a draft; nothing changes for the battle until "Announce changes" saves it, shows everyone the
// "Objectives changed" banner and posts what changed to chat. Conditions added mid-battle start from that round.
const NEWS_FLAG = "objectivesNews";
let draft = null; // { sceneId, o }
function midBattle(scene = canvas.scene) {
  const b = getBattle();
  return !!scene && b.active && b.sceneId === scene.id && !!b.turn?.phase && b.turn.phase !== "setup";
}
/** The objectives the GM is editing: the draft mid-battle, the scene's saved ones otherwise. */
function editObjectives(scene = canvas.scene) {
  if (!midBattle(scene)) { draft = null; return objectivesOf(scene); }
  if (!draft || draft.sceneId !== scene.id) draft = { sceneId: scene.id, o: objectivesOf(scene) };
  return foundry.utils.deepClone(draft.o);
}
const condIds = (o) => new Set([...(o.victory ?? []), ...(o.defeat ?? [])].map(c => c.id));
function draftChanged(scene = canvas.scene) {
  if (!draft || draft.sceneId !== scene?.id) return false;
  return JSON.stringify(draft.o) !== JSON.stringify(objectivesOf(scene));
}
export function discardObjectiveChanges() { draft = null; stopPick(); stopBrush(); onChange(); }
export async function announceObjectiveChanges(scene = canvas.scene) {
  if (!game.user.isGM || !draft || draft.sceneId !== scene?.id) return;
  stopPick(); stopBrush();
  const live = objectivesOf(scene), o = draft.o, n = namesFor(scene), round = Math.max(1, getBattle().turn?.round || 1);
  const before = condIds(live), now = condIds(o);
  for (const c of [...o.victory, ...o.defeat]) if (!before.has(c.id)) c.fromRound = round; // new: starts this round
  const shown = (c) => !c.pair; // a Hold's paired "tile seized" goes with it
  const added = [...o.victory, ...o.defeat].filter(c => !before.has(c.id) && shown(c));
  const removed = [...live.victory, ...live.defeat].filter(c => !now.has(c.id) && shown(c));
  const changed = [...o.victory, ...o.defeat].filter(c => before.has(c.id) && shown(c)
    && JSON.stringify(c) !== JSON.stringify([...live.victory, ...live.defeat].find(x => x.id === c.id)));
  const line = (c) => describe(c, n);
  const news = { round, at: Date.now(), added: added.map(c => c.id),
    text: [...added.map(c => "New: " + line(c)), ...changed.map(c => "Changed: " + line(c)), ...removed.map(c => "Removed: " + line(c))] };
  draft = null;
  await scene.update({ [`flags.${SYSTEM_ID}.${OBJECTIVES_FLAG}`]: o, [`flags.${SYSTEM_ID}.${NEWS_FLAG}`]: news });
  const li = (arr, what) => arr.length ? `<p><b>${what}:</b> ${arr.map(c => esc(line(c))).join("; ")}</p>` : "";
  await ChatMessage.create({ speaker: { alias: "Battle" }, content: `<div class="qin-obj-news"><h3>Objectives changed (round ${round})</h3>${li(added, "Added")}${li(changed, "Changed")}${li(removed, "Removed")}${!added.length && !changed.length && !removed.length ? "<p>No changes.</p>" : ""}</div>` });
  drawObjectiveMarkers(); renderTracker(); onChange();
}
/** Everyone: the gold "Objectives changed" banner. */
export function playObjectivesChanged(news) {
  document.getElementById("qin-obj-changed")?.remove();
  const el = document.createElement("div");
  el.id = "qin-obj-changed"; el.className = "qin-obj-changed";
  const lines = (news?.text ?? []).slice(0, 3).map(t => `<div class="s">${esc(t)}</div>`).join("");
  el.innerHTML = `<div class="band"><div class="t">Objectives changed</div>${lines}</div>`;
  document.body.appendChild(el);
  try { playMoment("Condition shown", { minGap: 0 }); } catch { /* no sound */ }
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 700); }, 3600);
}
const newId = () => foundry.utils.randomID?.(8) ?? Math.random().toString(36).slice(2, 10);

/** Names for the tracker and the card: units by token id (officer's name when led), tiles by what's on them. */
function namesFor(scene) {
  const names = {};
  for (const t of scene?.tokens ?? []) names[t.id] = conditionUnitName(t);
  let tiles = null;
  const flag = scene?.getFlag?.(SYSTEM_ID, MAP_FLAG);
  try { tiles = flag ? decodeTiles(flag) : null; } catch { tiles = null; }
  const tileName = (x, y) => {
    const t = tiles?.[`${x},${y}`]; if (!t) return "";
    const ov = (t.overlays ?? []).filter(o => o !== "road").map(o => MAP_OVERLAYS[o]?.name).filter(Boolean);
    return ov.length ? ov[ov.length - 1] : (MAP_TERRAIN[t.terrain]?.name ?? "");
  };
  return { names, tileName };
}

/* ------------------------------------------------------------ the battle panel card (GM, before the battle) */

export function objectivesCardState(scene = canvas.scene) {
  const mid = midBattle(scene), o = editObjectives(scene), n = namesFor(scene);
  const live = objectivesOf(scene), liveIds = condIds(live);
  const ev = mid ? currentEval(scene, live) : null, doneIds = new Set(ev ? ev.victory.filter(r => r.done).map(r => r.id) : []);
  const row = (side, c) => {
    const T = (side === "victory" ? VICTORY_TYPES : DEFEAT_TYPES)[c.type] ?? {};
    const picking = pick && pick.condId === c.id;
    return {
      id: c.id, side, type: c.type, label: T.label ?? c.type, color: hex(T.color ?? 0x888888),
      units: T.needs === "units" ? ((c.unitIds ?? []).map(id => n.names[id] ?? "?").join(", ") || "none picked") : null,
      tile: T.needs === "tile" ? (c.x === undefined || c.x === null ? "none picked" : c.area?.length ? `${AREA_NAMES[c.areaType] ?? "Object"} (${c.area.length} squares) · ${c.x}, ${c.y}` : `${n.tileName(c.x, c.y) || "Tile"} · ${c.x}, ${c.y}`) : null,
      needsUnits: T.needs === "units", needsTile: T.needs === "tile", rounds: T.rounds ? (c.rounds ?? 1) : null,
      escape: c.type === "escape", paired: !!c.pair, pickingUnits: picking && pick.kind === "units", pickingTile: picking && pick.kind === "tile",
      isNew: mid && !liveIds.has(c.id), done: doneIds.has(c.id),
    };
  };
  return {
    victory: o.victory.map(c => row("victory", c)),
    defeat: o.defeat.map(c => row("defeat", c)),
    victoryTypes: Object.entries(VICTORY_TYPES).map(([k, v]) => ({ k, label: v.label })),
    defeatTypes: Object.entries(DEFEAT_TYPES).map(([k, v]) => ({ k, label: v.label })),
    extraction: o.extraction.length, brush: extractBrush?.mode ?? null,
    mid, dirty: mid && draftChanged(scene), round: mid ? Math.max(1, getBattle().turn?.round || 1) : null,
  };
}

export async function addCondition(side, type) {
  const o = editObjectives();
  const T = (side === "victory" ? VICTORY_TYPES : DEFEAT_TYPES)[type]; if (!T) return;
  const c = { id: newId(), type };
  if (T.needs === "units") c.unitIds = [];
  if (T.needs === "tile") { c.x = null; c.y = null; }
  if (T.rounds) c.rounds = 3;
  o[side].push(c);
  // Hold comes with its pair: the enemy seizing the same tile is a defeat
  if (type === "hold") o.defeat.push({ id: newId(), type: "tileSeized", x: null, y: null, pair: c.id });
  await saveObjectives(o);
  if (T.needs === "units") startPick(c.id, "units");
  else if (T.needs === "tile") startPick(c.id, "tile");
}

export async function removeCondition(id) {
  const o = editObjectives();
  o.victory = o.victory.filter(c => c.id !== id);
  o.defeat = o.defeat.filter(c => c.id !== id && c.pair !== id);
  if (pick?.condId === id) stopPick();
  await saveObjectives(o);
}

export async function setRounds(id, rounds) {
  const o = editObjectives();
  const c = [...o.victory, ...o.defeat].find(c => c.id === id); if (!c) return;
  c.rounds = Math.max(1, Math.round(Number(rounds) || 1));
  await saveObjectives(o);
}

/* ------------------------------------------------------------ picking units and tiles on the map */

let pick = null; // { condId, kind: "units" | "tile", listeners }

function canvasPoint(ev) {
  const view = canvas.app.view;
  return canvas.canvasCoordinatesFromClient?.({ x: ev.clientX, y: ev.clientY })
    ?? canvas.stage.worldTransform.applyInverse({ x: ev.clientX - view.getBoundingClientRect().left, y: ev.clientY - view.getBoundingClientRect().top });
}
function unitTokenAt(p) {
  return (canvas.tokens?.placeables ?? []).find(t => t.actor?.type === "unit" && p.x >= t.document.x && p.y >= t.document.y
    && p.x < t.document.x + t.w && p.y < t.document.y + t.h) ?? null;
}

export function stopPick() {
  if (pick?.listeners) {
    document.removeEventListener("pointerdown", pick.listeners.down, true);
    document.removeEventListener("keydown", pick.listeners.key, true);
    canvas.app?.view?.removeEventListener("contextmenu", pick.listeners.block, true);
    if (canvas.app?.view) canvas.app.view.style.cursor = "";
  }
  pick = null;
  onChange();
}

/** Units: click units to add or remove them (Esc, right-click or Done to finish). Tile: click one square. */
export function startPick(condId, kind) {
  if (!game.user.isGM || !canvas?.ready) return;
  if (pick?.condId === condId && pick.kind === kind) return stopPick(); // pressing it again finishes
  stopBrush(); stopPick();
  const view = canvas.app.view;
  const down = async (ev) => {
    if (ev.target !== view) return;
    ev.stopPropagation(); ev.stopImmediatePropagation(); ev.preventDefault();
    if (ev.button === 2) return stopPick();
    if (ev.button !== 0) return;
    const p = canvasPoint(ev), o = editObjectives();
    const c = [...o.victory, ...o.defeat].find(c => c.id === condId);
    if (!c) return stopPick();
    if (kind === "units") {
      const tok = unitTokenAt(p);
      if (!tok) return ui.notifications.info("Click a unit token (Esc or right-click when you're done).");
      const ids = new Set(c.unitIds ?? []);
      if (ids.has(tok.id)) ids.delete(tok.id); else ids.add(tok.id);
      c.unitIds = [...ids];
      await saveObjectives(o);
    } else {
      const size = gridSize();
      c.x = Math.floor(p.x / size); c.y = Math.floor(p.y / size);
      // a square of something bigger: the condition covers the whole object
      const obj = objectAt(canvas.scene, c.x, c.y);
      if (obj) { c.area = obj.squares; c.areaType = obj.type; [c.x, c.y] = obj.squares[0]; } else { delete c.area; delete c.areaType; }
      for (const d of o.defeat) if (d.pair === c.id) { d.x = c.x; d.y = c.y; if (c.area) { d.area = c.area; d.areaType = c.areaType; } else { delete d.area; delete d.areaType; } } // a Hold's paired defeat follows it
      await saveObjectives(o);
      stopPick();
    }
  };
  const key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); stopPick(); } };
  const block = (ev) => ev.preventDefault();
  pick = { condId, kind, listeners: { down, key, block } };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("keydown", key, true);
  view.addEventListener("contextmenu", block, true);
  view.style.cursor = "crosshair";
  ui.notifications.info(kind === "units" ? "Click units to add or remove them. Esc or right-click when you're done." : "Click the tile.");
  onChange();
}

/* ------------------------------------------------------------ extraction squares (Escape): a brush that saves as you paint */

let extractBrush = null;

function stopBrush() {
  if (extractBrush?.listeners) {
    const l = extractBrush.listeners;
    document.removeEventListener("pointerdown", l.down, true);
    document.removeEventListener("pointermove", l.move, true);
    document.removeEventListener("pointerup", l.up, true);
    document.removeEventListener("keydown", l.key, true);
    canvas.app?.view?.removeEventListener("contextmenu", l.block, true);
    if (canvas.app?.view) canvas.app.view.style.cursor = "";
  }
  extractBrush = null;
}

export function startExtractionBrush(mode) {
  if (!game.user.isGM || !canvas?.ready) return;
  if (extractBrush?.mode === mode) { stopBrush(); onChange(); return; }
  stopPick(); stopBrush();
  const view = canvas.app.view, size = gridSize();
  const tiles = new Set(editObjectives().extraction);
  let painting = false;
  const apply = (ev) => {
    const p = canvasPoint(ev), k = `${Math.floor(p.x / size)},${Math.floor(p.y / size)}`;
    if (p.x < 0 || p.y < 0) return;
    if (mode === "paint") tiles.add(k); else tiles.delete(k);
    drawObjectiveMarkers({ extraction: tiles });
  };
  const down = (ev) => {
    if (ev.target !== view) return;
    ev.stopPropagation(); ev.stopImmediatePropagation(); ev.preventDefault();
    if (ev.button === 2) { stopBrush(); onChange(); return; }
    if (ev.button !== 0) return;
    painting = true; apply(ev);
  };
  const move = (ev) => { if (painting && ev.target === view) apply(ev); };
  const up = async () => {
    if (!painting) return;
    painting = false;
    const o = editObjectives(); o.extraction = [...tiles].sort();
    await saveObjectives(o);
  };
  const key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); stopBrush(); onChange(); } };
  const block = (ev) => ev.preventDefault();
  extractBrush = { mode, listeners: { down, move, up, key, block } };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("keydown", key, true);
  view.addEventListener("contextmenu", block, true);
  view.style.cursor = "crosshair";
  ui.notifications.info(mode === "paint" ? "Paint extraction squares (pink): click or drag. Right-click or Esc to stop." : "Erase extraction squares: click or drag. Right-click or Esc to stop.");
  onChange();
}

/* ------------------------------------------------------------ markers on the map */

let markerLayer = null, groundLayer = null, hoverLabel = null, hoverSpots = [];

/** Can this user see the conditions on this scene now? (GM always; players while a battle runs there.) */
function visibleHere() {
  const scene = canvas.scene; if (!scene) return false;
  const b = getBattle();
  const inBattle = b.active && b.sceneId === scene.id && b.turn?.phase !== "setup";
  return game.user.isGM || inBattle;
}

/** Where each condition stands now (the engine's record while a battle runs, else everything open). */
function currentEval(scene, o) {
  const b = getBattle();
  if (b.active && b.sceneId === scene.id && b.objEval) return b.objEval;
  const units = (scene.tokens ?? []).filter(t => t.actor?.type === "unit").map(t => ({ id: t.id, side: t.actor.system.side, status: t.actor.system.status }));
  return evaluateObjectives(o, units, b.active && b.sceneId === scene.id ? (b.objState ?? freshObjState()) : freshObjState(),
    { burnt: b.siege?.burnt ?? {}, fires: b.siege?.fires ?? {} });
}

/** An outline with corner brackets reaching just past the tile. */
function drawMark(g, x, y, color, size) {
  const X = x * size, Y = y * size, i = size * 0.04, W = size - 2 * i;
  g.lineStyle(size * 0.1, 0x000000, 0.35).drawRect(X + i, Y + i, W, W);
  g.lineStyle(size * 0.05, color, 1).drawRect(X + i, Y + i, W, W);
  // corner brackets reaching just past the tile, so the target reads from a distance
  const L = size * 0.22, o = -size * 0.055, bw = size * 0.045;
  const corners = [[X + o, Y + o, 1, 1], [X + size - o, Y + o, -1, 1], [X + o, Y + size - o, 1, -1], [X + size - o, Y + size - o, -1, -1]];
  for (const [w, c, a] of [[bw + size * 0.03, 0x000000, 0.4], [bw, color, 1]]) {
    g.lineStyle({ width: w, color: c, alpha: a, cap: "square", join: "miter" });
    for (const [px, py, dx, dy] of corners) g.moveTo(px + dx * L, py).lineTo(px, py).lineTo(px, py + dy * L);
  }
}

/** The same mark around a whole object: its outline, with corner brackets at the corners of the space it takes. */
function drawAreaMark(g, sq, color, size) {
  const set = new Set(sq.map(([x, y]) => x + "," + y)), has = (x, y) => set.has(x + "," + y), i = size * 0.04;
  const xs = sq.map(q => q[0]), ys = sq.map(q => q[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs) + 1, y1 = Math.max(...ys) + 1;
  const edges = [];
  for (const [x, y] of sq) {
    if (!has(x, y - 1)) edges.push([x * size, y * size + i, (x + 1) * size, y * size + i]);
    if (!has(x, y + 1)) edges.push([x * size, (y + 1) * size - i, (x + 1) * size, (y + 1) * size - i]);
    if (!has(x - 1, y)) edges.push([x * size + i, y * size, x * size + i, (y + 1) * size]);
    if (!has(x + 1, y)) edges.push([(x + 1) * size - i, y * size, (x + 1) * size - i, (y + 1) * size]);
  }
  for (const [w, c, a] of [[size * 0.1, 0x000000, 0.35], [size * 0.05, color, 1]]) { g.lineStyle(w, c, a); for (const [ax, ay, bx, by] of edges) g.moveTo(ax, ay).lineTo(bx, by); }
  const L = size * 0.22, o = -size * 0.055, bw = size * 0.045, X0 = x0 * size, Y0 = y0 * size, X1 = x1 * size, Y1 = y1 * size;
  const corners = [[X0 + o, Y0 + o, 1, 1], [X1 - o, Y0 + o, -1, 1], [X0 + o, Y1 - o, 1, -1], [X1 - o, Y1 - o, -1, -1]];
  for (const [w, c, a] of [[bw + size * 0.03, 0x000000, 0.4], [bw, color, 1]]) {
    g.lineStyle({ width: w, color: c, alpha: a, cap: "square", join: "miter" });
    for (const [px, py, dx, dy] of corners) g.moveTo(px + dx * L, py).lineTo(px, py).lineTo(px, py + dy * L);
  }
}

export function drawObjectiveMarkers({ extraction = null } = {}) {
  for (const l of [markerLayer, groundLayer]) if (l && !l.destroyed) l.destroy({ children: true });
  markerLayer = groundLayer = null; hoverSpots = [];
  clearHoverLabel();
  if (!canvas?.ready || !visibleHere()) return;
  const scene = canvas.scene, o = objectivesOf(scene), size = gridSize();
  const ev = currentEval(scene, o), n = namesFor(scene);
  const open = new Map([...ev.victory.map(r => [r.id, !r.done && !r.failed]), ...ev.defeat.map(r => [r.id, !r.triggered])]);
  // extraction squares: pink, on the ground under the units
  const ext = extraction ?? new Set(o.extraction);
  if (ext.size) {
    const g = new PIXI.Graphics(); g.eventMode = "none";
    g.beginFill(EXTRACT.fill, 0.45); for (const k of ext) { const [x, y] = k.split(",").map(Number); g.drawRect(x * size, y * size, size, size); } g.endFill();
    const w = Math.max(1.5, size * 0.03);
    g.lineStyle(w * 2, EXTRACT.shadow, 0.35); for (const k of ext) { const [x, y] = k.split(",").map(Number); g.drawRect(x * size + w, y * size + w, size - 2 * w, size - 2 * w); }
    g.lineStyle(w, EXTRACT.line, 1); for (const k of ext) { const [x, y] = k.split(",").map(Number); g.drawRect(x * size + w, y * size + w, size - 2 * w, size - 2 * w); }
    groundLayer = new PIXI.Container(); groundLayer.eventMode = "none"; groundLayer.addChild(g);
    const parent = canvas.tokens ?? canvas.interface ?? canvas.stage;
    parent.addChildAt?.(groundLayer, 0) ?? parent.addChild(groundLayer);
    for (const k of ext) { const [x, y] = k.split(",").map(Number); hoverSpots.push({ x, y, side: "v", verb: "Escape", what: "Extraction", color: EXTRACT.fill }); }
  }
  // outlines with inward arrows: tiles and units still to deal with
  const g = new PIXI.Graphics(); g.eventMode = "none";
  const unitPos = (id) => { const t = scene.tokens.get(id); return t && !t.hidden ? { x: Math.round(t.x / size), y: Math.round(t.y / size) } : null; };
  const mark = (x, y, color, spot) => { drawMark(g, x, y, color, size); hoverSpots.push({ x, y, color, ...spot }); };
  const markArea = (sq, color, spot) => { drawAreaMark(g, sq, color, size); for (const [x, y] of sq) hoverSpots.push({ x, y, color, ...spot }); };
  for (const [side, list, types] of [["v", o.victory, VICTORY_TYPES], ["d", o.defeat, DEFEAT_TYPES]]) {
    for (const c of list) {
      if (!open.get(c.id)) continue;
      const T = types[c.type]; if (!T) continue;
      const spot = { side, verb: VERB[c.type], what: tourWords(c, scene) };
      if (c.type === "escape") continue; // escapers are shown by the pink squares they head for
      if (c.pair) continue;                // a Hold's paired defeat shares the Hold's grey marker
      if (T.needs === "tile" && c.x !== null && c.x !== undefined) { if (c.area?.length) markArea(c.area, T.color, spot); else mark(c.x, c.y, T.color, spot); }
      if (T.needs === "units") for (const id of c.unitIds ?? []) { const p = unitPos(id); if (p) mark(p.x, p.y, T.color, spot); }
    }
  }
  markerLayer = new PIXI.Container(); markerLayer.eventMode = "none"; markerLayer.addChild(g);
  (canvas.interface ?? canvas.stage).addChild(markerLayer);
}

function clearHoverLabel() { hoverLabel?.remove(); hoverLabel = null; }
/** Hovering a marked square shows the same card as the tour, a little smaller. */
function onHover(ev) {
  if (!canvas?.ready || !hoverSpots.length || tour || ev.target !== canvas.app.view) { if (hoverLabel) clearHoverLabel(); return; }
  const size = gridSize(), p = canvasPoint(ev), x = Math.floor(p.x / size), y = Math.floor(p.y / size);
  const here = hoverSpots.filter(s => s.x === x && s.y === y);
  const seen = new Set(), entries = here.filter(e => { const k = e.verb + "|" + e.what; if (seen.has(k)) return false; seen.add(k); return true; });
  const key = `${x},${y}|` + entries.map(e => e.verb + e.what).join("/");
  if (hoverLabel?.dataset.key === key) return;
  clearHoverLabel();
  if (!entries.length) return;
  const card = makeCard(entries, "qin-hover-card");
  card.dataset.key = key;
  placeCard(card, { cx: (x + 0.5) * size, top: y * size, bottom: (y + 1) * size });
  hoverLabel = card;
}

/** A dark card with the verb (in the condition's colour) and its target; blue edge for victory, red for defeat. */
function makeCard(entries, cls) {
  const hex6 = (n) => "#" + n.toString(16).padStart(6, "0");
  const card = document.createElement("div");
  card.className = `qin-tour-card ${cls} ${entries[0].side === "v" ? "v" : "d"}`;
  card.innerHTML = entries.map(e => `<b style="color:${hex6(e.color === 0xb4b8bd ? 0xd9dce0 : e.color)}">${esc(e.verb)}</b><span>${esc(e.what)}</span>`).join("");
  document.body.appendChild(card);
  return card;
}
/** Put a card centred above a target (or below it when there's no room above), kept on screen. */
function placeCard(card, tg) {
  const k = uiScale(), w = card.offsetWidth * k, h = card.offsetHeight * k, above = toScreen(tg.cx, tg.top), below = toScreen(tg.cx, tg.bottom); // drawn at the screen scale
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, above.x - w / 2));
  const top = above.y - h - 8 >= 8 ? above.y - h - 8 : Math.min(window.innerHeight - h - 8, below.y + 8);
  card.style.left = `${left}px`; card.style.top = `${top}px`;
}

/* ------------------------------------------------------------ the tracker (top right, left of the sidebar) */

let trackerEl = null;

/** The right-hand UI (sidebar tabs and the open sidebar panel): the tracker sits just left of whatever is showing. */
function rightUI() {
  return ["sidebar", "sidebar-tabs", "sidebar-content"].map(id => document.getElementById(id)).concat(ui.sidebar?.element ?? []).filter(Boolean);
}
function placeTracker() {
  if (!trackerEl) return;
  let left = window.innerWidth;
  for (const el of rightUI()) {
    const r = el.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0 && r.left > window.innerWidth / 3) left = Math.min(left, r.left);
  }
  trackerEl.style.right = `${Math.max(8, window.innerWidth - left + 8)}px`;
}
/** Follow the sidebar as it opens, closes and animates (its width changes frame by frame). */
let sidebarWatch = null;
function watchSidebar() {
  if (sidebarWatch || typeof ResizeObserver === "undefined") return;
  let queued = false;
  sidebarWatch = new ResizeObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; placeTracker(); }); });
  for (const el of rightUI()) sidebarWatch.observe(el);
  document.addEventListener("transitionend", (ev) => { if (rightUI().some(el => el.contains(ev.target))) placeTracker(); });
}

export function renderTracker() {
  const b = getBattle(), scene = canvas?.scene;
  const show = !!scene && b.active && b.sceneId === scene.id && b.turn?.phase !== "setup";
  if (!show) { trackerEl?.remove(); trackerEl = null; return; }
  const o = objectivesOf(scene), ev = currentEval(scene, o), n = namesFor(scene);
  const byId = new Map([...o.victory, ...o.defeat].map(c => [c.id, c]));
  const status = (r) => {
    if (r.done) return `<i class="fa-solid fa-check"></i>`;
    if (r.failed) return `<i class="fa-solid fa-xmark"></i>`;
    if (r.type === "hold") return `<span class="qin-obj-pips">${Array.from({ length: r.of }, (_, i) => `<b class="${i < r.n ? "f" : ""}"></b>`).join("")}</span> ${r.n} / ${r.of}`;
    if (r.type === "survive" || r.type === "turnLimit") return `Round ${Math.min((r.n ?? 0) + 1, r.of)} / ${r.of}`;
    if (r.of) return `${r.n} / ${r.of}`;
    return r.note ? esc(r.note) : "—";
  };
  const timer = (r, color) => (r.type === "survive" || r.type === "turnLimit") && r.of ? `<span class="qin-obj-timer"><i style="width:${Math.min(100, 100 * (r.n ?? 0) / r.of)}%;background:${color}"></i></span>` : "";
  const news = scene.getFlag(SYSTEM_ID, NEWS_FLAG), rnd = b.turn?.round ?? 0;
  const fresh = new Set(news && rnd <= (news.round ?? 0) + 1 ? news.added ?? [] : []); // marked NEW until the next round ends
  const line = (r, types, cls = "") => {
    const c = byId.get(r.id) ?? { type: r.type };
    if (fresh.has(r.id)) cls += " new";
    const T = types[r.type], color = hex(T?.color ?? 0x8a8578);
    const state = r.done ? "done" : r.failed ? "failed" : r.triggered ? "triggered" : "";
    const go = targetOf(c, scene) ? ` data-locate="${esc(r.id)}" title="Show on the map"` : "";
    return `<li class="${state} ${cls}"${go}><span class="qin-obj-sw" style="border-color:${color}${r.done ? `;background:${color}` : ""}"></span><span>${esc(describe(c, n))}</span><span class="qin-obj-st">${r.always ? "always" : status(r)}</span>${timer(r, color)}</li>`;
  };
  const v = ev.victory.map(r => line(r, VICTORY_TYPES)).join("");
  const d = ev.defeat.filter(r => !(r.pair && ev.victory.some(x => x.id === r.pair))).map(r => line(r, DEFEAT_TYPES, r.always ? "always" : "")).join("");
  const html = `${ev.victory.length ? `<section class="v"><h4>Victory <small>${ev.victory.length > 1 ? "complete all" : ""}</small></h4><ul>${v}</ul></section>` : ""}
    <section class="d"><h4>Defeat <small>any one</small></h4><ul>${d}</ul></section>`;
  if (!trackerEl) {
    trackerEl = document.createElement("div");
    trackerEl.id = "qin-objectives";
    trackerEl.className = "qin-obj-tracker";
    trackerEl.addEventListener("click", (ev) => { const li = ev.target.closest("[data-locate]"); if (li) locate(li.dataset.locate); });
    document.body.appendChild(trackerEl);
  }
  trackerEl.innerHTML = html;
  placeTracker();
}

/* ------------------------------------------------------------ Victory / Defeat banner */

let lastOutcome = null, lastIntro = null;

export function playOutcome(result) {
  document.getElementById("qin-outcome")?.remove();
  const el = document.createElement("div");
  el.id = "qin-outcome";
  const kind = { victory: ["win", "Victory"], defeat: ["lose", "Defeat"], stalemate: ["draw", "Stalemate"] }[result] ?? ["lose", "Defeat"];
  el.className = `qin-outcome ${kind[0]} ${BAND_STYLE}`;
  el.innerHTML = `<div class="dim"></div><div class="band"><div class="half l"></div><div class="half r"></div></div><div class="word">${kind[1]}</div>`;
  document.body.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 700); }, 3600);
}

/** Battle changed: redraw, and play the banner once when the battle has just been decided. */
export function refreshObjectives() {
  drawObjectiveMarkers(); renderTracker();
  const out = getBattle().outcome ?? null, key = out ? `${out.result}@${out.at}` : null;
  if (key && key !== lastOutcome) playOutcome(out.result);
  lastOutcome = key;
  const b = getBattle(), intro = b.introAt ?? null;
  if (intro && intro !== lastIntro && b.active && b.sceneId === canvas?.scene?.id && b.turn?.phase === "tactics") playTour();
  lastIntro = intro;
}

export function registerObjectives() {
  Hooks.once("ready", () => { const b = getBattle(), out = b.outcome; lastOutcome = out ? `${out.result}@${out.at}` : null; lastIntro = b.introAt ?? null; }); // no replay on reload
  Hooks.on("canvasReady", () => { stopPick(); stopBrush(); drawObjectiveMarkers(); renderTracker(); });
  Hooks.on("updateScene", (scene, change) => {
    if (scene.id === canvas.scene?.id && foundry.utils.hasProperty(change, `flags.${SYSTEM_ID}`)) { drawObjectiveMarkers(); renderTracker(); }
    const news = foundry.utils.getProperty(change, `flags.${SYSTEM_ID}.${NEWS_FLAG}`);
    if (news && scene.id === canvas.scene?.id && midBattle(scene)) playObjectivesChanged(news); // objectives changed mid-battle
  });
  Hooks.on("updateToken", (doc, change) => { if (doc.parent?.id === canvas.scene?.id && ("x" in change || "y" in change || "hidden" in change)) drawObjectiveMarkers(); });
  Hooks.on("updateActor", (actor, change) => { // a unit's officer changed: conditions show the officer's name
    if (actor.type === "unit" && foundry.utils.hasProperty(change, "system.officer")) { drawObjectiveMarkers(); renderTracker(); }
  });
  Hooks.on("collapseSidebar", () => { placeTracker(); setTimeout(placeTracker, 50); setTimeout(placeTracker, 400); });
  Hooks.on("changeSidebarTab", () => setTimeout(placeTracker, 0));
  Hooks.once("ready", () => watchSidebar());
  Hooks.on("canvasPan", () => clearHoverLabel());
  window.addEventListener("resize", () => placeTracker());
  document.addEventListener("pointermove", onHover);
}

/* ------------------------------------------------------------ where a condition is, the tour at the start, and jumping there from the tracker */

const VERB = { routUnit: "Rout", routAll: "Rout", seize: "Seize", burn: "Burn", hold: "Hold", survive: "Survive", escape: "Escape",
  unitRouted: "Protect", tileSeized: "Defend", turnLimit: "Time limit" };

/** The squares a condition points at (null for conditions without a place on the map). */
function targetOf(c, scene = canvas.scene) {
  if (!c || !scene) return null;
  const size = gridSize();
  const T = VICTORY_TYPES[c.type] ?? DEFEAT_TYPES[c.type];
  if (!T) return null;
  let squares = [];
  if (c.type === "escape") squares = objectivesOf(scene).extraction.map(k => k.split(",").map(Number));
  else if (T.needs === "tile" && c.x !== null && c.x !== undefined) squares = areaOf(c).map(([x, y]) => [x, y]);
  else if (T.needs === "units") for (const id of c.unitIds ?? []) {
    const t = scene.tokens.get(id);
    if (t && (!t.hidden || game.user.isGM)) squares.push([Math.round(t.x / size), Math.round(t.y / size)]);
  }
  if (!squares.length) return null;
  const xs = squares.map(q => q[0]), ys = squares.map(q => q[1]);
  return { squares, color: T.color, escape: c.type === "escape",
    cx: (Math.min(...xs) + Math.max(...xs) + 1) / 2 * size, cy: (Math.min(...ys) + Math.max(...ys) + 1) / 2 * size,
    top: Math.min(...ys) * size, bottom: (Math.max(...ys) + 1) * size };
}

/** What the tour card or strip says: the verb, then what it's about. */
function tourWords(c, scene) {
  const n = namesFor(scene);
  const units = (ids) => (ids ?? []).map(id => n.names[id] ?? "a unit").join(", ");
  const tile = () => n.tileName(c.x, c.y) || "Tile";
  const rounds = (k) => `${k} round${k === 1 ? "" : "s"}`, Rounds = (k) => `${k} Round${k === 1 ? "" : "s"}`;
  switch (c.type) {
    case "routUnit": case "unitRouted": return units(c.unitIds);
    case "routAll": return "all enemy units";
    case "seize": case "burn": case "tileSeized": return tile();
    case "hold": return `${tile()} for ${rounds(c.rounds ?? 1)}`;
    case "survive": return Rounds(c.rounds ?? 1);
    case "escape": return units(c.unitIds) || "to the pink squares";
    case "turnLimit": return Rounds(c.rounds ?? 1);
  }
  return "";
}

/** Flash a target's outline on the map for `ms`. Returns a function that removes it early. */
function flashTarget(tg, ms) {
  const size = gridSize(), g = new PIXI.Graphics(); g.eventMode = "none";
  if (tg.escape) { g.lineStyle(size * 0.08, 0xffffff, 1); for (const [x, y] of tg.squares) g.drawRect(x * size + size * 0.04, y * size + size * 0.04, size * 0.92, size * 0.92); }
  else for (const [x, y] of tg.squares) drawMark(g, x, y, tg.color, size);
  (canvas.interface ?? canvas.stage).addChild(g);
  const t0 = performance.now();
  const tick = () => { const k = (performance.now() - t0) / 1000; g.alpha = 0.15 + 0.85 * Math.abs(Math.cos(k * Math.PI * 2.2)); };
  canvas.app.ticker.add(tick);
  let done = false;
  const stop = () => { if (done) return; done = true; canvas.app.ticker.remove(tick); if (!g.destroyed) g.destroy(); };
  setTimeout(stop, ms);
  return stop;
}

/** Screen position of a canvas point. */
function toScreen(x, y) {
  const c = canvas.clientCoordinatesFromCanvas?.({ x, y });
  if (c && Number.isFinite(c.x)) return { x: c.x, y: c.y };
  const r = canvas.app.view.getBoundingClientRect(), p = canvas.stage.worldTransform.apply({ x, y });
  return { x: r.left + p.x, y: r.top + p.y };
}

const sleep = (ms, tour) => new Promise(res => { const t = setTimeout(res, ms); tour?.timers.push([t, res]); });
let tour = null;

function endTour() {
  if (!tour) return;
  const t = tour; tour = null; t.cancelled = true;
  for (const [h, res] of t.timers) { clearTimeout(h); res(); }
  t.stopFlash?.();
  for (const el of t.els) el.remove();
  document.removeEventListener("keydown", t.key, true);
}

/** The start-of-battle tour: the camera visits every condition with a place on the map (the outline flashes and a card
 *  says what to do there), then the conditions without one show as a strip across the middle. Esc or Skip ends it. */
export async function playTour() {
  if (!canvas?.ready || !visibleHere()) return;
  endTour();
  const scene = canvas.scene, o = objectivesOf(scene);
  const stops = [], strips = [];
  for (const [side, list] of [["v", o.victory], ["d", o.defeat.filter(d => !d.pair)]]) for (const c of list) {
    const tg = targetOf(c, scene);
    if (tg) stops.push({ side, c, tg });
    else if (["routAll", "survive", "turnLimit"].includes(c.type)) strips.push({ side, c });
  }
  strips.sort((a, b) => (a.side === b.side ? 0 : a.side === "v" ? -1 : 1));
  if (!stops.length && !strips.length) return;
  const t = tour = { cancelled: false, timers: [], els: [], stopFlash: null };
  const skip = document.createElement("button");
  skip.type = "button"; skip.className = "qin-tour-skip"; skip.innerHTML = `Skip <kbd>Esc</kbd>`;
  skip.addEventListener("click", endTour);
  document.body.appendChild(skip); t.els.push(skip);
  t.key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); endTour(); } };
  document.addEventListener("keydown", t.key, true);
  const home = { x: canvas.stage.pivot.x, y: canvas.stage.pivot.y, scale: canvas.stage.scale.x };
  for (const s of stops) {
    if (t.cancelled) return;
    await canvas.animatePan({ x: s.tg.cx, y: s.tg.cy, duration: 550 });
    if (t.cancelled) return;
    t.stopFlash = flashTarget(s.tg, 1500);
    const card = makeCard([{ side: s.side, verb: VERB[s.c.type], what: tourWords(s.c, scene), color: s.tg.color }], "qin-tour-big");
    t.els.push(card);
    placeCard(card, s.tg);
    playMoment("Condition shown", { minGap: 0 });
    await sleep(1500, t);
    card.remove();
  }
  if (t.cancelled) return;
  if (stops.length) await canvas.animatePan({ ...home, duration: 550 });
  for (const s of strips) {
    if (t.cancelled) return;
    const strip = document.createElement("div");
    strip.className = `qin-tour-strip ${s.side === "v" ? "v" : "d"}`;
    strip.innerHTML = `<b>${VERB[s.c.type]}</b><span>${esc(tourWords(s.c, scene))}</span>`;
    document.body.appendChild(strip); t.els.push(strip);
    playMoment("Condition shown", { minGap: 0 });
    await sleep(2100, t);
    strip.remove();
    await sleep(100, t);
  }
  endTour();
}

/** Tracker click: move your own camera to the condition and flash it once. */
async function locate(id) {
  const scene = canvas?.scene; if (!scene) return;
  const o = objectivesOf(scene), c = [...o.victory, ...o.defeat].find(x => x.id === id);
  const tg = targetOf(c, scene); if (!tg) return;
  await canvas.animatePan({ x: tg.cx, y: tg.cy, duration: 400 });
  flashTarget(tg, 1300);
}

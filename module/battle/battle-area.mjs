// Battle area (David, 2026-12-14): the GM drags a rectangle on the scene to set where the battle happens.
//   - Only units inside it take part: buildState leaves the rest out (they can't act or be attacked, the AI doesn't see
//     them), and reinforcements count only if they wait inside it. The engine treats the area's edge as the map edge
//     (state.area, engine inBounds), so nothing moves, shoots or routes past it.
//   - Players see only the area: black outside it (the GM sees it dimmed), and every token outside it is hidden
//     from them (document hidden, flagged areaHidden so only those are shown again).
//   - Setting a new area keeps the old ones revealed to players (terrain only: tokens there stay hidden unless inside
//     the current area). "Reveal the whole map" lifts the black and shows every token; "Hide outside the area"
//     puts it back. "Clear area" goes back to the whole scene (no area, nothing hidden).
// Scene flags: battleArea {x, y, w, h} (squares), areaSeen [{x, y, w, h}], areaRevealAll (bool).
import { SYSTEM_ID } from "../config.mjs";

export const AREA_FLAG = "battleArea", SEEN_FLAG = "areaSeen", ALL_FLAG = "areaRevealAll", HIDDEN_FLAG = "areaHidden";
const GOLD = 0xf0c850;

const rect = (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0 ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) } : null;
/** The scene's battle area as {x, y, w, h} in squares, or null (the whole scene). */
export const areaRect = (scene) => rect(scene?.getFlag?.(SYSTEM_ID, AREA_FLAG));
/** The area as the engine wants it: inclusive square bounds, or null. */
export function engineArea(scene) {
  const r = areaRect(scene);
  return r ? { x0: r.x, y0: r.y, x1: r.x + r.w - 1, y1: r.y + r.h - 1 } : null;
}
export const inRect = (r, x, y) => !r || (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h);
/** The square a token stands on (as the battle reads it). */
export function tokenSquare(tok, scene = tok?.parent) { const size = scene?.grid?.size ?? 100; return { x: Math.round(tok.x / size), y: Math.round(tok.y / size) }; }
/** Is this token inside the scene's battle area? (true when there's no area) */
export function tokenInArea(tok, scene = tok?.parent) { const r = areaRect(scene); if (!r) return true; const p = tokenSquare(tok, scene); return inRect(r, p.x, p.y); }

const isLeadGM = () => game.user.isGM && (game.users.activeGM ? game.users.activeGM === game.user : true);

// ---------------------------------------------------------------- tokens outside the area: hidden from players
/** Hide tokens outside the area (and show again those we hid that are now inside, or everything when revealed). Lead GM only. */
export async function syncAreaTokens(scene = canvas?.scene) {
  if (!scene || !isLeadGM()) return;
  const r = areaRect(scene), all = !!scene.getFlag(SYSTEM_ID, ALL_FLAG), updates = [];
  for (const t of scene.tokens) {
    const ours = !!t.getFlag?.(SYSTEM_ID, HIDDEN_FLAG), p = tokenSquare(t, scene);
    const out = !!r && !all && !inRect(r, p.x, p.y);
    if (out && !t.hidden) updates.push({ _id: t.id, hidden: true, [`flags.${SYSTEM_ID}.${HIDDEN_FLAG}`]: true });
    else if (!out && ours) updates.push({ _id: t.id, [`flags.${SYSTEM_ID}.${HIDDEN_FLAG}`]: false, ...(t.getFlag?.(SYSTEM_ID, "stealthHidden") ? {} : { hidden: false }) });
  }
  if (updates.length) await scene.updateEmbeddedDocuments("Token", updates, { qinBattle: true });
}

// ---------------------------------------------------------------- the GM's buttons
const battleRunsOn = async (scene) => { const { getBattle } = await import("./adapter.mjs"); const b = getBattle(); return b.active && b.sceneId === scene.id && b.turn?.phase !== "setup"; };

/** Save a new area (squares). The old one stays revealed to players. */
export async function setArea(r, scene = canvas?.scene) {
  r = rect(r); if (!scene || !r || !game.user.isGM) return;
  if (await battleRunsOn(scene)) return ui.notifications.warn("Set the battle area before the battle starts (or once it's over).");
  const old = areaRect(scene), seen = (scene.getFlag(SYSTEM_ID, SEEN_FLAG) ?? []).map(rect).filter(Boolean);
  if (old && !seen.some(s => s.x === old.x && s.y === old.y && s.w === old.w && s.h === old.h)) seen.push(old);
  await scene.update({ [`flags.${SYSTEM_ID}.${AREA_FLAG}`]: r, [`flags.${SYSTEM_ID}.${SEEN_FLAG}`]: seen, [`flags.${SYSTEM_ID}.${ALL_FLAG}`]: false });
  await syncAreaTokens(scene);
}
/** Back to the whole scene: no area, nothing hidden by it. */
export async function clearArea(scene = canvas?.scene) {
  if (!scene || !game.user.isGM) return;
  if (await battleRunsOn(scene)) return ui.notifications.warn("The battle is running: clear the area once it's over.");
  await scene.update({ [`flags.${SYSTEM_ID}.-=${AREA_FLAG}`]: null, [`flags.${SYSTEM_ID}.-=${SEEN_FLAG}`]: null, [`flags.${SYSTEM_ID}.-=${ALL_FLAG}`]: null });
  await syncAreaTokens(scene);
}
/** Players see the whole map (and every token) — or, off, only the area again (the areas seen before are forgotten). */
export async function revealAll(on, scene = canvas?.scene) {
  if (!scene || !game.user.isGM) return;
  await scene.update({ [`flags.${SYSTEM_ID}.${ALL_FLAG}`]: !!on, ...(on ? {} : { [`flags.${SYSTEM_ID}.${SEEN_FLAG}`]: [] }) });
  await syncAreaTokens(scene);
}

/** For the battle panel's card. */
export function areaCardState(scene = canvas?.scene) {
  if (!scene) return null;
  const r = areaRect(scene), all = !!scene.getFlag(SYSTEM_ID, ALL_FLAG);
  const card = { set: !!r, all, w: r?.w, h: r?.h, picking: !!picking, seen: (scene.getFlag(SYSTEM_ID, SEEN_FLAG) ?? []).length };
  if (!r) return card;
  let pin = 0, ein = 0, outside = 0, rzOut = 0;
  for (const t of scene.tokens) {
    if (t.actor?.type !== "unit") continue;
    const p = tokenSquare(t, scene), inside = inRect(r, p.x, p.y);
    if (t.getFlag?.(SYSTEM_ID, "reinforce") && !t.getFlag?.(SYSTEM_ID, "arrived")) { if (!inside) rzOut++; continue; }
    if (!inside) outside++; else if (t.actor.system?.side === "enemy") ein++; else pin++;
  }
  const obj = scene.getFlag(SYSTEM_ID, "objectives") ?? {};
  const objOut = [...(obj.victory ?? []), ...(obj.defeat ?? [])].filter(c => Number.isFinite(c?.x) && Number.isFinite(c?.y) && !inRect(r, c.x, c.y)).length;
  return { ...card, pin, ein, outside, rzOut, objOut };
}

// ---------------------------------------------------------------- dragging the rectangle
let picking = null;
export function stopAreaPick() {
  if (!picking) return;
  const { view, down, move, up, key, block, g } = picking;
  document.removeEventListener("pointerdown", down, true); document.removeEventListener("pointermove", move, true);
  document.removeEventListener("pointerup", up, true); document.removeEventListener("keydown", key, true);
  view.removeEventListener("contextmenu", block, true);
  if (g && !g.destroyed) g.destroy();
  picking = null;
  refreshPanel();
}
const refreshPanel = () => import("./battle.mjs").then(m => m.BattlePanel?.refresh?.()).catch(() => {});

/** Drag a rectangle on the map; letting go saves it as the battle area. Right-click or Esc cancels. */
export function startAreaPick() {
  stopAreaPick();
  if (!canvas?.ready || !game.user.isGM) return;
  const size = canvas.grid.size, view = canvas.app.view;
  const g = new PIXI.Graphics(); g.eventMode = "none"; (canvas.interface ?? canvas.stage).addChild(g);
  const toSq = (ev) => { const p = canvas.canvasCoordinatesFromClient?.({ x: ev.clientX, y: ev.clientY }) ?? canvas.stage.worldTransform.applyInverse({ x: ev.clientX - view.getBoundingClientRect().left, y: ev.clientY - view.getBoundingClientRect().top }); return { x: Math.floor(p.x / size), y: Math.floor(p.y / size) }; };
  let a = null, b = null;
  const box = () => a && b ? { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 } : null;
  const draw = () => {
    g.clear(); const r = box(); if (!r) return;
    g.lineStyle(0).beginFill(GOLD, 0.12).drawRect(r.x * size, r.y * size, r.w * size, r.h * size).endFill();
    g.lineStyle(Math.max(3, size * 0.05), GOLD, 0.95).drawRect(r.x * size, r.y * size, r.w * size, r.h * size);
  };
  const down = (ev) => {
    if (ev.target !== view) return;
    ev.stopPropagation(); ev.stopImmediatePropagation(); ev.preventDefault();
    if (ev.button === 2) return stopAreaPick();
    if (ev.button !== 0) return;
    a = b = toSq(ev); draw();
  };
  const move = (ev) => { if (!a) return; ev.stopPropagation(); b = toSq(ev); draw(); };
  const up = async (ev) => {
    if (!a) return;
    ev.stopPropagation(); ev.stopImmediatePropagation(); ev.preventDefault();
    b = toSq(ev); const r = box(); stopAreaPick();
    if (r) await setArea(r);
  };
  const key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); stopAreaPick(); } };
  const block = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  picking = { view, down, move, up, key, block, g };
  document.addEventListener("pointerdown", down, true); document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true); document.addEventListener("keydown", key, true);
  view.addEventListener("contextmenu", block, true);
  refreshPanel();
  ui.notifications.info("Drag a rectangle on the map for the battle area. Right-click or Esc to cancel.");
}

// ---------------------------------------------------------------- the dark outside the area
let layer = null;
function clearLayer() { if (layer && !layer.destroyed) layer.destroy({ children: true }); layer = null; }
/** Black (players) or dim (GM) over everything outside the area and the areas seen before. */
export function drawArea() {
  clearLayer();
  const scene = canvas?.scene; if (!canvas?.ready || !scene) return;
  const r = areaRect(scene); if (!r) return;
  const gm = game.user.isGM, all = !!scene.getFlag(SYSTEM_ID, ALL_FLAG);
  if (all && !gm) return;
  const size = scene.grid.size, d = canvas.dimensions, holes = [r, ...(all ? [] : (scene.getFlag(SYSTEM_ID, SEEN_FLAG) ?? []).map(rect).filter(Boolean))];
  const g = new PIXI.Graphics(); g.eventMode = "none";
  const W = d.width, H = d.height;
  g.beginFill(0x000000, gm ? (all ? 0 : 0.45) : 1).drawRect(0, 0, W, H);
  for (const h of holes) g.beginHole().drawRect(h.x * size, h.y * size, h.w * size, h.h * size).endHole();
  g.endFill();
  if (gm) g.lineStyle(Math.max(2, size * 0.04), GOLD, 0.9).drawRect(r.x * size, r.y * size, r.w * size, r.h * size);
  layer = new PIXI.Container(); layer.eventMode = "none"; layer.addChild(g);
  if (gm) (canvas.tokens ?? canvas.stage).addChildAt?.(layer, 0) ?? canvas.stage.addChild(layer); // under the units: the GM still sees and moves them
  else (canvas.interface ?? canvas.stage).addChild(layer); // over everything: nothing shows through
}

export function registerBattleArea() {
  Hooks.on("canvasReady", () => drawArea());
  Hooks.on("canvasTearDown", () => { clearLayer(); stopAreaPick(); });
  Hooks.on("updateScene", (scene, change) => {
    if (scene.id !== canvas?.scene?.id) return;
    const f = change?.flags?.[SYSTEM_ID];
    if (f && (AREA_FLAG in f || SEEN_FLAG in f || ALL_FLAG in f || `-=${AREA_FLAG}` in f)) { drawArea(); refreshPanel(); }
  });
  // a token moved into or out of the area, or a new one put down: hide or show it for the players
  const one = (tok) => { const sc = tok.parent; if (sc && areaRect(sc)) syncAreaTokens(sc).catch(e => console.warn("Qin | battle area", e)); };
  Hooks.on("createToken", (tok) => { if (isLeadGM()) one(tok); });
  Hooks.on("updateToken", (tok, change, opts) => { if (isLeadGM() && !opts?.qinBattle && ("x" in change || "y" in change)) one(tok); });
}

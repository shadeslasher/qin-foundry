// Fog of war on the map (David, 2026-11-30). While a battle runs on a scene with fog of war switched on, the
// squares the players' side can't see are shaded: for players at about 57%, for the GM lightly, so the GM sees
// what the players don't. Trees and rocks that spill out of an unseen forest or mountain square are shaded with it
// (maprender.mjs fogOwners); without the map generator the shading follows the squares. The rules are in engine.mjs
// (fogSees); unseen enemy tokens are hidden by the adapter like hiding units.
import { SYSTEM_ID } from "../config.mjs";
import * as E from "./engine.mjs";
import { getBattle, buildState } from "./adapter.mjs";
import { fogOwners } from "./maprender.mjs";

export const FOG_FLAG = "fogOfWar";
const PLAYER_ALPHA = 145, GM_ALPHA = 85, TINT = [8, 10, 18];
let layer = null, timer = null, run = 0, lastKey = null;
const ownersReady = new Map(); // scene id -> owner map once worked out (or a promise while it is being worked out)

export const fogOnScene = (scene = canvas.scene) => !!scene?.getFlag?.(SYSTEM_ID, FOG_FLAG);
function fogShown() {
  const scene = canvas.scene, b = getBattle();
  return !!(scene && fogOnScene(scene) && b.active && b.sceneId === scene.id);
}

function clear() { if (layer && !layer.destroyed) layer.destroy({ children: true, texture: true, baseTexture: true }); layer = null; lastKey = null; }

/** Redraw the fog (soon: several changes at once make one redraw). */
export function drawFog() { clearTimeout(timer); timer = setTimeout(() => drawNow().catch(e => console.warn("Qin | fog", e)), 60); }

async function drawNow() {
  const mine = ++run;
  if (!canvas?.ready || !fogShown()) { clear(); return; }
  const scene = canvas.scene, { s } = buildState(getBattle());
  if (!s.map?.tiles || !(s.map.cols > 0)) { clear(); return; }
  s.fog = true;
  const cols = s.map.cols, rows = s.map.rows, seen = E.fogSquares(s, "player");
  // the tree-and-rock map is prepared in the background (seconds on a big map); until it's ready the fog follows the squares
  let own = ownersReady.get(scene.id);
  if (own === undefined) {
    const p = fogOwners(scene).then(o => { ownersReady.set(scene.id, o || null); drawFog(); }).catch(e => { console.warn("Qin | fog owners", e); ownersReady.set(scene.id, null); });
    ownersReady.set(scene.id, p);
  }
  if (own instanceof Promise || own === undefined) own = null;
  if (mine !== run) return; // a newer redraw is on its way
  const sub = own?.cols === cols && own?.rows === rows ? own.sub : 8, W = cols * sub, H = rows * sub;
  const unseen = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) unseen[y * cols + x] = seen.has(x + "," + y) ? 0 : 1;
  const a = game.user.isGM ? GM_ALPHA : PLAYER_ALPHA;
  // nothing changed since the last drawing (a unit moved but sees the same squares): keep it
  const key = scene.id + "|" + sub + "|" + (own ? 1 : 0) + "|" + a + "|" + unseen.join("");
  if (key === lastKey && layer && !layer.destroyed) return;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), img = g.createImageData(W, H), d = img.data;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const i = py * W + px, o = own && sub === own.sub ? own.owner[i] : ((py / sub) | 0) * cols + ((px / sub) | 0);
    if (!unseen[o]) continue;
    d[i * 4] = TINT[0]; d[i * 4 + 1] = TINT[1]; d[i * 4 + 2] = TINT[2]; d[i * 4 + 3] = a;
  }
  g.putImageData(img, 0, 0);
  clear();
  const size = scene.grid.size, dims = canvas.dimensions;
  const sprite = new PIXI.Sprite(PIXI.Texture.from(c));
  sprite.x = dims?.sceneX ?? 0; sprite.y = dims?.sceneY ?? 0;
  sprite.width = cols * size; sprite.height = rows * size; // scaled up smoothly: the edges come out soft
  layer = new PIXI.Container(); layer.eventMode = "none"; layer.addChild(sprite); lastKey = key;
  const parent = canvas.tokens ?? canvas.interface ?? canvas.stage; // on the ground, under the unit stands
  parent.addChildAt?.(layer, 0) ?? parent.addChild(layer);
}

export function registerFog() {
  Hooks.on("canvasReady", () => drawFog());
  // a redrawn or repainted map: work the tree-and-rock map out again
  Hooks.on("updateScene", (scene, change) => { if ("background" in change || foundry.utils.hasProperty(change, `flags.${SYSTEM_ID}.battlemap`)) ownersReady.delete(scene.id); });
  Hooks.on("canvasTearDown", () => { clear(); });
  Hooks.on("updateSetting", (st) => { if (st.key === `${SYSTEM_ID}.battle`) drawFog(); });
  Hooks.on("updateScene", (scene, change) => { if (scene.id === canvas.scene?.id && (foundry.utils.hasProperty(change, `flags.${SYSTEM_ID}`) || "background" in change)) drawFog(); });
  Hooks.on("updateToken", (tok, change) => { if (tok.parent?.id === canvas.scene?.id && ("x" in change || "y" in change)) drawFog(); });
}

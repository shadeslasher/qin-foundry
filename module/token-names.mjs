// Token names for players (David, 2026-12-08): players don't see the names of tokens they don't own (Foundry's name
// plate and the name in the hover box) unless the GM turns "Token names for players" on (dock switch, GM tools).
// Battle unit stands keep their names: unit names are part of the battle and have their own labels (L).
import { SYSTEM_ID } from "./config.mjs";

export const NAMES_SETTING = "playerTokenNames";
export const playerNamesOn = () => { try { return !!game.settings.get(SYSTEM_ID, NAMES_SETTING); } catch { return true; } };
/** Whether this user may see this token's name (pure on its inputs). */
export function nameVisible({ isGM, owner, unit, allowed }) { return isGM || owner || unit || allowed; }
export const canSeeName = (tok) => nameVisible({ isGM: game.user.isGM, owner: !!tok?.document?.isOwner, unit: tok?.actor?.type === "unit", allowed: playerNamesOn() });

function applyPlate(tok) {
  if (!tok?.nameplate || tok.nameplate.destroyed) return;
  if (!canSeeName(tok)) tok.nameplate.visible = false;
}
export function registerTokenNames() {
  Hooks.once("init", () => game.settings.register(SYSTEM_ID, NAMES_SETTING, {
    name: "Token names for players", hint: "Players see the names of tokens they don't own.", scope: "world", config: false, type: Boolean, default: false,
    onChange: () => { for (const t of canvas?.tokens?.placeables ?? []) t.renderFlags?.set?.({ refreshNameplate: true, refreshState: true }); game.qinDock?.refresh?.(); },
  }));
  Hooks.on("refreshToken", applyPlate);
}
export const togglePlayerNames = () => game.settings.set(SYSTEM_ID, NAMES_SETTING, !playerNamesOn());

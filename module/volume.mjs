// Volume levels (David, 2026-11-29). Each person has three sliders in Options > Sound: All sound (a master that scales the
// other two), Music, and Sound effects. Sound effects covers the battle and menu sounds and Foundry's own sounds (dice,
// ambient, playlists): moving it (or All sound) sets Foundry's three volume settings to the same level.
import { SYSTEM_ID } from "./config.mjs";

/** Foundry's own volume settings that follow the Sound effects slider. */
export const FOUNDRY_VOLUMES = ["globalPlaylistVolume", "globalAmbientVolume", "globalInterfaceVolume"];
export const VOLUME_DEFAULTS = { masterVolume: 1, masterMuted: false, musicVolume: 0.6, musicMuted: false, soundVolume: 0.7, soundMuted: false };

const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
/** What a channel plays at (pure): its slider times the master, or 0 if either is muted. */
export function level(vol, muted, master = 1, masterMuted = false) {
  return muted || masterMuted ? 0 : clamp(vol) * clamp(master);
}

const get = (k) => { try { return game.settings.get(SYSTEM_ID, k); } catch { return VOLUME_DEFAULTS[k]; } };
/** A channel's level on this computer: "music" or "sound". */
export function channelLevel(ch) {
  const v = ch === "music" ? "musicVolume" : "soundVolume", m = ch === "music" ? "musicMuted" : "soundMuted";
  return level(get(v) ?? VOLUME_DEFAULTS[v], !!get(m), get("masterVolume") ?? 1, !!get("masterMuted"));
}

/** Set Foundry's own volumes to the Sound effects level (only when one of our sliders moved, never on load). */
export async function syncFoundryVolumes() {
  const v = Math.round(channelLevel("sound") * 1000) / 1000;
  for (const k of FOUNDRY_VOLUMES) {
    try { if (game.settings.settings.has(`core.${k}`) && game.settings.get("core", k) !== v) await game.settings.set("core", k, v); } catch { /* fine */ }
  }
}

export function registerVolume() {
  const changed = () => Hooks.callAll("qinVolumeChanged");
  game.settings.register(SYSTEM_ID, "masterVolume", { scope: "client", config: false, type: Number, default: 1, onChange: changed });
  game.settings.register(SYSTEM_ID, "masterMuted", { scope: "client", config: false, type: Boolean, default: false, onChange: changed });
}

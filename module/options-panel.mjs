// Options (David, 2026-11-29): one window, open to everyone, for the settings each person can change on their own computer.
// Tabs: Text (Qin text size, Foundry's font size), Battle (speed, camera, attacking, panels) and Sound (All sound, Music,
// Sound effects). Settings only the GM controls stay in Foundry's own settings.
import { SYSTEM_ID } from "./config.mjs";
import { VOLUME_DEFAULTS, syncFoundryVolumes } from "./volume.mjs";
import { playMoment } from "./sound.mjs";

export const QIN_TEXT_SIZES = [[100, "100%"], [115, "115%"], [130, "130%"], [145, "145%"]];
/** Foundry's font scale steps (1–10; 5 = 16px) offered here. */
export const FOUNDRY_TEXT_SIZES = [[4, "Small"], [5, "Normal"], [6, "Large"], [7, "Larger"], [8, "Largest"]];
export const BATTLE_SWITCHES = [
  ["followActiveUnit", "Follow the active unit", "The camera pans to whoever is acting.", true],
  ["attackTargeting", "Click a hex to attack", "Shows the weapon's reach; click the hex to strike.", true],
  ["autoOpenBattle", "Open the battle panel automatically", "", false],
  ["compactUnits", "Less info on unit cards", "Same as the battle panel's \"Less info\" button.", false],
  ["dockShown", "Show the panel dock", "If you hide it, open Options again with the Y key.", true],
];
const SLIDERS = [["master", "All sound", "Turns everything below up or down together."], ["music", "Music", ""],
  ["sound", "Sound effects", "Battle sounds, menu clicks and Foundry's own sounds (dice, ambient, playlists)."]];
const VOL_KEYS = { master: ["masterVolume", "masterMuted"], music: ["musicVolume", "musicMuted"], sound: ["soundVolume", "soundMuted"] };

const get = (k, d) => { try { return game.settings.get(SYSTEM_ID, k); } catch { return d; } };
const set = (k, v) => game.settings.set(SYSTEM_ID, k, v);
const uiConfig = () => { try { return game.settings.get("core", "uiConfig") ?? {}; } catch { return {}; } };
const seg = (name, list, cur) => `<div class="qin-opt-seg">${list.map(([v, l]) =>
  `<button type="button" data-action="pick" data-k="${name}" data-v="${v}" class="${String(v) === String(cur) ? "on" : ""}">${l}</button>`).join("")}</div>`;

export const OptionsPanel = {
  instance: null, tab: "text",
  toggle() { if (this.instance?.rendered) this.instance.close(); else (this.instance ??= new (panelClass())()).render({ force: true }); },
  refresh() { if (this.instance?.rendered) this.instance.render(); },
};

async function pick(k, v) {
  if (k === "textScale") await set("textScale", Number(v));
  else if (k === "fontScale") await game.settings.set("core", "uiConfig", { ...uiConfig(), fontScale: Number(v) });
  else if (k === "battleSpeed") await set("battleSpeed", Number(v));
}
async function reset(tab) {
  if (tab === "text") { await set("textScale", 115); if (uiConfig().fontScale !== 5) await pick("fontScale", 5); }
  if (tab === "battle") {
    await set("battleSpeed", 1);
    for (const [k, , , d] of BATTLE_SWITCHES) if (get(k, d) !== d) await set(k, d);
    game.qin?.refreshBattlePanel?.();
  }
  if (tab === "sound") { for (const [k, v] of Object.entries(VOLUME_DEFAULTS)) await set(k, v); await syncFoundryVolumes(); }
}

let PanelClass = null;
const panelClass = () => PanelClass ??= class OptionsPanelApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "qin-options", classes: ["qin", "qin-options"],
    window: { title: "Options", icon: "fa-solid fa-gear", resizable: false },
    position: { width: 400, height: "auto" },
    actions: {
      showTab: (ev, el) => { OptionsPanel.tab = el.dataset.t; OptionsPanel.refresh(); },
      pick: async (ev, el) => { await pick(el.dataset.k, el.dataset.v); OptionsPanel.refresh(); },
      sw: async (ev, el) => {
        const [k, , , d] = BATTLE_SWITCHES.find(s => s[0] === el.dataset.k);
        await set(k, !get(k, d));
        if (k === "compactUnits") game.qin?.refreshBattlePanel?.();
        OptionsPanel.refresh();
      },
      mute: async (ev, el) => { const [, m] = VOL_KEYS[el.dataset.c]; await set(m, !get(m, false)); await syncFoundryVolumes(); OptionsPanel.refresh(); },
      reset: async () => { await reset(OptionsPanel.tab); OptionsPanel.refresh(); },
    },
  };
  async _renderHTML() {
    const tab = OptionsPanel.tab;
    let body = "";
    if (tab === "text") {
      body = `<div class="qin-opt"><div class="t">Qin text size</div>${seg("textScale", QIN_TEXT_SIZES, get("textScale", 115))}
          <div class="sub">Character and unit sheets, the battle panel and Qin chat cards. Reopen a sheet to see it change.</div></div>
        <div class="qin-opt"><div class="t">Foundry text size</div>${seg("fontScale", FOUNDRY_TEXT_SIZES, uiConfig().fontScale ?? 5)}
          <div class="sub">Foundry's own menus and sidebar, plus the unit, tile and token hover boxes.</div></div>
        <div class="qin-opt-pv"><div class="q"><b>Qin text:</b> Zhang Fei · Morale 7 · Troops 1,200</div><div><b>Foundry text:</b> Chat, sidebar and menus</div></div>`;
    } else if (tab === "battle") {
      body = `<div class="qin-opt"><div class="t">Battle speed</div>${seg("battleSpeed", [[1, "Normal"], [2, "Double"]], get("battleSpeed", 1) === 2 ? 2 : 1)}
          <div class="sub">Animations, unit moves and camera pans. Hotkey F.</div></div>`
        + BATTLE_SWITCHES.map(([k, l, h, d]) => `<div class="qin-opt"><div class="t"><span>${l}</span>
          <button type="button" class="qin-opt-sw ${get(k, d) ? "on" : ""}" data-action="sw" data-k="${k}" aria-pressed="${!!get(k, d)}" title="${get(k, d) ? "On" : "Off"}"></button></div>
          ${h ? `<div class="sub">${h}</div>` : ""}</div>`).join("");
    } else {
      body = SLIDERS.map(([c, l, h]) => {
        const [vk, mk] = VOL_KEYS[c], v = Number(get(vk, VOLUME_DEFAULTS[vk])), m = !!get(mk, false), pct = Math.round(v * 100);
        return `<div class="qin-opt"><div class="t"><span>${l}</span><span class="pct">${m ? "muted" : `${pct}%`}</span></div>
          <div class="qin-opt-vol"><button type="button" data-action="mute" data-c="${c}" class="${m ? "off" : ""}" title="${m ? "Unmute" : "Mute"}"><i class="fa-solid fa-volume-${m ? "xmark" : "high"}"></i></button>
          <input type="range" min="0" max="100" step="1" value="${pct}" data-c="${c}" ${m ? "disabled" : ""}></div>
          ${h ? `<div class="sub">${h}</div>` : ""}</div>`;
      }).join("");
    }
    const tabs = [["text", "Text"], ["battle", "Battle"], ["sound", "Sound"]].map(([t, l]) =>
      `<button type="button" data-action="showTab" data-t="${t}" class="${t === tab ? "on" : ""}">${l}</button>`).join("");
    return `<nav class="qin-opt-tabs">${tabs}</nav><div class="qin-opt-body">${body}</div>
      <footer class="qin-opt-ft"><span>Only changes this computer.</span><button type="button" data-action="reset">Reset to default</button></footer>`;
  }
  _replaceHTML(result, content) {
    content.innerHTML = result;
    for (const r of content.querySelectorAll(".qin-opt-vol input")) {
      const pct = r.closest(".qin-opt").querySelector(".pct");
      r.addEventListener("input", () => { pct.textContent = `${r.value}%`; });
      r.addEventListener("change", async () => {
        await set(VOL_KEYS[r.dataset.c][0], Number(r.value) / 100);
        if (r.dataset.c !== "music") { await syncFoundryVolumes(); playMoment("Select / confirm", { minGap: 0 }); }
      });
    }
  }
};

export function registerOptionsPanel() {
  game.keybindings.register(SYSTEM_ID, "optionsPanel", {
    name: "Options", hint: "Opens your Options (text size, battle settings, volume). Press again to close it.",
    editable: [{ key: "KeyY" }], precedence: CONST.KEYBINDING_PRECEDENCE?.NORMAL,
    onDown: () => { OptionsPanel.toggle(); return true; },
  });
  Hooks.on("qinVolumeChanged", () => OptionsPanel.refresh());
}

import { sourceUuid, syncFromCompendium } from "../compendium-sync.mjs";
import { SignaturePicker } from "../signature-picker.mjs";
import { ASPECTS, SKILLS, DOMAINS, SKILL_LEVELS, BOL_LEVELS, MAGIC_WAYS, OFFICER_ABILITY_KINDS, OFFICER_EFFECTS, UNIT_CATEGORIES, SIDES, SIGNATURE_SLOTS, extraActivesForTier, isActiveSlot, rechargeStatus, rechargeLabel, systemPath } from "../config.mjs";
/** Skill level names with their number, for the sheets' dropdowns (David, 2026-12-08): "Beginner: 0". */
const LEVELS_NUM = Object.fromEntries(Object.entries(SKILL_LEVELS).map(([k, v]) => [k, `${v}: ${k}`]));
import { factionOf, openFactionPicker } from "../factions.mjs";
import { actionsPerRound } from "../rules/qin-rules.mjs";
import { traitAtLevel, parseTraitText, pendingTraitChoices, replacedTraits } from "../battle/traits.mjs";
import { officerEligibility, officerWeaponSkill } from "../officer-rules.mjs";
import { TT_ICONS } from "../icons.mjs";
import { EquipmentPicker, unequipUnit, equipmentOf } from "../equipment.mjs";
import { healthColor, moraleColor } from "../unit-bars.mjs";
import { officesForViewer, currentYear } from "../game-year.mjs";
import { part, partRowHTML, formatValue } from "../rules/sources.mjs";
import { BONUS_STATS, BONUS_MODES, collectBonuses, parseSkillList, skillListText, parseResistTags, RESIST_TAGS, auraBonusesOf, auraRangeText, normalizeAura } from "../rules/bonuses.mjs";
import { normalizeStack, STACK_TRIGGERS, STACK_RESETS } from "../rules/stacks.mjs";
import { normalizeEffect, durationText, testText, EFFECT_TARGETS } from "../rules/skill-effects.mjs";
import { roundsLeft } from "../rules/tao-rules.mjs";
import { useActive, taoOf, currentFight, auraBonuses } from "../combat-state.mjs";
import { CombatPanel } from "../combat-panel.mjs";
import { fullArtFor } from "../full-art.mjs";
const hex = (n) => "#" + Number(n).toString(16).padStart(6, "0");

const { api, sheets } = foundry.applications;
// v14 renamed ActorSheetV2/ItemSheetV2 to ActorSheet/ItemSheet; fall back to the v13 names.
const ActorSheetBase = sheets.ActorSheet ?? sheets.ActorSheetV2;
const ItemSheetBase = sheets.ItemSheet ?? sheets.ItemSheetV2;

const ITEM_GROUPS = {
  weapon: "Weapons", armor: "Armor & shields", technique: "Combat techniques", tao: "Taos", magic: "Magic",
  gift: "Gift", weakness: "Weakness", gear: "Equipment", skill: "Extra skills", officerAbility: "Tactics", signature: "Signature skills",
};
const TAO_LEVELS = { 0: "0", 1: "1", 2: "2", 3: "3", 4: "4" };
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");

/** A skill description as one line per rule (sentence), or null when it holds more than plain paragraphs (lists, tables...). */
export function ruleLines(html) {
  const src = String(html ?? "").trim();
  if (!src) return [];
  if (/<(ul|ol|li|table|h\d|img|div)\b/i.test(src)) return null;
  const text = src.replace(/<\/p>\s*<p[^>]*>/gi, "\n").replace(/<br\s*\/?>/gi, "\n").replace(/<\/?p[^>]*>/gi, "");
  const out = [];
  for (const para of text.split("\n")) {
    const t = para.trim(); if (!t) continue;
    // split after . ! ? when the next sentence starts with a capital, a digit or an opening bracket; not after "e.g." / "i.e."
    out.push(...t.split(/(?<!\b(?:e\.g|i\.e|etc|vs))(?<=[.!?])\s+(?=[A-Z0-9(\u2212+-])/).map(x => x.trim()).filter(Boolean));
  }
  return out;
}

/** Hover box for a signature skill on the character sheet (David, 2026-11-09): a dark card, the slot in small capitals over
 *  the skill's name, its costs as badges, then the description one rule per line. */
function signatureTooltip(item, key) {
  if (!item) return "";
  const s = item.system ?? {}, chips = [];
  if (s.chiCost) chips.push(["chi", `${s.chiCost} Chi`]);
  if (s.moraleCost) chips.push(["morale", `${s.moraleCost} morale`]);
  if (key === "battleActive") {
    if (s.lastStand) chips.push(["last", "Last stand"]);
    if (s.perScene) chips.push(["cd", "Once per battle"]);
    else if (Number(s.recharge) > 0) chips.push(["cd", `${s.recharge}-turn cooldown`]);
  } else if (isActiveSlot(key)) { const r = rechargeLabel(s); if (r) chips.push(["cd", r]); }
  const lines = ruleLines(s.description);
  const body = lines === null ? `<div class="qin-sig-tip-html">${s.description}</div>`
    : lines.length ? `<ul class="qin-sig-rules">${lines.map(l => `<li>${l}</li>`).join("")}</ul>` : `<div class="qin-sig-rules-none">No description.</div>`;
  const slot = SIGNATURE_SLOTS[key]?.label ?? "";
  return `<div class="qin-sig-tip"><div class="qin-sig-tip-hd">${slot ? `<div class="qin-sig-tip-slot">${esc(slot)}</div>` : ""}<div class="qin-sig-tip-name">${esc(item.name)}</div>`
    + `${chips.length ? `<div class="qin-sig-chips">${chips.map(([k, t]) => `<span class="qin-sig-chip ${k}">${esc(t)}</span>`).join("")}</div>` : ""}</div>`
    + `<div class="qin-sig-tip-bd">${body}</div></div>`;
}

/** The fight running on the combat tracker ({ id, round }), or null when none has started. */
function runningFight() {
  const c = game.combat;
  return c?.started && c.round > 0 ? { id: c.id, round: c.round } : null;
}

/** Use an in-person active (same as the Combat panel's Use: attack actives open the attack dialog with their bonuses). */
async function useSignature(actor, item) { return useActive(actor, item); }

/**
 * Stat breakdowns for the character sheet (David, 2026-11-05): Passive Defense, Armour, Active Defense and damage.
 * gold = a bonus from somewhere other than the base rules is in the number; badge = that bonus.
 */
function statBreakdowns(actor) {
  const sys = actor.system, list = sys.bonusList ?? [], fight = currentFight();
  const html = (title, parts, foot = "") => `<div class="qin-breakdown-tip"><b>${esc(title)}</b><ul class="qin-parts">${parts.map(partRowHTML).join("")}</ul>${foot}</div>`;
  const situ = (stat) => list.filter(b => b.stat === stat && b.mode === "situational").map(b => part("unique", `${b.label}${b.condition ? ` (${b.condition})` : ""}`, b.value, { situational: true, note: "situational" }));
  // Passive Defense
  const pdParts = [...(sys.pdParts ?? []), ...situ("pd")];
  const pdFoot = `<div class="qin-breakdown-total">Total <b>${sys.passiveDefense}</b></div>`;
  const pd = { total: sys.passiveDefense, extra: sys.pdExtra ?? 0, gold: (sys.pdParts ?? []).some(p => !["aspect", "base"].includes(p.kind)), tip: html(`Passive Defense ${sys.passiveDefense}`, pdParts, pdFoot) };
  // Armour: protection (gear) and everything that takes damage off a hit
  const arParts = [];
  for (const a of sys.armor?.list ?? []) if (a.protection) arParts.push(part("gear", a.name, a.protection, { note: a.protection === sys.armor.protection ? "" : "(not the best: not counted)" }));
  arParts.push(part("base", `Movement penalty (${sys.armor?.protection ?? 0} \u2212 Metal ${sys.aspects.metal})`, sys.armor?.movementPenalty ?? 0));
  let arExtra = 0;
  for (const h of sys.hitReductions ?? []) { arParts.push(part("tao", `Strengthened Body, ${h.label}: every hit`, -h.value)); arExtra += h.value; }
  for (const b of list) if (["hitReduction", "firstHitReduction"].includes(b.stat)) {
    const on = b.mode !== "situational";
    arParts.push(part("unique", `${b.label}: ${b.stat === "firstHitReduction" ? "first hit each round" : "every hit"}`, -b.value, { situational: !on, note: on ? "" : "situational" }));
    if (on) arExtra += b.value;
  }
  const is = taoOf(actor, "invisibleShield").level, sb = taoOf(actor, "strengthenedBody").level;
  if (is >= 1) arParts.push(part("tao", `Invisible Shield ${is}: Strong Defense, reduce a blow`, 0, { display: `up to \u2212${is}, ${is} Chi` }));
  if (sb >= 4 && !(sys.hitReductions ?? []).length) arParts.push(part("tao", `Strengthened Body ${sb}: Hard Hide`, 0, { display: `\u2212Metal per hit, 4 Chi` }));
  const armor = { total: sys.armor?.protection ?? 0, extra: arExtra, gold: arExtra > 0, tip: html(`Armour ${sys.armor?.protection ?? 0}`, arParts) };
  // Active Defense: the always-on bonus to Block and Dodge
  const adParts = list.filter(b => b.stat === "ad" && b.mode !== "situational").map(b => part("unique", b.label, b.value));
  const shieldParts = (sys.armor?.list ?? []).filter(a => a.defenseBonus).map(a => part("gear", `${a.name} (Block only)`, a.defenseBonus, { note: "" }));
  const adRest = [...shieldParts, ...situ("ad")];
  if (is >= 3) adRest.push(part("tao", `Invisible Shield ${is}: Strong Block`, sys.aspects.wood, { display: `+Wood ${sys.aspects.wood}, 3 Chi` }));
  const adTotal = sys.activeDefenseBonus ?? 0;
  const ad = { total: adTotal, shown: formatValue(adTotal, "unique"), extra: adTotal, gold: adTotal !== 0, tip: html(`Active Defense bonus ${formatValue(adTotal, "unique")}`, [...adParts, ...adRest], `<div class="qin-muted">Added to Block and Dodge Tests.</div>`) };
  // Damage: always-on unique damage bonuses (shown on the weapons)
  const dmgParts = list.filter(b => b.stat === "damage" && b.mode !== "situational").map(b => part("unique", b.label, b.value));
  const dmgTotal = dmgParts.reduce((t, p) => t + p.value, 0);
  const damage = { total: dmgTotal, gold: dmgTotal !== 0, tip: html(`Damage bonus ${formatValue(dmgTotal, "unique")}`, [...dmgParts, ...situ("damage")]) };
  // Effects in force (Taos running), for the sheet
  const running = (sys.combatEffects ?? []).map(e => { const l = roundsLeft(e, fight); return { label: `${e.label}${e.kind === "skillEffect" && e.source ? ` (from ${e.source})` : ""}`, kind: ["unique", "skillEffect"].includes(e.kind) ? "unique" : "tao", left: e.exchange ? "this exchange" : e.restOfFight ? "rest of fight" : l === null ? "until ended" : `${l} round${l === 1 ? "" : "s"}` }; });
  return { pd, armor, ad, damage, running };
}

/** The "Bonuses from unique skills" lists. */
function uniqueBonusRows(actor) {
  const list = actor.system.bonusList ?? [];
  const row = (b) => ({ source: b.sourceName, text: `${b.text}${b.condition ? ` ${b.condition}` : ""}` });
  // Schema v2.3: the auras he gives (never counted for himself), and allies' auras reaching his token on the viewed scene
  const auraRow = (b) => ({ source: b.sourceName, text: `${b.text} for ${b.aura?.who || "allies"} (${auraRangeText(b.aura)})${b.mode === "situational" ? ", situational" : ""}${b.condition ? ` ${b.condition}` : ""}` });
  const gives = auraBonusesOf(actor.system.bonusSources ?? [], { aspects: actor.system.aspects }).map(auraRow);
  let fromAllies = [];
  try { fromAllies = auraBonuses(actor).map(b => ({ source: b.label, text: `${b.text}${b.mode === "situational" ? " (situational: tick it)" : ""}${b.condition ? ` ${b.condition}` : ""}` })); } catch { /* no scene */ }
  return { always: list.filter(b => b.mode !== "situational").map(row), situational: list.filter(b => b.mode === "situational").map(row), gives, fromAllies };
}

/** Compendium entries with pre-built hover details, cached per pack (the system packs don't change in play). */
const libraryCache = new Map();
async function loadLibrary(packName) {
  if (libraryCache.has(packName)) return libraryCache.get(packName);
  const pack = game.packs.get(`qin.${packName}`);
  if (!pack) return [];
  const docs = await pack.getDocuments();
  const list = docs.map(d => ({ uuid: d.uuid, name: d.name, details: libraryDetails(d) })).sort((a, b) => a.name.localeCompare(b.name));
  libraryCache.set(packName, list);
  return list;
}
/** Hover-detail library pickers (.qin-picker): hover an entry for its details, click to choose it. */
export function wirePickers(app, el, entries) {
  const details = Object.fromEntries(entries.map(d => [d.uuid, d.details]));
  el.querySelectorAll(".qin-picker").forEach(picker => {
    const info = picker.querySelector(".qin-picker-info");
    const close = () => picker.classList.remove("open", "show-info");
    picker.querySelector(".qin-picker-toggle").addEventListener("click", ev => {
      ev.preventDefault();
      el.querySelectorAll(".qin-picker.open").forEach(p => { if (p !== picker) p.classList.remove("open", "show-info"); });
      picker.classList.toggle("open");
    });
    picker.querySelectorAll("li[data-uuid]").forEach(li => {
      li.addEventListener("mouseenter", () => { info.innerHTML = details[li.dataset.uuid] ?? ""; picker.classList.add("show-info"); });
      li.addEventListener("click", () => {
        if (li.classList.contains("owned")) return;
        picker.dataset.value = li.dataset.uuid;
        picker.querySelector(".qin-picker-label").textContent = li.textContent.trim();
        close();
      });
    });
    picker.addEventListener("mouseleave", () => picker.classList.remove("show-info"));
  });
  if (!app._qinPickerCloser) {
    app._qinPickerCloser = true;
    el.addEventListener("click", ev => {
      if (!ev.target.closest(".qin-picker")) el.querySelectorAll(".qin-picker.open").forEach(p => p.classList.remove("open", "show-info"));
    });
  }
}

/**
 * Trait name picker: a clean drop-down of names under the input (filtered as you type), with the description
 * in a side card on hover. Replaces the browser's datalist, which showed every description in the list.
 */
export function attachTraitPicker(input, catalog) {
  if (!input || input.dataset.qinTp) return;
  input.dataset.qinTp = "1";
  input.removeAttribute("list");
  input.setAttribute("autocomplete", "off");
  let box = null, infoEl = null, items = [];
  const close = () => { box?.remove(); box = null; infoEl = null; items = []; };
  const place = () => { if (!box) return; const r = input.getBoundingClientRect(); box.style.left = `${r.left}px`; box.style.top = `${r.bottom + 2}px`; box.style.width = `${Math.max(360, r.width)}px`; };
  const open = () => {
    const q = input.value.trim().toLowerCase();
    const list = catalog.filter(t => !q || t.name.toLowerCase().includes(q));
    if (!list.length) return close();
    if (!box) {
      box = document.createElement("div"); box.className = "qin qin-tp";
      box.innerHTML = `<ul class="qin-tp-list"></ul><div class="qin-tp-info"></div>`;
      document.body.appendChild(box);
      infoEl = box.querySelector(".qin-tp-info");
      box.addEventListener("mousedown", ev => ev.preventDefault()); // keep the input focused
    }
    const ul = box.querySelector(".qin-tp-list");
    ul.innerHTML = list.map(t => `<li data-name="${esc(t.name)}">${esc(t.name)}</li>`).join("");
    items = [...ul.children];
    items.forEach(li => {
      li.addEventListener("mouseenter", () => { const t = catalog.find(x => x.name === li.dataset.name); infoEl.innerHTML = `<h4>${esc(t?.name ?? "")}</h4><p>${esc(t?.desc || "No description yet.")}</p>`; box.classList.add("show-info"); });
      li.addEventListener("click", () => { input.value = li.dataset.name; input.dispatchEvent(new Event("change", { bubbles: true })); close(); });
    });
    box.classList.remove("show-info");
    place();
  };
  input.addEventListener("focus", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", () => setTimeout(close, 120));
  input.addEventListener("keydown", ev => { if (ev.key === "Escape") { close(); ev.stopPropagation(); } });
  window.addEventListener("scroll", place, true);
}

function libraryDetails(doc) {
  const s = doc.system;
  let html = `<h4>${esc(doc.name)}</h4>`;
  if (doc.type === "tao") {
    html += s.description || "";
    html += `<ol class="qin-info-levels">${[1, 2, 3, 4].map(l => `<li><b>Level ${l}</b> (${l} Chi): ${esc(s.effects[`l${l}`])}</li>`).join("")}</ol>`;
  } else if (doc.type === "technique") {
    const used = { attack: "Attack Test", defense: "Active Defense", other: "Special" }[s.roll] ?? s.roll;
    html += `<p class="qin-muted">${s.kind === "distance" ? "Distance" : "Close"} combat · ${used} · ST +${s.stIncrease}</p>${s.description || ""}`;
  } else html += s.description || "";
  return html;
}

/** Grow a window's default size with the Qin text size setting. */
export function scaledPosition(position) {
  let pct = 115;
  try { pct = Number(game.settings.get("qin", "textScale")) || 115; } catch { /* ignore */ }
  const k = pct / 100;
  const out = { ...position };
  if (typeof out.width === "number") out.width = Math.round(out.width * k);
  if (typeof out.height === "number") out.height = Math.min(Math.round(out.height * k), window.innerHeight - 40);
  return out;
}

/** Small tab helper: tabs switch without a re-render and survive re-renders. */
function tabMixin(Base) {
  return class extends Base {
    _qinTab = null;
    _initializeApplicationOptions(options) {
      const o = super._initializeApplicationOptions?.(options) ?? options;
      o.position = scaledPosition(o.position);
      return o;
    }
    _onRender(context, options) {
      super._onRender?.(context, options);
      const el = this.element;
      const first = el.querySelector("nav.qin-tabs [data-tab]")?.dataset.tab;
      this._activateTab(this._qinTab ?? first);
      el.querySelectorAll("nav.qin-tabs [data-tab]").forEach(a => a.addEventListener("click", ev => {
        ev.preventDefault(); this._activateTab(a.dataset.tab);
      }));
    }
    _activateTab(tab) {
      if (!tab) return;
      this._qinTab = tab;
      this.element.querySelectorAll("[data-tab]").forEach(n => n.classList.toggle("active", n.dataset.tab === tab));
    }
  };
}

class QinActorSheetBase extends tabMixin(api.HandlebarsApplicationMixin(ActorSheetBase)) {
  static DEFAULT_OPTIONS = {
    classes: ["qin", "qin-sheet", "actor"],
    position: { width: 760, height: 780 },
    window: { resizable: true },
    form: { submitOnChange: true, closeOnSubmit: false },
    actions: {
      rollAspect: QinActorSheetBase.#rollAspect,
      rollSkill: QinActorSheetBase.#rollSkill,
      rollResist: function () { this.actor.rollResist(); },
      itemCreate: QinActorSheetBase.#itemCreate,
      toggleKnown: QinActorSheetBase.#toggleKnown,
      itemEdit: QinActorSheetBase.#itemEdit,
      itemDelete: QinActorSheetBase.#itemDelete,
      itemUse: QinActorSheetBase.#itemUse,
      itemChat: QinActorSheetBase.#itemChat,
      bolBox: QinActorSheetBase.#bolBox,
      meditate: QinActorSheetBase.#meditate,
      restChi: QinActorSheetBase.#restChi,
      toggleEquip: QinActorSheetBase.#toggleEquip,
      signatureOpen: QinActorSheetBase.#signatureOpen,
      combatPanel: function () { CombatPanel.open(this.document); },
      statBreakdown: QinActorSheetBase.#statBreakdown,
      officeAdd: QinActorSheetBase.#officeAdd,
      officeRemove: QinActorSheetBase.#officeRemove,
      addFromLibrary: QinActorSheetBase.#addFromLibrary,
      syncCompendium: QinActorSheetBase.#syncCompendium,
      addToOfficers: async function () { (await import("../officers.mjs")).addToOfficers(this.document); },
    },
  };

  /** GM: an "Update from compendium" control for actors that came from one. */
  _getHeaderControls() {
    const controls = super._getHeaderControls();
    if (game.user.isGM && sourceUuid(this.actor)) controls.push({ icon: "fa-solid fa-cloud-arrow-down", label: "Update from compendium", action: "syncCompendium" });
    if (game.user.isGM && ["character", "henchman"].includes(this.actor.type)) controls.push({ icon: "fa-solid fa-user-plus", label: "Add to Party Officers", action: "addToOfficers" });
    return controls;
  }
  static async #syncCompendium() {
    const ok = await (api.DialogV2 ?? api.Dialog).confirm({ window: { title: "Update from compendium" },
      content: `<p>Replace ${esc(this.actor.name)}'s build with the latest version in the compendium?</p><p>Damage, Chi, experience, renown, coin and equipment are kept.</p>` });
    if (ok) await syncFromCompendium(this.actor);
  }

  get actor() { return this.document; }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.isGM = game.user.isGM;
    context.fullArt = fullArtFor(this.document);
    if (["character", "henchman"].includes(this.document.type)) {
      context.stats = statBreakdowns(this.document);
      context.uniqueBonuses = uniqueBonusRows(this.document);
    }
    const actor = this.document;
    const system = actor.system;
    const items = {};
    for (const k of Object.keys(ITEM_GROUPS)) items[k] = [];
    for (const i of actor.items.contents.sort((a, b) => (a.sort || 0) - (b.sort || 0))) (items[i.type] ??= []).push(i);
    const skillsByDomain = Object.entries(DOMAINS).map(([domain, label]) => ({
      domain, label,
      skills: Object.entries(SKILLS).filter(([, s]) => s.domain === domain).map(([key, s]) => {
        const v = system.skills?.[key] ?? { value: 0, spec: "" };
        return {
          key, label: s.label, value: v.value, spec: v.spec, complex: s.complex, needsSpec: s.spec, martial: s.martial, homebrew: s.homebrew,
          known: v.value > 0 || !!v.known, listed: !!v.known,
          levelLabel: LEVELS_NUM[v.value], actions: s.martial ? actionsPerRound(v.value) : null,
        };
      }),
      extra: (items.skill || []).filter(i => i.system.domain === domain),
    }));
    Object.assign(context, {
      actor, system, items, owner: actor.isOwner, editable: this.isEditable,
      aspects: Object.entries(ASPECTS).map(([key, a]) => ({ key, ...a, value: system.aspects?.[key] })),
      skillsByDomain, skillLevels: LEVELS_NUM, bolLabels: BOL_LEVELS,
      weapons: (items.weapon || []).map(w => ({ item: w, skill: actor.getSkill(w.system.skill), ranged: w.system.isRanged })),
      magicWays: MAGIC_WAYS, officerKinds: OFFICER_ABILITY_KINDS, taoLevels: TAO_LEVELS,
      // extra in-person actives show when the tier allows them, or when one is already filled
      signature: Object.entries(SIGNATURE_SLOTS).map(([key, s]) => { const item = (items.signature || []).find(i => i.system.slot === key) ?? null; return { key, label: s.label, extra: s.extra ?? 0, item, cooldown: item && isActiveSlot(key) ? rechargeStatus(item.system, runningFight()).text : "", tip: signatureTooltip(item, key) }; })
        .filter(s => !s.extra || s.item || s.extra <= extraActivesForTier(system.details?.tier)),
      taoLibrary: await QinActorSheetBase.#library(actor, "taos", "tao"),
      techniqueLibrary: await QinActorSheetBase.#library(actor, "techniques", "technique"),
      gameYear: currentYear(),
      // officers' biographies are for the GM only (David, 2026-11-17); a player still sees their own character's
      showBio: game.user.isGM || (this.actor.isOwner && !this.actor.getFlag?.("qin", "officerOf") && !this.actor.getFlag?.("qin", "codexOf")
        && !String(this.actor._stats?.compendiumSource ?? this.actor.flags?.core?.sourceId ?? "").startsWith("Compendium.qin-3k-characters")),
      offices: officesForViewer(system.offices, currentYear(), game.user.isGM),
    });
    if (system.bol?.levels) {
      context.bol = system.bol.levels.map(l => ({
        ...l, label: BOL_LEVELS[l.key].label,
        boxes: Array.from({ length: l.max }, (_, i) => ({ filled: i < l.filled, index: i })),
        offset: system.bol.levels.slice(0, system.bol.levels.indexOf(l)).reduce((a, x) => a + x.max, 0),
      }));
    }
    return context;
  }

  /** Entries of a system compendium with hover details, flagged if the character already has one of that name. */
  static async #library(actor, packName, type) {
    const docs = await loadLibrary(packName);
    const known = new Set(actor.items.filter(i => i.type === type).map(i => i.name));
    return docs.map(d => ({ ...d, owned: known.has(d.name) }));
  }

  _onRender(context, options) {
    super._onRender(context, options);
    // "Bonuses from unique skills" folds away (David, 2026-11-10); folded by default, remembered in this browser
    const ub = this.element.querySelector("details.qin-unique-bonuses");
    if (ub) {
      let open = false; try { open = localStorage.getItem("qin-ub-open") === "1"; } catch { /* */ }
      ub.open = open;
      ub.addEventListener("toggle", () => { try { localStorage.setItem("qin-ub-open", ub.open ? "1" : "0"); } catch { /* */ } });
    }
    const el = this.element;
    // Office cards save the whole list when one of their fields changes (the inputs carry no form name)
    el.querySelectorAll(".qin-office-card input[data-office-field]").forEach(inp => inp.addEventListener("change", (ev) => {
      ev.stopPropagation();
      const list = foundry.utils.deepClone(this.actor.system.offices ?? []);
      const i = Number(inp.closest(".qin-office-card").dataset.office);
      if (!list[i]) return;
      list[i][inp.dataset.officeField] = inp.value;
      this.actor.update({ "system.offices": list });
    }));
    // Full art: click to view it, drag it onto the map as a tile; the GM right-clicks to choose another image
    el.querySelectorAll(".qin-full-art").forEach(a => {
      if (a.dataset.qinDrag) return;
      a.dataset.qinDrag = "1";
      const src = a.dataset.fullArt;
      if (src) {
        a.setAttribute("draggable", "true");
        a.addEventListener("dragstart", ev => { ev.stopPropagation(); ev.dataTransfer.setData("text/plain", JSON.stringify({ type: "Tile", texture: { src } })); });
        a.addEventListener("click", ev => {
          ev.preventDefault();
          const IP = foundry.applications?.apps?.ImagePopout ?? globalThis.ImagePopout;
          new IP({ src, window: { title: this.actor.name }, uuid: this.actor.uuid }).render(true);
        });
      }
      if (game.user.isGM) a.addEventListener("contextmenu", ev => {
        ev.preventDefault(); ev.stopPropagation();
        const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
        new FP({ type: "image", current: src || "", callback: path => this.actor.setFlag("qin", "fullArt", path) }).render(true);
      });
    });
    // Weapons, Taos, techniques etc. can be dragged to the macro bar (or onto other sheets)
    el.querySelectorAll("[data-item-id]").forEach(li => {
      const item = this.actor.items.get(li.dataset.itemId);
      if (!item || li.dataset.qinDrag) return;
      li.dataset.qinDrag = "1";
      li.setAttribute("draggable", "true");
      li.addEventListener("dragstart", ev => {
        ev.dataTransfer.setData("text/plain", JSON.stringify(item.toDragData()));
      });
    });
    // Aspect and skill rolls can be dragged to the macro bar too
    el.querySelectorAll('a[data-action="rollAspect"][data-aspect], a[data-action="rollSkill"][data-skill]').forEach(a => {
      if (a.dataset.qinDrag) return;
      a.dataset.qinDrag = "1";
      a.setAttribute("draggable", "true");
      a.addEventListener("dragstart", ev => {
        ev.stopPropagation();
        const data = { type: "QinRoll", actorUuid: this.actor.uuid };
        if (a.dataset.aspect) data.aspect = a.dataset.aspect;
        else {
          const key = a.dataset.skill;
          if (SKILLS[key]) data.skill = key;
          else { const it = this.actor.items.get(key); data.skillItem = it?.name ?? key; }
        }
        ev.dataTransfer.setData("text/plain", JSON.stringify(data));
      });
    });
    // Tao level selects update the embedded item directly
    el.querySelectorAll("select[data-tao-level]").forEach(sel => sel.addEventListener("change", ev => {
      ev.stopPropagation();
      this.actor.items.get(sel.dataset.taoLevel)?.update({ "system.level": Number(sel.value) });
    }));
    // Library pickers: hover an entry for its details, click to choose it
    wirePickers(this, el, [...(context.taoLibrary ?? []), ...(context.techniqueLibrary ?? [])]);
  }

  /** Copy the chosen compendium entry (a Tao or technique) onto the character. */
  static async #addFromLibrary(event, target) {
    const { library, type } = target.dataset;
    const uuid = this.element.querySelector(`.qin-picker[data-library="${library}"]`)?.dataset.value;
    if (!uuid) return ui.notifications.info(`Choose one from the list first.`);
    const doc = await fromUuid(uuid);
    if (!doc) return;
    if (this.actor.items.some(i => i.type === type && i.name === doc.name)) return ui.notifications.info(`${this.actor.name} already knows ${doc.name}.`);
    const data = doc.toObject();
    delete data._id;
    if (type === "tao") data.system.level = 1;
    await this.actor.createEmbeddedDocuments("Item", [data]);
  }

  /** Show a signature skill's description, with options to change or remove it. Empty slot: create one. */
  static async #signatureOpen(event, target) {
    const slot = target.dataset.slot;
    const label = SIGNATURE_SLOTS[slot]?.label ?? slot;
    const item = this.actor.items.find(i => i.type === "signature" && i.system.slot === slot);
    if (!item) {
      if (!this.isEditable) return;
      const own = () => openItemDraft(this.actor, { name: `New ${label}`, type: "signature", system: { slot } });
      return SignaturePicker.open(this.actor, slot, { onOwn: own });     // every officer's skills of this kind (David, 2026-11-10)
    }
    const meta = [label];
    if (item.system.chiCost) meta.push(`${item.system.chiCost} Chi`);
    if (item.system.moraleCost) meta.push(`${item.system.moraleCost} morale`);
    const active = isActiveSlot(slot), rl = active ? rechargeLabel(item.system) : "";
    if (rl) meta.push(rl);
    const status = active ? rechargeStatus(item.system, runningFight()) : { ready: true, text: "" };
    const buttons = [{ action: "close", label: "Close", default: true }];
    if (active && this.isEditable && status.ready) buttons.unshift({ action: "use", label: item.system.chiCost ? `Use (${item.system.chiCost} Chi)` : "Use", icon: "fa-solid fa-bolt" });
    buttons.push({ action: "chat", label: "Post to chat", icon: "fa-solid fa-comment" });
    if (this.isEditable) buttons.push({ action: "edit", label: "Change", icon: "fa-solid fa-right-left" }, { action: "rewrite", label: "Edit", icon: "fa-solid fa-pen" }, { action: "remove", label: "Remove", icon: "fa-solid fa-trash" });
    const cd = status.text ? `<div class="qin-sig-cooldown"><i class="fa-solid fa-hourglass-half"></i> ${esc(status.text)}</div>` : "";
    const choice = await (api.Dialog ?? api.DialogV2).wait({
      window: { title: item.name },
      classes: ["qin", "qin-sig-popup"],
      position: { width: 420 },
      content: `<div class="qin-sig-meta">${esc(meta.join(" · "))}</div>${cd}${item.system.description || "<p><i>No description yet.</i></p>"}`,
      buttons,
      rejectClose: false,
    });
    if (choice === "use") await useSignature(this.actor, item);
    else if (choice === "edit") SignaturePicker.open(this.actor, slot, { onOwn: () => item.sheet.render(true) });
    else if (choice === "rewrite") item.sheet.render(true);
    else if (choice === "chat") item.toChat();
    else if (choice === "remove") item.delete();
  }

  /** Click a stat: its breakdown, each part with its source tag. */
  static async #statBreakdown(event, target) {
    const st = statBreakdowns(this.actor)[target.dataset.stat];
    if (!st) return;
    await (api.DialogV2 ?? api.Dialog).wait({
      window: { title: `${this.actor.name}: breakdown` }, classes: ["qin", "qin-breakdown-dialog"], position: { width: 380 },
      content: st.tip, buttons: [{ action: "close", label: "Close", default: true }], rejectClose: false,
    });
  }

  static async #rollAspect(event, target) {
    this.actor.rollTest({ aspect: target.dataset.aspect });
  }
  static async #rollSkill(event, target) {
    const key = target.dataset.skill;
    const domain = SKILLS[key]?.domain ?? this.actor.items.get(key)?.system.domain ?? "metal";
    this.actor.rollTest({ aspect: domain, skill: key, physical: domain === "water" });
  }
  /** Mark a Beginner-level skill as learned (or not). */
  static async #toggleKnown(event, target) {
    const key = target.dataset.skill;
    await this.actor.update({ [`system.skills.${key}.known`]: !this.actor.system.skills?.[key]?.known });
  }
  static async #itemCreate(event, target) {
    const type = target.dataset.type;
    openItemDraft(this.actor, { name: `New ${ITEM_GROUPS[type] ?? type}`.replace(/s$/, ""), type });
  }
  static #itemOf(target) { return this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId); }
  static async #itemEdit(event, target) { QinActorSheetBase.#itemOf.call(this, target)?.sheet.render(true); }
  static async #itemDelete(event, target) {
    const item = QinActorSheetBase.#itemOf.call(this, target);
    if (!item) return;
    const ok = await (api.Dialog ?? api.DialogV2).confirm({ window: { title: `Delete ${item.name}?` }, content: `<p>Delete <b>${item.name}</b>?</p>` });
    if (ok) item.delete();
  }
  static async #itemUse(event, target) { QinActorSheetBase.#itemOf.call(this, target)?.use(); }
  static async #itemChat(event, target) { QinActorSheetBase.#itemOf.call(this, target)?.toChat(); }
  static async #officeAdd() {
    const list = foundry.utils.deepClone(this.actor.system.offices ?? []);
    list.push({ title: "", when: "", grantedBy: "" });
    await this.actor.update({ "system.offices": list });
  }
  static async #officeRemove(event, target) {
    const list = foundry.utils.deepClone(this.actor.system.offices ?? []);
    list.splice(Number(target.dataset.office), 1);
    await this.actor.update({ "system.offices": list });
  }
  static async #toggleEquip(event, target) {
    const item = QinActorSheetBase.#itemOf.call(this, target);
    if (item) item.update({ "system.equipped": !item.system.equipped });
  }
  static async #bolBox(event, target) {
    // Click a box to cross off up to it; click the last crossed box to clear it.
    const n = Number(target.dataset.n) + 1;
    const cur = this.actor.system.bol.damage;
    this.actor.update({ "system.bol.damage": cur === n ? n - 1 : n });
  }
  static async #meditate() { this.actor.meditate(); }
  static async #restChi() {
    const hours = Number(await (api.Dialog ?? api.DialogV2).prompt({
      window: { title: "Sleep" }, content: `<label>Hours slept <input type="number" name="h" value="8" min="0"></label>`,
      ok: { callback: (e, b) => b.form.elements.h.value }, rejectClose: false,
    }));
    if (hours > 0) this.actor.gainChi(hours);
  }
}

export class CharacterSheet extends QinActorSheetBase {
  static PARTS = { sheet: { template: systemPath("templates/actor/character.hbs"), scrollable: [".qin-body"] } };
}

export class HenchmanSheet extends QinActorSheetBase {
  static DEFAULT_OPTIONS = { position: { width: 640, height: 640 }, actions: { henchHp: HenchmanSheet.#henchHp } };

  /** Click a health pip: set health to that many (clicking the last full pip removes it). */
  static async #henchHp(event, target) {
    const i = Number(target.dataset.index), s = this.actor.system;
    const value = s.hp.value === i + 1 ? i : i + 1;
    const wounds = Math.max(0, s.tier - value);
    await this.actor.update({ "system.wounds": wounds, "system.outOfAction": wounds >= s.tier });
  }
  static PARTS = { sheet: { template: systemPath("templates/actor/henchman.hbs"), scrollable: [".qin-body"] } };

  /** Henchmen only track weapon skills, Dodging and Perception (plus any extra skills added by hand). */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const system = this.document.system;
    const row = (key) => {
      const s = SKILLS[key], v = system.skills?.[key] ?? { value: 0, spec: "" };
      return { key, label: s.label, value: v.value, spec: v.spec, complex: s.complex };
    };
    context.hpPips = Array.from({ length: system.hp?.max ?? 0 }, (_, i) => i < (system.hp?.value ?? 0));
    context.weaponSkills = Object.entries(SKILLS).filter(([, s]) => s.martial).map(([k]) => row(k));
    context.otherSkills = ["dodging", "perception"].filter(k => SKILLS[k]).map(row);
    context.extraSkills = (context.items.skill || []).map(i => ({ id: i.id, name: i.name, value: i.system.value, levelLabel: LEVELS_NUM[i.system.value], domain: DOMAINS[i.system.domain] ?? i.system.domain }));
    return context;
  }
}


/** Every trait name used by units in the world or in unit compendiums, with a description, for the "Add trait" list. */
let traitCatalogCache = null;
export function resetTraitCatalog() { traitCatalogCache = null; }
async function traitCatalog() {
  if (traitCatalogCache) return traitCatalogCache;
  const out = new Map();
  const take = (sys) => {
    const list = sys?.traitList?.length ? sys.traitList.flatMap(e => [e, ...(e.upgrades ?? []), ...(e.options ?? [])]) : parseTraitText(sys?.traits);
    for (const t of list) if (t?.name && (!out.has(t.name) || (!out.get(t.name) && t.desc))) out.set(t.name, t.desc || "");
  };
  for (const a of game.actors ?? []) if (a.type === "unit") take(a._source.system);
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "Actor") continue;
    try { for (const e of await pack.getIndex({ fields: ["type", "system.traits", "system.traitList"] })) if (e.type === "unit") take(e.system); } catch { /* skip */ }
  }
  traitCatalogCache = [...out].map(([name, desc]) => ({ name, desc })).sort((a, b) => a.name.localeCompare(b.name));
  return traitCatalogCache;
}

/** A trait entry as a card: what it is now, and its steps (base, then level upgrades). */
function traitCard(e, i, level, editing) {
  if (e.options?.length) {
    const locked = (e.level || 1) > level, chosen = e.options[e.chosen ?? -1] ?? null;
    return { index: i, isChoice: true, name: e.name, level: e.level || 1, options: e.options, editing, locked,
      pending: !locked && !chosen, chosen, title: e.name || `Choose a trait at level ${e.level || 1}`,
      choices: e.options.map((o, k) => ({ ...o, picked: k === e.chosen })) };
  }
  const ups = [...(e.upgrades ?? [])].map((u, k) => ({ ...u, k })).sort((a, b) => (a.level || 1) - (b.level || 1));
  const cur = traitAtLevel(e, level);
  const steps = [{ level: e.level || 1, name: e.name, desc: e.desc }, ...ups.map(u => ({ level: u.level, name: u.name, desc: u.desc || e.desc }))];
  const curStep = cur ? cur.step : -1;
  return {
    index: i, name: e.name, desc: e.desc, level: e.level || 1, upgrades: e.upgrades ?? [], editing,
    locked: !cur, current: cur ?? { name: e.name || "Unnamed trait", desc: e.desc },
    chain: steps.length > 1, steps: steps.map((st, k) => ({ ...st, state: k === curStep ? "current" : k < curStep ? "done" : "locked" })),
  };
}

export class UnitSheet extends tabMixin(api.HandlebarsApplicationMixin(ActorSheetBase)) {
  static DEFAULT_OPTIONS = {
    classes: ["qin", "qin-sheet", "actor", "unit"],
    position: { width: 660, height: 720 },
    window: { resizable: true },
    form: { submitOnChange: true, closeOnSubmit: false },
    actions: {
      equipPick: function () { EquipmentPicker.open(this.document); },
      unequip: function (ev, el) { unequipUnit(this.document, el.dataset.name); },
      openOfficer: UnitSheet.#openOfficer,
      clearOfficer: UnitSheet.#clearOfficer,
      itemEdit: UnitSheet.#itemEdit,
      itemDelete: UnitSheet.#itemDelete,
      itemCreate: UnitSheet.#itemCreate,
      pickFaction: UnitSheet.#pickFaction,
    },
  };
  static PARTS = { sheet: { template: systemPath("templates/actor/unit.hbs"), scrollable: [".qin-body"] } };

  _initializeApplicationOptions(options) {
    const o = super._initializeApplicationOptions?.(options) ?? options;
    o.position = scaledPosition(o.position);
    return o;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor = this.document, system = actor.system;
    const officer = system.officerActor;
    Object.assign(context, {
      actor, system, editable: this.isEditable, isGM: game.user.isGM,
      categories: UNIT_CATEGORIES, sides: SIDES, faction: factionOf(system.faction),
      weaponSkills: Object.fromEntries(Object.entries(SKILLS).filter(([, s]) => s.martial).map(([k, s]) => [k, s.label])),
      weaponSkills2: { "": "None", ...Object.fromEntries(Object.entries(SKILLS).filter(([, s]) => s.martial).map(([k, s]) => [k, s.label])) },
      officer, officerStats: officer ? {
        fire: officer.system.aspects.fire, command: officer.system.skills.command.value,
        // two-weapon units: the officer's higher skill of the two
        ...(() => { const b = officerWeaponSkill(officer, system); return { skill: b.value, skillLabel: SKILLS[b.key]?.label, weaponBonus: Math.max(0, (Number(b.value) || 0) - 1) }; })(),
      } : null,
      // characters that can be picked as officer: any for the GM, a player's own characters for them
      officerChoices: this.isEditable ? (() => {
        const list = (game.actors?.contents ?? []).filter(a => a.type === "character" && (game.user.isGM || a.isOwner))
          .sort((a, b) => a.name.localeCompare(b.name)).map(a => { const e = officerEligibility(a, system, this.document.id);
            return { uuid: a.uuid, name: a.name, selected: a.uuid === system.officer, disabled: !e.ok && a.uuid !== system.officer, reason: e.reason }; });
        // its current officer is always in the list (one this user can't pick, or a compendium officer), so the box never
        // reads "No officer" while it has one (David, 2026-11-18)
        if (system.officer && !list.some(c => c.selected)) list.unshift({ uuid: system.officer, name: officer?.name ?? "Officer (not found)", selected: true, disabled: false, reason: "" });
        return list;
      })() : [],
      officerProblem: officer ? (officerEligibility(officer, system, this.document.id).ok ? "" : officerEligibility(officer, system, this.document.id).reason) : "",
      menPct: Math.min(100, Math.round(100 * system.men.value / (system.men.max || 100))),
      healthColor: hex(healthColor(system.men.value / (system.men.max || 100))), moraleColor: hex(moraleColor(system.morale ?? 0)),
      tierN: Math.max(1, Math.min(5, Number(system.tier) || 1)), icons: TT_ICONS,
      xpPct: Math.min(100, Math.round(100 * (system.xp?.value ?? 0) / (system.xp?.max || 100))),
      // Traits tab in level sections (David, 2026-10-29): Level 1 = what the unit starts with; Level 3 and Level 5 = the
      // traits or picks it gains there, greyed out until it reaches that level. Any other unlock level gets its own section.
      traitSections: (() => { const lv = system.level ?? 1, gone = replacedTraits(system.traitList, lv);
        const cards = (system.traitList ?? []).map((e, i) => e.equip ? null : ({ ...traitCard(e, i, lv, this.#traitEditing.has(i)), replacedBy: gone.get(i) ?? null })).filter(Boolean);
        const levels = [...new Set([1, 3, 5, ...cards.map(c => Math.max(1, c.level || 1))])].sort((a, b) => a - b);
        return levels.map(L => {
          const list = cards.filter(c => Math.max(1, c.level || 1) === L);
          // an empty level 3 or 5 section is only shown to the GM (to add traits there); players see only levels that have traits (David, 2026-10-30)
          if (!list.length && L !== 1 && !((L === 3 || L === 5) && game.user.isGM)) return null;
          const choice = list.some(c => c.isChoice);
          return { level: L, cards: list, locked: L > lv, title: L === 1 ? "Level 1 traits" : `Level ${L}${choice ? " · choose one" : " traits"}` };
        }).filter(Boolean); })(),
      equipment: equipmentOf(this.document).map(e => ({ name: e.name, desc: e.desc })),
      traitCatalog: game.user.isGM ? await traitCatalog() : [],
      traitChoices: pendingTraitChoices(system.traitList, system.level ?? 1),
    });
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    // Drop a character actor onto the sheet to make them this unit's officer.
    const zone = this.element.querySelector(".qin-officer-drop");
    zone?.addEventListener("dragover", ev => ev.preventDefault());
    zone?.addEventListener("drop", async ev => {
      ev.preventDefault();
      if (!this.isEditable) return ui.notifications.warn(`Only ${this.document.name}'s owner or the GM can change its officer.`);
      let data;
      try { data = JSON.parse(ev.dataTransfer.getData("text/plain")); } catch { return; }
      const uuid = data.type === "Actor" ? data.uuid : data.type === "Token" ? (await fromUuid(data.uuid))?.actor?.uuid : null;
      if (!uuid) return ui.notifications.warn("Drag a character from the Actors list (tokens can't be dragged off the scene).");
      // a compendium officer (from the Officers window) leads through his world copy, made if needed
      const actor = uuid.startsWith("Compendium.") ? await (await import("../officer-codex.mjs")).ensureWorldOfficer(uuid) : await fromUuid(uuid);
      if (!actor) return ui.notifications.warn("Only the GM can bring that officer in from the compendium.");
      if (actor?.type !== "character") return ui.notifications.warn("Officers must be Qin characters.");
      const e = officerEligibility(actor, this.document.system);
      if (!e.ok) return ui.notifications.warn(`${actor.name} can't lead ${this.document.name}: ${e.reason}.`);
      await this.document.update({ "system.officer": actor.uuid });
    });
    this.element.querySelector("select[data-officer-pick]")?.addEventListener("change", (ev) => this.document.update({ "system.officer": ev.target.value }));
    this.#wireTraits(context);
  }

  // ---- Trait cards (GM edits; changes save as they're made) ----
  #traitEditing = new Set();
  #traitList() { return foundry.utils.deepClone(this.document.system._source?.traitList ?? this.document._source.system.traitList ?? []); }
  async #saveTraits(list) {
    resetTraitCatalog();
    // the old free text is cleared so it can't turn back into cards
    await this.document.update({ "system.traitList": list, "system.traits": "" });
  }
  #wireTraits(context) {
    const root = this.element.querySelector(".qin-tab[data-tab=notes]");
    if (!root) return;
    if (!game.user.isGM) {
      // the unit's owner makes its trait choices
      if (this.isEditable) root.addEventListener("click", (ev) => {
        const btn = ev.target.closest('[data-trait-act="choose"]'); if (!btn) return;
        const list = this.#traitList(), e = list[Number(btn.closest("[data-trait]")?.dataset.trait)];
        if (!e?.options?.length || (e.level || 1) > (this.document.system.level ?? 1)) return;
        e.chosen = Number(btn.dataset.opt); this.#saveTraits(list);
      });
      return;
    }
    const catalog = new Map((context.traitCatalog ?? []).map(t => [t.name, t.desc]));
    for (const inp of this.element.querySelectorAll("input[data-trait-new], .qin-trait-edit input[data-field=name]")) attachTraitPicker(inp, context.traitCatalog ?? []);
    const nextName = (n) => /\+\+$/.test(n) ? n : `${n}+`;
    root.addEventListener("change", (ev) => {
      const card = ev.target.closest("[data-trait]"), field = ev.target.dataset.field;
      if (!card || !field) return;
      ev.stopPropagation();
      const list = this.#traitList(), e = list[Number(card.dataset.trait)]; if (!e) return;
      const up = ev.target.closest("[data-up]"), op = ev.target.closest("[data-opt]");
      const obj = up ? e.upgrades[Number(up.dataset.up)] : op ? e.options[Number(op.dataset.opt)] : e; if (!obj) return;
      const v = field === "level" ? Math.max(1, Number(ev.target.value) || 1) : ev.target.value.trim();
      obj[field] = v;
      // a known trait name brings its description along when there isn't one yet
      if (field === "name" && !obj.desc && catalog.get(v)) obj.desc = catalog.get(v);
      this.#saveTraits(list);
    });
    root.addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-trait-act]"); if (!btn) return;
      ev.preventDefault();
      const act = btn.dataset.traitAct, card = btn.closest("[data-trait]"), i = card ? Number(card.dataset.trait) : -1;
      const list = this.#traitList(), e = list[i];
      if (act === "add") {
        const input = root.querySelector("[data-trait-new]"), name = input?.value.trim() || "New trait";
        list.push({ name, desc: catalog.get(name) ?? "", level: Math.max(1, Number(btn.dataset.level) || 1), upgrades: [] });
        this.#traitEditing.add(list.length - 1);
        return this.#saveTraits(list);
      }
      if (act === "addChoice") {
        list.push({ name: "", desc: "", level: Math.max(1, Number(btn.dataset.level) || 3), upgrades: [], options: [{ name: "", desc: "" }, { name: "", desc: "" }], chosen: -1 });
        this.#traitEditing.add(list.length - 1);
        return this.#saveTraits(list);
      }
      if (!e) return;
      if (act === "choose") { e.chosen = Number(btn.dataset.opt); return this.#saveTraits(list); }
      if (act === "unchoose") { e.chosen = -1; return this.#saveTraits(list); }
      if (act === "addOption") { e.options.push({ name: "", desc: "" }); return this.#saveTraits(list); }
      if (act === "removeOption") {
        const k = Number(btn.closest("[data-opt]")?.dataset.opt);
        e.options.splice(k, 1);
        if (e.chosen === k) e.chosen = -1; else if (e.chosen > k) e.chosen--;
        if (!e.options.length) e.options.push({ name: "", desc: "" });
        return this.#saveTraits(list);
      }
      if (act === "edit") { this.#traitEditing.has(i) ? this.#traitEditing.delete(i) : this.#traitEditing.add(i); return this.render(); }
      if (act === "remove") {
        const ok = await (api.DialogV2 ?? api.Dialog).confirm({ window: { title: `Remove ${e.name || "trait"}?` }, content: `<p>Remove <b>${esc(e.name || "this trait")}</b> from ${esc(this.document.name)}?</p>` });
        if (!ok) return;
        list.splice(i, 1);
        this.#traitEditing = new Set([...this.#traitEditing].filter(k => k !== i).map(k => k > i ? k - 1 : k));
        return this.#saveTraits(list);
      }
      if (act === "addUpgrade") {
        const last = [...e.upgrades].sort((a, b) => b.level - a.level)[0];
        const from = last?.name || e.name, name = nextName(from), lv = last ? last.level + 5 : Math.max(5, (e.level || 1) + 4);
        e.upgrades.push({ level: lv, name, desc: catalog.get(name) ?? "" });
        return this.#saveTraits(list);
      }
      if (act === "removeUpgrade") {
        const k = Number(btn.closest("[data-up]")?.dataset.up);
        e.upgrades.splice(k, 1);
        return this.#saveTraits(list);
      }
    });
  }

  static #item(target) { return this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId); }
  static async #itemEdit(event, target) { UnitSheet.#item.call(this, target)?.sheet.render(true); }
  static async #itemDelete(event, target) {
    const item = UnitSheet.#item.call(this, target);
    if (!item) return;
    const ok = await (api.Dialog ?? api.DialogV2).confirm({ window: { title: `Remove ${item.name}?` }, content: `<p>Remove <b>${esc(item.name)}</b> from ${esc(this.document.name)}?</p>` });
    if (ok) {
      await item.delete();
    }
  }
  static async #itemCreate(event, target) {
    const type = target.dataset.type;
    openItemDraft(this.document, { name: `New ${type}`, type });
  }
  static async #pickFaction() { if (this.isEditable) openFactionPicker(this.document); }
  static async #openOfficer() { this.document.system.officerActor?.sheet.render(true); }
  static async #clearOfficer() { this.document.update({ "system.officer": "" }); }
}

/**
 * Open an item sheet for an item that doesn't exist yet. Edits stay on the unsaved copy;
 * "Done" creates it on the actor, closing the window (X / Cancel) discards it.
 */
export function openItemDraft(actor, data) {
  const ItemClass = CONFIG.Item.documentClass;
  const draft = new ItemClass({ _id: foundry.utils.randomID(), ...data }, { parent: actor });
  const sheet = new QinItemSheet({ document: draft, qinDraft: true });
  // Anything the sheet would save goes into the draft instead of the database.
  draft.update = async (changes = {}) => {
    draft.updateSource(foundry.utils.expandObject(changes));
    if (sheet.rendered) sheet.render();
    return draft;
  };
  // Safety net: if Foundry refuses to show a sheet for an unsaved item, fall back to create-then-edit.
  Promise.resolve(sheet.render(true)).catch(async (err) => {
    console.warn("Qin | Draft item sheet failed, creating the item directly instead", err);
    const [item] = await actor.createEmbeddedDocuments("Item", [data]);
    item?.sheet.render(true);
  });
  return sheet;
}

export class QinItemSheet extends api.HandlebarsApplicationMixin(ItemSheetBase) {
  _initializeApplicationOptions(options) {
    const o = super._initializeApplicationOptions?.(options) ?? options;
    o.position = scaledPosition(o.position);
    return o;
  }
  static DEFAULT_OPTIONS = {
    classes: ["qin", "qin-sheet", "item"],
    position: { width: 520, height: "auto" },
    window: { resizable: true },
    form: { submitOnChange: true, closeOnSubmit: false },
    actions: { draftDone: QinItemSheet.#draftDone, draftCancel: QinItemSheet.#draftCancel, bonusAdd: QinItemSheet.#bonusAdd, bonusRemove: QinItemSheet.#bonusRemove },
  };

  /** Signature bonuses: the list is saved whole (its inputs carry no form name). Drafts keep it on the in-memory item. */
  async #saveBonuses(list) {
    if (this.options.qinDraft) { this.document.updateSource({ "system.bonuses": list }); return this.render(); }
    return this.document.update({ "system.bonuses": list });
  }
  #bonusList() { return foundry.utils.deepClone(this.document.system.bonuses ?? []).map(b => ({ ...b })); }
  static async #bonusAdd() {
    const list = this.#bonusList();
    list.push({ stat: "pd", value: 1, aspect: "", mode: "always", condition: "", label: "" });
    await this.#saveBonuses(list);
  }
  static async #bonusRemove(event, target) {
    const list = this.#bonusList();
    list.splice(Number(target.dataset.index), 1);
    await this.#saveBonuses(list);
  }
  _onRender(context, options) {
    super._onRender?.(context, options);
    this.element.querySelectorAll(".qin-bonus-row [data-bonus-field]").forEach(inp => inp.addEventListener("change", (ev) => {
      ev.stopPropagation();
      const list = this.#bonusList();
      const i = Number(inp.closest(".qin-bonus-row").dataset.index);
      if (!list[i]) return;
      const f = inp.dataset.bonusField;
      // Schema v2.3 aura: "For him" / "Aura for allies", then its range (squares; 0 = on the scene) and who (text)
      if (f === "auraOn") list[i].aura = inp.value === "aura" ? (normalizeAura(list[i].aura) ?? { range: 0, who: "allies who can see him" }) : null;
      else if (f === "auraRange" || f === "auraWho") {
        const a = normalizeAura(list[i].aura) ?? { range: 0, who: "" };
        if (f === "auraRange") a.range = Math.max(0, Math.trunc(Number(inp.value) || 0)); else a.who = String(inp.value ?? "").trim();
        list[i].aura = a;
      }
      else list[i][f] = f === "value" ? Math.trunc(Number(inp.value) || 0) : f === "skills" ? parseSkillList(inp.value) : f === "against" ? parseResistTags(inp.value) : inp.value;
      if (f === "stat" && inp.value === "skillTest" && !Array.isArray(list[i].skills)) list[i].skills = [];
      if (f === "stat" && inp.value === "resistTest" && !Array.isArray(list[i].against)) list[i].against = [];
      this.#saveBonuses(list);
    }));
  }

  /** Unsaved drafts keep edits on the in-memory item instead of writing to the database. */
  async _processSubmitData(event, form, submitData, options) {
    if (!this.options.qinDraft) return super._processSubmitData(event, form, submitData, options);
    this.document.updateSource(foundry.utils.expandObject(submitData));
    if (this.rendered) this.render();
  }

  get title() {
    return this.options.qinDraft ? `New ${this.document.name}`.replace(/^New New /, "New ") : super.title;
  }

  /** Create the drafted item on its actor, with whatever was filled in. */
  static async #draftDone() {
    if (!this.options.qinDraft || this._qinCreating) return;
    this._qinCreating = true;
    try {
      try { await this.submit(); } catch (e) { console.warn("Qin | draft submit", e); }
      const data = this.document.toObject();
      await this.document.parent.createEmbeddedDocuments("Item", [data], { keepId: true });
      await this.close();
    } finally { this._qinCreating = false; }
  }
  static async #draftCancel() { await this.close(); }
  static PARTS = { sheet: { template: systemPath("templates/item/item.hbs") } };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const item = this.document;
    Object.assign(context, {
      item, system: item.system, type: item.type, editable: this.isEditable, draft: !!this.options.qinDraft,
      readOnlyDesc: !this.isEditable,
      skillChoices: Object.fromEntries(Object.entries(SKILLS).map(([k, s]) => [k, s.label])),
      martialChoices: { any: "Any weapon", ...Object.fromEntries(Object.entries(SKILLS).filter(([, s]) => s.martial).map(([k, s]) => [k, s.label])) },
      domains: DOMAINS, magicWays: MAGIC_WAYS, officerKinds: OFFICER_ABILITY_KINDS, skillLevels: LEVELS_NUM,
      officerEffects: Object.entries(OFFICER_EFFECTS).map(([k, e]) => ({ key: k, ...e, value: item.system.effects?.[k] })),
      signatureSlots: Object.fromEntries(Object.entries(SIGNATURE_SLOTS).map(([k, s]) => [k, s.label])),
      isActive: item.type === "signature" && isActiveSlot(item.system.slot),
      showEffects: item.type === "officerAbility" || (item.type === "signature" && item.system.slot === "battlePassive"),
      showBonuses: item.type === "signature" && !/^battle/.test(item.system.slot ?? ""),
      bonusRows: (item.system.bonuses ?? []).map((b, index) => {
        const st = normalizeStack(b.stack, b);
        const grow = st ? `Grows: ${b.value} × steps, up to ${st.max} (${STACK_TRIGGERS[st.trigger]}${st.trigger === "opponentsEngaged" ? `, minus ${st.offset}` : ""}; ${STACK_RESETS[st.resetOn]})` : "";
        const isSkillTest = b.stat === "skillTest";
        const isResistTest = b.stat === "resistTest";
        return { ...b, index, grow, isSkillTest, skillsText: isSkillTest ? parseSkillList(b.skills).map(k => skillListText([k])).join(", ") : "",
          isResistTest, againstText: isResistTest ? parseResistTags(b.against).join(", ") : "", auraData: normalizeAura(b.aura), auraSel: normalizeAura(b.aura) ? "aura" : "" };
      }),
      effectSummary: (() => {
        const e = item.type === "signature" ? normalizeEffect(item.system.effect) : null;
        if (!e) return null;
        const line = (list) => collectBonuses([{ id: "x", name: "", bonuses: list }]).map((b, i) => `${b.text}${list[i]?.vsSource ? " against the user" : ""}`).join(", ");
        return { target: EFFECT_TARGETS[e.target], duration: durationText(e.duration), test: testText(e.test, (k) => SKILLS[k]?.label ?? k),
          onFail: line(e.onFail), onSuccess: line(e.onSuccess), note: e.note };
      })(),
      generalName: item.system.generalName ?? "", generalDesc: item.system.generalDesc ?? "",
      bonusStats: BONUS_STATS, bonusModes: BONUS_MODES, auraChoices: { "": "For him", aura: "Aura: for allies" },
      skillNameList: Object.keys(SKILLS).map(k => skillListText([k])),
      resistTagList: RESIST_TAGS,
      bonusAspects: { "": "—", metal: "+ Metal", water: "+ Water", fire: "+ Fire", wood: "+ Wood", earth: "+ Earth" },
    });
    return context;
  }
}

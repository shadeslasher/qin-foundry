// Unique-skill effects on others (David, 2026-11-05, skill-effects schema v2 §2). Using an active with an `effect`
// posts an effect card. Buffs (self / ally / allies) and enemy effects without a Test are GM-only: one "Apply" button,
// hidden from players, opens the scene picker (David, 2026-11-05). Enemy effects with a Test have "Resist": a player
// rolls their own character's resist; the GM's Resist opens the picker and rolls for every ticked actor at once.
// What lands is a timed effect on the target's combat state (shown in its Combat panel, counted down by combat
// round, expired by the GM's client). A player's resist that lands on an actor they can't update goes through a query.
import { SYSTEM_ID, SKILLS, SKILL_LEVELS } from "./config.mjs";
import { normalizeEffect, durationText, testText, testSideParts, resistOutcome, appliedEffect, withEffect, appliedText, sortForPicker, EFFECT_TARGETS, effectButtons, effectAction, playerMayLand, effectTags } from "./rules/skill-effects.mjs";
import { collectBonuses, skillTestParts, skillTestBonuses, appliesToSkill, resistParts } from "./rules/bonuses.mjs";
import { part, sumParts, partRowHTML } from "./rules/sources.mjs";
import { rollYinYang, Chat, formDialog } from "./dice.mjs";
import { getState, saveState, currentFight, rollBonuses, tickedOf } from "./combat-state.mjs";
import { attackerToken } from "./attack-fx.mjs";

const QUERY = `${SYSTEM_ID}.skillEffect`;
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");
const uid = () => foundry.utils.randomID?.() ?? Math.random().toString(36).slice(2, 12);
const skillLabel = (k) => SKILLS[k]?.label ?? k;
const parts = (list) => `<ul class="qin-parts">${list.map(partRowHTML).join("")}</ul>`;
/** Situational bonuses offered on a roll, ticked or not (like the roll card's list). */
const sitList = (list) => list?.length ? `<div class="qin-situational"><span class="qin-muted">Situational bonuses</span><ul>${list.map(b => `<li class="${b.ticked ? "on" : ""}"><span class="qin-src qin-src-unique qin-src-situational">Unique</span> ${esc(`${b.label}: ${b.text}${b.condition ? ` (${b.condition})` : ""}`)} ${b.ticked ? "<b>· applied</b>" : '<span class="qin-muted">· not ticked</span>'}</li>`).join("")}</ul></div>` : "";

/**
 * The actor's "Tests with given skills" bonuses (schema v2.1) that match a Test side's skill: always-on ones apply;
 * situational ones use the Combat panel's ticks, or (ask: true, the user's own roll) a tick-box dialog pre-ticked
 * from the panel. Returns { parts, situational }.
 */
export async function skillTestSide(actor, skillKey, { ask = false, title = "" } = {}) {
  const sk = skillKey ? actor.getSkill?.(skillKey) : null;
  if (!sk || sk.martial) return { parts: [], situational: [] };
  const list = skillTestBonuses(rollBonuses(actor)).filter(b => appliesToSkill(b, skillKey));
  let ticked = tickedOf(actor);
  const sit = list.filter(b => b.mode === "situational");
  if (ask && sit.length) {
    const rows = sit.map((b, i) => `<label class="qin-inline"><input type="checkbox" name="sit_${i}"${ticked[b.key] ? " checked" : ""}> <span class="qin-src qin-src-unique qin-src-situational">Unique</span> ${esc(`${b.label}: ${b.text}`)}${b.condition ? ` <span class="qin-muted">(${esc(b.condition)})</span>` : ""}</label>`).join("");
    const fd = await formDialog({ title: title || `${actor.name}: ${sk.label} Test`, okLabel: "Roll",
      content: `<div class="qin-dialog"><div class="qin-dlg-bonuses"><span class="qin-muted">Situational: tick the ones that apply</span>${rows}</div></div>` });
    if (fd) { ticked = {}; sit.forEach((b, i) => { if (fd[`sit_${i}`]) ticked[b.key] = true; }); }
  }
  const u = skillTestParts(list, skillKey, { ticked });
  return { parts: u.parts, situational: u.situational };
}

/** A resistTest bonus offered as a tick box: "Steady Nerves: +2 to resist poison (condition)". */
const resistRowText = (b) => `${b.label}: ${b.text}${b.condition ? ` (${b.condition})` : ""}`;

/**
 * The actor's resistTest bonuses (schema v2.2) on a resist roll against an effect with `tags` (null = a plain
 * Resistance roll): { auto, offered } with each offered one's default tick (see resistParts). vs: the effect's user (uuid).
 */
export function resistOffer(actor, tags, vs = null) {
  const r = resistParts(rollBonuses(actor, vs), tags, { panelTicked: tickedOf(actor) });
  return { auto: r.auto, offered: r.offered };
}

/** Tick boxes for offered resistTest bonuses, as HTML (name = `${prefix}${i}`). */
export function resistBoxesHTML(offered, prefix = "rb_", attrs = () => "") {
  return offered.map((b, i) => `<label class="qin-inline"><input type="checkbox" name="${prefix}${i}"${attrs(b, i)}${b.ticked ? " checked" : ""}> <span class="qin-src qin-src-unique qin-src-situational">Unique</span> ${esc(resistRowText(b))}</label>`).join("");
}

/** A Chi (inner strength) choice for a character's roll, as HTML: +1 per 2 Chi, up to Earth (David, 2026-12-08). */
export function chiSelectHTML(actor, name = "inner") {
  const earth = Number(actor?.system?.aspects?.earth ?? 0);
  if (!actor?.isCharacter || earth < 1) return "";
  const chi = actor.system?.chi?.value ?? 0;
  const opts = Array.from({ length: earth + 1 }, (_, n) => `<option value="${n}">${n ? `+${n} (${n * 2} Chi${n * 2 > chi ? ", goes negative" : ""})` : "No Chi"}</option>`).join("");
  return `<label class="qin-inline" data-tooltip="Inner strength: +1 to the roll for every 2 Chi, up to Earth (${earth}). ${esc(actor.name)} has ${chi} Chi."><i class="fa-solid fa-yin-yang"></i> Chi <select name="${name}">${opts}</select></label>`;
}

/**
 * Before a player's resist roll: Chi to spend and the tick boxes for offered resistTest bonuses.
 * { ticked: { [key]: bool } | null, inner } — null when closed (no roll). No dialog when there's nothing to choose.
 */
export async function askResist(actor, offer, title) {
  const chi = chiSelectHTML(actor);
  if (!offer.offered.length && !chi) return { ticked: null, inner: 0 };
  const auto = offer.auto.length ? `<div class="qin-dlg-bonuses"><span class="qin-muted">Applied automatically</span>${offer.auto.map(b => `<div><span class="qin-src qin-src-unique">Unique</span> ${esc(resistRowText(b))}</div>`).join("")}</div>` : "";
  const boxes = offer.offered.length ? `<div class="qin-dlg-bonuses"><span class="qin-muted">Tick the ones that apply to this roll</span>${resistBoxesHTML(offer.offered)}</div>` : "";
  const fd = await formDialog({ title, okLabel: "Roll", content: `<div class="qin-dialog">${chi ? `<div class="qin-dlg-bonuses">${chi}</div>` : ""}${auto}${boxes}</div>` });
  if (!fd) return null;
  return { ticked: offer.offered.length ? Object.fromEntries(offer.offered.map((b, i) => [b.key, !!fd[`rb_${i}`]])) : null, inner: Math.max(0, Number(fd.inner) || 0) };
}

/** A tick-box dialog for a resist roll's offered bonuses; { [key]: bool }, or null (no dialog, or closed: the defaults). */
export async function askResistTicks(actor, offer, title) {
  if (!offer.offered.length) return null;
  const auto = offer.auto.length ? `<div class="qin-dlg-bonuses"><span class="qin-muted">Applied automatically</span>${offer.auto.map(b => `<div><span class="qin-src qin-src-unique">Unique</span> ${esc(resistRowText(b))}</div>`).join("")}</div>` : "";
  const fd = await formDialog({ title, okLabel: "Roll",
    content: `<div class="qin-dialog">${auto}<div class="qin-dlg-bonuses"><span class="qin-muted">Tick the ones that apply to this roll</span>${resistBoxesHTML(offer.offered)}</div></div>` });
  if (!fd) return null;
  return Object.fromEntries(offer.offered.map((b, i) => [b.key, !!fd[`rb_${i}`]]));
}

/**
 * Roll one side of an effect's Test for an actor: { total, parts, dice, roll, situational }. ask: tick boxes for
 * situational skill bonuses. resist = { tags, ticked, vs }: this is a resist roll, so resistTest bonuses count
 * (tags = the effect's tags; ticked = the tick boxes' answer or null for the defaults; vs = the effect's user uuid).
 */
export async function rollTestSide(actor, sideDef, { ask = false, title = "", resist = null, inner = 0 } = {}) {
  const sys = actor.system;
  inner = actor.isCharacter ? Math.max(0, Math.min(Number(inner) || 0, Number(sys.aspects?.earth) || 0)) : 0;
  if (inner) await actor.spendChi?.(inner * 2, "inner strength");
  const sk = sideDef.skill ? actor.getSkill(sideDef.skill) : null;
  const uniq = await skillTestSide(actor, sideDef.skill, { ask, title });
  if (resist) {
    const r = resistParts(rollBonuses(actor, resist.vs ?? null), resist.tags ?? [], { ticked: resist.ticked ?? null, panelTicked: tickedOf(actor) });
    uniq.parts = [...uniq.parts, ...r.parts];
    uniq.situational = [...uniq.situational, ...r.offered];
  }
  const { roll, dice } = await rollYinYang({ beginner: !!sk && sk.value === 0 });
  const list = [
    ...testSideParts(sideDef, { aspects: sys.aspects, resistance: sys.resistance, skill: sk ? { label: `${sk.label} (${SKILL_LEVELS[sk.value] ?? sk.value})`, value: sk.value } : null }),
    part("dice", `Yin / Yang ${dice.yin} / ${dice.yang}${dice.double && !dice.critFail ? ", double" : ""}`, dice.value),
    ...uniq.parts,
    ...(inner ? [part("modifier", `Inner strength (−${inner * 2} Chi)`, inner)] : []),
    ...(actor._penaltyParts?.(false) ?? []),
  ];
  await actor._afterDice?.(dice);
  return { total: sumParts(list), parts: list, dice, roll, situational: uniq.situational };
}

const bonusLine = (bonuses, aspects, who) => collectBonuses([{ id: "x", name: "", bonuses }], { aspects })
  .map((b, i) => `${b.text}${bonuses[i]?.vsSource ? ` against ${who}` : ""}`).join(", ");

/** Post the effect card for an active (its Chi and recharge already taken). Rolls the user's Test if there is one. */
export async function postEffectCard(actor, item, { selfApplied = false } = {}) {
  const eff = normalizeEffect(item.system.effect);
  if (!eff) return null;
  const fight = currentFight();
  let roll = null;
  if (eff.test) roll = await rollTestSide(actor, eff.test.user, { ask: true, title: `${actor.name}: ${item.name}` });
  const aspects = actor.system.aspects;
  const fail = bonusLine(eff.onFail, aspects, actor.name), succ = bonusLine(eff.onSuccess, aspects, actor.name);
  const buttons = effectButtons(eff);
  const lines = [
    `<p class="qin-sig-meta">${esc(EFFECT_TARGETS[eff.target])} · ${esc(durationText(eff.duration))}${eff.test ? ` · ${esc(testText(eff.test, skillLabel))}` : ""}</p>`,
    item.system.description ? `<div class="qin-effect-text">${item.system.description}</div>` : "",
    fail ? `<p><b>${eff.test ? "If they lose:" : "Effect:"}</b> ${esc(fail)}</p>` : "",
    eff.note ? `<p><b>${fail ? "Also" : eff.test ? "If they lose" : "Effect"}:</b> ${esc(eff.note)}</p>` : "",
    succ ? `<p><b>If they resist:</b> ${esc(succ)}</p>` : eff.test ? `<p class="qin-muted">Resisted: no effect. Ties go to the target.</p>` : "",
    roll ? `<div class="qin-effect-roll"><span class="qin-muted">${esc(actor.name)}'s Test</span>${parts(roll.parts)}<div class="qin-total">Total <b>${roll.total}</b>${roll.dice.critFail ? " · critical failure: everyone resists" : ""}</div>${sitList(roll.situational)}</div>` : "",
  ];
  const content = `<div class="qin-chat qin-effect-card"><h3><span class="qin-src qin-src-unique">Unique</span> ${esc(item.name)}</h3>
    <p class="qin-muted">Used by <b>${esc(actor.name)}</b>${item.system.chiCost ? ` · ${item.system.chiCost} Chi` : ""}</p>${lines.join("")}
    <div class="qin-buttons">${buttons.map(b => `<button type="button" data-qin-action="${b.action}"${b.gmOnly ? " data-qin-gm-only" : ""}>${b.label}</button>`).join("")}</div></div>`;
  const tok = attackerToken(actor);
  // "Against him" bonuses are matched by uuid: use the token's actor (an unlinked token's own actor) when there is one
  const src = tok?.actor ?? actor;
  return Chat().create({
    speaker: Chat().getSpeaker({ actor }), content, rolls: roll ? [roll.roll] : [],
    flags: { [SYSTEM_ID]: { kind: "effect", user: src.uuid, userName: actor.name, itemId: item.id, itemName: item.name, effect: eff,
      total: roll?.total ?? null, critFail: !!roll?.dice.critFail, disposition: tok?.document?.disposition ?? 1, fight, selfApplied } },
  });
}

/* ---------------------------------------- landing an effect */

const srcOf = (flags, messageId = "") => ({ itemId: flags.itemId, itemName: flags.itemName, actorUuid: flags.user, actorName: flags.userName, messageId });

/**
 * Put an outcome of the card's effect on a target actor (through the GM if the user can't update it). Returns the entry.
 * via: "apply" (the GM's Apply) or "resist" (a resist roll). Players may only land their own resist roll's outcome.
 */
export async function landEffect(message, target, outcome, { via = "apply" } = {}) {
  const flags = message.flags[SYSTEM_ID];
  const eff = normalizeEffect(flags.effect);
  if (!eff) return null;
  if (!game.user.isGM && !playerMayLand(eff, via)) { ui.notifications.warn("Only the GM can apply that."); return null; }
  const entry = appliedEffect(eff, outcome, srcOf(flags, message.id), currentFight(), uid());
  if (!entry) return null;
  if (target.isOwner) {
    const st = getState(target);
    st.effects = withEffect(st.effects, entry);
    await saveState(target, st);
    return entry;
  }
  const gm = game.users.activeGM;
  if (!gm) { ui.notifications.warn("The GM needs to be connected to apply that."); return null; }
  try {
    const r = await gm.query(QUERY, { userId: game.user.id, targetUuid: target.uuid, outcome, via, messageId: message.id }, { timeout: 15000 });
    return r?.ok ? entry : null;
  } catch (e) { ui.notifications.warn(e.message); return null; }
}

function landedLine(target, entry) {
  return entry ? `${esc(target.name)}: ${esc(appliedText(entry, target.system.aspects) || "in effect")} (${esc(durationLabel(entry))})` : `${esc(target.name)}: no effect`;
}
const durationLabel = (entry) => entry.restOfFight ? (entry.scene ? "this scene" : "rest of the fight") : !entry.combat ? "until ended" : `${entry.rounds} round${entry.rounds === 1 ? "" : "s"}`;

/** The player's own character: a controlled token they own, or their assigned character. */
function myCharacter() {
  const tok = canvas?.tokens?.controlled?.find(t => t.actor?.isOwner && t.actor.type !== "unit");
  return tok?.actor ?? game.user.character ?? null;
}

/** The tags of the card's effect (its own, or from the user's Test skill). */
const cardTags = (flags) => effectTags(normalizeEffect(flags.effect));

/**
 * A resist roll by one target against the card's total: { total, parts, outcome, dice, roll, situational }.
 * ticked: the resistTest tick boxes ({ key: bool }), or null for the defaults.
 */
async function resistRoll(flags, target, ticked = null, inner = 0) {
  const r = await rollTestSide(target, flags.effect.test.resist, { inner, resist: { tags: cardTags(flags), ticked, vs: flags.user ?? null } });
  const outcome = resistOutcome({ userTotal: Number(flags.total) || 0, resistTotal: r.total, userCritFail: flags.critFail, resistCritFail: r.dice.critFail });
  return { ...r, outcome };
}

/* ---------------------------------------- chat card buttons */

export function onRenderEffectCard(message, html, flags) {
  html.querySelectorAll("[data-qin-action]").forEach((btn) => {
    // Older cards: "Take it" / "Apply to me" / "Apply (GM)" are the GM's Apply now
    const a = effectAction(btn.dataset.qinAction);
    if (a === "effectApply" && !game.user.isGM) return btn.remove();
    if (a === "effectApply" && btn.textContent !== "Apply") btn.textContent = "Apply";
    btn.addEventListener("click", (ev) => { ev.preventDefault(); onEffectClick(a, message, flags).catch(e => { console.error(e); ui.notifications.error(e.message); }); });
  });
}

/** A click on an effect card's button: the GM gets the scene picker; a player can only Resist with their own character. */
export async function onEffectClick(action, message, flags) {
  const eff = normalizeEffect(flags.effect);
  if (!eff) return;
  action = effectAction(action);
  if (action === "effectResist" && !eff.test) action = "effectApply";
  if (game.user.isGM) return new EffectTargetPicker({ message, mode: action === "effectResist" ? "resist" : "apply" }).render({ force: true });
  if (action !== "effectResist") return ui.notifications.warn("Only the GM can apply that.");
  const me = myCharacter();
  if (!me) return ui.notifications.warn("Select your token (or have a character assigned) first.");
  // One resist per card: a character who already failed this card's Test can't roll again to shake it off
  if (getState(me).effects.some(e => e.messageId && e.messageId === message.id)) return ui.notifications.info(`${me.name} has already rolled against this.`);
  // resistTest bonuses that don't apply by themselves: a tick-box dialog first
  const ask = await askResist(me, resistOffer(me, cardTags(flags), flags.user ?? null), `${me.name} resists ${flags.itemName}`);
  if (!ask) return;
  const r = await resistRoll(flags, me, ask.ticked, ask.inner);
  const entry = await landEffect(message, me, r.outcome, { via: "resist" });
  return Chat().create({
    speaker: Chat().getSpeaker({ actor: me }), rolls: [r.roll],
    content: `<div class="qin-chat"><h3>${esc(me.name)} resists ${esc(flags.itemName)}</h3>${parts(r.parts)}<div class="qin-total">Total <b>${r.total}</b> vs <b>${flags.total}</b> (${esc(flags.userName)})</div>
      <div class="qin-result ${r.outcome === "success" ? "ok" : "fail"}">${r.outcome === "success" ? "Resisted" : "Fails to resist"}</div>${sitList(r.situational)}<p>${landedLine(me, entry)}</p></div>`,
  });
}

/* ---------------------------------------- GM: pick targets on the scene */

const api = globalThis.foundry?.applications?.api;

export class EffectTargetPicker extends (api?.ApplicationV2 ?? class {}) {
  static DEFAULT_OPTIONS = {
    classes: ["qin", "qin-effect-picker"],
    position: { width: 440, height: "auto" },
    window: { resizable: true, icon: "fa-solid fa-users" },
    actions: { apply: EffectTargetPicker.#onApply, closePicker: function () { this.close(); }, all: EffectTargetPicker.#onAll },
  };

  constructor({ message, mode }) {
    super({ id: `qin-effect-picker-${message.id}` });
    this.message = message;
    this.flags = message.flags[SYSTEM_ID];
    this.mode = mode; // "apply" (onFail on every ticked actor) or "resist" (each rolls)
    this.results = null;
  }

  get title() { return `${this.flags.itemName}: ${this.mode === "resist" ? "who resists" : "who takes it"}`; }

  /** Character and henchman tokens on the current scene, the user's side first. */
  tokens() {
    const list = (canvas?.scene?.tokens ?? []).filter(t => t.actor && ["character", "henchman"].includes(t.actor.type))
      .map(t => ({ id: t.id, name: t.name, disposition: t.disposition, actor: t.actor }));
    return sortForPicker(list, this.flags.disposition);
  }

  async _renderHTML() {
    const side = (d) => d > 0 ? "Friendly" : d < 0 ? "Hostile" : "Neutral";
    if (this.results) {
      const rows = this.results.map(r => `<li><b>${esc(r.name)}</b>${r.total != null ? `: ${r.total} vs ${this.flags.total} · <span class="${r.outcome === "success" ? "ok" : "fail"}">${r.outcome === "success" ? "resisted" : "fails"}</span>` : ""}<br><span class="qin-muted">${r.line}</span></li>`).join("");
      return `<div class="qin-picker"><ul class="qin-picker-results">${rows || "<li>No one ticked.</li>"}</ul><p class="qin-muted">Posted to chat.</p>
        <div class="qin-buttons"><button type="button" data-action="closePicker">Close</button></div></div>`;
    }
    const toks = this.tokens();
    const eff = normalizeEffect(this.flags.effect);
    const tags = this.mode === "resist" ? cardTags(this.flags) : null;
    // Resist: each actor's resistTest bonuses (schema v2.2): the automatic ones listed, the rest as tick boxes
    const resistRows = (t) => {
      if (!tags) return "";
      const o = resistOffer(t.actor, tags, this.flags.user ?? null), chi = chiSelectHTML(t.actor, `chi_${t.id}`);
      if (!o.auto.length && !o.offered.length && !chi) return "";
      const auto = o.auto.map(b => `<div class="qin-muted"><span class="qin-src qin-src-unique">Unique</span> ${esc(`${b.label}: ${b.text}`)} · applied</div>`).join("");
      return `<div class="qin-picker-bonuses">${chi}${auto}${resistBoxesHTML(o.offered, `rb_${t.id}_`, (b) => ` data-rb-token="${t.id}" data-rb-key="${esc(b.key)}"`)}</div>`;
    };
    const rows = toks.map(t => `<label class="qin-picker-row"><input type="checkbox" name="t" value="${t.id}"><span class="qin-cp-grow">${esc(t.name)}</span><span class="qin-muted">${side(t.disposition)}</span></label>${resistRows(t)}`).join("");
    return `<div class="qin-picker"><p class="qin-muted">${esc(this.flags.userName)} · ${esc(EFFECT_TARGETS[eff.target])} · ${esc(durationText(eff.duration))}${this.mode === "resist" ? ` · Test total ${this.flags.total}` : ""}</p>
      <div class="qin-picker-list">${rows || "<p>No character or henchman tokens on this scene.</p>"}</div>
      <div class="qin-buttons"><button type="button" data-action="all" data-side="mine">Tick my side</button><button type="button" data-action="all" data-side="other">Tick the other side</button>
      <button type="button" class="qin-primary" data-action="apply">${this.mode === "resist" ? "Roll resist and apply" : "Apply"}</button></div></div>`;
  }

  _replaceHTML(result, content) { content.innerHTML = result; }

  static #onAll(event, target) {
    const mine = target.dataset.side === "mine";
    const sign = Math.sign(Number(this.flags.disposition) || 0);
    const byId = new Map(this.tokens().map(t => [t.id, t]));
    this.element.querySelectorAll('input[name="t"]').forEach(cb => {
      const t = byId.get(cb.value);
      cb.checked = (Math.sign(Number(t?.disposition) || 0) === sign) === mine;
    });
  }

  static async #onApply() {
    if (!game.user.isGM) return ui.notifications.warn("Only the GM can apply that.");
    const ids = [...this.element.querySelectorAll('input[name="t"]:checked')].map(cb => cb.value);
    const byId = new Map(this.tokens().map(t => [t.id, t]));
    // Per-actor resistTest tick boxes: { tokenId: { key: bool } } (an actor without boxes: the defaults)
    const rb = {};
    for (const cb of this.element.querySelectorAll("input[data-rb-token]")) (rb[cb.dataset.rbToken] ??= {})[cb.dataset.rbKey] = !!cb.checked;
    const results = [], rolls = [];
    for (const id of ids) {
      const t = byId.get(id);
      if (!t) continue;
      // The user already has his share of a buff from using it (his own bonuses): don't stack a second copy
      if (this.mode === "apply" && this.flags.selfApplied && t.actor.uuid === this.flags.user) {
        results.push({ name: t.name, total: null, line: `${esc(t.name)}: already has it (used the skill)` });
        continue;
      }
      if (this.mode === "resist") {
        const inner = Number(this.element.querySelector?.(`select[name="chi_${id}"]`)?.value) || 0;
        const r = await resistRoll(this.flags, t.actor, rb[id] ?? null, inner);
        const entry = await landEffect(this.message, t.actor, r.outcome, { via: "resist" });
        rolls.push(r.roll);
        results.push({ name: t.name, total: r.total, outcome: r.outcome, parts: r.parts, situational: r.situational, line: landedLine(t.actor, entry) });
      } else {
        const entry = await landEffect(this.message, t.actor, "fail");
        results.push({ name: t.name, total: null, line: landedLine(t.actor, entry) });
      }
    }
    this.results = results;
    if (results.length) {
      const body = results.map(r => r.total != null
        ? `<div class="qin-effect-result"><b>${esc(r.name)}</b>: ${r.total} vs ${this.flags.total} · <span class="qin-result-inline ${r.outcome === "success" ? "ok" : "fail"}">${r.outcome === "success" ? "resisted" : "fails"}</span>${parts(r.parts)}${sitList(r.situational)}<p class="qin-muted">${r.line}</p></div>`
        : `<p>${r.line}</p>`).join("");
      await Chat().create({ speaker: { alias: this.flags.itemName }, rolls,
        content: `<div class="qin-chat"><h3><span class="qin-src qin-src-unique">Unique</span> ${esc(this.flags.itemName)} (${esc(this.flags.userName)})${this.mode === "resist" ? ": resist rolls" : ""}</h3>${body}</div>` });
    }
    this.render();
  }
}

/* ---------------------------------------- GM side of a player's click */

export function registerSkillEffects() {
  Hooks.once("init", () => {
    CONFIG.queries[QUERY] = skillEffectQuery;
  });
}

/**
 * The GM's side of a player's request to land an effect. Refused unless it is the player's own resist roll against
 * an enemy effect with a Test, on a character they own (buffs and Test-less effects are the GM's: David, 2026-11-05).
 */
export async function skillEffectQuery({ userId, targetUuid, outcome, via, messageId }) {
  if (!game.user.isGM) return { ok: false };
  const user = game.users.get(userId);
  const flags = game.messages.get(messageId)?.flags?.[SYSTEM_ID];
  if (flags?.kind !== "effect") return { ok: false };
  const eff = normalizeEffect(flags.effect);
  const target = targetUuid ? await fromUuid(targetUuid) : null;
  if (!user || !target || !eff) return { ok: false };
  if (!user.isGM && (!playerMayLand(eff, via) || !target.testUserPermission(user, "OWNER"))) return { ok: false, refused: true };
  const entry = appliedEffect(eff, outcome === "success" ? "success" : "fail", srcOf(flags, messageId), currentFight(), uid());
  if (!entry) return { ok: true };
  const st = getState(target);
  st.effects = withEffect(st.effects, entry);
  await saveState(target, st);
  return { ok: true };
}

// Skill checks (David, 2026-12-01; mockups approved). The GM opens the Skill Check panel from the dock, picks an Aspect,
// a Skill (or none: a pure Aspect Test), a difficulty from the rulebook's ladder (or a custom one), what it's for and
// which players roll, and presses Ask. Each chosen player gets a chat card with a Roll button for his character
// (Aspect + Skill, Yin/Yang); the GM gets one card that fills in as the rolls come in. "Hide the difficulty" keeps the
// number off the players' cards and rolls. The check also shows in the middle of the screen for everyone (over the
// cutscene while one plays) until everyone has rolled.
// The cutscene bar has a Skill check button (recorded like any action), and the Cutscene Maker a "Skill check" step.
import { SYSTEM_ID, ASPECTS, SKILLS } from "./config.mjs";
import { Chat } from "./dice.mjs";

const SOCKET = `system.${SYSTEM_ID}`, CHECKS = "skillChecks";
const esc = (t) => foundry.utils.escapeHTML?.(String(t ?? "")) ?? String(t ?? "");
/** The rulebook's difficulty ladder. */
export const DIFFICULTIES = [[3, "Child's play"], [5, "Easy"], [6, "Average"], [9, "Difficult"], [11, "Very difficult"], [13, "Heroic"], [15, "Legendary"]];
export const diffName = (st) => DIFFICULTIES.find(([v]) => v === Number(st))?.[1] ?? "Custom";
const ASPECT_KEYS = Object.keys(ASPECTS);

const store = () => { try { return game.settings.get(SYSTEM_ID, CHECKS) ?? {}; } catch { return {}; } };
const checks = () => store().list ?? [];
export const getCheck = (id) => checks().find(c => c.id === id) ?? null;
const current = () => { const s = store(); return s.cur ? getCheck(s.cur) : null; };
const isActiveGM = () => game.user.isGM && (!game.users.activeGM || game.users.activeGM.isSelf);
/** The players who can roll: non-GM users with a character. */
export const rollers = () => game.users.filter(u => !u.isGM && u.character);

/* ------------------------------------------------------------------ wording */
const skillLabel = (k) => (k ? SKILLS[k]?.label ?? k : "");
export function checkTitle(c) {
  const a = ASPECTS[c.aspect]?.label ?? "?";
  return c.skill ? `${a} + ${skillLabel(c.skill).replace(/ \(.*\)$/, "")}` : `${a} Test`;
}
const diffText = (c, gm) => (c.hide && !gm ? "Difficulty: hidden" : `Difficulty: ${diffName(c.st)} (${c.st})`);
/** What one roll came to, in words. */
function resultText(r, c) {
  if (r.critFail) return { cls: "bad", txt: `${r.total} · double zero, critical failure` };
  const ok = r.total >= c.st, bal = r.double ? "Yin/Yang Balance · " : "";
  return ok ? { cls: r.double ? "crit" : "good", txt: `${r.total} · ${bal}success${r.double ? "" : `, margin ${r.total - c.st}`}` }
    : { cls: "bad", txt: `${r.total} · ${bal}failed by ${c.st - r.total}` };
}
/** "Chong Yue: Wood 3 + Survival 2" for this user's character. */
function rollLabel(c, actor) {
  if (!actor) return "Roll";
  const a = Number(actor.system?.aspects?.[c.aspect] ?? 0), sk = c.skill ? actor.getSkill?.(c.skill) : null;
  const spec = c.skill ? actor.system?.skills?.[c.skill]?.spec : "";
  return `Roll (${actor.name}: ${ASPECTS[c.aspect]?.label} ${a}${c.skill ? ` + ${skillLabel(c.skill).replace(/ \(.*\)$/, "")}${spec ? ` (${spec})` : ""} ${sk?.value ?? 0}` : ""})`;
}

/** Inner strength (rulebook: +1 per 2 Chi, up to the Earth aspect): the player picks it before rolling (David, 2026-12-01). */
const chiPick = {};
function chiPicker(id, actor) {
  if (!actor?.isCharacter) return "";
  const earth = Number(actor.system?.aspects?.earth ?? 0); if (earth < 1) return "";
  const cur = Math.min(chiPick[id] ?? 0, earth), chi = actor.system?.chi?.value ?? 0;
  const opts = Array.from({ length: earth + 1 }, (_, n) => `<option value="${n}" ${n === cur ? "selected" : ""}>${n ? `+${n} (${n * 2} Chi${n * 2 > chi ? ", goes negative" : ""})` : "No Chi"}</option>`).join("");
  return `<label class="qin-sc-chi" data-tooltip="Inner strength: +1 to the roll for every 2 Chi, up to your Earth (${earth}). You have ${chi} Chi."><i class="fa-solid fa-yin-yang"></i> Chi <select data-sc-chi="${id}">${opts}</select></label>`;
}
function wireChi(root) {
  for (const sel of root.querySelectorAll?.("select[data-sc-chi]") ?? []) sel.onchange = (e) => { chiPick[sel.dataset.scChi] = Number(e.target.value) || 0; };
}

/* ------------------------------------------------------------------ chat cards */
function askCardHTML(c) {
  return `<div class="qin-sc" data-sc="${c.id}"><div class="k">Skill check</div><div class="t">${esc(checkTitle(c))}</div>
    <div class="d">${c.label ? `${esc(c.label)} · ` : ""}${esc(diffText(c, false))}</div>
    <button type="button" class="qin-sc-roll" data-sc="${c.id}"><i class="fa-solid fa-dice"></i> Roll</button></div>`;
}
function gmCardHTML(c) {
  const rows = (c.who ?? []).map(w => {
    const r = c.results?.[w.key];
    if (!r) return `<div class="r"><span>${esc(w.name)}</span><span class="wait">waiting…</span></div>`;
    const t = resultText(r, c);
    return `<div class="r"><span>${esc(r.name)}</span><span class="${t.cls}">${t.cls === "crit" ? "★ " : ""}${esc(t.txt)}</span></div>`;
  }).join("");
  const npcs = Object.entries(c.results ?? {}).filter(([k]) => !(c.who ?? []).some(w => w.key === k)).map(([, r]) => {
    const t = resultText(r, c); return `<div class="r"><span>${esc(r.name)} <small>NPC</small></span><span class="${t.cls}">${t.cls === "crit" ? "★ " : ""}${esc(t.txt)}</span></div>`; }).join("");
  return `<div class="qin-sc gm" data-sc="${c.id}"><div class="k">Skill check · ST ${c.st} (${esc(diffName(c.st))})${c.hide ? " · hidden" : ""}${c.mod ? ` · modifier ${c.mod > 0 ? "+" : ""}${c.mod}` : ""}</div>
    <div class="t">${esc(checkTitle(c))}</div>${c.label ? `<div class="d">${esc(c.label)}</div>` : ""}<div class="rs">${rows}${npcs}</div></div>`;
}

/* ------------------------------------------------------------------ GM: ask */
/**
 * Ask for a check. check: { aspect, skill, st, hide, mod, label, users: [userId] | "all" }.
 * Returns the stored check, or null.
 */
export async function askSkillCheck(spec, { cutscene = null } = {}) {
  if (!game.user.isGM) return null;
  const users = spec.users === "all" ? rollers().filter(u => u.active) : (spec.users ?? []).map(id => game.users.get(id)).filter(u => u?.character);
  if (!users.length) { ui.notifications.warn("No player to ask: pick at least one player with a character."); return null; }
  const c = {
    id: foundry.utils.randomID(10), aspect: ASPECT_KEYS.includes(spec.aspect) ? spec.aspect : "metal", skill: spec.skill || "",
    st: Math.max(0, Number(spec.st) || 0), hide: !!spec.hide, mod: Number(spec.mod) || 0, label: String(spec.label ?? "").trim(),
    who: users.map(u => ({ key: u.id, user: u.id, name: u.character.name })), results: {}, time: Date.now(),
    cutscene: cutscene ?? !!game.settings.get(SYSTEM_ID, "cutscene")?.active, closed: false,
  };
  const gmMsg = await Chat().create({ content: gmCardHTML(c), whisper: game.users.filter(u => u.isGM).map(u => u.id), speaker: { alias: "Skill check" }, flags: { [SYSTEM_ID]: { skillCheck: c.id, gmCard: true } } });
  c.msg = gmMsg?.id ?? null;
  await Chat().create({ content: askCardHTML(c), whisper: users.map(u => u.id), speaker: { alias: "Gamemaster" }, flags: { [SYSTEM_ID]: { skillCheck: c.id } } });
  await save(c, true);
  return c;
}
async function save(c, makeCurrent = false) {
  const s = store(), list = (s.list ?? []).filter(x => x.id !== c.id);
  list.push(c); while (list.length > 12) list.shift();
  await game.settings.set(SYSTEM_ID, CHECKS, { list, cur: makeCurrent ? c.id : s.cur });
}
/** GM: record a roll and refresh the GM's card. */
async function record(id, key, r) {
  const c = getCheck(id); if (!c || c.results?.[key]) return;
  c.results = { ...(c.results ?? {}), [key]: r };
  await save(c);
  const m = c.msg ? game.messages.get(c.msg) : null;
  if (m) await m.update({ content: gmCardHTML(c) });
  // everyone has rolled: the check leaves the cutscene a little later
  if ((c.who ?? []).every(w => c.results[w.key]) && !c.closed) setTimeout(() => closeCheck(id), 9000);
}
export async function closeCheck(id) {
  if (!isActiveGM()) return;
  const c = getCheck(id); if (!c || c.closed) return;
  c.closed = true; await save(c);
}

/* ------------------------------------------------------------------ rolling */
/** A player rolls for his character (or the GM for an NPC actor). */
export async function rollForCheck(id, actor = null, inner = null) {
  const c = getCheck(id); if (!c) return ui.notifications.warn("That skill check is no longer open.");
  const gmNpc = game.user.isGM && actor;
  actor ??= game.user.character;
  if (!actor) return ui.notifications.warn("You have no character assigned to roll with.");
  const key = gmNpc ? `a:${actor.id}` : game.user.id;
  if (!gmNpc && !(c.who ?? []).some(w => w.key === key)) return ui.notifications.warn("This check isn't for you.");
  if (c.results?.[key]) return ui.notifications.info("You've already rolled for this check.");
  if (rolling.has(id + key)) return;
  rolling.add(id + key);
  try {
    inner = gmNpc ? 0 : Math.max(0, Number(inner ?? chiPick[id] ?? 0) || 0);
    const res = await actor.rollTest({ prompt: false, inner, aspect: c.aspect, skill: c.skill, st: c.hide ? "" : c.st, modifier: c.mod, label: `Skill check: ${checkTitle(c)}${c.label ? ` · ${c.label}` : ""}` });
    if (!res) return;
    const r = { name: actor.name, total: res.total, double: !!res.dice?.double && !res.dice?.critFail, critFail: !!res.dice?.critFail };
    if (game.user.isGM) await record(id, key, r);
    else game.socket.emit(SOCKET, { action: "skillCheckRoll", id, key, r });
    Overlay.mark(id, key, r);
  } finally { rolling.delete(id + key); }
}
const rolling = new Set();
/** GM: roll for the actors of the selected tokens (NPCs). */
async function rollNpcs(id) {
  const actors = [...new Set((canvas?.tokens?.controlled ?? []).map(t => t.actor).filter(a => a && !a.isUnit))];
  if (!actors.length) return ui.notifications.warn("Select the NPCs' tokens first, then press Roll for an NPC.");
  for (const a of actors) await rollForCheck(id, a);
}

/* ------------------------------------------------------------------ chat card buttons */
Hooks.on("renderChatMessageHTML", (m, html) => {
  const id = m.flags?.[SYSTEM_ID]?.skillCheck; if (!id || m.flags?.[SYSTEM_ID]?.gmCard) return;
  const btn = html.querySelector?.(".qin-sc-roll"); if (!btn) return;
  const c = getCheck(id), mine = c && (c.who ?? []).some(w => w.key === game.user.id);
  if (game.user.isGM) { btn.disabled = true; btn.innerHTML = `<i class="fa-solid fa-dice"></i> The players roll`; return; }
  const r = c?.results?.[game.user.id];
  if (r) { btn.disabled = true; btn.innerHTML = `Rolled: ${r.total}`; return; }
  if (!mine) { btn.remove(); return; }
  btn.innerHTML = `<i class="fa-solid fa-dice"></i> ${esc(rollLabel(c, game.user.character))}`;
  btn.insertAdjacentHTML("beforebegin", chiPicker(id, game.user.character)); wireChi(btn.parentElement);
  btn.onclick = (e) => { e.preventDefault(); rollForCheck(id); };
});

/* ------------------------------------------------------------------ over the cutscene */
const Overlay = {
  el: null, local: {},
  mark(id, key, r) { (this.local[id] ??= {})[key] = r; this.render(); },
  render() {
    const c = current(), cs = (() => { try { return !!game.settings.get(SYSTEM_ID, "cutscene")?.active; } catch { return false; } })();
    // shown in the middle of the screen for a cutscene check while the cutscene plays, and for any other check
    // the players were asked (David, 2026-12-08) until everyone has rolled or the GM takes it down
    const fresh = c && Date.now() - (c.time ?? 0) < 3 * 3600e3;
    const show = c && !c.closed && (c.cutscene ? cs : fresh && (c.who ?? []).length > 0);
    if (!show) { if (this.el) { this.el.classList.remove("on"); const e = this.el; setTimeout(() => { if (!e.classList.contains("on")) e.style.display = "none"; }, 400); } return; }
    css();
    this.el ??= Object.assign(document.createElement("div"), { id: "qin-sc-over" });
    if (!this.el.isConnected) document.body.appendChild(this.el);
    const res = { ...(this.local[c.id] ?? {}), ...(c.results ?? {}) }, me = game.user.id;
    const mine = !game.user.isGM && (c.who ?? []).some(w => w.key === me), rolled = res[me];
    const secret = c.hide && !game.user.isGM;   // hidden difficulty: players see the totals, not who passed (David, 2026-12-08)
    const chips = (c.who ?? []).filter(w => w.key !== me || game.user.isGM).map(w => {
      const r = res[w.key]; if (!r) return `<span class="w">${esc(w.name)} …</span>`;
      if (secret) return `<span>${esc(r.name)} ${r.total}</span>`;
      const ok = !r.critFail && r.total >= c.st;
      return `<span class="${ok ? "ok" : "no"}">${esc(r.name)} ${ok ? "✓" : "✕"} ${r.total}</span>`;
    }).join("");
    this.el.innerHTML = `<div class="k">Skill check${game.user.isGM ? `<a class="x" title="Take the check off the screen"><i class="fa-solid fa-xmark"></i></a>` : ""}</div>
      <div class="t">${esc(checkTitle(c))}</div><div class="d">${c.label ? `${esc(c.label)} · ` : ""}${esc(diffText(c, game.user.isGM))}</div>
      ${mine ? (rolled ? (() => { if (secret) return `<div class="mine">You rolled ${rolled.total}</div>`; const ok = !rolled.critFail && rolled.total >= c.st;
        return `<div class="mine ${ok ? "ok" : "no"}">You rolled ${rolled.total} ${ok ? "✓ success" : `✕ ${rolled.critFail ? "critical failure" : "failed"}`}</div>`; })() : `${chiPicker(c.id, game.user.character)}<button type="button" class="go"><i class="fa-solid fa-dice"></i> ${esc(rollLabel(c, game.user.character))}</button>`) : ""}
      <div class="who">${chips}</div>`;
    wireChi(this.el);
    this.el.querySelector(".go")?.addEventListener("click", () => rollForCheck(c.id));
    this.el.querySelector(".x")?.addEventListener("click", () => closeCheck(c.id));
    this.el.style.display = "block"; void this.el.offsetWidth; this.el.classList.add("on");
  },
};

/* ------------------------------------------------------------------ GM: the panel */
const Panel = {
  el: null, onAsk: null, stepMode: false,
  f: { aspect: "wood", skill: "", st: 9, custom: "", hide: false, mod: 0, label: "", users: null, all: true },
  open({ onAsk = null, step = false, preset = null } = {}) {
    if (!game.user.isGM) return;
    css();
    this.onAsk = onAsk; this.stepMode = step;
    if (preset) Object.assign(this.f, preset);
    this.el ??= Object.assign(document.createElement("div"), { id: "qin-sc-panel" });
    if (!this.el.isConnected) document.body.appendChild(this.el);
    this.el.style.display = "block"; this.render(); game.qinDock?.refresh?.();
  },
  close() { if (this.el) this.el.style.display = "none"; this.onAsk = null; this.stepMode = false; game.qinDock?.refresh?.(); },
  isOpen() { return this.el?.style.display === "block"; },
  toggle() { this.isOpen() ? this.close() : this.open(); },
  render() {
    const f = this.f, el = this.el; if (!el) return;
    const players = rollers();
    if (!f.users) f.users = players.filter(u => u.active).map(u => u.id);
    const chip = (on, attrs, txt, off = false) => `<span class="c ${on ? "on" : ""} ${off ? "off" : ""}" ${attrs}>${txt}</span>`;
    const skillOpts = Object.entries(SKILLS).map(([k, v]) => `<option value="${k}" ${f.skill === k ? "selected" : ""}>${esc(v.label)}</option>`).join("");
    const isCustom = !DIFFICULTIES.some(([v]) => v === Number(f.st));
    const live = !this.stepMode && !this.onAsk ? "" : this.stepMode ? `<div class="note">This adds a step to the cutscene; the check is asked when the step plays.</div>` : `<div class="note">Recorded as a cutscene step while you record.</div>`;
    el.innerHTML = `<div class="hd">Skill check<a class="x" title="Close"><i class="fa-solid fa-xmark"></i></a></div>
      <div class="lb">Aspect</div><div class="row">${ASPECT_KEYS.map(k => chip(f.aspect === k, `data-a="aspect" data-v="${k}"`, ASPECTS[k].label)).join("")}</div>
      <div class="lb">Skill</div><div class="row"><select class="sk"><option value="" ${f.skill ? "" : "selected"}>None: a pure Aspect Test</option>${skillOpts}</select></div>
      <div class="lb">Difficulty (success threshold)</div><div class="row">${DIFFICULTIES.map(([v, n]) => chip(Number(f.st) === v, `data-a="st" data-v="${v}"`, `<b>${v}</b> ${n}`)).join("")}
        ${chip(isCustom, `data-a="custom"`, `Custom <input class="cu" type="number" min="0" max="40" value="${isCustom ? f.st : f.custom || ""}">`)}</div>
      <div class="lb">What for (shown to the players)</div><div class="row"><input class="lbl" type="text" placeholder="Find a clearing to camp in the dark woods" value="${esc(f.label)}"></div>
      <div class="lb">Who rolls</div><div class="row">${this.stepMode ? chip(f.all, `data-a="all"`, "All players online when it plays") : ""}
        ${(!this.stepMode || !f.all) ? players.map(u => chip(f.users.includes(u.id), `data-a="user" data-v="${u.id}"`, `${esc(u.name)} (${esc(u.character.name)})${u.active ? "" : " · away"}`)).join("") || `<span class="none">No player has a character yet.</span>` : ""}</div>
      <div class="row opts"><label><input type="checkbox" class="hide" ${f.hide ? "checked" : ""}> Hide the difficulty from players</label>
        <label>Modifier <input class="mod" type="number" value="${Number(f.mod) || 0}"></label></div>
      ${live}
      <div class="row btns"><span class="btn ask"><i class="fa-solid fa-dice"></i> ${this.stepMode ? "Add step" : "Ask for the check"}</span>${this.stepMode ? "" : `<span class="btn npc" title="Roll this check for the selected tokens' actors">Roll for an NPC…</span>`}</div>`;
    const q = (s) => el.querySelector(s);
    q(".x").onclick = () => this.close();
    for (const c of el.querySelectorAll("[data-a]")) c.onclick = (e) => {
      const a = c.dataset.a, v = c.dataset.v;
      if (a === "aspect") f.aspect = v;
      else if (a === "st") f.st = Number(v);
      else if (a === "custom") { if (e.target.tagName === "INPUT") return; const n = Number(q(".cu").value); if (n >= 0 && q(".cu").value !== "") f.st = n; else { q(".cu").focus(); return; } }
      else if (a === "user") f.users = f.users.includes(v) ? f.users.filter(x => x !== v) : [...f.users, v];
      else if (a === "all") f.all = !f.all;
      this.render();
    };
    q(".cu").oninput = (e) => { f.custom = e.target.value; if (e.target.value !== "") f.st = Number(e.target.value); };
    q(".cu").onchange = () => this.render();
    q(".sk").onchange = (e) => { f.skill = e.target.value; };
    q(".lbl").oninput = (e) => { f.label = e.target.value; };
    q(".hide").onchange = (e) => { f.hide = e.target.checked; };
    q(".mod").oninput = (e) => { f.mod = Number(e.target.value) || 0; };
    q(".ask").onclick = async () => {
      const spec = { aspect: f.aspect, skill: f.skill, st: Number(f.st) || 0, hide: f.hide, mod: Number(f.mod) || 0, label: f.label, users: this.stepMode && f.all ? "all" : [...f.users] };
      if (!(spec.st > 0)) return ui.notifications.warn("Pick a difficulty.");
      if (spec.users !== "all" && !spec.users.length) return ui.notifications.warn("Pick at least one player.");
      const cb = this.onAsk;
      if (cb) { this.close(); await cb(spec); return; }
      const c = await askSkillCheck(spec); if (c) { this.lastId = c.id; ui.notifications.info(`Asked ${c.who.length} player${c.who.length === 1 ? "" : "s"} for ${checkTitle(c)} (${c.st}).`); }
    };
    const npc = q(".npc");
    if (npc) npc.onclick = async () => {
      let c = this.lastId ? getCheck(this.lastId) : null;
      if (!c || c.closed) {   // no open check: make one for the NPCs only (nobody else asked)
        const spec = { aspect: f.aspect, skill: f.skill, st: Number(f.st) || 0, hide: f.hide, mod: Number(f.mod) || 0, label: f.label };
        if (!(spec.st > 0)) return ui.notifications.warn("Pick a difficulty.");
        c = { id: foundry.utils.randomID(10), ...spec, who: [], results: {}, time: Date.now(), cutscene: false, closed: false };
        const gmMsg = await Chat().create({ content: gmCardHTML(c), whisper: game.users.filter(u => u.isGM).map(u => u.id), speaker: { alias: "Skill check" }, flags: { [SYSTEM_ID]: { skillCheck: c.id, gmCard: true } } });
        c.msg = gmMsg?.id ?? null; await save(c); this.lastId = c.id;
      }
      await rollNpcs(c.id);
    };
  },
};
export const openSkillCheck = (opts) => Panel.open(opts);
export const skillCheckOpen = () => Panel.isOpen();
export const toggleSkillCheck = () => Panel.toggle();
/** The cutscene step's label: "Skill check: Fire + Eloquence, 9 (all players)". */
export const checkStepLabel = (s) => `Skill check: ${checkTitle(s)}, ${s.st}${s.users === "all" ? " (all players)" : ` (${(s.users ?? []).length} player${(s.users ?? []).length === 1 ? "" : "s"})`}`;

/* ------------------------------------------------------------------ styles */
let styled = false;
function css() {
  if (styled) return; styled = true;
  const s = document.createElement("style"); s.id = "qin-sc-css";
  s.textContent = `
  .qin-sc { background: #1c1a17; border: 1px solid #c9a85c; border-radius: 4px; padding: 8px 10px; color: #ece6d6; }
  .qin-sc .k { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #c9a85c; }
  .qin-sc .t { font-size: 16px; font-weight: bold; color: #f3ead4; margin: 1px 0; }
  .qin-sc .d { font-size: 12px; color: #c8bfa9; }
  .qin-sc button.qin-sc-roll { margin-top: 7px; width: 100%; background: #c9a85c; color: #1c1a17; border: none; font-weight: bold; line-height: 26px; }
  .qin-sc-chi { display: flex; align-items: center; justify-content: center; gap: 6px; margin: 6px 0 2px; font-size: 13px; color: #c8bfa9; }
  .qin-sc-chi select { width: auto; height: 24px; background: rgba(0,0,0,.35); color: #ece6d6; border: 1px solid rgba(201,168,92,.45); }
  #qin-sc-over .qin-sc-chi { margin-bottom: 6px; }
  .qin-sc button.qin-sc-roll:disabled { background: #4a4336; color: #c8bfa9; }
  .qin-sc .rs { margin-top: 6px; } .qin-sc .r { display: flex; justify-content: space-between; gap: 8px; border-top: 1px solid rgba(201,168,92,.25); padding: 3px 0; font-size: 12px; }
  .qin-sc .r small { color: #9c927c; } .qin-sc .good { color: #9fd08a; } .qin-sc .bad { color: #e08a7a; } .qin-sc .crit { color: #f3d47a; } .qin-sc .wait { color: #8d846f; font-style: italic; }
  #qin-sc-over { position: fixed; z-index: 97; left: 50%; top: calc(25vh + 26px); transform: translate(-50%, -8px); width: min(500px, 80vw); padding: 12px 16px; text-align: center;
    background: rgba(20,18,16,.95); border: 1px solid #c9a85c; border-radius: 6px; color: #ece6d6; box-shadow: 0 10px 30px rgba(0,0,0,.7); opacity: 0; transition: opacity .35s, transform .35s; font-family: var(--qin-font, Signika, sans-serif); }
  #qin-sc-over.on { opacity: 1; transform: translate(-50%, 0); }
  #qin-sc-over .k { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #c9a85c; position: relative; }
  #qin-sc-over .k .x { position: absolute; right: 0; top: -2px; color: #c8bfa9; cursor: pointer; }
  #qin-sc-over .t { font-size: 22px; font-weight: bold; color: #f6ecd2; } #qin-sc-over .d { font-size: 13px; color: #c8bfa9; margin: 2px 0 8px; }
  #qin-sc-over .go { width: 100%; background: #c9a85c; color: #1c1a17; border: none; font-weight: bold; font-size: 15px; line-height: 32px; border-radius: 3px; cursor: pointer; }
  #qin-sc-over .mine { font-size: 15px; color: #f3ead4; } #qin-sc-over .mine.ok { color: #9fd08a; } #qin-sc-over .mine.no { color: #e08a7a; }
  #qin-sc-over .who { display: flex; justify-content: center; flex-wrap: wrap; gap: 14px; margin-top: 8px; font-size: 13px; }
  #qin-sc-over .who .ok { color: #9fd08a; } #qin-sc-over .who .no { color: #e08a7a; } #qin-sc-over .who .w { color: #8d846f; }
  #qin-sc-panel { position: fixed; z-index: 100; left: 120px; top: 70px; width: 430px; max-height: calc(100vh - 90px); overflow: auto; padding: 10px 14px 14px;
    background: linear-gradient(180deg, rgba(30,28,26,.97), rgba(16,15,14,.97)); border: 1px solid rgba(201,168,92,.6); border-radius: 5px; color: #ece6d6; box-shadow: 0 10px 30px rgba(0,0,0,.6); }
  #qin-sc-panel .hd { font-size: 18px; font-weight: bold; letter-spacing: .06em; text-transform: uppercase; color: #f3ead4; border-bottom: 1px solid rgba(201,168,92,.4); padding-bottom: 6px; margin-bottom: 4px; display: flex; justify-content: space-between; }
  #qin-sc-panel .x { cursor: pointer; color: #c8bfa9; }
  #qin-sc-panel .lb { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #c9a85c; margin: 9px 0 4px; }
  #qin-sc-panel .row { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
  #qin-sc-panel .c { border: 1px solid rgba(201,168,92,.45); border-radius: 3px; padding: 3px 8px; cursor: pointer; font-size: 13px; }
  #qin-sc-panel .c.on { background: #c9a85c; color: #1c1a17; border-color: #c9a85c; font-weight: bold; } #qin-sc-panel .c.off { opacity: .4; }
  #qin-sc-panel .c input { width: 42px; height: 20px; padding: 0 3px; background: rgba(0,0,0,.3); color: inherit; border: none; border-bottom: 1px solid currentColor; }
  #qin-sc-panel select, #qin-sc-panel .lbl { width: 100%; background: rgba(0,0,0,.35); color: #ece6d6; border: 1px solid rgba(201,168,92,.45); height: 28px; }
  #qin-sc-panel .opts { margin-top: 10px; gap: 16px; font-size: 13px; } #qin-sc-panel .opts .mod { width: 48px; height: 22px; background: rgba(0,0,0,.35); color: #ece6d6; border: 1px solid rgba(201,168,92,.45); }
  #qin-sc-panel .note { font-size: 12px; color: #b5ab93; margin-top: 8px; } #qin-sc-panel .none { font-size: 12px; color: #9c927c; }
  #qin-sc-panel .btns { margin-top: 12px; } #qin-sc-panel .btn { flex: 1; text-align: center; padding: 6px; border: 1px solid #c9a85c; border-radius: 3px; cursor: pointer; }
  #qin-sc-panel .btn.ask { background: #c9a85c; color: #1c1a17; font-weight: bold; flex: 1.6; }`;
  document.head.appendChild(s);
}

/* ------------------------------------------------------------------ setup */
Hooks.once("init", () => {
  game.settings.register(SYSTEM_ID, CHECKS, { scope: "world", config: false, type: Object, default: { list: [], cur: null }, onChange: () => {
    Overlay.render();
    for (const el of document.querySelectorAll(".chat-message .qin-sc[data-sc]:not(.gm)")) {   // players: buttons follow the results
      const m = game.messages.get(el.closest("[data-message-id]")?.dataset.messageId); if (m) ui.chat?.updateMessage?.(m);
    }
  } });
});
Hooks.once("ready", () => {
  game.socket.on(SOCKET, (m) => { if (m?.action === "skillCheckRoll" && isActiveGM()) record(m.id, m.key, m.r).catch(e => console.warn("Qin | skill check", e)); });
  Overlay.render();
});
Hooks.on("updateSetting", (s) => { if (s.key === `${SYSTEM_ID}.cutscene`) Overlay.render(); });

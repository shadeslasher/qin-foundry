// GM tools in the Party panel (David, 2026-12-01): give a player any unit from the compendium (free by default, can skip
// the unit cap), and move a unit from one player to another.
import { templates, createUnit, ownerFolder } from "./new-unit.mjs";
import { budgetOf, setBudget } from "./budget.mjs";
import { branchOf } from "./promote.mjs";
import { attachUnitHover, hideUnitHover } from "./unit-hover.mjs";
import { RECRUIT_ARMIES } from "./recruit.mjs";
import { giveCheck, ownershipTo } from "./give-unit-rules.mjs";
export { giveCheck, ownershipTo };

const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");
/** The world map's command count for a player ({ used, limit, why }) or null. */
export const commandOf = (user) => { try { return game.modules.get("rtk13-map")?.api?.commandLimit?.(user) ?? null; } catch { return null; } };
const refreshParty = async () => { try { (await import("./party.mjs")).PartyPanel.refresh(); } catch { /* panel not loaded */ } };

export class GiveUnitApp extends foundry.applications.api.ApplicationV2 {
  static #open = new Map();
  static DEFAULT_OPTIONS = {
    classes: ["qin", "qin-recruit", "qin-promote", "qin-give"],
    window: { title: "Give unit", icon: "fa-solid fa-gift", resizable: true },
    position: { width: 440, height: 620 },
    actions: { give: GiveUnitApp.#give, guTab: GiveUnitApp.#tab },
  };
  static open(userId) {
    if (!game.user.isGM) return;
    let app = this.#open.get(userId);
    if (!app) { app = new GiveUnitApp({ id: `qin-give-${userId}` }); app.userId = userId; app.tab = "all"; app.q = ""; app.level = 1; app.ignoreCap = true; app.charge = false; this.#open.set(userId, app); }
    app.render({ force: true });
    return app;
  }
  get title() { return `Give a unit to ${game.users.get(this.userId)?.name ?? ""}`; }
  static #tab(event, target) { this.tab = target.dataset.tab; this.render(); }
  static async #give(event, target) {
    const user = game.users.get(this.userId), t = this.list?.find(x => x.id === target.dataset.uuid);
    if (!user || !t) return;
    const pc = user.character, chk = giveCheck({ command: commandOf(user), ignoreCap: this.ignoreCap, charge: this.charge, budget: budgetOf(pc), cost: t.cost, hasCharacter: !!pc });
    if (!chk.ok) return ui.notifications.warn(chk.reason);
    target.disabled = true;
    const actor = await createUnit({ template: t.id, name: "", owner: user.id, side: "player", officer: "" });
    if (!actor) return;
    if (this.level > 1) await actor.update({ "system.level": this.level, "system.xp.value": 0 });
    if (this.charge && t.cost) await setBudget(pc, budgetOf(pc) - t.cost);
    const c = commandOf(user);
    ChatMessage.create({ whisper: game.users.filter(u => u.isGM).map(u => u.id), content: `<p>Gave <b>${esc(actor.name)}</b>${this.level > 1 ? ` (level ${this.level})` : ""} to <b>${esc(user.name)}</b>${this.charge && t.cost ? ` for ${t.cost} budget` : ", free"}.${c && c.used > c.limit ? ` They're over their unit cap (${c.used}/${c.limit}).` : ""}</p>` });
    await refreshParty();
    this.render();
  }
  async _renderHTML() {
    const user = game.users.get(this.userId), pc = user?.character, c = commandOf(user), budget = budgetOf(pc);
    this.list = (await templates()).filter(t => t.tier < 99);
    const TABS = [["all", "All"], ["spear", "Spear"], ["blade", "Blade"], ["ranged", "Ranged"], ["cavalry", "Cavalry"]].filter(([k]) => k === "all" || this.list.some(t => branchOf(t) === k));
    const q = this.q.trim().toLowerCase();
    const shown = this.list.filter(t => (this.tab === "all" || branchOf(t) === this.tab) && (!q || t.name.toLowerCase().includes(q) || t.faction.toLowerCase().includes(q)));
    const order = (a) => (RECRUIT_ARMIES.indexOf(a) + 1) || 99;
    const armies = [...new Set(shown.map(t => t.faction))].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    const line = (t) => { const chk = giveCheck({ command: c, ignoreCap: this.ignoreCap, charge: this.charge, budget, cost: t.cost, hasCharacter: !!pc });
      return `<div class="qin-pr-choice qin-rc-row ${chk.ok ? "" : "off"}"><img src="${esc(t.img)}" alt="" data-unit-uuid="${esc(t.id)}">
        <span data-unit-uuid="${esc(t.id)}"><span class="qin-pr-tier t${Math.min(5, t.tier)}">T${t.tier}</span>${esc(t.name)}</span><span class="qin-pr-cost" data-tooltip="Recruit cost">${t.cost ? t.cost.toLocaleString() : "—"}</span>
        ${chk.ok ? `<button type="button" data-action="give" data-uuid="${esc(t.id)}">Give</button>` : `<span class="qin-pr-why" data-tooltip="${esc(chk.reason)}">${esc(chk.reason)}</span>`}</div>`; };
    const over = c && c.used > c.limit;
    const head = `<div class="qin-pr-head"><b>${esc(pc?.name ?? user?.name ?? "")}${c ? ` <span class="qin-muted ${over ? "qin-gu-over" : ""}" data-tooltip="${esc(c.why ?? "")}">· command ${c.used}/${c.limit}</span>` : ""}</b>${pc ? `<span class="qin-muted"><i class="fa-solid fa-sack-dollar"></i> ${budget.toLocaleString()}</span>` : ""}</div>`;
    const search = `<div class="qin-gu-search"><input type="text" data-gu="q" placeholder="Search units or armies…" value="${esc(this.q)}"></div>`;
    const tabs = `<nav class="qin-rc-tabs">${TABS.map(([k, l]) => `<a class="${k === this.tab ? "on" : ""}" data-action="guTab" data-tab="${k}">${l}</a>`).join("")}</nav>`;
    const body = armies.map(g => `<div class="qin-rc-grp">${esc(g)}</div>${shown.filter(t => t.faction === g).sort((a, b) => a.tier - b.tier || a.cost - b.cost || a.name.localeCompare(b.name)).map(line).join("")}`).join("");
    const foot = `<div class="qin-gu-foot">
      <label>Starting level <select data-gu="level">${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${n === this.level ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <label><input type="checkbox" data-gu="ignoreCap" ${this.ignoreCap ? "checked" : ""}> Ignore the unit cap</label>
      <label><input type="checkbox" data-gu="charge" ${this.charge ? "checked" : ""}> Charge their army budget (recruit cost)</label>
      <p class="qin-muted">Free unless charged. No city, army, tier or Prosperity limits.</p></div>`;
    return `${head}${search}${tabs}<div class="qin-rc-list qin-gu-list">${body || `<p class="qin-muted">No units match.</p>`}</div>${foot}`;
  }
  _replaceHTML(result, content) {
    hideUnitHover(); content.innerHTML = result; attachUnitHover(content);
    const q = content.querySelector('[data-gu="q"]');
    if (q) { q.addEventListener("input", foundry.utils.debounce(() => { this.q = q.value; this.render().then(() => { const n = this.element?.querySelector('[data-gu="q"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); }, 200)); }
    content.querySelector('[data-gu="level"]')?.addEventListener("change", (e) => { this.level = Number(e.target.value) || 1; });
    content.querySelector('[data-gu="ignoreCap"]')?.addEventListener("change", (e) => { this.ignoreCap = e.target.checked; this.render(); });
    content.querySelector('[data-gu="charge"]')?.addEventListener("change", (e) => { this.charge = e.target.checked; this.render(); });
  }
  _onClose(options) { hideUnitHover(); super._onClose?.(options); }
}

/** GM: move a unit to another player (ownership, folder; its officer and equipment stay). */
export async function moveUnit(actor, ownerOf) {
  if (!game.user.isGM || !actor) return;
  const from = ownerOf?.(actor), players = game.users.filter(u => !u.isGM && u.id !== from?.id).sort((a, b) => a.name.localeCompare(b.name));
  if (!players.length) return ui.notifications.warn("There's no other player to give it to.");
  const opt = (u) => { const c = commandOf(u); return `<option value="${u.id}">${esc(u.name)}${u.character ? ` (${esc(u.character.name)})` : ""}${c ? ` · command ${c.used}/${c.limit}${c.used >= c.limit ? " — full" : ""}` : ""}</option>`; };
  const to = await foundry.applications.api.DialogV2.prompt({
    window: { title: `Move ${actor.name}` }, rejectClose: false,
    content: `<p>Move <b>${esc(actor.name)}</b>${from ? ` from <b>${esc(from.name)}</b>` : ""} to:</p><select name="to" style="width:100%">${players.map(opt).join("")}</select>
      <p class="qin-muted">Its health, morale, XP, officer and equipment go with it. No budget changes hands. The unit cap doesn't stop a move.</p>`,
    ok: { label: "Move", icon: "fa-solid fa-right-left", callback: (ev, btn) => btn.form.elements.to.value },
  });
  const user = to && game.users.get(to); if (!user) return;
  const upd = ownershipTo(actor, user.id, game.users);
  upd.folder = (await ownerFolder(user.id))?.id ?? null;
  await actor.update(upd);
  const c = commandOf(user);
  ui.notifications.info(`${actor.name} now serves ${user.name}.${c && c.used > c.limit ? ` (${user.name} is over the unit cap: ${c.used}/${c.limit})` : ""}`);
  await refreshParty();
}

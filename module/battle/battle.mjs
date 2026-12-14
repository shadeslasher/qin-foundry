// Battle panel (all clients) and the player -> GM request channel.
import { atSpeed } from "./battle-speed.mjs";
import { SYSTEM_ID, systemPath, SIDES } from "../config.mjs";
import * as E from "./engine.mjs";
import { getBattle, buildState, runAction, unitTokens } from "./adapter.mjs";
import { mapFlag, hasMapRenderer, redrawScene, MapEditorApp } from "./maprender.mjs";
import { scaledPosition } from "../sheets/sheets.mjs";
import { setBattleRequest, highlightUnit } from "./battle-ui.mjs";
import { TacticsApp } from "./tactics-ui.mjs";
import { importBattleMap } from "./battlemap.mjs";
import { deployListState, deployUnit, undeployUnit } from "./deploy-drop.mjs";
import { deployCardState, startZoneBrush, clearZones, confirmZones, discardZones, savedZones } from "./deploy.mjs";
import { reinforceCardState, newZone, removeZone, startReinforceBrush, arriveNow, setZoneRound, toggleZoneShown } from "./reinforce.mjs";
import { areaCardState, startAreaPick, clearArea, revealAll } from "./battle-area.mjs";
import { objectivesCardState, addCondition, removeCondition, setRounds, startPick, startExtractionBrush, announceObjectiveChanges, discardObjectiveChanges } from "./objectives-ui.mjs";

const QUERY = `${SYSTEM_ID}.battle`;
const PHASE_NAME = { over: "Battle over", tactics: "Tactics", setup: "Setup", start: "Start of round", officer: "Officer phase", officerless: "Officer-less phase", final: "Final pass" };

export function registerBattleQuery() {
  CONFIG.queries[QUERY] = async ({ userId, action }) => runAction(userId, action);
}

setTimeout(() => setBattleRequest(battleRequest), 0);

/** Send an action to the battle (runs on the active GM's client). */
/** GM test control: while on, clicking a map square sets it alight; right-click or Esc stops. */
let gmFire = null;
export const gmFireActive = () => !!gmFire;
export function toggleGmFire() {
  const stop = () => {
    if (!gmFire) return;
    document.removeEventListener("pointerdown", gmFire.down, true);
    document.removeEventListener("keydown", gmFire.key, true);
    canvas.app?.view?.removeEventListener("contextmenu", gmFire.block, true);
    gmFire = null; BattlePanel.refresh();
  };
  if (gmFire) return stop();
  const view = canvas.app?.view; if (!view) return;
  const toWorld = (cx, cy) => canvas.canvasCoordinatesFromClient?.({ x: cx, y: cy })
    ?? canvas.stage.worldTransform.applyInverse({ x: cx - view.getBoundingClientRect().left, y: cy - view.getBoundingClientRect().top });
  const down = (ev) => {
    if (ev.target !== view) return;
    ev.stopPropagation(); ev.stopImmediatePropagation(); ev.preventDefault();
    if (ev.button === 2) return stop();
    if (ev.button !== 0) return;
    const p = toWorld(ev.clientX, ev.clientY), size = canvas.scene?.grid?.size ?? 100;
    battleRequest({ type: "gmSetFire", x: Math.floor(p.x / size), y: Math.floor(p.y / size) });
  };
  const key = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); stop(); } };
  const block = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  gmFire = { down, key, block };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("keydown", key, true);
  view.addEventListener("contextmenu", block, true);
  BattlePanel.refresh();
}

export async function battleRequest(action) {
  let res;
  if (game.user.isGM) res = await runAction(game.user.id, action);
  else {
    const gm = game.users.activeGM;
    if (!gm) return ui.notifications.warn("The GM needs to be connected to run the battle.");
    try { res = await gm.query(QUERY, { userId: game.user.id, action }, { timeout: 30000 }); }
    catch (e) { res = { ok: false, error: e.message }; }
  }
  if (res && !res.ok) ui.notifications.warn(res.error);
  else if (res?.warning) ui.notifications.info(res.warning);
  return res;
}

const { api } = foundry.applications;

/** GM: hide or reveal the selected unit tokens (abilities, landmarks, rulings). */
export async function setHiddenSelected(hidden) {
  if (!game.user.isGM) return;
  const toks = (canvas.tokens?.controlled ?? []).filter(t => t.actor?.type === "unit");
  if (!toks.length) return ui.notifications.warn("Select one or more unit tokens on the map first.");
  const battle = getBattle();
  if (battle.active && battle.sceneId === canvas.scene?.id) {
    for (const t of toks) await battleRequest({ type: "setHidden", unitId: t.id, hidden });
  } else {
    // no battle: mark the unit, and keep hidden enemy/neutral tokens out of players' sight
    const manage = game.settings.get(SYSTEM_ID, "manageStealth");
    for (const t of toks) {
      await t.actor.update({ "system.hidden": hidden });
      const side = t.actor.system.side;
      if (manage && (side === "enemy" || side === "neutral")) {
        const flagged = t.document.getFlag(SYSTEM_ID, "stealthHidden");
        if (hidden && !t.document.hidden) await t.document.update({ hidden: true, [`flags.${SYSTEM_ID}.stealthHidden`]: true });
        else if (!hidden && flagged) await t.document.update({ hidden: false, [`flags.${SYSTEM_ID}.stealthHidden`]: false });
      }
    }
  }
  ui.notifications.info(`${toks.length} unit${toks.length === 1 ? "" : "s"} ${hidden ? "hidden" : "revealed"}.`);
}

/** GM: end the battle after a confirmation. */
export async function confirmEndBattle() {
  const ok = await (api.Dialog ?? api.DialogV2).confirm({ window: { title: "End battle?" }, content: "<p>End the battle? Units keep their health, morale and XP.</p>" });
  if (ok) await battleRequest({ type: "endBattle" });
}

// v14 renamed ApplicationV2 to Application.
/** Is the Recent log folded away on this computer? */
function recentClosed() { try { return localStorage.getItem("qin.recentClosed") === "1"; } catch { return false; } }

/** The separate GM controls window registers its refresh here (it re-renders whenever the Battle panel does). */
let gmRefresh = null;
export function setGmRefresh(fn) { gmRefresh = fn; }

export class BattlePanel extends api.HandlebarsApplicationMixin(api.Application ?? api.ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "qin-battle-panel",
    classes: ["qin", "qin-battle"],
    window: { title: "Battle", icon: "fa-solid fa-chess-rook", resizable: true, controls: [{ icon: "fa-solid fa-keyboard", label: "Hotkeys", action: "hotkeys" }, { icon: "fa-solid fa-volume-high", label: "Sounds", action: "sounds" }] },
    position: { width: 400, height: 640, top: 80, left: 120 },
    actions: {
      do: BattlePanel.#do,
      startBattle: BattlePanel.#startBattle,
      endBattle: BattlePanel.#endBattle,
      attackTarget: BattlePanel.#attackTarget,
      swapTarget: BattlePanel.#swapTarget,
      selectUnit: BattlePanel.#selectUnit,
      setHidden: BattlePanel.#setHidden,
      importMap: () => importBattleMap(SYSTEM_ID),
      redrawMap: () => redrawScene(canvas.scene),
      gmFire: () => toggleGmFire(),
      gmPanel: async () => (await import("./gm-panel.mjs")).GmPanel.toggle(),
      toggleCompact: async () => { await game.settings.set(SYSTEM_ID, "compactUnits", !game.settings.get(SYSTEM_ID, "compactUnits")); BattlePanel.refresh(); },
      paintMap: () => MapEditorApp.open(canvas.scene),
      zonePaint: () => startZoneBrush("paint"),
      zoneErase: () => startZoneBrush("erase"),
      zoneClear: () => clearZones(),
      zoneConfirm: () => confirmZones(),
      zoneDiscard: () => discardZones(),
      objPick: (ev, el) => startPick(el.dataset.id, el.dataset.kind),
      objRemove: (ev, el) => removeCondition(el.dataset.id),
      objExtract: (ev, el) => startExtractionBrush(el.dataset.mode),
      objAnnounce: () => announceObjectiveChanges(),
      objDiscard: () => discardObjectiveChanges(),
      areaPick: () => startAreaPick(),
      areaClear: () => clearArea(),
      areaRevealAll: () => revealAll(true),
      areaHideOutside: () => revealAll(false),
      fogToggle: async function () {
        const sc = canvas.scene; if (!sc || !game.user.isGM) return;
        const on = !sc.getFlag(SYSTEM_ID, "fogOfWar");
        await sc.setFlag(SYSTEM_ID, "fogOfWar", on);
        const b = getBattle();
        if (b.active && b.sceneId === sc.id) await battleRequest({ type: "setFog", on }); // hide or show the units right away
        this.render?.();
      },
      hotkeys: async () => (await import("../hotkeys.mjs")).HotkeyGuide.toggle(),
      sounds: async () => (await import("../sound.mjs")).SoundPanel.toggle(),
      deployUnit: (ev, el) => deployUnit(el.dataset.actorId),
      undeployUnit: (ev, el) => undeployUnit(el.dataset.actorId),
      rzNew: function () { newZone(this.element.querySelector("[name=rzRounds]")?.value ?? 2); },
      rzPaint: (ev, el) => startReinforceBrush(el.dataset.id, "paint"),
      rzErase: (ev, el) => startReinforceBrush(el.dataset.id, "erase"),
      rzNow: (ev, el) => arriveNow(el.dataset.id),
      rzShow: (ev, el) => toggleZoneShown(el.dataset.id),
      rzRemove: (ev, el) => removeZone(el.dataset.id),
    },
  };
  static PARTS = { body: { template: systemPath("templates/battle/panel.hbs"), scrollable: [".qin-battle-scroll"] } };

  _initializeApplicationOptions(options) {
    const o = super._initializeApplicationOptions?.(options) ?? options;
    o.position = scaledPosition(o.position);
    return o;
  }

  static instance;
  static open() {
    this.instance ??= new BattlePanel();
    this.instance.render({ force: true });
    return this.instance;
  }
  static refresh() { if (this.instance?.rendered) this.instance.render(); gmRefresh?.(); }

  async _prepareContext() {
    const battle = getBattle();
    const ctx = { isGM: game.user.isGM, active: battle.active, sceneName: canvas.scene?.name ?? "—", sideChoices: SIDES, compactUnits: !!game.settings.get(SYSTEM_ID, "compactUnits") };
    // the map generator card: GM only, on scenes imported from the map generator
    const mf = game.user.isGM ? mapFlag(canvas.scene) : null;
    if (game.user.isGM && canvas.scene) ctx.areaCard = areaCardState(canvas.scene); // the battle area (2026-12-14)
    if (mf) ctx.fogCard = { on: !!canvas.scene.getFlag(SYSTEM_ID, "fogOfWar") }; // fog of war (David, 2026-11-30), a scene setting
    if (mf) ctx.mapCard = !mf.layoutCode ? { why: "This map has no layout code, so it can't be redrawn. Re-import it from a new export." }
      : !hasMapRenderer() ? { why: "Redrawing and painting this map need the map generator, which comes with the Three Kingdoms module." }
      : { ready: true };
    // deployment zones card: the GM, before the battle begins (or back in setup)
    if (game.user.isGM && canvas.scene && (!battle.active || (battle.sceneId === canvas.scene.id && battle.turn?.phase === "setup"))) {
      ctx.deploy = deployCardState();
      ctx.objCard = objectivesCardState(); // victory and defeat conditions, saved with the scene
    } else if (game.user.isGM && canvas.scene && battle.active && battle.sceneId === canvas.scene.id) {
      ctx.objCard = objectivesCardState(); // mid-battle: edited as a draft, announced to everyone (David, 2026-12-02)
    }
    if (!battle.active) {
      // players only see the units they control; the GM sees every unit
      ctx.sceneUnits = unitTokens(canvas.scene).filter(t => game.user.isGM || t.actor?.isOwner).map(t => ({ id: t.id, name: t.name, img: t.texture?.src, side: t.actor.system.side }));
      return ctx;
    }
    const { s, scene } = buildState(battle);
    const t = s.turn;
    const p = E.prompt(s);
    ctx.reinforce = reinforceCardState(); // GM, mid-battle: zones where reinforcements wait
    const me = { id: game.user.isGM ? "host" : game.user.id, host: game.user.isGM };
    const mine = (u) => u && (u.owner === game.user.id || (game.user.isGM && !u.owner));
    const unit = (id) => E.unitById(s, id);
    const tokenImg = (id) => scene?.tokens.get(id)?.texture?.src;
    const officerImg = (o) => { if (!o?.id) return null; try { const act = fromUuidSync(o.id); return act?.prototypeToken?.texture?.src || act?.img || null; } catch { return null; } };
    const a = t.activation;
    const au = a ? unit(a.unitId) : null;
    const prompt = { kind: p.kind, text: "", buttons: [] };
    const btn = (label, action, extra = {}) => prompt.buttons.push({ label, action, ...extra });

    switch (p.kind) {
      case "setup":
        prompt.text = game.user.isGM ? "Back in setup. Reposition units, then begin again." : "The GM is setting up.";
        if (game.user.isGM) btn("Begin", "startBattle", { primary: true });
        break;
      case "tactics": {
        const T = battle.tactics;
        const tac = T?.sides?.player;
        prompt.text = game.user.isGM ? "Tactics phase: choose tacticians and place their tactics, then finish (or skip)."
          : tac ? `Tactics phase. Player tactician: <b>${foundry.utils.escapeHTML(tac.name)}</b>.` : "Tactics phase: the GM is choosing tacticians.";
        // deployment: players drag their units onto the blue-white squares until tactics are finished
        const zones = savedZones(game.scenes.get(battle.sceneId)).size;
        prompt.text += zones ? `<br><span class="qin-muted">Deployment: press Deploy below, or drag your units onto the blue-white squares. Deployment locks when tactics are finished.</span>`
          : `<br><span class="qin-muted">No deployment zones on this map: units stay where the GM placed them.</span>`;
        btn("Open tactics", "openTactics", { primary: true });
        btn("Draw on the map", "drawFreehand"); // deployment sketches; cleared when the battle starts (David, 2026-11-01)
        prompt.text += `<br><span class="qin-muted">Anyone can draw on the map until deployment ends; the drawings are cleared then.</span>`;
        break;
      }
      case "over": {
        const r = battle.outcome?.result, byGM = battle.outcome?.declared;
        prompt.text = r === "stalemate" ? "<b>Stalemate.</b> The GM ended the battle."
          : r === "victory" ? `<b>Victory!</b> ${byGM ? "The GM ended the battle." : "Every victory condition is met."}`
          : `<b>Defeat.</b> ${byGM ? "The GM ended the battle." : "A defeat condition was met."}`;
        prompt.text += ""
          + (game.user.isGM ? `<br><span class="qin-muted">Press End battle (Battle controls, below) to finish.</span>` : "");
        break;
      }
      case "start":
        prompt.text = "Rolling initiative…";
        if (game.user.isGM) btn("Start round (roll initiative)", "startRound"); // fallback: the round normally starts itself
        break;
      case "decide": case "final": {
        const u = unit(p.unitId);
        prompt.text = `<b>${u.name}</b> (initiative ${t.init[u.id]?.total ?? "?"}): ${p.kind === "decide" ? "act or hold?" : "act now or give up the turn."}`;
        if (mine(u)) {
          btn("Act", "decide", { unitId: u.id, choice: "act", primary: true });
          btn(p.kind === "decide" ? "Hold" : "Give up turn", "decide", { unitId: u.id, choice: p.kind === "decide" ? "hold" : "forfeit" });
        } else prompt.text += `<br><span class="qin-muted">Waiting for ${s.players[u.owner]?.name ?? "the GM"}.</span>`;
        break;
      }
      case "activation": prompt.text = `<b>${au.name}</b> is taking its turn${mine(au) ? " — your move." : "."}`; break;
      case "claim": {
        const left = s.units.filter(u => u.status === "active" && !u.officerId && u.side === "player" && !u.round.activated && mine(u));
        prompt.text = "Player side: officer-less turn. The first player to press <b>Take turn</b> on one of their units moves it"
          + (left.length ? " (below, or click the unit on the map)." : ".");
        break;
      }
      case "pick": prompt.text = `${s.players[p.player]?.name ?? "GM"} claimed the turn${p.player === me.id ? ": choose one of your officer-less units below." : "."}`; break;
      case "host-pick": prompt.text = `${SIDES[p.side]} side: officer-less turn.${game.user.isGM ? " Choose one of their units below." : " The GM is moving."}`; break;
      default: prompt.text = "Waiting…";
    }

    // Units that can be picked to start an officer-less turn
    const pickable = s.units.filter(u => u.status === "active" && !u.officerId && !u.round.activated && (
      ((p.kind === "pick" && p.player === me.id || p.kind === "claim") && u.side === "player" && mine(u)) || (p.kind === "host-pick" && game.user.isGM && u.side === p.side)));

    // Held officers (interject portraits)
    const blocked = a && a.started;
    const shown = (u) => game.user.isGM || (u && u.owner === game.user.id); // players see only their own units
    const held = t.held.map(id => unit(id)).filter(u => u && u.status === "active" && shown(u)).map(u => ({
      // the officer's portrait for officer units (David, 2026-11-01), else the unit's token
      id: u.id, name: E.officerOf(s, u)?.name || u.name, img: officerImg(E.officerOf(s, u)) || tokenImg(u.id), init: t.init[u.id]?.total,
      mine: mine(u), can: mine(u) && !blocked && t.order.indexOf(u.id) < (p.rank ?? Infinity) && !(a && a.unitId === u.id),
    }));

    // Active unit controls
    let controls = null;
    if (au && mine(au)) {
      const o = E.officerOf(s, au);
      controls = {
        id: au.id, name: au.name, step: a.step, armed: !!a.armedMarch,
        canMoveStep: a.step === "move", canAct: a.step === "act" && !a.forcedMarched && !au.round.attacked,
        movement: E.movementOf(s, au),
        skill: o?.skill ? (() => { const c = E.skillCheck(s, au, o); return { name: o.skill.name, cost: o.skill.moraleCost, disabled: !c.ok, reason: c.reason }; })() : null,
        heroics: (o?.heroicActions ?? []).map((h, i) => ({ index: i, name: h.name, disabled: au.round.heroicUsed || au.heroicUsed >= o.fire || au.lastHeroic === h.name })),
        heroicLeft: o ? `${o.fire - au.heroicUsed}/${o.fire}` : null,
      };
    }

    const order = t.order.map(id => {
      const u = unit(id);
      // everyone sees the whole initiative order (David, 2026-11-10); a hidden unit stays hidden from those who can't see it
      if (!u || (!shown(u) && u.hidden)) return null;
      const st = u.status !== "active" ? u.status : u.round.activated ? "done" : t.held.includes(id) ? "holding" : (a?.unitId === id ? "acting" : "waiting");
      const off = E.officerOf(s, u)?.name; // officer units go by their officer, with the unit alongside
      return { id, name: off || u.name, unit: off ? u.name : null, init: t.init[id]?.total, state: st, now: p.unitId === id };
    }).filter(Boolean);

    const units = s.units.filter(shown).map(u => ({
      id: u.id, name: u.name, side: u.side, men: u.men, maxMen: u.maxMen ?? 100, xp: u.xp ?? 0, morale: u.morale, moraleState: E.moraleState(u.morale), status: u.status,
      officer: E.officerOf(s, u)?.name ?? null,
      done: u.round.activated, mine: mine(u), img: tokenImg(u.id), pickable: pickable.includes(u),
      sideEditable: game.user.isGM && (t.phase === "start" || t.phase === "setup"),
    })).sort((x, y) => (x.side > y.side ? 1 : -1));

    Object.assign(ctx, {
      // before the first round is fought (setup, tactics) the heading reads "Deployment", not "Round 1" (David, 2026-10-31)
      round: t.round, roundLabel: ["setup", "tactics"].includes(t.phase) ? "Deployment" : null, phase: PHASE_NAME[t.phase], prompt,
      deployList: deployListState(), held, controls, order, units,
      siegeCard: game.user.isGM && t.phase === "tactics" ? { on: !!battle.siegeDeploy } : null, // David, 2026-11-13
      log: (s.log || []).filter(e => !e.detail?.quiet).slice(-12).reverse().map(e => e.text), recentClosed: recentClosed(),
      wrongScene: canvas.scene?.id !== battle.sceneId, battleScene: scene?.name,
      showSkip: game.user.isGM && !["setup", "start", "tactics", "over"].includes(p.kind),
      gmFireOn: !!gmFire,
      canDeclare: game.user.isGM && !s.outcome && !["setup", "over"].includes(t.phase),
      tacticsWaiting: game.user.isGM && s.tactics?.phase === "battle" ? s.tactics.placed.filter(t => t.state === "hidden" && !["raiseFlag", "setAflame"].includes(t.key)).length : 0,
      gates: game.user.isGM ? (s.siege?.gates ?? []).map(g => ({ id: g.id, where: g.squares.map(([x, y]) => `${x},${y}`).join(" + "), hp: g.hp ?? g.maxHp ?? 80 * g.squares.length, maxHp: g.maxHp ?? 80 * g.squares.length,
        owners: [["friendly", "Player side (player & ally)"], ["enemy", "Enemy side"]].map(([v, l]) => ({ v, l, sel: v === g.owner })),
        states: [["locked", "Locked"], ["open", "Open"], ["broken", "Broken open"], ["burned", "Burned (ruins)"]].map(([v, l]) => ({ v, l, sel: v === g.state })) })) : [],
    });
    return ctx;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // the Recent log folds away; remembered on this computer
    this.element.querySelector("details.qin-recent")?.addEventListener("toggle", (ev) => {
      try { localStorage.setItem("qin.recentClosed", ev.currentTarget.open ? "0" : "1"); } catch { /* storage unavailable */ }
    });
    // Hovering a unit button (Take turn, Act, interject...) marks that unit on the map
    this.element.querySelectorAll("[data-unit-id]").forEach(el => {
      el.addEventListener("mouseenter", () => highlightUnit(el.dataset.unitId, true));
      el.addEventListener("mouseleave", () => highlightUnit(el.dataset.unitId, false));
    });
    // Sides: before the battle, and between rounds (before initiative) for betrayals
    this.element.querySelectorAll("select[data-side-unit]").forEach(sel => sel.addEventListener("change", async () => {
      const tok = canvas.scene?.tokens.get(sel.dataset.sideUnit);
      if (tok?.actor) await tok.actor.update({ "system.side": sel.value });
      BattlePanel.refresh();
    }));
    // victory and defeat conditions (GM, before the battle)
    this.element.querySelectorAll("select[data-obj-add]").forEach(sel => sel.addEventListener("change", () => {
      if (sel.value) addCondition(sel.dataset.objAdd, sel.value);
    }));
    this.element.querySelectorAll("input[data-obj-rounds]").forEach(inp => inp.addEventListener("change", () => setRounds(inp.dataset.objRounds, inp.value)));
    this.element.querySelectorAll("input[data-rz-round]").forEach(inp => inp.addEventListener("change", () => setZoneRound(inp.dataset.rzRound, inp.value)));
    // gate health set exactly (David, 2026-12-14)
    this.element.querySelectorAll("input[data-gate-hp]").forEach(inp => inp.addEventListener("change", () => {
      const v = Math.round(Number(inp.value)); if (!Number.isFinite(v)) return;
      battleRequest({ type: "setGate", gateId: inp.dataset.gateHp, hp: Math.max(0, v) });
    }));
    this.element.querySelectorAll("select[data-gate]").forEach(sel => sel.addEventListener("change", () => {
      battleRequest({ type: "setGate", gateId: sel.dataset.gate, [sel.dataset.field]: sel.value });
      // the owner is remembered with the scene, so the next battle on this map starts with it (David, 2026-12-02)
      if (sel.dataset.field === "owner" && game.user.isGM && canvas.scene) {
        const g = (getBattle().siege?.gates ?? []).find(x => x.id === sel.dataset.gate);
        if (g) canvas.scene.setFlag(SYSTEM_ID, "gateOwners", { ...(canvas.scene.getFlag(SYSTEM_ID, "gateOwners") ?? {}), [g.squares.map(q => q.join(",")).sort().join(";")]: sel.value });
      }
    }));
  }

  static async #do(event, target) {
    const d = target.dataset;
    if (d.type === "openTactics") return TacticsApp.open();
    if (d.type === "drawFreehand") return (await import("./deploy-draw.mjs")).startFreehand();
    const action = { type: d.type };
    if (d.type === "allowSiege") action.on = d.on === "true";
    for (const k of ["unitId", "choice", "index", "result"]) if (d[k] !== undefined) action[k] = k === "index" ? Number(d[k]) : d[k];
    await battleRequest(action);
  }
  static async #startBattle() {
    if (!canvas.scene) return ui.notifications.warn("Open the battle scene first.");
    if (!unitTokens(canvas.scene).length) return ui.notifications.warn("Place Unit tokens on this scene first.");
    await battleRequest({ type: "startBattle", sceneId: canvas.scene.id });
  }
  static async #endBattle() { await confirmEndBattle(); }
  static async #attackTarget(event, target) {
    const t = [...game.user.targets][0];
    if (!t) return ui.notifications.warn("Target an enemy unit token first (hover it and press T).");
    await battleRequest({ type: "attack", unitId: target.dataset.unitId, targetId: t.id });
  }
  static async #swapTarget(event, target) {
    const t = [...game.user.targets][0];
    if (!t) return ui.notifications.warn("Target the adjacent allied unit to swap with first.");
    await battleRequest({ type: "swap", unitId: target.dataset.unitId, targetId: t.id });
  }
  static async #setHidden(event, target) { await setHiddenSelected(target.dataset.hidden === "1"); }
  static async #selectUnit(event, target) {
    // click a unit in the lists (picture, name or initiative row): go to it on the map, and select it if it's yours
    const tok = canvas.tokens?.get(target.dataset.unitId);
    if (!tok || (!game.user.isGM && (tok.document.hidden || !tok.visible))) return;
    if (tok.isOwner) tok.control({ releaseOthers: true });
    canvas.animatePan({ x: tok.center.x, y: tok.center.y, duration: atSpeed(450) });
  }
}

// Generic officer generator (David, 2026-12-08; mockup approved). GM dock tool: pick gender, type, armour and tier;
// the portrait is a face layered under a body (the art lives on the GM's PC, not in this system:
// Data/assets/generic-officers/manifest.json describes it). Create officer makes a character in the "Custom Officers"
// folder: the build (aspects, skills, Taos, techniques, gear) of a random officer of that tier and type from the
// characters compendium, without his name, story or unique skills; unique skills come from the generic pool
// (Data/assets/generic-officers/pool.json) when it's there.
import { SYSTEM_ID } from "./config.mjs";

export const GEN_BASE = "assets/generic-officers";
export const GEN_FOLDER = "Custom Officers";
export const GEN_TYPES = ["Strategist", "Vanguard", "Sentinel", "Champion", "Commander"];
export const GEN_TIERS = ["5", "4", "3", "2"]; // officer tiers renumbered 0-5 (2026-12-16): old 3 / 2 Low / 2 Mid / 2 High
export const BATTLE_STYLES = ["Rash", "Glory-seeking", "Cautious", "Steadfast", "Cunning", "Protective"];
const PACK_ID = "qin-3k-characters.characters";
const KEEP_ITEMS = new Set(["tao", "technique", "weapon", "armor", "gear", "skill"]);
const esc = (t) => foundry.utils.escapeHTML?.(String(t ?? "")) ?? String(t ?? "");
const pick = (list, rnd = Math.random) => list[Math.floor(rnd() * list.length)];

/* ------------------------------------------------------------------ names */
const SURNAMES = ["Zhang", "Wang", "Li", "Zhao", "Liu", "Chen", "Yang", "Huang", "Zhou", "Wu", "Xu", "Sun", "Ma", "Zhu", "Hu", "Guo", "He", "Gao", "Lin", "Luo",
  "Zheng", "Liang", "Xie", "Song", "Tang", "Han", "Feng", "Deng", "Cao", "Peng", "Zeng", "Xiao", "Tian", "Dong", "Pan", "Yuan", "Cai", "Jiang", "Yu", "Du",
  "Ye", "Cheng", "Wei", "Su", "Lu", "Ding", "Ren", "Shen", "Yao", "Jia", "Fu", "Fang", "Bai", "Zou", "Meng", "Xiong", "Qin", "Qiu", "Jiang", "Yin",
  "Xue", "Yan", "Duan", "Lei", "Hou", "Long", "Shi", "Tao", "Li", "Hao", "Kong", "Shao", "Mao", "Wan", "Gu", "Lai", "Wen", "Kang", "Chang", "Qian",
  "Pang", "Fan", "Lü", "Mi", "Gongsun", "Sima", "Zhuge", "Xiahou", "Huangfu", "Ouyang"];
const GIVEN_M = ["Bo", "Zhong", "Shu", "Ji", "Wei", "Jun", "Hong", "Yi", "Kang", "Ping", "Qian", "Yu", "Xiu", "Tong", "Fang", "Rong", "Zhen", "Hui", "Lang",
  "Mao", "Ning", "Pu", "Qing", "Shao", "Tai", "Xian", "Yan", "Zhao", "De", "Gong", "Ying", "Wen", "Xuan", "Kai", "Chong", "Heng", "Jing", "Kui", "Ba", "Bao",
  "Cheng", "Da", "Fu", "Gai", "Hu", "Jian", "Lie", "Meng", "Shou", "Song", "Wu", "Xin", "Yao", "Zan", "Zhi", "Zun"];
const GIVEN_F = ["Hua", "Lan", "Mei", "Yue", "Xiu", "Ying", "Fang", "Ling", "Rong", "Wan", "Yan", "Qiong", "Zhen", "Shu", "Hui", "Lian", "Xiang", "Ji", "Jing",
  "Ru", "Yun", "Zhu", "Qing", "Xia", "Ning", "Ai", "Lu", "Su", "Wei", "Yi"];
/** A random name: surname + one or two syllables (pure). */
export function randomName(gender = "male", rnd = Math.random, taken = new Set()) {
  const given = gender === "female" ? GIVEN_F : GIVEN_M;
  for (let i = 0; i < 40; i++) {
    const g = rnd() < 0.55 ? pick(given, rnd) : pick(given, rnd) + pick(given, rnd).toLowerCase();
    const n = `${pick(SURNAMES, rnd)} ${g}`;
    if (!taken.has(n)) return n;
  }
  return `${pick(SURNAMES, rnd)} ${pick(given, rnd)}`;
}

/* ------------------------------------------------------------------ data helpers (pure) */
/** The art set for a type and gender: "fire/male" etc., or null when the game has no art for it. */
export function artSet(manifest, type, gender) {
  const el = manifest?.types?.[type];
  return el ? manifest.sets?.[`${el}/${gender}`] ?? null : null;
}
/** Types that have art for a gender. */
export const typesFor = (manifest, gender) => GEN_TYPES.filter(t => artSet(manifest, t, gender));

/** "He"→"She" etc. for a female officer's skill text (pure). */
export function genderize(text, gender) {
  if (gender !== "female") return text;
  return String(text).replace(/\b(He|he|His|his|him|Him|himself)\b/g, (w) => ({ He: "She", he: "she", His: "Her", his: "her", him: "her", Him: "Her", himself: "herself" }[w]));
}

/** Pick unique skills from the pool for a type and tier: passive, active (+ a different Active II at Tiers 2-4), battle passive and active (pure). */
export function pickSkills(pool, type, tier, rnd = Math.random) {
  const list = (pool?.skills ?? []).filter(s => s.type === type && s.tier === tier);
  const of = (slot) => list.filter(s => s.slot === slot);
  const out = [];
  const one = (slot, as = slot, not = null) => { const c = of(slot).filter(s => s.name !== not); if (c.length) { const s = pick(c, rnd); out.push({ ...s, slot: as }); return s; } return null; };
  one("passive");
  const a = one("active");
  if (/^[234]/.test(String(tier))) one("active", "active2", a?.name);
  one("battlePassive");
  one("battleActive");
  return out;
}

/** A signature item from a pool skill. */
export function skillItem(s, gender) {
  const text = genderize(s.text, gender);
  return {
    name: s.name, type: "signature", img: "icons/svg/upgrade.svg",
    system: { slot: s.slot, chiCost: s.chi ?? 0, moraleCost: s.morale ?? 0, recharge: s.once ? 0 : (s.recharge ?? 0), perScene: !!s.once, lastStand: false, description: `<p>${esc(text)}</p>` },
    flags: s.spec ? { [SYSTEM_ID]: { specKey: s.key } } : {},
  };
}

/** The new actor's data from a donor officer (plain object from the compendium) and the choices (pure). */
export function actorFromDonor(donor, o) {
  const sys = foundry.utils.deepClone(donor.system ?? {});
  for (const sk of Object.values(sys.skills ?? {})) if (sk && typeof sk === "object") sk.spec = "";
  sys.details = { ...(sys.details ?? {}), state: "", characterType: o.type, tier: o.tier, title: "", battleStyle: o.battleStyle ?? sys.details?.battleStyle ?? "" };
  Object.assign(sys, { biography: "", notes: "", deeds: "", offices: [], death: { year: "", how: "" }, renown: 0, coin: 0, experience: { value: 0, total: 0 } });
  if (sys.chi) sys.chi.value = 0;
  if (sys.bol) sys.bol.damage = 0;
  const items = (donor.items ?? []).filter(i => KEEP_ITEMS.has(i.type)).map(i => {
    const c = foundry.utils.deepClone(i); delete c._id; delete c._stats; delete c.folder; delete c.sort; delete c.ownership;
    if (c.type === "skill" && c.system) c.system.spec = "";
    return c;
  });
  for (const s of o.skills ?? []) items.push(skillItem(s, o.gender));
  const tok = foundry.utils.deepClone(donor.prototypeToken ?? {});
  delete tok._id;
  Object.assign(tok, { name: o.name, actorLink: true });
  tok.texture = { ...(tok.texture ?? {}), src: o.token ?? tok.texture?.src };
  return {
    name: o.name, type: "character", img: o.token ?? donor.img, folder: o.folder ?? null, system: sys, items, prototypeToken: tok,
    flags: { [SYSTEM_ID]: { fullArt: o.full ?? null, generated: { gender: o.gender, type: o.type, tier: o.tier, armour: o.armour, face: o.face, build: donor.name } } },
  };
}

/** Where the face is and which square to cut for the token (pure): side and the centre of the face box. */
export function tokenCrop(box, size = [499, 400], side = 240, up = 0.36) {
  const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  let top = cy - up * side; if (top + side > size[1]) top = size[1] - side; if (top < 0) top = 0;
  return { x: cx - side / 2, y: top, side };
}

/* ------------------------------------------------------------------ loading */
let manifest = null, pool = null, donors = null;
async function getJSON(path) { try { const r = await fetch(`${path}?v=${Date.now()}`); return r.ok ? await r.json() : null; } catch { return null; } }
async function load() {
  manifest ??= await getJSON(`${GEN_BASE}/manifest.json`);
  pool ??= await getJSON(`${GEN_BASE}/pool.json`);
  return manifest;
}
async function donorIndex() {
  if (donors) return donors;
  const pack = game.packs.get(PACK_ID);
  if (!pack) return (donors = []);
  const idx = await pack.getIndex({ fields: ["type", "system.details.tier", "system.details.characterType", "flags.qin-3k-characters.noncombat", "folder"] });
  donors = [...idx].filter(e => e.type === "character" && !e.flags?.["qin-3k-characters"]?.noncombat);
  return donors;
}
const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(`Can't load ${src}`)); i.src = src; });
const imgCache = new Map();
const loadImg = (file) => { const src = `${GEN_BASE}/${file}`; if (!imgCache.has(src)) imgCache.set(src, img(src)); return imgCache.get(src); };

/** Draw the portrait (face under body) and the round token; returns { full, token } canvases. */
async function render(st) {
  const set = artSet(manifest, st.type, st.gender);
  const body = set.bodies[st.armour], face = set.faces[st.face];
  const [B, F, R] = await Promise.all([loadImg(body.file), loadImg(face.file), loadImg(manifest.ring ?? "ring.png")]);
  const [W, H] = manifest.size ?? [B.naturalWidth, B.naturalHeight];
  const full = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const c = full.getContext("2d"); c.drawImage(F, 0, 0, W, H); c.drawImage(B, 0, 0, W, H);
  const T = 256, r = 102, token = Object.assign(document.createElement("canvas"), { width: T, height: T });
  const t = token.getContext("2d"), crop = tokenCrop(face.box, [W, H]);
  t.save(); t.beginPath(); t.arc(T / 2, T / 2, r, 0, Math.PI * 2); t.clip();
  t.fillStyle = manifest.ground ?? "#efbb76"; t.fillRect(0, 0, T, T);
  t.drawImage(full, crop.x, crop.y, crop.side, crop.side, T / 2 - r, T / 2 - r, r * 2, r * 2);
  t.restore(); t.drawImage(R, 0, 0, T, T);
  return { full, token };
}

/* ------------------------------------------------------------------ the panel */
const Gen = {
  el: null, st: null, busy: false,
  async toggle(show) {
    if (!game.user.isGM) return;
    css();
    this.el ??= Object.assign(document.createElement("div"), { id: "qin-gen" });
    if (!this.el.isConnected) document.body.appendChild(this.el);
    show ??= this.el.style.display !== "flex";
    this.el.style.display = show ? "flex" : "none";
    game.qinDock?.refresh?.();
    if (!show) return;
    const d = document.getElementById("qin-dock")?.getBoundingClientRect(); if (d?.width && !this.moved) this.el.style.left = `${Math.round(d.right + 12)}px`;
    if (!(await load())) { this.el.innerHTML = `<div class="hd"><i class="fa-solid fa-user-plus"></i> Generic officer<span class="x"><i class="fa-solid fa-xmark"></i></span></div><div class="none">The portrait art isn't installed (${GEN_BASE}/manifest.json).</div>`; this.el.querySelector(".x").onclick = () => this.toggle(false); return; }
    this.st ??= this.fresh({ gender: "male", type: "Vanguard", tier: "3" });
    this.render();
  },
  open: () => Gen.el?.style.display === "flex",
  fresh(st) {
    if (!artSet(manifest, st.type, st.gender)) st.type = typesFor(manifest, st.gender)[0];
    const set = artSet(manifest, st.type, st.gender);
    st.armour = Math.min(st.armour ?? 0, set.bodies.length - 1);
    st.face = Math.floor(Math.random() * set.faces.length);
    st.name ??= randomName(st.gender, Math.random, new Set(game.actors.map(a => a.name)));
    return st;
  },
  set(ch) {
    const g = ch.gender && ch.gender !== this.st.gender;
    Object.assign(this.st, ch);
    if (g) this.st.name = null;
    if (ch.type || ch.gender) this.st.armour = 0;
    this.fresh(this.st); this.render();
  },
  async render() {
    const el = this.el, st = this.st, set = artSet(manifest, st.type, st.gender), have = typesFor(manifest, st.gender);
    const chip = (on, attrs, label, off = false) => `<span class="chip ${on ? "on" : ""} ${off ? "off" : ""}" ${attrs}>${label}</span>`;
    const skills = pool ? "" : `<div class="note">No skill pool yet: unique skills are left empty.</div>`;
    el.innerHTML = `<div class="hd"><i class="fa-solid fa-user-plus"></i> Generic officer<span class="x"><i class="fa-solid fa-xmark"></i></span></div>
      <div class="cols"><div class="left">
        <div class="lab">1. Gender</div><div class="row">${chip(st.gender === "male", 'data-g="male"', "Male")}${chip(st.gender === "female", 'data-g="female"', "Female")}</div>
        <div class="lab">2. Type</div><div class="row">${GEN_TYPES.map(t => chip(st.type === t, `data-t="${t}"`, t, !have.includes(t))).join("")}</div>
        <div class="lab">3. Armour</div><div class="list">${set.bodies.map((b, i) => `<div class="arm ${i === st.armour ? "on" : ""}" data-a="${i}">${esc(b.label)}</div>`).join("")}</div>
        <div class="lab">4. Tier</div><div class="row">${GEN_TIERS.map(t => chip(st.tier === t, `data-r="${t}"`, `Tier ${t}`)).join("")}</div>
        ${st.gender === "female" ? `<div class="note">No female art for Vanguard or Commander.</div>` : ""}${skills}
      </div><div class="right">
        <div class="pv"><div class="nm"><input value="${esc(st.name)}" title="Name (edit or re-roll)"></div><div class="art"></div><div class="tok"></div></div>
        <div class="row btns"><span class="btn" data-b="face"><i class="fa-solid fa-dice"></i> New face</span><span class="btn" data-b="name"><i class="fa-solid fa-dice"></i> New name</span><span class="btn go ${this.busy ? "off" : ""}" data-b="make"><i class="fa-solid fa-user-plus"></i> Create officer</span></div>
      </div></div>`;
    el.querySelector(".x").onclick = () => this.toggle(false);
    for (const c of el.querySelectorAll("[data-g]")) c.onclick = () => this.set({ gender: c.dataset.g });
    for (const c of el.querySelectorAll("[data-t]")) c.onclick = () => { if (!c.classList.contains("off")) this.set({ type: c.dataset.t }); };
    for (const c of el.querySelectorAll("[data-r]")) c.onclick = () => this.set({ tier: c.dataset.r });
    for (const c of el.querySelectorAll("[data-a]")) c.onclick = () => this.set({ armour: Number(c.dataset.a) });
    el.querySelector('[data-b="face"]').onclick = () => { const n = set.faces.length; let f = st.face; if (n > 1) while (f === st.face) f = Math.floor(Math.random() * n); this.set({ face: f }); };
    el.querySelector('[data-b="name"]').onclick = () => this.set({ name: randomName(st.gender, Math.random, new Set(game.actors.map(a => a.name))) });
    el.querySelector('[data-b="make"]').onclick = () => this.make();
    el.querySelector(".nm input").onchange = (e) => { st.name = e.target.value.trim() || st.name; };
    el.querySelector(".nm input").onkeydown = (e) => e.stopPropagation();
    const hd = el.querySelector(".hd");
    hd.onpointerdown = (e) => {
      if (e.target.closest(".x")) return;
      const r = el.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      const mv = (m) => { this.moved = true; el.style.left = `${Math.max(0, m.clientX - ox)}px`; el.style.top = `${Math.max(0, m.clientY - oy)}px`; };
      const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    };
    const key = JSON.stringify([st.type, st.gender, st.armour, st.face]);
    try {
      const { full, token } = await render(st);
      if (key !== JSON.stringify([this.st.type, this.st.gender, this.st.armour, this.st.face])) return;
      el.querySelector(".art").replaceChildren(full); el.querySelector(".tok").replaceChildren(token);
    } catch (err) { el.querySelector(".art").textContent = err.message; }
  },
  async make() {
    if (this.busy) return;
    const st = { ...this.st };
    this.busy = true; this.render();
    try {
      const actor = await createOfficer(st);
      if (actor) { ui.notifications.info(`${actor.name} created in ${GEN_FOLDER}.`); actor.sheet.render(true); }
      this.st.name = null; this.fresh(this.st);
    } catch (err) { console.error(err); ui.notifications.error(`Couldn't create the officer: ${err.message}`); }
    this.busy = false; this.render();
  },
};

async function folderId() {
  let f = game.folders.find(x => x.type === "Actor" && x.name === GEN_FOLDER && !x.folder);
  f ??= await Folder.create({ name: GEN_FOLDER, type: "Actor", sorting: "a" });
  return f.id;
}
const slug = (s) => String(s).toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
async function upload(canvas, name, type = "image/webp") {
  const FP = foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
  const dir = `${GEN_BASE}/made`;
  try { await FP.createDirectory("data", dir); } catch { /* already there */ }
  const blob = await new Promise(ok => canvas.toBlob(ok, type, 0.9));
  const res = await FP.upload("data", dir, new File([blob], name, { type }), {}, { notify: false });
  return res?.path ?? `${dir}/${name}`;
}

/** Make the officer: pick a donor build, draw and upload the art, create the actor. */
export async function createOfficer(st) {
  await load();
  const list = (await donorIndex()).filter(e => e.system?.details?.tier === st.tier && e.system?.details?.characterType === st.type);
  if (!list.length) throw new Error(`no Tier ${st.tier} ${st.type} in the characters compendium to copy a build from`);
  const donor = (await game.packs.get(PACK_ID).getDocument(pick(list)._id)).toObject();
  const { full, token } = await render(st);
  const id = foundry.utils.randomID(6), base = `${slug(st.name)}-${id}`;
  const [fullPath, tokPath] = await Promise.all([upload(full, `${base}-full.webp`), upload(token, `${base}-token.webp`)]);
  const set = artSet(manifest, st.type, st.gender);
  const data = actorFromDonor(donor, {
    ...st, battleStyle: pick(BATTLE_STYLES), folder: await folderId(), full: fullPath, token: tokPath,
    armour: set.bodies[st.armour].label, face: st.face, skills: pickSkills(pool, st.type, st.tier),
  });
  return Actor.create(data);
}

export const toggleOfficerGenerator = (show) => Gen.toggle(show);
export const officerGeneratorOpen = () => Gen.open();

function css() {
  if (document.getElementById("qin-gen-css")) return;
  const s = document.createElement("style"); s.id = "qin-gen-css";
  s.textContent = `#qin-gen{position:fixed;top:80px;left:120px;z-index:100;display:none;flex-direction:column;width:860px;max-width:96vw;background:#241e1a;color:#e6dcc8;border:1px solid #6b5a44;border-radius:8px;box-shadow:0 8px 30px #000a;font-size:13px}
#qin-gen .hd{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#46281e;border-radius:8px 8px 0 0;font:600 15px Signika,sans-serif;color:#f0dcb4;cursor:move}
#qin-gen .hd .x{margin-left:auto;cursor:pointer;opacity:.8}
#qin-gen .cols{display:flex;gap:14px;padding:12px}
#qin-gen .left{width:330px;display:flex;flex-direction:column;gap:6px}
#qin-gen .right{flex:1;display:flex;flex-direction:column;gap:8px}
#qin-gen .lab{color:#c8a05a;font-weight:700;margin-top:4px}
#qin-gen .row{display:flex;flex-wrap:wrap;gap:6px}
#qin-gen .chip,#qin-gen .btn{padding:5px 10px;border:1px solid #5a4e42;border-radius:6px;background:#372f2a;cursor:pointer;user-select:none}
#qin-gen .chip.on,#qin-gen .btn.go{background:#963c28;border-color:#c8a05a;font-weight:700}
#qin-gen .chip.off,#qin-gen .btn.off{opacity:.35;cursor:default}
#qin-gen .list{max-height:250px;overflow:auto;border:1px solid #3c342c;border-radius:6px}
#qin-gen .arm{padding:4px 8px;cursor:pointer}#qin-gen .arm:hover{background:#3a3029}#qin-gen .arm.on{background:#963c28;font-weight:700}
#qin-gen .note{color:#9a8c7a;font-size:12px}
#qin-gen .pv{position:relative;background:#c8c8c8;border:2px solid #c8a05a;border-radius:6px;height:400px;overflow:hidden}
#qin-gen .pv .art canvas{display:block;margin:0 auto}
#qin-gen .pv .tok{position:absolute;right:8px;bottom:8px}#qin-gen .pv .tok canvas{width:110px;height:110px;display:block}
#qin-gen .nm{position:absolute;left:8px;top:8px;z-index:1}#qin-gen .nm input{width:220px;background:#fff8;border:1px solid #0003;color:#222;font-weight:700}
#qin-gen .btns{justify-content:flex-end}#qin-gen .none{padding:16px}`;
  document.head.appendChild(s);
}

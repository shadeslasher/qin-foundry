import { test } from "node:test";
import assert from "node:assert/strict";
globalThis.foundry = { utils: { deepClone: (o) => structuredClone(o), escapeHTML: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;") } };
const G = await import("../module/officer-generator.mjs");
const manifest = { types: { Strategist: "water", Vanguard: "fire", Sentinel: "earth", Champion: "metal", Commander: "wood" },
  sets: { "fire/male": { bodies: [{ label: "a" }], faces: [] }, "metal/female": { bodies: [], faces: [] }, "water/female": { bodies: [], faces: [] }, "earth/female": { bodies: [], faces: [] }, "water/male": {}, "earth/male": {}, "metal/male": {}, "wood/male": {} } };
test("female officers have no Vanguard or Commander art", () => {
  assert.deepEqual(G.typesFor(manifest, "female"), ["Strategist", "Sentinel", "Champion"]);
  assert.equal(G.typesFor(manifest, "male").length, 5);
});
test("names are surname + given name and avoid taken ones", () => {
  let i = 0; const rnd = () => ((i++ * 0.37) % 1);
  const n = G.randomName("male", rnd); assert.match(n, /^\S+ \S+$/);
  let j = 0; const seq = [0, 0, 0, 0.5, 0.3, 0.2]; assert.notEqual(G.randomName("male", () => seq[j++ % seq.length], new Set(["Zhang Bo"])), "Zhang Bo");
});
test("female text swaps pronouns", () => assert.equal(G.genderize("He gets +1. His unit and him himself.", "female"), "She gets +1. Her unit and her herself."));
const pool = { skills: ["passive", "battlePassive", "battleActive"].flatMap(slot => [{ type: "Vanguard", tier: "3", slot, name: slot + "1", text: "x" }, { type: "Vanguard", tier: "5", slot, name: slot + "3", text: "x" }])
  .concat([{ type: "Vanguard", tier: "3", slot: "active", name: "A" }, { type: "Vanguard", tier: "3", slot: "active", name: "B" }, { type: "Vanguard", tier: "5", slot: "active", name: "A" }]) };
test("Tiers 2-4 get a second, different active; Tier 5 doesn't (tiers renumbered 2026-12-16)", () => {
  const s2 = G.pickSkills(pool, "Vanguard", "3", () => 0);
  assert.deepEqual(s2.map(s => s.slot), ["passive", "active", "active2", "battlePassive", "battleActive"]);
  assert.notEqual(s2[1].name, s2[2].name);
  assert.deepEqual(G.pickSkills(pool, "Vanguard", "5", () => 0).map(s => s.slot), ["passive", "active", "battlePassive", "battleActive"]);
});
test("built from a donor without his story or unique skills", () => {
  const donor = { name: "Old Hand", img: "x.webp", system: { details: { tier: "3", characterType: "Vanguard", title: "Old" }, skills: { daoshu: { value: 4, spec: "his father's way" } }, offices: [{ title: "x" }], biography: "bio", chi: { value: 9 } },
    items: [{ _id: "1", type: "signature", name: "Mine" }, { _id: "2", type: "tao", name: "Tao", system: {} }, { _id: "3", type: "weapon", name: "Dao", system: {} }], prototypeToken: { name: "Old Hand", texture: { src: "x.webp" } } };
  const a = G.actorFromDonor(donor, { name: "Zhang Bo", type: "Vanguard", tier: "3", gender: "male", token: "t.webp", full: "f.webp", skills: [{ key: "k", slot: "battlePassive", name: "S", text: "His unit.", spec: {} }] });
  assert.equal(a.name, "Zhang Bo"); assert.equal(a.system.skills.daoshu.value, 4); assert.equal(a.system.skills.daoshu.spec, "");
  assert.deepEqual(a.system.offices, []); assert.equal(a.system.biography, ""); assert.equal(a.system.details.title, "");
  assert.deepEqual(a.items.map(i => i.type), ["tao", "weapon", "signature"]);
  assert.equal(a.items[2].flags.qin.specKey, "k"); assert.equal(a.prototypeToken.texture.src, "t.webp"); assert.equal(a.flags.qin.fullArt, "f.webp");
});
test("token crop stays inside the picture", () => {
  const c = G.tokenCrop([216, 300, 283, 390]); assert.ok(c.y + c.side <= 400);
  const d = G.tokenCrop([216, 141, 283, 244]); assert.equal(d.x, 129.5); assert.ok(Math.abs(d.y - 106.1) < 0.01);
});

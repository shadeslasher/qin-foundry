import { test } from "node:test";
import assert from "node:assert/strict";
globalThis.foundry ??= { utils: {} };
globalThis.CONST ??= { DOCUMENT_OWNERSHIP_LEVELS: { OWNER: 3 } };
const { giveCheck, ownershipTo } = await import("../module/give-unit-rules.mjs");
test("give: cap skipped by default, enforced when off", () => {
  const command = { used: 2, limit: 2 };
  assert.equal(giveCheck({ command, ignoreCap: true, charge: false, budget: 0, cost: 500, hasCharacter: true }).ok, true);
  assert.equal(giveCheck({ command, ignoreCap: false, charge: false, budget: 0, cost: 500, hasCharacter: true }).ok, false);
});
test("give: charging needs budget and a character", () => {
  assert.equal(giveCheck({ command: null, ignoreCap: true, charge: true, budget: 100, cost: 500, hasCharacter: true }).ok, false);
  assert.equal(giveCheck({ command: null, ignoreCap: true, charge: true, budget: 900, cost: 500, hasCharacter: false }).ok, false);
  assert.equal(giveCheck({ command: null, ignoreCap: true, charge: true, budget: 900, cost: 500, hasCharacter: true }).ok, true);
});
test("move: new owner gets OWNER, other players lose it, GMs untouched", () => {
  const users = new Map([["gm", { isGM: true }], ["a", { isGM: false }], ["b", { isGM: false }]]);
  const upd = ownershipTo({ ownership: { default: 0, a: 3, gm: 3 } }, "b", users);
  assert.deepEqual(upd, { "ownership.b": 3, "ownership.a": 0 });
});

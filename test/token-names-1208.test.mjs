import { test } from "node:test";
import assert from "node:assert/strict";
const { nameVisible } = await import("../module/token-names.mjs");
test("players see only their own tokens' names unless the GM allows it", () => {
  assert.equal(nameVisible({ isGM: false, owner: false, unit: false, allowed: false }), false);
  assert.equal(nameVisible({ isGM: false, owner: true, unit: false, allowed: false }), true);
  assert.equal(nameVisible({ isGM: false, owner: false, unit: true, allowed: false }), true);
  assert.equal(nameVisible({ isGM: false, owner: false, unit: false, allowed: true }), true);
  assert.equal(nameVisible({ isGM: true, owner: false, unit: false, allowed: false }), true);
});

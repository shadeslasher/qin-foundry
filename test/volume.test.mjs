import { test } from "node:test";
import assert from "node:assert/strict";
import { level, FOUNDRY_VOLUMES, VOLUME_DEFAULTS } from "../module/volume.mjs";

test("a channel plays at its slider times All sound", () => {
  assert.equal(level(0.6, false, 1, false), 0.6);
  assert.equal(level(0.5, false, 0.5, false), 0.25);
  assert.equal(level(2, false, 1, false), 1);
});
test("muting the channel or All sound silences it", () => {
  assert.equal(level(0.7, true, 1, false), 0);
  assert.equal(level(0.7, false, 1, true), 0);
});
test("Sound effects drives Foundry's three volumes; defaults match the old ones", () => {
  assert.deepEqual(FOUNDRY_VOLUMES, ["globalPlaylistVolume", "globalAmbientVolume", "globalInterfaceVolume"]);
  assert.equal(VOLUME_DEFAULTS.musicVolume, 0.6); assert.equal(VOLUME_DEFAULTS.soundVolume, 0.7); assert.equal(VOLUME_DEFAULTS.masterVolume, 1);
});

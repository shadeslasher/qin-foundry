// Brace in the AI (David, 2026-12-23): only melee defense while holding; it doesn't make charging cavalry pay, and an enemy
// doesn't treat a braced unit as dug in unless it is holding.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('the AI no longer treats Brace as Charge Reflection, or as a stand when not holding', () => {
  const src = fs.readFileSync(new URL('../module/battle/ai.mjs', import.meta.url), 'utf8');
  assert.ok(!/holding && E\.unitTrait\(u, 'brace'\)\)\) harm = -0\.5/.test(src), 'no charge-punish flip for Brace');
  const so = src.match(/const standOf = [^\n]*/)[0];
  assert.ok(!/'brace'/.test(so), 'standOf ignores Brace (holding already counts)');
});

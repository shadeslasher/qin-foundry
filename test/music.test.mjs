// Music channel rules (David, 2026-11-29): the pill, the track list and cutscene music share one channel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startChannel, positionAt, pauseChannel, resumeChannel, cycleMode, nextKey, onEnd, filterTracks, fmtTime, musicStepLabel } from '../module/music-rules.mjs';

test('music: position follows the clock, wraps when looping, holds when paused', () => {
  const ch = startChannel('a', { now: 1000 });
  assert.equal(ch.key, 'a'); assert.equal(ch.mode, 'loop'); assert.ok(ch.id);
  assert.equal(positionAt(ch, 11000, 60), 10);
  assert.equal(positionAt(ch, 71000, 60), 10, 'loops wrap at the length');
  assert.equal(positionAt({ ...ch, mode: 'once' }, 71000, 60), 60, 'play once stops at the end');
  assert.equal(positionAt(ch, 71000, 60, false), 60, 'a jingle never wraps');
  const p = pauseChannel(ch, 21000, 60); assert.equal(p.paused, true); assert.equal(p.offset, 20);
  assert.equal(positionAt(p, 99000, 60), 20, 'paused holds its place');
  const r = resumeChannel(p, 50000); assert.equal(positionAt(r, 55000, 60), 25);
  assert.equal(r.id, ch.id, 'pause and resume keep the same track id (no restart)');
  assert.equal(startChannel(null, { now: 5 }).key, null);
  assert.notEqual(startChannel('a').id, startChannel('a').id, 'a new start is a new id (clients fade over)');
});

test('music: repeat button cycles loop → next → once; Next wraps the list; what happens at the end', () => {
  let ch = startChannel('a');
  ch = cycleMode(ch); assert.equal(ch.mode, 'next'); ch = cycleMode(ch); assert.equal(ch.mode, 'once'); ch = cycleMode(ch); assert.equal(ch.mode, 'loop');
  assert.equal(nextKey(['a', 'b', 'c'], 'b'), 'c'); assert.equal(nextKey(['a', 'b', 'c'], 'c'), 'a'); assert.equal(nextKey(['a', 'b'], 'z'), 'a'); assert.equal(nextKey([], 'a'), null);
  assert.equal(onEnd(startChannel('a'), { loops: true }), 'loop');
  assert.equal(onEnd(startChannel('a', { mode: 'next' }), { loops: true }), 'next');
  assert.equal(onEnd(startChannel('a', { mode: 'once' }), { loops: true }), 'stop');
  assert.equal(onEnd(startChannel('a', { mode: 'next' }), { loops: false }), 'stop', 'jingles always play once');
  assert.equal(onEnd(startChannel(null), null), 'none');
});

test('music: search covers names, English names and the GM notes; filters by group, favourites and Power-Up Kit', () => {
  const T = [{ key: 'b37', name: '陰謀', en: 'Conspiracy', group: 'Event' }, { key: 'b38', name: '悲哀', en: 'Sorrow', group: 'Event', note: 'death of someone' },
    { key: 'b72', name: '司馬懿のテーマ', en: "Sima Yi's theme", group: 'Characters', pk: true }];
  const keys = (o) => filterTracks(T, o).map(t => t.key);
  assert.deepEqual(keys({ q: 'sorrow' }), ['b38']);
  assert.deepEqual(keys({ q: 'death' }), ['b38'], 'a note from the track');
  assert.deepEqual(keys({ q: 'snake', notes: { b37: 'Snake-like, danger slowly building' } }), ['b37'], "the GM's edited note");
  assert.deepEqual(keys({ q: 'death', notes: { b38: 'funeral' } }), [], 'an edited note replaces the original');
  assert.deepEqual(keys({ filter: 'Event' }), ['b37', 'b38']);
  assert.deepEqual(keys({ filter: 'pk' }), ['b72']);
  assert.deepEqual(keys({ filter: 'fav', favs: ['b72'] }), ['b72']);
  assert.equal(fmtTime(79), '1:19'); assert.equal(fmtTime(5), '0:05');
});

test('music: cutscene step labels', () => {
  assert.equal(musicStepLabel({ t: 'music', key: 'b38', name: '悲哀 · Sorrow', fade: 2 }), 'Music: 悲哀 · Sorrow (fade 2 s)');
  assert.equal(musicStepLabel({ t: 'music', key: null, fade: 4 }), 'Music: stop (fade 4 s)');
  assert.equal(musicStepLabel({ t: 'music', key: 'b38', fade: 0 }, () => 'Sorrow'), 'Music: Sorrow');
});

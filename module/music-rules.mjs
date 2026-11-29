// Music channel rules (David, 2026-11-29): pure helpers, no Foundry. One shared track for everyone; the GM picks it from the
// Music pill or a cutscene step. The channel is { id, key, at, offset, paused, mode, list, fade, by }:
//   id     changes whenever a new track starts (clients crossfade on a new id)
//   key    the track's key (null = no music)
//   at     server time (ms) when `offset` was true; offset = seconds into the track at `at`
//   paused stopped where it was (offset holds the place)
//   mode   'loop' (this track again and again), 'next' (the next track in `list` when it ends), 'once' (stop at the end)
//   list   the keys the GM picked from (a filter, the favourites, search results), for Next and 'next'
//   fade   seconds to fade over to it; by: 'panel' or 'cutscene'
export const MODES = ["loop", "next", "once"];
export const MODE_LABEL = { loop: "Loop this track", next: "Play next", once: "Play once" };
export const FADES = [0, 1, 2, 4];

const rid = () => Math.random().toString(36).slice(2, 10);

/** A new channel playing `key` (null: silence). */
export function startChannel(key, { now = 0, mode = "loop", list = [], fade = 2, by = "panel", offset = 0 } = {}) {
  if (!key) return { id: rid(), key: null, at: now, offset: 0, paused: false, mode, list: [...list], fade, by };
  return { id: rid(), key, at: now, offset, paused: false, mode: MODES.includes(mode) ? mode : "loop", list: [...list], fade, by };
}

/** Seconds into the track right now. A track that loops wraps at its length (dur), the others stop at it. */
export function positionAt(ch, now, dur = 0, loops = true) {
  if (!ch?.key) return 0;
  const p = Math.max(0, (ch.offset ?? 0) + (ch.paused ? 0 : (now - (ch.at ?? now)) / 1000));
  if (!(dur > 0)) return p;
  return loops && ch.mode === "loop" ? p % dur : Math.min(p, dur);
}

export function pauseChannel(ch, now, dur = 0, loops = true) {
  if (!ch?.key || ch.paused) return ch;
  return { ...ch, paused: true, offset: positionAt(ch, now, dur, loops), at: now };
}
export function resumeChannel(ch, now) {
  if (!ch?.key || !ch.paused) return ch;
  return { ...ch, paused: false, at: now };
}
/** The repeat button: loop → next → once → loop. */
export function cycleMode(ch) {
  const m = MODES[(MODES.indexOf(ch?.mode ?? "loop") + 1) % MODES.length];
  return { ...ch, mode: m };
}

/** The key after `key` in `list` (wraps round); the first of the list when `key` isn't in it; null for an empty list. */
export function nextKey(list, key) {
  const l = (list ?? []).filter(Boolean);
  if (!l.length) return null;
  const i = l.indexOf(key);
  return l[(i + 1) % l.length] ?? l[0];
}

/** What happens when a track reaches its end: a jingle (loops false) and 'once' stop, 'next' moves on, 'loop' keeps going. */
export function onEnd(ch, track) {
  if (!ch?.key) return "none";
  if (track && track.loops === false) return "stop";
  if (ch.mode === "once") return "stop";
  if (ch.mode === "next") return "next";
  return "loop";
}

/** Tracks that match a search (name, English name, group or the GM's note) and a filter ('' all, 'fav', 'pk' or a group). */
export function filterTracks(tracks, { q = "", filter = "", notes = {}, favs = [] } = {}) {
  const s = q.trim().toLowerCase();
  return (tracks ?? []).filter(t => {
    if (filter === "fav" && !favs.includes(t.key)) return false;
    if (filter === "pk" && !t.pk) return false;
    if (filter && filter !== "fav" && filter !== "pk" && t.group !== filter) return false;
    if (!s) return true;
    return [t.name, t.en, t.group, notes[t.key] ?? t.note].some(v => String(v ?? "").toLowerCase().includes(s));
  });
}

/** "1:19" */
export const fmtTime = (sec) => { const s = Math.max(0, Math.round(sec || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** The cutscene step's label. */
export function musicStepLabel(s, trackName = (k) => k) {
  if (!s?.key) return `Music: stop${s?.fade ? ` (fade ${s.fade} s)` : ""}`;
  return `Music: ${s.name || trackName(s.key)}${s.fade ? ` (fade ${s.fade} s)` : ""}`;
}

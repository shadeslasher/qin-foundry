// Music (David, 2026-11-29; mockup approved: the "pill"). One shared music channel for the whole table: the GM starts a
// track from the track list (dock → Music, or J) or a cutscene step, and every client plays the same track at the same
// place, each at its own volume. A small pill at the top of the screen shows what plays: the GM gets ❚❚ / ▶, ⏭ Next,
// the repeat mode (Loop this track / Play next / Play once), ■ Stop and ☰ the track list; players get the name and
// their volume. The track list shows the GM's notes under each name (✎ to edit) and searches them too.
// The system ships no music: a module adds tracks with game.qin.registerMusicTracks([{ key, name, en?, src, group?, pk?,
// loops?, dur?, note? }]) (the RTK13 set lives in the private rtk13-map module).
import { SYSTEM_ID } from "./config.mjs";
import { channelLevel } from "./volume.mjs";
import { startChannel, positionAt, pauseChannel, resumeChannel, cycleMode, nextKey, onEnd, filterTracks, fmtTime, MODE_LABEL, FADES } from "./music-rules.mjs";

const CH = "music", NOTES = "musicNotes", VOL = "musicVolume", MUTED = "musicMuted", FAVS = "musicFavs";
export const TRACKS = [];
/** Add tracks (a later entry with the same key replaces the earlier one). */
export function registerMusicTracks(list) {
  for (const t of list ?? []) {
    if (!t?.key || !t.src) { console.warn("Qin | a music track needs { key, name, src }", t); continue; }
    const e = { key: t.key, name: t.name ?? t.key, en: t.en ?? "", src: t.src, group: t.group ?? "Other", pk: !!t.pk, loops: t.loops !== false, dur: Number(t.dur) || 0, note: t.note ?? "" };
    const i = TRACKS.findIndex(x => x.key === e.key); if (i >= 0) TRACKS[i] = e; else TRACKS.push(e);
  }
  Library.refresh(); Pill.render();
}
const track = (k) => TRACKS.find(t => t.key === k) ?? null;
export const trackName = (k) => { const t = track(k); return t ? (t.en ? `${t.name} · ${t.en}` : t.name) : (k ?? ""); };
const esc = (t) => foundry.utils.escapeHTML?.(String(t ?? "")) ?? String(t ?? "");
const route = (p) => (p && !/^(https?:|data:|\/)/.test(p) ? foundry.utils.getRoute(p) : p);
const get = (k, d) => { try { return game.settings.get(SYSTEM_ID, k) ?? d; } catch { return d; } };
const now = () => game.time?.serverTime ?? Date.now();
export const musicState = () => foundry.utils.deepClone(get(CH, {}) ?? {});
const notes = () => get(NOTES, {}) ?? {};
const noteOf = (t) => notes()[t.key] ?? t.note ?? "";
const favs = () => get(FAVS, []) ?? [];
const volume = () => channelLevel("music"); // Options > Sound: Music times All sound

/* ---------------------------------------------------------------- GM: changing the channel */
/** Start a track for everyone (key null = stop). Opts: fade (s), mode, list (for Next), by. */
export async function setMusic(key, opts = {}) {
  if (!game.user.isGM) return;
  const cur = musicState();
  const ch = startChannel(key, { now: now(), mode: opts.mode ?? cur.mode ?? "loop", list: opts.list ?? cur.list ?? [], fade: opts.fade ?? 2, by: opts.by ?? "panel" });
  await game.settings.set(SYSTEM_ID, CH, ch);
}
/** Put back a channel exactly as it was (a cutscene's Back, or the music from before a scene). */
export async function restoreMusic(ch) { if (game.user.isGM) await game.settings.set(SYSTEM_ID, CH, ch?.key ? { ...ch, id: ch.id ?? foundry.utils.randomID(8) } : startChannel(null, { now: now(), fade: ch?.fade ?? 2 })); }
/** After a cutscene ends with its music still playing, the music belongs to the panel again (same track, same place). */
export async function releaseMusic() { if (!game.user.isGM) return; const cur = musicState(); if (cur.key && cur.by === "cutscene") await game.settings.set(SYSTEM_ID, CH, { ...cur, by: "panel" }); }
async function edit(fn) { if (!game.user.isGM) return; const cur = musicState(); if (!cur.key) return; await game.settings.set(SYSTEM_ID, CH, fn(cur)); }
const durOf = (k) => (track(k)?.dur || Player.dur || 0);
export const togglePause = () => edit(ch => ch.paused ? resumeChannel(ch, now()) : pauseChannel(ch, now(), durOf(ch.key), track(ch.key)?.loops !== false));
export const nextTrack = () => { const ch = musicState(); const k = nextKey(ch.list?.length ? ch.list : TRACKS.map(t => t.key), ch.key); if (k) return setMusic(k, { fade: ch.fade ?? 2, by: ch.by }); };
const cycle = () => edit(ch => cycleMode(ch));

/* ---------------------------------------------------------------- every client: playing it */
const Player = {
  a: null, id: null, key: null, dur: 0, fades: new Set(), pending: null, preview: null,
  fadeTo(el, to, sec, done) {
    if (!el) return done?.();
    const from = el.volume, t0 = performance.now(), ms = Math.max(0, sec * 1000);
    if (!ms) { el.volume = to; return done?.(); }
    const tick = () => { if (!el.isConnected && !el.__qinLive) return; const k = Math.min(1, (performance.now() - t0) / ms); el.volume = Math.max(0, Math.min(1, from + (to - from) * k)); if (k < 1) setTimeout(tick, 50); else done?.(); };
    tick();
  },
  target() { return this.preview ? 0 : volume(); },
  async apply(first = false) {
    const ch = get(CH, {}) ?? {};
    if (!ch.key || !track(ch.key)) { if (this.a) { const old = this.a; this.a = null; this.id = this.key = null; this.fadeTo(old, 0, first ? 0 : ch.fade ?? 2, () => { old.pause(); old.__qinLive = false; }); } Pill.render(); return; }
    const t = track(ch.key), loops = t.loops !== false && ch.mode === "loop";
    if (this.id !== ch.id) {
      const old = this.a;
      if (old) this.fadeTo(old, 0, first ? 0 : ch.fade ?? 2, () => { old.pause(); old.__qinLive = false; });
      const el = new Audio(route(t.src)); el.__qinLive = true; el.preload = "auto"; el.volume = 0; el.loop = loops;
      el.addEventListener("ended", () => { if (this.a === el) onTrackEnded(); });
      el.addEventListener("loadedmetadata", () => { if (this.a !== el) return; this.dur = el.duration || t.dur || 0; this.seek(); Pill.render(); });
      this.a = el; this.id = ch.id; this.key = ch.key; this.dur = t.dur || 0;
      this.seek(); this.play(); this.fadeTo(el, this.target(), first ? 0 : ch.fade ?? 2);
    } else if (this.a) {
      this.a.loop = loops;
      if (ch.paused) this.a.pause(); else { this.seek(); this.play(); }
    }
    Pill.render();
  },
  seek() {
    const ch = get(CH, {}) ?? {}, t = track(ch.key); if (!this.a || !t) return;
    const p = positionAt(ch, now(), this.dur || t.dur, t.loops !== false);
    if (Number.isFinite(p) && Math.abs((this.a.currentTime || 0) - p) > 0.6) { try { this.a.currentTime = p; } catch { /* not loaded yet */ } }
  },
  play() {
    const ch = get(CH, {}) ?? {}; if (!this.a || ch.paused) return;
    this.a.play().catch(() => {           // the browser blocks sound until the page has been clicked once
      if (this.pending) return;
      this.pending = () => { this.pending = null; window.removeEventListener("pointerdown", this.pending0, true); window.removeEventListener("keydown", this.pending0, true); this.seek(); this.a?.play().catch(() => {}); };
      this.pending0 = () => this.pending?.();
      window.addEventListener("pointerdown", this.pending0, true); window.addEventListener("keydown", this.pending0, true);
    });
  },
  volume() { if (this.a) this.a.volume = this.target(); if (this.preview) this.preview.volume = volume() || 0.6; },
  /** GM: hear a track by yourself (the table's music goes quiet for you meanwhile). */
  previewTrack(k) {
    this.stopPreview(); const t = track(k); if (!t) return;
    const el = new Audio(route(t.src)); el.volume = volume() || 0.6; el.loop = t.loops !== false; this.preview = el; this.preview.__key = k;
    el.play().catch(() => {}); this.volume(); Library.refresh();
  },
  stopPreview() { if (!this.preview) return; this.preview.pause(); this.preview = null; this.volume(); Library.refresh(); },
};
/** The track reached its end (it doesn't loop): the active GM moves on or stops, once for everyone. */
function onTrackEnded() {
  if (!game.users?.activeGM?.isSelf) return;
  const ch = musicState(), act = onEnd(ch, track(ch.key));
  if (act === "next") return nextTrack();
  if (act === "stop") return setMusic(null, { fade: 1, by: ch.by });
}
// keep the place in step with the others (tabs that slept, a late start)
setInterval(() => { try { if (Player.a && !Player.a.paused) Player.seek(); Pill.tick(); } catch { /* fine */ } }, 1000);

/* ---------------------------------------------------------------- the pill (top of the screen) */
const Pill = {
  el: null,
  css() {
    if (document.getElementById("qin-music-css")) return;
    const s = document.createElement("style"); s.id = "qin-music-css";
    s.textContent = `
  #qin-music-pill { position: fixed; z-index: 97; top: 6px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 18px;
    background: linear-gradient(180deg, rgba(30,28,26,.95), rgba(16,15,14,.95)); border: 1px solid rgba(201,168,92,.6); box-shadow: 0 3px 12px rgba(0,0,0,.6); color: #ece6d6; font-family: var(--qin-font, Signika, sans-serif); font-size: 13px; user-select: none; }
  #qin-music-pill.idle { padding: 3px 8px; opacity: .75; }
  #qin-music-pill .nt { color: #f0cf7a; font-weight: 600; max-width: 260px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #qin-music-pill .tm { color: #b9b2a0; font-size: 11.5px; min-width: 64px; }
  #qin-music-pill .cut { font-size: 10.5px; color: #d2b6ec; border: 1px solid #7a5a9a; border-radius: 3px; padding: 0 4px; }
  #qin-music-pill .bt { cursor: pointer; border: 1px solid rgba(201,168,92,.45); border-radius: 4px; padding: 1px 7px; background: rgba(0,0,0,.3); line-height: 1.5; }
  #qin-music-pill .bt:hover { background: rgba(201,168,92,.22); } #qin-music-pill .bt.on { border-color: #e8c45a; color: #f0cf7a; }
  #qin-music-pill input[type=range] { width: 74px; accent-color: #d4a84a; }
  #qin-music-lib { position: fixed; z-index: 98; top: 48px; left: 50%; transform: translateX(-50%); width: 400px; max-height: 72vh; display: flex; flex-direction: column;
    background: linear-gradient(180deg, rgba(30,28,26,.97), rgba(16,15,14,.97)); border: 1px solid rgba(201,168,92,.6); border-radius: 6px; box-shadow: 0 6px 22px rgba(0,0,0,.7); color: #ece6d6; font-family: var(--qin-font, Signika, sans-serif); font-size: 13px; }
  #qin-music-lib.pick { border-color: #7a5a9a; }
  #qin-music-lib .hd { display: flex; align-items: center; padding: 6px 10px; border-bottom: 1px solid rgba(201,168,92,.35); font-weight: 600; color: #f0cf7a; cursor: move; }
  #qin-music-lib.pick .hd { color: #e6d4f5; } #qin-music-lib .hd .x { margin-left: auto; cursor: pointer; color: #b9b2a0; }
  #qin-music-lib .tools { padding: 7px 10px 4px; } #qin-music-lib .tools input { width: 100%; background: rgba(0,0,0,.45); border: 1px solid rgba(201,168,92,.35); color: #ece6d6; border-radius: 4px; padding: 4px 7px; }
  #qin-music-lib .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; } #qin-music-lib .chip { border: 1px solid rgba(201,168,92,.35); border-radius: 10px; padding: 0 8px; font-size: 12px; color: #b9b2a0; cursor: pointer; }
  #qin-music-lib .chip.on { border-color: #e8c45a; color: #f0cf7a; }
  #qin-music-lib .list { overflow: auto; padding: 2px 8px 8px; } #qin-music-lib .grp { color: #9c927f; font-size: 10.5px; text-transform: uppercase; letter-spacing: .1em; margin: 8px 2px 2px; }
  #qin-music-lib .tr { display: grid; grid-template-columns: 22px 1fr 38px 18px; gap: 6px; align-items: start; padding: 4px 5px; border-radius: 4px; }
  #qin-music-lib .tr:hover { background: rgba(201,168,92,.1); } #qin-music-lib .tr.on { background: rgba(201,168,92,.2); } #qin-music-lib .tr.sel { outline: 1px solid #b48fd6; background: rgba(122,90,154,.25); }
  #qin-music-lib .tr .p { color: #f0cf7a; cursor: pointer; text-align: center; } #qin-music-lib .tr .n { min-width: 0; cursor: pointer; }
  #qin-music-lib .tr .n b { font-weight: 600; } #qin-music-lib .tr .n .en { color: #d9cfb8; } #qin-music-lib .tr .n .pk { font-size: 10px; border: 1px solid rgba(201,168,92,.35); border-radius: 3px; padding: 0 3px; color: #b9b2a0; margin-left: 4px; }
  #qin-music-lib .tr .note { display: block; color: #a89a85; font-size: 11.5px; font-style: italic; line-height: 1.3; } #qin-music-lib .tr .note .pen { font-style: normal; color: #7d6f58; margin-left: 4px; cursor: pointer; }
  #qin-music-lib .tr .note input { width: 100%; font-style: normal; background: rgba(0,0,0,.5); border: 1px solid #e8c45a; color: #ece6d6; border-radius: 3px; padding: 1px 4px; font-size: 12px; }
  #qin-music-lib .tr .d { color: #9c927f; font-size: 11px; text-align: right; } #qin-music-lib .tr .st { color: #6c5e49; cursor: pointer; } #qin-music-lib .tr .st.on { color: #e8c45a; }
  #qin-music-lib .foot { display: flex; gap: 6px; align-items: center; padding: 7px 10px; border-top: 1px solid rgba(201,168,92,.35); }
  #qin-music-lib .foot .bt { cursor: pointer; border: 1px solid rgba(201,168,92,.45); border-radius: 4px; padding: 2px 10px; } #qin-music-lib .foot .bt.go { border-color: #b48fd6; color: #e6d4f5; margin-left: auto; }
  #qin-music-lib .foot select { background: rgba(0,0,0,.45); color: #ece6d6; border: 1px solid rgba(201,168,92,.35); border-radius: 4px; }
  #qin-music-lib .none { color: #9c927f; padding: 10px; }`;
    document.head.appendChild(s);
  },
  render() {
    if (!game.ready) return;
    this.css();
    const ch = get(CH, {}) ?? {}, t = track(ch.key), gm = game.user.isGM;
    const show = gm && (t || TRACKS.length); // the GM's only: players just hear it (David, 2026-11-29)
    if (!show) { if (this.el) this.el.style.display = "none"; return; }
    this.el ??= Object.assign(document.createElement("div"), { id: "qin-music-pill" });
    if (!this.el.isConnected) document.body.appendChild(this.el);
    this.el.style.display = "flex"; this.el.classList.toggle("idle", !t);
    if (!t) { this.el.innerHTML = `<span class="bt" data-a="lib" title="Music: open the track list (J)">♪</span>`; this.wire(); return; }
    const mode = ch.mode ?? "loop", icon = { loop: "⟲", next: "⇉", once: "⇀" }[mode];
    this.el.innerHTML = `<span>♪</span><span class="nt" title="${esc(trackName(ch.key))}${noteOf(t) ? ` — ${esc(noteOf(t))}` : ""}">${esc(t.en || t.name)}</span>
      ${ch.by === "cutscene" ? `<span class="cut" title="Set by the cutscene">cutscene</span>` : ""}<span class="tm"></span>
      ${gm ? `<span class="bt" data-a="pause" title="${ch.paused ? "Play" : "Pause"} for everyone">${ch.paused ? "▶" : "❚❚"}</span>
        <span class="bt" data-a="next" title="Next track (in the list you picked from)">⏭</span>
        <span class="bt on" data-a="mode" title="When the track ends: ${MODE_LABEL[mode]} (click to change)">${icon}</span>
        <span class="bt" data-a="stop" title="Stop the music (fades out)">■</span>
        <span class="bt" data-a="lib" title="Track list (J)">☰</span>` : ""}
      <input type="range" min="0" max="1" step="0.05" value="${get(VOL, 0.6)}" title="Your music volume (only you)">
      <span class="bt" data-a="mute" title="${get(MUTED, false) ? "Unmute" : "Mute"} (only you)">${get(MUTED, false) ? "🔇" : "🔊"}</span>`;
    this.wire(); this.tick();
  },
  wire() {
    const on = (a, fn) => { const b = this.el.querySelector(`[data-a="${a}"]`); if (b) b.onclick = fn; };
    on("lib", () => Library.toggle()); on("pause", () => togglePause()); on("next", () => nextTrack()); on("mode", () => cycle()); on("stop", () => setMusic(null, { fade: 2 }));
    on("mute", () => game.settings.set(SYSTEM_ID, MUTED, !get(MUTED, false)));
    const r = this.el.querySelector("input[type=range]"); if (r) r.oninput = () => game.settings.set(SYSTEM_ID, VOL, Number(r.value));
  },
  tick() {
    const tm = this.el?.querySelector(".tm"); if (!tm) return;
    const ch = get(CH, {}) ?? {}, t = track(ch.key); if (!t) return;
    const dur = Player.dur || t.dur, p = Player.a ? Player.a.currentTime : positionAt(ch, now(), dur, t.loops !== false);
    tm.textContent = `${fmtTime(p)}${dur ? ` / ${fmtTime(dur)}` : ""}`;
  },
};

/* ---------------------------------------------------------------- the track list (GM) */
// Normal: click ▶ or the name to start it for everyone (it fades over). Pick (a cutscene's music): click selects, ▶ previews
// it for you alone, "Use" hands the choice back; "No music" fades out.
export const Library = {
  el: null, q: "", filter: "", pickCb: null, sel: null, fade: 2, editing: null, moved: false,
  toggle(show) { if (!game.user.isGM) return; show ??= !(this.el?.style.display === "flex"); if (show) this.open(); else this.close(); },
  open() { if (!game.user.isGM) return; this.pickCb = null; this.show(); },
  /** A cutscene asks for a track: done(key | null, fade) after "Use". */
  pick(cur, done, fade = 2) { if (!game.user.isGM) return; this.pickCb = done; this.sel = cur ?? null; this.fade = fade; this.show(); },
  show() { Pill.css(); this.el ??= Object.assign(document.createElement("div"), { id: "qin-music-lib" }); if (!this.el.isConnected) document.body.appendChild(this.el); this.el.style.display = "flex"; this.render(); this.el.querySelector(".tools input")?.focus(); game.qinDock?.refresh?.(); },
  close() { if (this.el) this.el.style.display = "none"; Player.stopPreview(); this.pickCb = null; this.editing = null; game.qinDock?.refresh?.(); },
  isOpen() { return this.el?.style.display === "flex"; },
  refresh() { if (this.isOpen()) this.render(); },
  shown() { return filterTracks(TRACKS, { q: this.q, filter: this.filter, notes: notes(), favs: favs() }); },
  render() {
    const el = this.el, ch = get(CH, {}) ?? {}, list = this.shown(), pick = !!this.pickCb, fv = favs();
    const groups = [...new Set(TRACKS.map(t => t.group))], hasPk = TRACKS.some(t => t.pk);
    const row = (t) => { const playing = ch.key === t.key, prev = Player.preview?.__key === t.key, n = noteOf(t), editing = this.editing === t.key;
      return `<div class="tr ${playing && !pick ? "on" : ""} ${pick && this.sel === t.key ? "sel" : ""}" data-k="${esc(t.key)}">
        <span class="p" data-a="play" title="${pick ? (prev ? "Stop the preview" : "Preview (only you hear it)") : playing ? "Playing" : "Play for everyone"}">${prev ? "■" : playing && !pick ? "♪" : "▶"}</span>
        <span class="n" data-a="name"><b>${esc(t.name)}</b>${t.en ? ` · <span class="en">${esc(t.en)}</span>` : ""}${t.pk ? `<span class="pk">PK</span>` : ""}${t.loops ? "" : `<span class="pk">once</span>`}
          <span class="note">${editing ? `<input value="${esc(n)}" placeholder="what it sounds like, when to use it">` : `${n ? esc(n) : `<span style="opacity:.6">No note yet</span>`}<span class="pen" data-a="edit" title="Edit the note">✎</span>`}</span></span>
        <span class="d">${t.dur ? fmtTime(t.dur) : ""}</span><span class="st ${fv.includes(t.key) ? "on" : ""}" data-a="fav" title="Favourite">${fv.includes(t.key) ? "★" : "☆"}</span></div>`; };
    let body = "";
    if (pick && !this.q) body += `<div class="tr ${this.sel ? "" : "sel"}" data-k=""><span class="p">■</span><span class="n" data-a="name"><b>No music</b><span class="note" style="font-style:normal">the music fades out</span></span><span></span><span></span></div>`;
    for (const g of groups) { const l = list.filter(t => t.group === g); if (l.length) body += `<div class="grp">${esc(g)}</div>` + l.map(row).join(""); }
    if (!TRACKS.length) body += `<div class="none">No music is installed. A module can add some (game.qin.registerMusicTracks).</div>`;
    else if (!list.length) body += `<div class="none">No track matches.</div>`;
    const focused = document.activeElement === el.querySelector(".tools input"), caret = el.querySelector(".tools input")?.selectionStart;
    const scroll = el.querySelector(".list")?.scrollTop ?? 0;
    el.classList.toggle("pick", pick);
    el.innerHTML = `<div class="hd">${pick ? "Cutscene music" : "♪ Music"}<span class="x" title="Close"><i class="fa-solid fa-xmark"></i></span></div>
      <div class="tools"><input placeholder="Search names or notes…" value="${esc(this.q)}">
        <div class="chips"><span class="chip ${this.filter ? "" : "on"}" data-f="">All</span><span class="chip ${this.filter === "fav" ? "on" : ""}" data-f="fav">★</span>${groups.map(g => `<span class="chip ${this.filter === g ? "on" : ""}" data-f="${esc(g)}">${esc(g)}</span>`).join("")}${hasPk ? `<span class="chip ${this.filter === "pk" ? "on" : ""}" data-f="pk">Power-Up Kit</span>` : ""}</div></div>
      <div class="list">${body}</div>
      ${pick ? `<div class="foot">Fade <select>${FADES.map(f => `<option value="${f}" ${f === this.fade ? "selected" : ""}>${f ? `${f} s` : "none"}</option>`).join("")}</select><span class="bt" data-a="cancel">Cancel</span><span class="bt go" data-a="use">Use</span></div>`
        : `<div class="foot" style="color:#9c927f;font-size:11.5px">Click a track to play it for everyone. ⏭ in the pill plays the next one in this list.</div>`}`;
    el.querySelector(".list").scrollTop = scroll;
    el.querySelector(".x").onclick = () => this.close();
    const inp = el.querySelector(".tools input");
    inp.oninput = () => { this.q = inp.value; this.render(); };
    inp.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); this.close(); } };
    if (focused) { inp.focus(); inp.setSelectionRange(caret, caret); }
    for (const c of el.querySelectorAll(".chip")) c.onclick = () => { this.filter = c.dataset.f; this.render(); };
    for (const r of el.querySelectorAll(".tr")) {
      const k = r.dataset.k || null;
      const start = () => { if (pick) { this.sel = k; this.render(); return; } setMusic(k, { list: this.shown().map(t => t.key), fade: get(CH, {})?.fade ?? 2 }); };
      r.querySelector('[data-a="name"]')?.addEventListener("click", (e) => { if (e.target.closest('[data-a="edit"], input')) return; start(); });
      r.querySelector('[data-a="name"]')?.addEventListener("dblclick", () => { if (pick) this.use(); });
      const p = r.querySelector('[data-a="play"]'); if (p) p.onclick = () => { if (!pick) return start(); if (!k) return; if (Player.preview?.__key === k) Player.stopPreview(); else { this.sel = k; Player.previewTrack(k); } };
      const f = r.querySelector('[data-a="fav"]'); if (f) f.onclick = () => { const l = favs(); game.settings.set(SYSTEM_ID, FAVS, l.includes(k) ? l.filter(x => x !== k) : [...l, k]); };
      const ed = r.querySelector('[data-a="edit"]'); if (ed) ed.onclick = (e) => { e.stopPropagation(); this.editing = k; this.render(); };
      const ni = r.querySelector(".note input");
      if (ni) { ni.focus(); ni.setSelectionRange(ni.value.length, ni.value.length);
        const save = async () => { if (this.editing !== k) return; this.editing = null; const o = { ...notes() }; o[k] = ni.value.trim(); await game.settings.set(SYSTEM_ID, NOTES, o); this.render(); };
        ni.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") save(); if (e.key === "Escape") { this.editing = null; this.render(); } };
        ni.onblur = save; }
    }
    const fs = el.querySelector(".foot select"); if (fs) fs.onchange = () => { this.fade = Number(fs.value); };
    const on = (a, fn) => { const b = el.querySelector(`[data-a="${a}"]`); if (b) b.onclick = fn; };
    on("cancel", () => this.close()); on("use", () => this.use());
    const hd = el.querySelector(".hd");
    hd.onpointerdown = (e) => {
      if (e.target.closest(".x")) return;
      const r = el.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      el.style.transform = "none"; el.style.left = `${r.left}px`; el.style.top = `${r.top}px`;
      const mv = (m) => { el.style.left = `${Math.max(0, m.clientX - ox)}px`; el.style.top = `${Math.max(0, m.clientY - oy)}px`; };
      const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    };
  },
  use() { const cb = this.pickCb, k = this.sel, f = this.fade; this.close(); cb?.(k || null, f); },
};
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && Library.isOpen() && !e.target?.closest?.("#qin-music-lib")) Library.close(); });

/* ---------------------------------------------------------------- setup */
export function registerMusic() {
  const { ObjectField } = foundry.data.fields;
  game.settings.register(SYSTEM_ID, CH, { scope: "world", config: false, type: new ObjectField(), default: {}, onChange: () => { Player.apply(); Library.refresh(); Hooks.callAll("qinMusicChanged", musicState()); } });
  game.settings.register(SYSTEM_ID, NOTES, { scope: "world", config: false, type: new ObjectField(), default: {}, onChange: () => { Library.refresh(); Pill.render(); } });
  game.settings.register(SYSTEM_ID, VOL, { scope: "client", config: false, type: Number, default: 0.6, onChange: () => Player.volume() });
  game.settings.register(SYSTEM_ID, MUTED, { scope: "client", config: false, type: Boolean, default: false, onChange: () => { Player.volume(); Pill.render(); } });
  game.settings.register(SYSTEM_ID, FAVS, { scope: "client", config: false, type: Array, default: [], onChange: () => Library.refresh() });
  game.keybindings.register(SYSTEM_ID, "musicPanel", {
    name: "Music", hint: "GM: open or close the music track list.", editable: [{ key: "KeyJ" }], restricted: true,
    precedence: CONST.KEYBINDING_PRECEDENCE?.NORMAL, onDown: () => { Library.toggle(); return true; },
  });
  Hooks.once("ready", () => { Player.apply(true); Pill.render(); });
  Hooks.on("qinVolumeChanged", () => { Player.volume(); Pill.render(); });
}
export const musicPanelOpen = () => Library.isOpen();
export const toggleMusicPanel = (show) => Library.toggle(show);

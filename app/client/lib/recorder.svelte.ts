// Recording in the browser (docs/recordings.md): one recorder for the whole app, like the player. It goes on while you move
// between pages; RecorderBar.svelte shows it. What it makes goes into your own library, whoever's is on screen.
import type { DocSummary } from "../../shared/types";
import { makeDocList } from "./doclist.svelte";
import { close as closePlayer, quiet } from "./player.svelte";
import { RECORDINGS } from "./nav";
import { forget, keep, kept, soundOf, type Kept } from "./recstore";
import { go, house, toast } from "./state.svelte";
import { bringFile } from "./upload.svelte";
import { fit, loudness } from "./wave";

// Chrome hands over an MP4 one piece late, so what a crash costs is two pieces (measured)
const PEAKS = 96, TICK = 100, TAIL = 240, PIECE_MS = 1000, UNDO_MS = 8000;

/** The recordings of the library on screen, the newest first. */
const own = makeDocList("kind=audio&recorded=1");
export const recordings = own.list, loadRecordings = own.load, moreRecordings = own.more, resetRecordings = own.reset;

/** `levels`: the loudness of the last moments, for the bar; `waiting`: finished here, not in the library yet; `sending`: the one that is on its way. */
export const recorder = $state({ on: false, starting: false, paused: false, ms: 0, levels: [] as number[], waiting: [] as Kept[], sending: "", error: "" });
export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && "MediaRecorder" in window && "indexedDB" in window;

// AAC first: it is only repacked on the server. A browser without it writes Opus.
const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus"];
const EXT = (mime: string) => mime.startsWith("audio/mp4") ? "m4a" : mime.startsWith("audio/ogg") ? "ogg" : "weba";

type Live = { rec: Kept; levels: number[]; mr: MediaRecorder; stream: MediaStream; ctx: AudioContext; clock: ReturnType<typeof setInterval>; since: number; before: number; writes: Promise<unknown>; lost: boolean; free: () => void; wake: WakeLockSentinel | null };
let live: Live | null = null;

/** Holds a recording for this tab, so another tab does not send what is still being spoken. null: another tab has it. */
function hold(id: string): Promise<(() => void) | null> {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise(got => {
    void navigator.locks.request(`monet-aufnahme-${id}`, { ifAvailable: true }, lock => {
      if (!lock) { got(null); return; }
      return new Promise<void>(free => got(() => free()));
    });
  });
}
const elapsed = (l: Live) => l.before + (recorder.paused ? 0 : performance.now() - l.since);
const leave = (e: BeforeUnloadEvent) => { e.preventDefault(); };
// a phone that turns its screen off may stop the microphone, so the screen stays on; the lock ends whenever the page is hidden
async function stayAwake() {
  if (!live || document.hidden) return;
  const l = live, wake = await navigator.wakeLock?.request("screen").catch(() => null) ?? null;
  if (live === l) l.wake = wake; else void wake?.release();
}

export async function startRecording() {
  if (recorder.on || recorder.starting) return;
  recorder.starting = true;
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    closePlayer(); quiet.on = true; // its music would be in the recording
    const mimeType = TYPES.find(t => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 96_000 });
    const ctx = new AudioContext(), ear = ctx.createAnalyser();
    ear.fftSize = 2048; ctx.createMediaStreamSource(stream).connect(ear);
    const samples = new Float32Array(ear.fftSize);
    const rec: Kept = { id: crypto.randomUUID(), owner: house.me, start: Date.now(), ms: 0, mime: mr.mimeType || mimeType || "audio/webm", peaks: [] };
    const free = await hold(rec.id) ?? (() => {});
    const l: Live = live = { rec, levels: [], mr, stream, ctx, since: performance.now(), before: 0, writes: Promise.resolve(), lost: false, free, wake: null,
      clock: setInterval(() => {
        recorder.ms = elapsed(l);
        if (recorder.paused) return;
        ear.getFloatTimeDomainData(samples);
        l.levels.push(loudness(samples));
        recorder.levels = l.levels.slice(-TAIL);
      }, TICK) };
    mr.ondataavailable = e => {
      // one piece after the other: their order is the recording
      const now = { ...rec, ms: elapsed(l), peaks: fit(l.levels, PEAKS) };
      l.writes = l.writes.then(() => keep(now, e.data)).catch(() => { l.lost = true; });
    };
    mr.onerror = () => void finish();
    // the microphone was unplugged or taken away: what was said until then stays
    stream.getAudioTracks()[0].onended = () => { if (live === l) { toast("Das Mikrofon ist weg. Die Aufnahme bis hierhin ist gesichert.", { ms: 6000 }); void finish(); } };
    Object.assign(recorder, { on: true, paused: false, ms: 0, levels: [] });
    addEventListener("beforeunload", leave); document.addEventListener("visibilitychange", stayAwake);
    mr.start(PIECE_MS);
    void stayAwake();
  } catch (e: any) {
    stream?.getTracks().forEach(t => t.stop()); quiet.on = false;
    const name = e?.name;
    toast(name === "NotAllowedError" ? "Monet darf das Mikrofon nicht benutzen. Erlaube es in den Einstellungen des Browsers für diese Seite."
      : name === "NotFoundError" ? "Kein Mikrofon gefunden." : name === "NotReadableError" ? "Das Mikrofon wird gerade von einer anderen App benutzt." : "Die Aufnahme konnte nicht beginnen.", { ms: 6000 });
  } finally { recorder.starting = false; }
}
export function togglePause() {
  const l = live; if (!l) return;
  if (recorder.paused) { l.mr.resume(); l.since = performance.now(); recorder.paused = false; }
  else { l.before = elapsed(l); l.mr.pause(); recorder.paused = true; }
  recorder.ms = elapsed(l);
}

/** Ends the recording and returns it once its last piece is written. */
async function end(dropped = false): Promise<Kept | null> {
  const l = live; if (!l) return null;
  live = null;
  const ms = elapsed(l);
  clearInterval(l.clock);
  removeEventListener("beforeunload", leave); document.removeEventListener("visibilitychange", stayAwake);
  if (l.mr.state !== "inactive") { const last = new Promise(r => { l.mr.onstop = r; }); l.mr.stop(); await last; }
  l.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  void l.ctx.close(); void l.wake?.release().catch(() => {});
  await l.writes;
  const rec: Kept = { ...l.rec, ms, peaks: fit(l.levels, PEAKS), dropped };
  await keep(rec).catch(() => { l.lost = true; });
  l.free(); quiet.on = false;
  Object.assign(recorder, { on: false, paused: false, ms: 0, levels: [] });
  if (l.lost) toast("Der Browser hatte keinen Platz mehr. Ein Teil der Aufnahme fehlt.", { ms: 6000 });
  return rec;
}
async function finish(): Promise<void> { if (await end()) await flush(); }
/** "Fertig": the recording goes into the library, and its page shows it. */
export async function stopRecording() {
  const rec = await end();
  if (!rec) return;
  recorder.waiting = [rec, ...recorder.waiting];
  // always your own library, also from a visit in another one
  go(RECORDINGS, false, undefined, true);
  await flush();
}
/** Thrown away, but not at once: the toast can bring it back. */
export async function discardRecording() {
  const rec = await end(true);
  if (rec) undoable(rec);
}
/** A recording that waits is thrown away the same way. */
export async function dropWaiting(rec: Kept) {
  const gone = { ...$state.snapshot(rec), dropped: true };
  await keep(gone); await refreshWaiting(); undoable(gone);
}
function undoable(rec: Kept) {
  const t = setTimeout(() => { void forget(rec.id).catch(() => {}); }, UNDO_MS + 500);
  toast("Aufnahme verworfen", { ms: UNDO_MS, action: { label: "Rückgängig", run: () => { clearTimeout(t); void keep({ ...rec, dropped: false }).then(flush); } } });
}
/** Signing out: what is being spoken is kept for the person who spoke it. */
export function haltRecording() { void end(); Object.assign(recorder, { waiting: [], sending: "", error: "" }); }

/* ---------- into the library ---------- */
async function refreshWaiting() {
  const me = house.me;
  recorder.waiting = (await kept()).filter(r => r.owner === me && !r.dropped && r.id !== live?.rec.id);
}
const stamp = (ms: number) => { const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`; };
let flushing: Promise<void> | null = null, again = false;
/** Sends what waits, one after the other. What fails stays and is tried again: when the connection is back, on the next start, on "Erneut versuchen". */
export function flush(): Promise<void> {
  if (flushing) { again = true; return flushing; }
  return flushing = (async () => {
    do { again = false; await sendAll(); } while (again);
  })().catch(e => { recorder.error = e?.message ?? "Der Speicher des Browsers ist nicht erreichbar."; }).finally(() => { flushing = null; recorder.sending = ""; });
}
async function sendAll() {
  const me = house.me;
  if (!me || !canRecord()) return;
  await refreshWaiting();
  for (const rec of $state.snapshot(recorder.waiting)) {
    const free = await hold(rec.id);
    if (!free) { recorder.waiting = recorder.waiting.filter(r => r.id !== rec.id); continue; } // another tab is recording or sending it
    try {
      const sound = await soundOf(rec);
      if (!sound.size) { await forget(rec.id); recorder.waiting = recorder.waiting.filter(r => r.id !== rec.id); continue; }
      recorder.sending = rec.id; recorder.error = "";
      const r = await bringFile(new File([sound], `Aufnahme ${stamp(rec.start)}.${EXT(rec.mime)}`, { type: rec.mime, lastModified: rec.start }), { recorded: true });
      if (house.me !== me) return;
      await forget(rec.id);
      if (r.doc) landed(r.doc);
      recorder.waiting = recorder.waiting.filter(x => x.id !== rec.id);
      dispatchEvent(new CustomEvent("monet-uploaded"));
    } catch (e: any) {
      if (house.me !== me) return;
      recorder.error = e?.status ? e.message : "Keine Verbindung.";
      if (!e?.status) return; // the next one would fail the same way
    } finally { free(); recorder.sending = ""; }
  }
}
/** The new recording takes the place of its waiting row at once, before the list is asked again. */
function landed(d: DocSummary) {
  if (recordings.loaded && !recordings.q && !recordings.docs.some(x => x.id === d.id)) recordings.docs = [d, ...recordings.docs];
}
/** Once somebody is signed in: throws away what was discarded, sends what a closed tab or a lost connection left behind. */
export function installRecorder(): () => void {
  if (!canRecord()) return () => {};
  void kept().then(all => Promise.all(all.filter(r => r.dropped && r.start + r.ms < Date.now() - 60_000).map(r => forget(r.id)))).catch(() => {}).then(flush);
  const online = () => void flush();
  addEventListener("online", online);
  const t = setInterval(() => { if (recorder.waiting.length && !document.hidden) void flush(); }, 30_000);
  return () => { removeEventListener("online", online); clearInterval(t); };
}

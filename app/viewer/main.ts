// The viewer page: the bar, the content of one file at a time, the strip, the Lichttisch, the keys. docs/viewer.md.
import type { FileRef, Kind, Row } from "./types";
import { kindOf } from "./read/kind";
import { act, blockCache, getRow, platform } from "./ui/bridge";
import { h, errorBox } from "./ui/dom";
import { Entries, DOC_KINDS } from "./ui/entries";
import { gridView } from "./ui/grid";
import { mapKey, type Cmd } from "./ui/keys";
import { NIGHT_GROUND, startLook } from "./ui/look";
import { imageView, otherView, pdfView, preloadMedia, resetMedia } from "./ui/media";
import { docxView, markdownView } from "./ui/reading";
import { textView } from "./ui/textview";
import { makeStrip, makeTisch, type Tisch } from "./ui/tiles";
import type { Ctx, View } from "./ui/view";

const T0 = 0; // performance.now() counts from navigation start
const timings: { row?: number; first?: number; open?: number; nav?: number; navs: number[] } = { navs: [] };
const wantTimings = new URLSearchParams(location.search).has("timings");
const isMac = platform === "mac", macLike = platform !== "android"; // the dev server shows the Mac's buttons too

startLook();
const entries = new Entries();
let row: Row = { items: [], start: 0, folder: null, canWiden: false };
let idx = 0, view: View | null = null, tok = 0, firstDrawn = false, tisch: Tisch | null = null;
let previewOn = false, asking = false;
const uploaded = new Map<number, string>();
let status = "";

/* ---------- the page ---------- */
const fname = h("h1", { class: "fname" }), count = h("span", { class: "count tnum" }), folder = h("span", { class: "folder" });
const stat = h("span", { class: "status", role: "status" });
const acts = h("div", { class: "acts" });
const closeBtn = h("button", { type: "button", class: "btn x", "aria-label": "Schließen", onclick: () => { void act("close", { i: row.items[idx]?.i ?? 0 }); } }, "×");
const bar = h("header", { class: "bar" }, h("div", { class: "id" }, fname, count, folder), stat, acts, closeBtn);
const content = h("div", { class: "content" });
const prev = h("button", { type: "button", class: "edge prev", "aria-label": "Vorherige Datei", onclick: () => step(-1) }, "‹");
const next = h("button", { type: "button", class: "edge next", "aria-label": "Nächste Datei", onclick: () => step(1) }, "›");
const stage = h("main", { class: "stage" }, content, prev, next);
const strip = makeStrip([], i => goto(i));
const app = h("div", { class: "shell" }, bar, stage, strip.el);
if (isMac) app.classList.add("mac");
document.body.append(app);

const btn = (label: string, on: () => void, cls = "") => h("button", { type: "button", class: "btn " + cls, onclick: on }, label);
function renderBar() {
  const it = row.items[idx];
  fname.textContent = it?.name ?? "";
  count.textContent = it ? `${idx + 1} von ${row.items.length}` : "";
  folder.textContent = row.folder ?? "";
  stat.textContent = status;
  const many = row.items.length > 1;
  prev.hidden = !many || idx === 0; next.hidden = !many || idx === row.items.length - 1;
  strip.el.hidden = !many;
  acts.replaceChildren();
  if (asking) {
    acts.append(h("span", { class: "ask" }, "In die Ablage legen?"), btn("Ja", () => doUpload(), "primary"), btn("Nein", () => { asking = false; renderBar(); }));
    return;
  }
  acts.append(btn("In die Ablage", askUpload));
  if (macLike) acts.append(btn("Original", original));
  acts.append(btn("Bearbeiten", edit));
  if (macLike) acts.append(btn("Im Finder zeigen", () => { void act("reveal", { i: it.i }); }));
  if (row.canWiden) acts.append(btn("Ganzen Ordner zeigen", () => { void act("widen", { i: it.i }); }));
  if (many) acts.append(btn("Lichttisch", toggleTisch));
}
let flashT: ReturnType<typeof setTimeout> | undefined;
/** A message in the bar; it goes away by itself after 5 s (the upload answers, pressing U shows them again). */
const setStatus = (s: string, flash = false) => {
  clearTimeout(flashT); status = s; stat.textContent = s;
  if (flash && s) flashT = setTimeout(() => setStatus(""), 5000);
};

/* ---------- actions ---------- */
function askUpload() {
  const it = row.items[idx];
  if (uploaded.has(it.i)) { setStatus(uploaded.get(it.i)!, true); return; }
  asking = true; renderBar();
}
async function doUpload() {
  const it = row.items[idx];
  asking = false; setStatus("…"); renderBar();
  const r = await act("upload", { i: it.i });
  const msg = r.ok ? "Liegt jetzt in deiner Ablage." : r.message || "Das hat nicht geklappt.";
  if (r.ok) uploaded.set(it.i, msg);
  if (row.items[idx]?.i === it.i) setStatus(msg, true);
}
const edit = () => { void act("edit", { i: row.items[idx].i }); };
function insets() {
  const top = Math.round(bar.getBoundingClientRect().bottom), bottom = strip.el.hidden ? 0 : Math.round(innerHeight - strip.el.getBoundingClientRect().top);
  return { top, bottom };
}
function preview(on: boolean) {
  const it = row.items[idx];
  if (on) { void act("preview", { i: it.i, ...insets() }); previewOn = true; }
  else if (previewOn) { void act("preview", { i: -1, top: 0, bottom: 0 }); previewOn = false; }
}
/** Space: the system's Quick Look panel for this file (the Mac); Android answers ok:false and nothing happens. */
function original() { void act("original", { i: row.items[idx].i }); }

/* ---------- views ---------- */
function makeView(it: FileRef, kind: Kind): View {
  const ctx: Ctx = { item: it, row, step, upload: askUpload, edit };
  switch (kind) {
    case "image": return imageView(it, ctx);
    case "pdf": return pdfView(it, ctx);
    case "sheet": return gridView(entries.get(it, kind), true);
    case "csv": return gridView(entries.get(it, kind), false);
    case "docx": return docxView(entries.get(it, kind));
    case "markdown": return markdownView(entries.get(it, kind));
    case "text": return textView(entries.get(it, kind));
    default: return otherView(ctx, !isMac);
  }
}

async function show(i: number, t0 = performance.now()) {
  const my = ++tok;
  closeTisch(false);
  view?.destroy(); view = null;
  asking = false;
  preview(false);
  idx = i;
  const it = row.items[i];
  if (!it) { content.replaceChildren(errorBox()); return; }
  const kind = kindOf(it.name);
  setStatus("");
  void act("shown", { i: it.i });
  document.title = it.name;
  const dark = kind === "image" || kind === "pdf";
  app.classList.toggle("stagedark", dark);
  app.style.setProperty("--stage", NIGHT_GROUND);
  renderBar(); strip.set(i);
  let v: View;
  try { v = makeView(it, kind); } catch { v = { el: errorBox(), ready: Promise.resolve(), destroy() {} }; }
  view = v;
  content.replaceChildren(v.el);
  v.focus?.();
  if (kind === "other" && isMac) { preview(true); previewOn = true; }
  try { await v.ready; } catch { content.replaceChildren(errorBox()); }
  if (my !== tok) return;
  const now = performance.now();
  timings.open = Math.round(now - t0);
  if (firstDrawn) { timings.nav = Math.round(now - t0); timings.navs.push(timings.nav); }
  else { firstDrawn = true; timings.first = Math.round(now - T0); void act("ready", { i: it.i }); }
  if (wantTimings) document.title = "monet-viewer " + JSON.stringify(timings);
  prepare(i);
  const keys = new URLSearchParams(location.search).get("keys"); // tests: ?keys=g,ArrowRight pressed after the first screen
  if (keys && !keysDone) { keysDone = true; for (const k of keys.split(",")) (window as any).monetViewer.key(k); }
}
let keysDone = false;

/** The neighbours, opened in the background; whoever left the window is stopped. */
function prepare(i: number) {
  for (const d of [1, -1]) {
    const it = row.items[i + d];
    if (!it) continue;
    const kind = kindOf(it.name);
    if (kind === "image" || kind === "pdf") preloadMedia(it, kind);
    else if (DOC_KINDS.includes(kind)) entries.get(it, kind);
  }
  entries.prune(row.items[i].i, row.items.map(x => x.i));
}

let navStart = 0;
function goto(i: number) {
  if (i < 0 || i >= row.items.length || i === idx) return;
  navStart = performance.now();
  void show(i, navStart);
}
function step(d: -1 | 1) { goto(idx + d); }

/* ---------- Lichttisch ---------- */
function closeTisch(restore: boolean) {
  if (!tisch) return;
  tisch.destroy(); tisch.el.remove(); tisch = null;
  if (restore && kindOf(row.items[idx].name) === "other" && isMac) preview(true);
  view?.focus?.();
}
function toggleTisch() {
  if (tisch) { closeTisch(true); return; }
  if (row.items.length < 2) return;
  preview(false);
  tisch = makeTisch(row.items, idx, i => { if (i === idx) closeTisch(true); else { navStart = performance.now(); void show(i, navStart); } });
  stage.append(tisch.el);
  tisch.el.focus();
}

/* ---------- keys ---------- */
function handle(cmd: Cmd, shift: boolean): boolean {
  if (tisch) {
    if (cmd === "lichttisch" || cmd === "escape") { closeTisch(true); return true; }
    if (cmd === "left" || cmd === "right" || cmd === "up" || cmd === "down" || cmd === "enter" || cmd === "pageup" || cmd === "pagedown" || cmd === "home" || cmd === "end") { tisch.key(cmd); return true; }
    return true;
  }
  if (asking && cmd === "escape") { asking = false; renderBar(); return true; }
  if (asking && cmd === "enter") { void doUpload(); return true; }
  if (view?.key?.(cmd, shift)) return true;
  switch (cmd) {
    case "left": if (row.items.length < 2) return false; step(-1); return true;
    case "right": if (row.items.length < 2) return false; step(1); return true;
    case "lichttisch": toggleTisch(); return true;
    case "original": if (!macLike) return false; original(); return true;
    case "upload": askUpload(); return true;
    case "edit": edit(); return true;
    case "escape":
      void act("close", { i: row.items[idx]?.i ?? 0 }); return true;
    default: return false;
  }
}
addEventListener("keydown", e => {
  const t = e.target as HTMLElement;
  const m = mapKey({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, inField: t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" });
  if (!m || (e.target as HTMLElement)?.tagName === "BUTTON" && (m.cmd === "enter" || m.cmd === "original")) return;
  if (m.cmd === "copy") return;
  if (handle(m.cmd, m.shift)) e.preventDefault();
});

// ⌘C is the standard copy command on the Mac: answer the event, not the key
addEventListener("copy", e => {
  const t = view?.copyText?.();
  if (t != null && e.clipboardData) { e.clipboardData.setData("text/plain", t); e.preventDefault(); }
});

/* ---------- start ---------- */
async function load(first: boolean) {
  try { row = await getRow(); }
  catch { content.replaceChildren(errorBox()); return; }
  timings.row = Math.round(performance.now() - T0);
  strip.refresh(row.items, row.start);
  if (first) {
    const forced = Number(new URLSearchParams(location.search).get("i")); // ?i= opens that file (tests)
    if (forced >= 0 && forced < row.items.length && new URLSearchParams(location.search).has("i")) row.start = forced;
    await show(Math.min(Math.max(row.start, 0), Math.max(0, row.items.length - 1)));
  }
}
(window as any).monetViewer = {
  timings,
  reload: async () => {
    entries.clear(); blockCache.clear(); resetMedia();
    row = await getRow();
    strip.refresh(row.items, row.start);
    await show(Math.min(row.start, row.items.length - 1));
  },
  key: (name: string) => {
    const m = mapKey({ key: name });
    if (!m) return false;
    const done = handle(m.cmd, m.shift);
    // a scroll key the page did not use scrolls the content, since the native side caught it
    if (!done && (m.cmd === "up" || m.cmd === "down")) document.querySelector<HTMLElement>(".scroller,.reading,.pdfview,.imgview")?.scrollBy(0, m.cmd === "up" ? -60 : 60);
    return done;
  },
};
void load(true);

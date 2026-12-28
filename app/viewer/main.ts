// The viewer page: the bar, the content of one file at a time, the strip, the Lichttisch, the keys. docs/viewer.md.
import type { FileRef, Kind, Row } from "./types";
import { kindOfFile } from "./read/kind";
import { act, blockCache, fileBytes, getRow, params, platform, writeFile } from "./ui/bridge";
import { copyName } from "./edit/editor";
import { blankFile, freshName, type BlankFormat } from "./edit/blank";
import { h, errorBox } from "./ui/dom";
import { icon, iconBtn } from "./ui/icon";
import { Entries, DOC_KINDS } from "./ui/entries";
import { gridView } from "./ui/grid";
import { mapKey, type Cmd } from "./ui/keys";
import { NIGHT_GROUND, startLook } from "./ui/look";
import { otherView, preloadMedia, resetMedia } from "./ui/media";
import { imageView } from "./ui/imageview";
import { playerView } from "./ui/playerview";
import { mergePdfs, pdfView } from "./ui/pdfview";
import { docxView } from "./ui/reading";
import { markdownEditView } from "./ui/mdedit";
import { textView } from "./ui/textview";
import { mailView } from "./ui/mailview";
import { htmlView } from "./ui/htmlview";
import { detectText, layOut } from "./read/detect";
import { readRange } from "./read/util";
import { makeStrip, makeTisch, type Tisch } from "./ui/tiles";
import type { Ctx, View } from "./ui/view";

const T0 = 0; // performance.now() counts from navigation start
const timings: { row?: number; first?: number; open?: number; nav?: number; navs: number[] } = { navs: [] };
const wantTimings = new URLSearchParams(location.search).has("timings");
const isMac = platform === "mac", web = platform === "web";
// the dev server shows the Mac's buttons too; the web app has no Finder, no Quick Look and is the Ablage already
const macLike = platform !== "android" && !web;

startLook();
const entries = new Entries();
let row: Row = { items: [], start: 0, folder: null, canWiden: false };
let idx = 0, view: View | null = null, tok = 0, firstDrawn = false, tisch: Tisch | null = null;
let previewOn = false;
const uploaded = new Map<number, string>();
let status = "";
/** A question in the bar (upload, unsaved changes, rename, trash, conflict); Escape answers it with its last button. */
interface Prompt { text: string; field?: HTMLInputElement; buttons: { label: string; primary?: boolean; on: () => void }[] }
let prompt: Prompt | null = null;
/** What the view kept before it was drawn again from the saved file (scroll, selection). */
let keep: unknown = undefined;

/* ---------- the page ---------- */
const fname = h("h1", { class: "fname" }), count = h("span", { class: "count tnum" }), folder = h("span", { class: "folder" });
const stat = h("span", { class: "status", role: "status" });
const acts = h("div", { class: "acts" });
const closeBtn = iconBtn("x", "Schließen", () => closeWindow(), "x");
function closeWindow() { guard(() => { void act("close", { i: row.items[idx]?.i ?? 0, force: 1 }); }); }
const bar = h("header", { class: "bar" }, h("div", { class: "id" }, fname, count, folder), stat, acts, closeBtn);
const content = h("div", { class: "content" });
const prev = h("button", { type: "button", class: "edge prev", title: "Vorherige Datei", "aria-label": "Vorherige Datei", onclick: () => step(-1) }, icon("chevron", 20));
const next = h("button", { type: "button", class: "edge next", title: "Nächste Datei", "aria-label": "Nächste Datei", onclick: () => step(1) }, icon("chevron", 20));
const stage = h("main", { class: "stage" }, content);
const strip = makeStrip([], i => goto(i));
const film = h("footer", { class: "film", hidden: true }, prev, strip.el, next);
const app = h("div", { class: "shell" }, bar, stage, film);
const more = moreMenu();
if (isMac) app.classList.add("mac");
document.body.append(app);

/** Words are for answers (the prompt below); the tools of the bar are symbols. */
const btn = (label: string, on: () => void, cls = "") => h("button", { type: "button", class: "btn " + cls, onclick: on }, label);
function renderBar() {
  const it = row.items[idx];
  const dirty = !!view?.editor?.log.dirty;
  fname.textContent = it?.name ?? "";
  fname.classList.toggle("dirty", dirty);
  count.textContent = it ? `${idx + 1} von ${row.items.length}` : "";
  folder.textContent = row.folder ?? "";
  stat.textContent = status;
  const many = row.items.length > 1;
  film.hidden = !many;
  prev.disabled = idx === 0; next.disabled = idx === row.items.length - 1;
  more.close();
  acts.replaceChildren();
  bar.classList.toggle("asking", !!prompt);
  if (prompt) {
    const p = prompt;
    acts.append(h("span", { class: "ask" }, p.text));
    if (p.field) acts.append(p.field);
    for (const b of p.buttons) acts.append(btn(b.label, b.on, b.primary ? "primary" : ""));
    p.field?.focus();
    return;
  }
  if (dirty) acts.append(iconBtn("sichern", "Sichern", () => { void save(false); }, "primary"));
  if (!web) acts.append(iconBtn("cloud", "In die Ablage", askUpload));
  if (macLike) acts.append(iconBtn("auge", "Original", original));
  acts.append(web ? iconBtn("herunterladen", "Herunterladen", edit) : iconBtn("extern", "In anderer App öffnen", edit));
  if (macLike) acts.append(iconBtn("ordner-suche", "Im Finder zeigen", () => { void act("reveal", { i: it.i }); }));
  if (row.canWiden) acts.append(iconBtn("ordner", "Ganzen Ordner zeigen", () => { void act("widen", { i: it.i }); }));
  if (many) acts.append(iconBtn("fotos", "Lichttisch", toggleTisch));
  if (it && !row.ro) acts.append(more.el);
}
function ask(p: Prompt | null) { prompt = p; renderBar(); }
const cancelPrompt = () => { const p = prompt; if (!p) return; p.buttons[p.buttons.length - 1].on(); };

/** The bar's "…": the file actions, and saving a copy. */
function moreMenu() {
  const item = (label: string, on: () => void) => h("button", { type: "button", role: "menuitem", tabindex: -1, onclick: () => { close(); on(); } }, label);
  const menu = h("div", { class: "menu", role: "menu", "aria-label": "Dateiaktionen", hidden: true },
    item("Neu", () => guard(askNew)),
    item("Kopie sichern", () => { void save(true); }),
    item("Umbenennen", () => guard(rename)),
    item("Duplizieren", () => guard(duplicate)),
    item("In den Papierkorb", () => guard(trash)));
  const choices = Array.from(menu.querySelectorAll("button"));
  const b = iconBtn("mehr", "Mehr", () => menu.hidden ? open() : close(), "", { "aria-haspopup": "menu", "aria-expanded": "false" });
  const el = h("span", { class: "morewrap" }, b, menu);
  function open(at = 0) {
    menu.hidden = false;
    b.setAttribute("aria-expanded", "true");
    choices[at].focus({ preventScroll: true });
  }
  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    b.setAttribute("aria-expanded", "false");
    if (restore) b.focus({ preventScroll: true });
  }
  el.addEventListener("keydown", e => {
    const n = choices.length, i = choices.indexOf(e.target as HTMLButtonElement);
    if (e.key === "ArrowDown") open((i + 1) % n);
    else if (e.key === "ArrowUp") open(i < 0 ? n - 1 : (i + n - 1) % n);
    else if (menu.hidden) return;
    else if (e.key === "Escape") close(true);
    else if (e.key === "Home") open();
    else if (e.key === "End") open(n - 1);
    else { if (e.key === "Tab") close(true); e.stopPropagation(); return; }
    e.stopPropagation(); e.preventDefault();
  });
  const outside = (e: Event) => { if (!menu.hidden && !el.contains(e.target as Node)) close(); };
  addEventListener("pointerdown", outside, { capture: true });
  addEventListener("focusin", outside);
  return { el, close, isOpen: () => !menu.hidden };
}
let flashT: ReturnType<typeof setTimeout> | undefined;
/** A message in the bar; it goes away by itself after 5 s (the upload answers, pressing U shows them again). */
const setStatus = (s: string, flash = false) => {
  clearTimeout(flashT); status = s; stat.textContent = s;
  if (flash && s) flashT = setTimeout(() => setStatus(""), 5000);
};

/* ---------- actions ---------- */
/** The index in the row of the file the bridge answered with (`i` names a file, it is not a position on every platform). */
function at(i: unknown, fallback: number): number {
  const k = typeof i === "number" ? row.items.findIndex(x => x.i === i) : -1;
  return k >= 0 ? k : Math.max(0, Math.min(fallback, row.items.length - 1));
}
function askUpload() {
  if (web) return;
  const it = row.items[idx];
  if (uploaded.has(it.i)) { setStatus(uploaded.get(it.i)!, true); return; }
  ask({ text: "In die Ablage legen?", buttons: [{ label: "Ja", primary: true, on: () => { void doUpload(); } }, { label: "Nein", on: () => ask(null) }] });
}
async function doUpload() {
  const it = row.items[idx];
  ask(null); setStatus("…");
  const r = await act("upload", { i: it.i });
  const msg = r.ok ? "Liegt jetzt in deiner Ablage." : r.message || "Das hat nicht geklappt.";
  if (r.ok) uploaded.set(it.i, msg);
  if (row.items[idx]?.i === it.i) setStatus(msg, true);
}

/* ---------- saving (docs/viewer.md, "Editing") ---------- */
const dirty = () => !!view?.editor?.log.dirty;
/** Runs `then` now, or after the question about unsaved changes was answered with Sichern or Verwerfen. */
function guard(then: () => void) {
  if (!dirty()) { then(); return; }
  ask({ text: "Änderungen sichern?", buttons: [
    { label: "Sichern", primary: true, on: async () => { ask(null); if (await save(false)) then(); } },
    { label: "Verwerfen", on: () => { ask(null); view?.editor?.log.markSaved(); dropCurrent(); then(); } },
    { label: "Abbrechen", on: () => ask(null) },
  ] });
}
/** The opened document of the current file is thrown away (its edits with it), so the next show reads the disk. */
function dropCurrent() {
  const it = row.items[idx];
  if (it) { entries.drop(it.i); blockCache.clear(); resetMedia(); }
}
let saving = false;
async function save(copy: boolean): Promise<boolean> {
  const ed = view?.editor, it = row.items[idx];
  if (!ed || !it || saving) return false;
  if (!copy && !ed.log.dirty) return true;
  if (!copy && (it.w === false || ed.copyOnly)) copy = true;
  saving = true; setStatus("…");
  try {
    const r = await ed.save(it, copy ? { copy: ed.copyOnly ?? (params.has("auswahl") && it.w === false ? it.name : copyName(it.name)) } : { replace: true });
    if (!r.ok) {
      setStatus("");
      if (r.conflict) ask({ text: r.message ?? "Die Datei wurde inzwischen geändert.", buttons: [
        { label: "Als Kopie sichern", primary: true, on: () => { ask(null); void save(true); } },
        { label: "Abbrechen", on: () => ask(null) }] });
      else setStatus(r.message ?? "Das ließ sich nicht schreiben.", true);
      return false;
    }
    if (r.pending) { setStatus(""); return false; } // Android asks where the copy goes, and reloads when it is written
    ed.log.markSaved();
    // the file on disk is new: read it again, and come back to where the view was
    keep = view?.keep?.();
    dropCurrent();
    row = await getRow();
    strip.refresh(row.items, idx);
    await show(at(r.i, idx), performance.now(), true);
    setStatus(copy ? `Gesichert als ${r.name ?? "Kopie"}.` : "Gesichert.", true);
    return true;
  } finally { saving = false; }
}

/* ---------- file actions ---------- */
async function reloadAt(i: number | undefined, fallback: number) {
  dropCurrent();
  row = await getRow();
  strip.refresh(row.items, idx);
  await show(at(i, fallback), performance.now(), true);
}
function rename() {
  const it = row.items[idx];
  const field = h("input", { type: "text", class: "afield", value: it.name, "aria-label": "Neuer Name", spellcheck: "false", autocomplete: "off" }) as HTMLInputElement;
  const go = async () => {
    const name = field.value.trim();
    if (!name || name === it.name) { ask(null); return; }
    ask(null);
    const r = await act("rename", { i: it.i, name });
    if (!r.ok) { setStatus(r.message || "Das hat nicht geklappt.", true); return; }
    await reloadAt(r.i as number, idx);
  };
  field.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); void go(); } if (e.key === "Escape") { e.preventDefault(); ask(null); } });
  ask({ text: "Umbenennen:", field, buttons: [{ label: "Umbenennen", primary: true, on: () => { void go(); } }, { label: "Abbrechen", on: () => ask(null) }] });
  const dot = it.name.lastIndexOf(".");
  queueMicrotask(() => field.setSelectionRange(0, dot > 0 ? dot : it.name.length));
}
async function duplicate() {
  const r = await act("duplicate", { i: row.items[idx].i });
  if (!r.ok) { setStatus(r.message || "Das hat nicht geklappt.", true); return; }
  await reloadAt(r.i as number, idx);
  setStatus("Dupliziert.", true);
}
function trash() {
  const it = row.items[idx];
  ask({ text: `„${it.name}“ in den Papierkorb legen?`, buttons: [
    { label: "In den Papierkorb", primary: true, on: async () => {
      ask(null);
      const r = await act("trash", { i: it.i });
      if (!r.ok) { setStatus(r.message || "Das hat nicht geklappt.", true); return; }
      if (row.items.length <= 1) { void act("close", { i: it.i, force: 1 }); return; }
      await reloadAt(undefined, idx);
    } },
    { label: "Abbrechen", on: () => ask(null) }] });
}
/** "Neu": an empty file next to the current one, opened at once (docs/viewer.md, "Editing"). */
function askNew() {
  const make = (f: BlankFormat) => async () => {
    ask(null);
    const it = row.items[idx];
    if (!it) return;
    setStatus("…");
    const r = await writeFile(it, blankFile(f), { copy: freshName(f, n => row.items.some(x => x.name === n)) });
    if (!r.ok) { setStatus(r.message ?? "Das ließ sich nicht schreiben.", true); return; }
    if (r.pending) { setStatus(""); return; } // Android asks where it goes, and reloads when it is written
    await reloadAt(r.i, idx);
    setStatus(`${r.name ?? "Neue Datei"} ist angelegt.`, true);
  };
  ask({ text: "Neu:", buttons: [
    { label: "Dokument", primary: true, on: make("docx") },
    { label: "Tabelle", on: make("xlsx") },
    { label: "Notiz", on: make("md") },
    { label: "Abbrechen", on: () => ask(null) }] });
}
/** Another app on the Mac and Android; on the web the original is downloaded. */
async function edit() {
  const r = await act("edit", { i: row.items[idx].i });
  if (web && r.ok && typeof r.url === "string" && r.url.startsWith("/")) location.assign(r.url);
}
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
let hooked: unknown = null;
/** The bar follows the current editor's log (dirty dot, "Sichern"); an editor may appear after the view is drawn. */
function hookEditor() {
  const ed = view?.editor;
  if (!ed || hooked === ed) return;
  hooked = ed;
  ed.log.onChange(() => { if (view?.editor === ed) renderBar(); });
}
/** The Mac lays Quick Look over the page for what the page does not draw, and for what Quick Look plays. */
const quickLook = (kind: Kind) => isMac && (kind === "other" || kind === "video" || kind === "audio");
function makeView(it: FileRef, kind: Kind): View {
  const ctx: Ctx = { item: it, row, step, upload: askUpload, edit, status: setStatus, changed: () => { hookEditor(); renderBar(); }, keep: keep,
    rowChanged: () => { void getRow().then(r => { const cur = row.items[idx]?.name; row = r; const k = row.items.findIndex(x => x.name === cur); if (k >= 0) idx = k; strip.refresh(row.items, idx); strip.set(idx); renderBar(); }); } };
  switch (kind) {
    case "image": return imageView(it, ctx);
    case "pdf": return pdfView(it, ctx);
    case "sheet": return gridView(entries.get(it, kind), true, ctx);
    case "csv": return gridView(entries.get(it, kind), false, ctx);
    case "docx": return docxView(entries.get(it, kind), ctx);
    case "html": return htmlView(entries.get(it, kind), ctx);
    case "mail": return mailView(entries.get(it, kind), ctx);
    case "markdown": return markdownEditView(entries.get(it, kind), ctx);
    case "text": return textView(entries.get(it, kind), ctx);
    case "video": case "audio": return quickLook(kind) ? otherView(ctx, false) : playerView(it, kind, ctx);
    default: return otherView(ctx, !isMac);
  }
}

async function show(i: number, t0 = performance.now(), restore = false) {
  const my = ++tok;
  closeTisch(false);
  if (!restore) keep = undefined;
  view?.destroy(); view = null;
  prompt = null;
  preview(false);
  idx = i;
  const it = row.items[i];
  if (!it) { content.replaceChildren(errorBox()); return; }
  const kind = kindOfFile(it);
  setStatus("");
  void act("shown", { i: it.i });
  document.title = it.name;
  const dark = kind === "image" || kind === "pdf" || kind === "video" && !quickLook(kind);
  app.classList.toggle("stagedark", dark);
  app.style.setProperty("--stage", NIGHT_GROUND);
  renderBar(); strip.set(i);
  let v: View;
  try { v = makeView(it, kind); } catch { v = { el: errorBox(), ready: Promise.resolve(), destroy() {} }; }
  view = v;
  keep = undefined;
  hookEditor();
  content.replaceChildren(v.el);
  v.focus?.();
  if (quickLook(kind)) { preview(true); previewOn = true; }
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
    const kind = kindOfFile(it);
    if (kind === "image" || kind === "pdf") preloadMedia(it, kind);
    else if (DOC_KINDS.includes(kind)) entries.get(it, kind);
  }
  entries.prune(row.items[i].i, row.items.map(x => x.i));
}

let navStart = 0;
function goto(i: number) {
  if (i < 0 || i >= row.items.length || i === idx) return;
  guard(() => { navStart = performance.now(); void show(i, navStart); });
}
function step(d: -1 | 1) { goto(idx + d); }

/* ---------- Lichttisch ---------- */
function closeTisch(restore: boolean) {
  if (!tisch) return;
  tisch.destroy(); tisch.el.remove(); tisch = null;
  if (restore && quickLook(kindOfFile(row.items[idx]))) preview(true);
  view?.focus?.();
}
function toggleTisch() {
  if (tisch) { closeTisch(true); return; }
  if (row.items.length < 2) return;
  preview(false);
  tisch = makeTisch(row.items, idx, i => { if (i === idx) closeTisch(true); else guard(() => { navStart = performance.now(); void show(i, navStart); }); }, async pdfs => {
    setStatus("…");
    const r = await mergePdfs(pdfs);
    if (!r.ok) { setStatus(r.message ?? "Das ließ sich nicht schreiben.", true); return; }
    guard(() => { void (async () => { closeTisch(false); dropCurrent(); row = await getRow(); strip.refresh(row.items, idx); await show(at(r.i, idx), performance.now()); setStatus(`Gesichert als ${r.name ?? "Zusammengefügt.pdf"}.`, true); })(); });
  });
  stage.append(tisch.el);
  tisch.el.focus();
}

/* ---------- keys ---------- */
function handle(cmd: Cmd, shift: boolean): boolean {
  if (more.isOpen() && cmd === "escape") { more.close(true); return true; }
  if (tisch) {
    if (cmd === "lichttisch" || cmd === "escape") { closeTisch(true); return true; }
    if (cmd === "left" || cmd === "right" || cmd === "up" || cmd === "down" || cmd === "enter" || cmd === "pageup" || cmd === "pagedown" || cmd === "home" || cmd === "end") { tisch.key(cmd); return true; }
    return true;
  }
  if (prompt && cmd === "escape") { cancelPrompt(); return true; }
  if (prompt && cmd === "enter" && !prompt.field) { prompt.buttons[0].on(); return true; }
  if (view?.key?.(cmd, shift)) return true;
  switch (cmd) {
    case "left": if (row.items.length < 2) return false; step(-1); return true;
    case "right": if (row.items.length < 2) return false; step(1); return true;
    case "lichttisch": toggleTisch(); return true;
    case "original": if (!macLike) return false; original(); return true;
    case "upload": if (web) return false; askUpload(); return true;
    case "edit": void edit(); return true;
    case "escape": closeWindow(); return true;
    case "undo": return !!view?.editor?.log.undo();
    case "redo": return !!view?.editor?.log.redo();
    case "save": if (!view?.editor) return false; void save(false); return true;
    case "savecopy": if (!view?.editor) return false; void save(true); return true;
    default: return false;
  }
}
window.addEventListener("keydown", e => {
  if (e.defaultPrevented || e.isComposing) return;
  const t = e.target as HTMLElement;
  if (t.closest?.(".findbar") && e.key !== "Escape" && !(e.key === "f" && (e.ctrlKey || e.metaKey))) return;
  const inField = t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" || !!t?.isContentEditable;
  // a printable key goes to the view first: a sheet starts editing the cell, a document types
  if (!inField && !prompt && !tisch && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && e.key !== " " && view?.typed?.(e.key)) { e.preventDefault(); return; }
  const m = mapKey({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, inField });
  if (!m || (e.target as HTMLElement)?.tagName === "BUTTON" && (m.cmd === "enter" || m.cmd === "original")) return;
  if (m.cmd === "copy") return;
  if (handle(m.cmd, m.shift)) e.preventDefault();
});

// ⌘C, ⌘X, ⌘V are the standard commands on the Mac: answer the events, not the keys
const fieldFocused = () => { const t = document.activeElement as HTMLElement | null; return t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" || !!t?.isContentEditable; };
window.addEventListener("copy", e => {
  if (fieldFocused() && !(document.activeElement as HTMLElement)?.dataset.viewer) return;
  const t = view?.copyText?.();
  if (t != null && e.clipboardData) { e.clipboardData.setData("text/plain", t); e.preventDefault(); }
});
window.addEventListener("cut", e => {
  if (fieldFocused() && !(document.activeElement as HTMLElement)?.dataset.viewer) return;
  const t = view?.cut?.();
  if (t != null && e.clipboardData) { e.clipboardData.setData("text/plain", t); e.preventDefault(); }
});
window.addEventListener("paste", e => {
  if (fieldFocused() && !(document.activeElement as HTMLElement)?.dataset.viewer) return;
  const t = e.clipboardData?.getData("text/plain");
  if (t != null && view?.paste?.(t)) e.preventDefault();
});
// a page that is left (reload, window closed by force) with changes: the browser's own question, the last net
window.addEventListener("beforeunload", e => { if (dirty()) e.preventDefault(); });

/* ---------- start ---------- */
/** A text selected in another app arrives as "Auswahl.txt" (docs/viewer.md, "Auswahl"): it is given the name of what it
 *  is, and laid out when it was one long line. The file is ours and temporary. */
async function settle() {
  const it = row.items[row.start];
  if (it?.name !== "Auswahl.txt" || it.size > 20 << 20) return;
  const text = new TextDecoder().decode(await readRange(fileBytes(it), 0, it.size)), ext = detectText(text), laid = layOut(text, ext);
  if (laid !== text) await writeFile(it, new TextEncoder().encode(laid), { replace: true });
  if (ext !== "txt") await act("rename", { i: it.i, name: `Auswahl.${ext}` });
  blockCache.clear();
  row = await getRow();
}
async function load(first: boolean) {
  try { row = await getRow(); }
  catch { content.replaceChildren(errorBox()); return; }
  timings.row = Math.round(performance.now() - T0);
  if (first && params.has("auswahl")) try { await settle(); } catch { /* it stays the plain text it came as */ }
  strip.refresh(row.items, row.start);
  if (first) {
    const forced = Number(new URLSearchParams(location.search).get("i")); // ?i= opens that file (tests)
    if (forced >= 0 && forced < row.items.length && new URLSearchParams(location.search).has("i")) row.start = forced;
    await show(Math.min(Math.max(row.start, 0), Math.max(0, row.items.length - 1)));
  }
}
(window as any).monetViewer = {
  timings,
  /** Native asks before it closes the window: true closes; false, and the page asks and closes itself. */
  closing: () => { if (!dirty()) return true; closeWindow(); return false; },
  reload: async () => {
    if (dirty()) view?.editor?.log.markSaved();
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
    if (!done && (m.cmd === "up" || m.cmd === "down")) document.querySelector<HTMLElement>(".scroller,.reading,.pdfview,.imgview,.mailview,.htmlview")?.scrollBy(0, m.cmd === "up" ? -60 : 60);
    return done;
  },
};
void load(true);

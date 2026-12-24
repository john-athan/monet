// The find bar (one per view) and a finder that walks the text nodes of a rendered view.
import { h } from "./dom";
import { iconBtn } from "./icon";

export interface FindBar { el: HTMLElement; open(): void; close(): void; isOpen(): boolean; status(s: string): void; query(): string }
/** What a view that can change its text gives the bar: replace the current match, or all; each returns the status line. */
export interface Replacer { one(withText: string): string; all(withText: string): string }
/** onQuery and onStep return the line to show next to the field ("" for nothing). */
export function findBar(onQuery: (q: string) => string, onStep: (dir: 1 | -1) => string, onClose: () => void, replace?: () => Replacer | null): FindBar {
  const input = h("input", { type: "search", placeholder: "Suchen", "aria-label": "Suchen", autocomplete: "off", spellcheck: "false" });
  const st = h("span", { class: "fstat", role: "status" });
  const el = h("div", { class: "findbar", hidden: true },
    input, st,
    iconBtn("hoch", "Vorheriger Treffer", () => status(onStep(-1))),
    iconBtn("hoch", "Nächster Treffer", () => status(onStep(1)), "down"),
    iconBtn("x", "Suche schließen", () => close()));
  const status = (s: string) => { st.textContent = s; };
  // "Ersetzen": shown when the view can change its text at the moment the bar opens
  const rep = h("input", { type: "text", placeholder: "Ersetzen durch", "aria-label": "Ersetzen durch", autocomplete: "off", spellcheck: "false" });
  const repRow = h("span", { class: "frep", hidden: true }, rep,
    iconBtn("ersetzen", "Ersetzen", () => { const r = replace?.(); if (r) status(r.one(rep.value)); }),
    iconBtn("ersetzen-alle", "Alle ersetzen", () => { const r = replace?.(); if (r) status(r.all(rep.value)); }));
  el.insertBefore(repRow, el.lastChild);
  rep.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); const r = replace?.(); if (r) status(e.altKey ? r.all(rep.value) : r.one(rep.value)); }
  });
  input.addEventListener("input", () => status(onQuery(input.value)));
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); status(onStep(e.shiftKey ? -1 : 1)); }
  });
  function open() { el.hidden = false; repRow.hidden = !replace?.(); input.focus(); input.select(); if (input.value) status(onQuery(input.value)); }
  function close() { if (el.hidden) return; el.hidden = true; status(""); onClose(); }
  return { el, open, close, isOpen: () => !el.hidden, status, query: () => input.value };
}

/** Finds a query in the text nodes under `root` (or several roots, some of them in the frame of a mail) and shows the
 *  matches with the CSS Custom Highlight API where there is one; the selection is a fallback for older engines.
 *  Changing the document selection on every keystroke takes the caret out of the search input. */
export class DomFinder {
  ranges: Range[] = [];
  cur = -1;
  private wins = new Set<any>();
  constructor(private root: HTMLElement | (() => HTMLElement[])) {}
  run(q: string): string {
    this.clear();
    q = q.trim().toLowerCase();
    if (!q) return "";
    for (const root of typeof this.root === "function" ? this.root() : [this.root]) {
      const doc = root.ownerDocument;
      const w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.nodeValue!.toLowerCase();
        for (let i = t.indexOf(q); i >= 0 && this.ranges.length < 20000; i = t.indexOf(q, i + q.length)) {
          const r = doc.createRange(); r.setStart(n, i); r.setEnd(n, i + q.length); this.ranges.push(r);
        }
      }
    }
    for (const r of this.ranges) this.wins.add(winOf(r));
    for (const w of this.wins) if (canPaint(w)) w.CSS.highlights.set("find", new w.Highlight(...this.ranges.filter(r => winOf(r) === w)));
    if (!this.ranges.length) return "Nichts gefunden";
    this.cur = -1;
    return this.step(1);
  }
  step(dir: 1 | -1): string {
    const n = this.ranges.length;
    if (!n) return "Nichts gefunden";
    this.cur = (this.cur + dir + n) % n;
    const r = this.ranges[this.cur], win = winOf(r);
    for (const w of this.wins) if (w !== win) {
      if (canPaint(w)) w.CSS.highlights.delete("find-cur");
      else w.getSelection()?.removeAllRanges();
    }
    markCurrent(r);
    r.startContainer.parentElement?.scrollIntoView({ block: "center", inline: "nearest" });
    return `${this.cur + 1} / ${n}`;
  }
  clear() {
    this.ranges = []; this.cur = -1;
    for (const w of this.wins) if (canPaint(w)) { w.CSS.highlights.delete("find"); w.CSS.highlights.delete("find-cur"); }
    this.wins.clear();
  }
}
const winOf = (r: Range): any => r.startContainer.ownerDocument!.defaultView;
const canPaint = (w: any) => !!w?.CSS?.highlights && !!w.Highlight;

/** Keep typing in the field even when the matched text is itself editable. */
export function markCurrent(r: Range) {
  const win = winOf(r);
  if (canPaint(win)) {
    win.CSS.highlights.set("find-cur", new win.Highlight(r));
    return;
  }
  const input = document.activeElement;
  const sel = win.getSelection();
  sel?.removeAllRanges(); sel?.addRange(r);
  if (input instanceof HTMLInputElement && input.closest(".findbar")) input.focus({ preventScroll: true });
}

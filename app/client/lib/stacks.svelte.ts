// Stacks of files (docs/together.md): which one is fanned out, and its files. The fanned-out stack lives in the query
// (?stapel=<id>), so the back button folds it again and a reload keeps it open.
import type { DocSummary } from "../../shared/types";
import { api } from "./api";
import { stackQuery } from "./nav";
import { app, pushQuery, setQuery } from "./state.svelte";
import { fanOut, fold } from "./motion";

export const stacks = $state({ open: null as number | null, files: [] as DocSummary[] });
export function resetStacks() { busy++; stacks.open = null; stacks.files = []; }
const wanted = () => { const v = Number(new URLSearchParams(app.query).get("stapel")); return Number.isInteger(v) && v > 0 ? v : null; };

/** A click on a pile: a new history entry, the effect below fans it out. */
export const openStack = (id: number) => pushQuery(stackQuery(app.query, id));
/** The fold button: back where the stack was opened by a click, else just drop it from the query. */
export const closeStack = () => (history.state?.step ? history.back() : setQuery(stackQuery(app.query, null)));

let busy = 0;
/** Call from a page's $effect: follows the query, fanning out or folding with the motion of motion.ts. */
export function followStacks() {
  const w = wanted();
  const my = ++busy;
  const cancel = () => { if (my === busy) busy++; };
  if (w === stacks.open) return;
  if (stacks.open != null && w == null) { const top = stacks.open; void fold(top, () => { if (my !== busy) return; stacks.open = null; stacks.files = []; }); return cancel; }
  if (w == null) return;
  api<DocSummary[]>(`/api/docs/${w}/stack`).then(files => {
    if (my !== busy) return;
    if (!files.length) { setQuery(stackQuery(app.query, null)); return; }
    fanOut(w, () => { if (my !== busy) return; stacks.open = w; stacks.files = files; });
  }).catch(() => { if (my === busy) setQuery(stackQuery(app.query, null)); });
  return cancel;
}
/** The files to show in place of a pile: the open stack's files (marked with their stack), else the pile itself. */
export function withStack<T extends DocSummary>(docs: T[]): (T & { stackOf?: number })[] {
  const top = stacks.open;
  if (top == null || !docs.some(d => d.id === top)) return docs;
  return docs.flatMap(d => (d.id === top ? stacks.files.map(f => ({ ...(f as T), stackOf: top })) : [d]));
}

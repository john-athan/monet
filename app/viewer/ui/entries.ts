// Opened documents (sheet, csv, docx, mail, text) of the files near the current one: the neighbours are opened in the
// background so an arrow key shows them at once. A small LRU; whoever leaves the window is aborted.
import type { Doc, FileRef, Kind, Sheet, TextDoc, Workbook } from "../types";
import { openXlsx } from "../read/xlsx";
import { openCsv } from "../read/csv";
import { openDocx } from "../read/docx";
import { openText } from "../read/text";
import { openMail } from "../read/mail";
import { fileBytes } from "./bridge";

export interface Entry {
  item: FileRef;
  kind: Kind;
  /** the growing Sheet, Doc or TextDoc (a Mail comes whole), once its first progress arrived */
  data: any;
  wb?: Workbook;
  sheetIdx: number;
  err: unknown;
  /** first progress reached (or failed); never rejects */
  ready: Promise<void>;
  done: boolean;
  subs: Set<() => void>;
  ctrl: AbortController;
  loadSheet(idx: number): Promise<void>;
}

const CAP = 3;

function open(item: FileRef, kind: Kind): Entry {
  const ctrl = new AbortController(), subs = new Set<() => void>();
  let first!: () => void;
  const ready = new Promise<void>(r => (first = r));
  const e: Entry = { item, kind, data: null, sheetIdx: 0, err: null, ready, done: false, subs, ctrl, async loadSheet() {} };
  const notify = () => { for (const f of [...subs]) f(); };
  const progress = (d?: unknown) => { if (d && typeof d === "object") e.data = d; first(); notify(); };
  const fail = (x: unknown) => { if (ctrl.signal.aborted) return; e.err = x; first(); notify(); };
  const bytes = fileBytes(item);
  const finish = (d: unknown) => { if (d && typeof d === "object") e.data = d; e.done = true; first(); notify(); };

  if (kind === "sheet") {
    e.loadSheet = async (idx: number) => {
      e.sheetIdx = idx; e.data = null;
      try { finish(await e.wb!.load(idx, s => { if (e.sheetIdx === idx) progress(s); }, ctrl.signal)); }
      catch (x) { fail(x); }
    };
    openXlsx(bytes).then(wb => {
      e.wb = wb;
      const vis = wb.sheets.map((s, i) => (s.hidden ? -1 : i)).filter(i => i >= 0);
      return e.loadSheet(vis.includes(wb.active) ? wb.active : vis[0] ?? 0);
    }).catch(fail);
  } else if (kind === "csv") {
    openCsv(bytes, item.name, progress as (s: Sheet) => void, ctrl.signal).then(finish, fail);
  } else if (kind === "docx") {
    openDocx(bytes, progress as (d: Doc) => void, ctrl.signal).then(finish, fail);
  } else if (kind === "mail") {
    openMail(bytes, ctrl.signal).then(finish, fail);
  } else if (kind === "text" || kind === "markdown" || kind === "html") {
    openText(bytes, progress as (t: TextDoc) => void, ctrl.signal).then(finish, fail);
  } else first();
  return e;
}

export const DOC_KINDS: Kind[] = ["sheet", "csv", "docx", "mail", "html", "text", "markdown"];

export class Entries {
  private map = new Map<number, Entry>();
  get(item: FileRef, kind: Kind): Entry {
    let e = this.map.get(item.i);
    if (e) { this.map.delete(item.i); this.map.set(item.i, e); return e; }
    e = open(item, kind);
    this.map.set(item.i, e);
    while (this.map.size > CAP) { const k = this.map.keys().next().value!; this.map.get(k)!.ctrl.abort(); this.map.delete(k); }
    return e;
  }
  /** Stop what is unfinished for files farther than one from the current. */
  prune(cur: number, order: number[]) {
    const pos = order.indexOf(cur);
    for (const [k, e] of this.map) if (Math.abs(order.indexOf(k) - pos) > 1 && !e.done) { e.ctrl.abort(); this.map.delete(k); }
  }
  /** Forget one file's document (it was saved or its changes thrown away), so the next get reads the disk. */
  drop(i: number) { const e = this.map.get(i); if (e) { e.ctrl.abort(); this.map.delete(i); } }
  clear() { for (const e of this.map.values()) e.ctrl.abort(); this.map.clear(); }
}

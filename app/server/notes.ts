// Notes (docs/notes.md): reading one with everything it leads to, saving it while it is written, ticking a box on its card.
// The Markdown is stored like every file's content (server/versions.ts), its row is filled by server/noterow.ts.
import { db } from "./db";
import * as docs from "./docs";
import { setNoteTitle } from "./noterow";
import { notesTo, resolve } from "./refs";
import { HttpError } from "./util";
import { addNote, saveContent } from "./versions";
import { hrefs, isOwn, parse, tick as ticked } from "../shared/note";
import type { DocSummary, NoteOut, NoteSaved } from "../shared/types";

const NOT_FOUND = "Diese Notiz gibt es nicht (mehr).";
const MAX = 1 << 20;

function row(id: number, owner?: number) {
  const d = docs.rowById(id);
  if (!d || d.kind !== "note" || d.note == null || (owner != null && (d.owner_id !== owner || d.deleted_at != null))) throw new HttpError(404, NOT_FOUND);
  return { ...d, note: d.note };
}
function markdown(v: unknown): string {
  if (typeof v !== "string") throw new HttpError(400, "Der Text fehlt.");
  if (v.length > MAX) throw new HttpError(413, "Die Notiz ist zu lang.");
  return v.replace(/\r\n?/g, "\n").replace(/\0/g, "");
}
const cleanTitle = (v: unknown): string | null => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim().slice(0, 200) || null;
const saved = (id: number): NoteSaved => {
  const d = docs.rowById(id)!;
  return { mtime: d.modified_at, title: d.title, versions: (db.query("SELECT count(*) AS n FROM doc_version WHERE doc_id = ?").get(id) as { n: number }).n };
};

export function note(id: number, viewer: number): NoteOut {
  const d = row(id);
  return { doc: { ...docs.detail(id)!, notes: [] }, md: d.note, refs: resolve(hrefs(parse(d.note)).filter(isOwn), d.owner_id, viewer), from: notesTo(`/notiz/${id}`, viewer) };
}
export function create(owner: number, b: { folderId?: unknown; md?: unknown; title?: unknown }): DocSummary {
  const id = addNote(owner, b.folderId ?? null, b.md === undefined ? "" : markdown(b.md)), t = cleanTitle(b.title);
  if (t) { setNoteTitle(id, t); docs.reindexDoc(id); }
  return docs.summaryById(owner, id)!;
}
export function save(owner: number, id: number, b: Record<string, unknown>): NoteSaved {
  const d = row(id, owner);
  if (b.md !== undefined) {
    const md = markdown(b.md);
    // saved from another device meanwhile: nothing is written over unseen, unless the writer says so
    if (md !== d.note) saveContent(owner, id, new TextEncoder().encode(md), b.force === true ? null : { size: d.bytes, mtime: Number(b.mtime) });
  }
  if (b.title !== undefined) { setNoteTitle(id, cleanTitle(b.title)); docs.reindexDoc(id); }
  return saved(id);
}
/** One box, ticked where only its line is on screen: its place and its words have to match. */
export function tick(owner: number, id: number, b: Record<string, unknown>): DocSummary {
  const d = row(id, owner), md = ticked(d.note, Number(b.n), String(b.text ?? ""), b.done === true);
  if (md == null) throw new HttpError(409, "Die Notiz hat sich inzwischen geändert.", { conflict: true });
  if (md !== d.note) saveContent(owner, id, new TextEncoder().encode(md), { size: d.bytes, mtime: d.modified_at });
  return docs.summaryById(owner, id)!;
}

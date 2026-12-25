// Notes on the client (docs/notes.md): making one, the list behind the wall of notes, ticking on a card, what a
// reference's second line says, and bringing a file into the library to put it into a note.
import type { DocKind, DocSummary, NoteRef } from "../../shared/types";
import { api, ApiError, post } from "./api";
import { makeDocList } from "./doclist.svelte";
import { dayLabel, fileSign, KINDS } from "./files.svelte";
import { go, toast } from "./state.svelte";
import { bringFile, uploadSignal } from "./upload.svelte";

/** A new note opens at once, the caret in it. */
export async function newNote(o: { folderId?: number | null; md?: string } = {}) {
  try { const d = await post<DocSummary>("/api/notes", o); go(`/notiz/${d.id}`); }
  catch (e: any) { toast(e.message); }
}
/** A note from the photos that are picked. */
export const noteOf = (ids: number[]) => newNote({ md: `${ids.map(id => `![](/foto/${id})`).join(" ")}\n` });

/** The notes of the library on screen, the last changed first. */
const notes = makeDocList("kind=note");
export const wall = notes.list, resetWall = notes.reset, loadWall = notes.load, moreWall = notes.more;

/** Ticks one box of a note from its card. The note comes back as it is now; null: it has changed meanwhile. */
export async function tickNote(d: DocSummary, n: number, text: string, done: boolean): Promise<DocSummary | null> {
  try { return await post<DocSummary>(`/api/notes/${d.id}/tick`, { n, text, done }); }
  catch (e: any) { toast(e.message); if (e instanceof ApiError && e.status === 409) { const r = await api<{ doc: DocSummary }>(`/api/notes/${d.id}`).catch(() => null); return r?.doc ?? null; } return null; }
}

/** What a reference's card says under its name. */
export function refSub(r: NoteRef): string {
  if (r.doc) return r.doc.kind === "note" ? `Notiz · ${dayLabel(r.doc.modifiedAt)}` : `${KINDS[r.doc.kind as DocKind].one} · ${fileSign(r.doc.format)}`;
  return r.sub;
}
export const refSign = (r: NoteRef) => r.doc ? fileSign(r.doc.format) : "";

/** Brings a file into your library (or finds it there) and says what it became. */
export async function bring(file: File, progress?: (f: number) => void, signal = uploadSignal()): Promise<string> {
  const r = await bringFile(file, { progress, signal });
  return r.item ? `/foto/${r.item.id}` : `/datei/${r.doc!.id}`;
}

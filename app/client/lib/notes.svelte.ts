// Notes on the client (docs/notes.md): making one, the list behind the wall of notes, ticking on a card, what a
// reference's second line says, and bringing a file into the library to put it into a note.
import type { DocKind, DocList, DocSummary, NoteRef } from "../../shared/types";
import { api, ApiError, post } from "./api";
import { dayLabel, fileSign, KINDS } from "./files.svelte";
import { go, toast } from "./state.svelte";
import { hashFile } from "./sha256";
import { send, uploadSignal } from "./upload.svelte";

/** A new note opens at once, the caret in it. */
export async function newNote(o: { folderId?: number | null; md?: string } = {}) {
  try { const d = await post<DocSummary>("/api/notes", o); go(`/notiz/${d.id}`); }
  catch (e: any) { toast(e.message); }
}
/** A note from the photos that are picked. */
export const noteOf = (ids: number[]) => newNote({ md: `${ids.map(id => `![](/foto/${id})`).join(" ")}\n` });

/** The notes of the library on screen, the last changed first; kept between visits so going back lands where you were. */
export const wall = $state({ docs: [] as DocSummary[], next: null as string | null, loaded: false, error: "", q: "" });
let seq = 0, paging = -1;
export function resetWall() { seq++; Object.assign(wall, { docs: [], next: null, loaded: false, error: "", q: "" }); }
const page = (q: string, cursor: string | null) => api<DocList>(`/api/docs?kind=note&limit=60${q ? `&q=${encodeURIComponent(q)}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
export async function loadWall(q = wall.q) {
  const my = ++seq;
  // Record the request immediately. Clearing the field while a search is pending starts a fresh request.
  if (q !== wall.q) Object.assign(wall, { docs: [], next: null, loaded: false, q });
  wall.error = "";
  try {
    const r = await page(q, null);
    if (my !== seq) return;
    if (wall.docs.length > r.docs.length && r.next) {
      const have = new Set(r.docs.map(d => d.id));
      wall.docs = [...r.docs, ...wall.docs.filter(d => !have.has(d.id)).slice(0, wall.docs.length - r.docs.length)];
    } else {
      wall.docs = r.docs; wall.next = r.next;
    }
  } catch (e: any) { if (my === seq) wall.error = e.message; }
  finally { if (my === seq) wall.loaded = true; }
}
export async function moreWall() {
  if (paging === seq || !wall.next) return;
  const my = paging = seq;
  try {
    const r = await page(wall.q, wall.next);
    if (my !== seq) return;
    const have = new Set(wall.docs.map(d => d.id));
    wall.docs = [...wall.docs, ...r.docs.filter(d => !have.has(d.id))]; wall.next = r.next;
  } catch (e: any) { if (my === seq) wall.error = e.message; }
  finally { if (paging === my) paging = -1; }
}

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
  const sha = await hashFile(file, undefined, signal);
  const { missing } = await api<{ missing: string[] }>("/api/upload/check", { method: "POST", json: { hashes: [sha] }, of: null, signal });
  signal.throwIfAborted();
  let r: any;
  if (missing.includes(sha)) r = await send(file, sha, null, progress, {}, signal);
  else r = await (await fetch(`/api/upload/${sha}?offset=0&total=${file.size}&name=${encodeURIComponent(file.name)}`, { method: "PUT", body: new Uint8Array(0), credentials: "same-origin", signal })).json().catch(() => null);
  if (r?.item?.id) return `/foto/${r.item.id}`;
  if (r?.doc?.id) return `/datei/${r.doc.id}`;
  throw new Error(`„${file.name}“ konnte nicht hochgeladen werden.`);
}

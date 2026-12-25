// Files beside the photos: the three lists (Dokumente, Tabellen, Präsentationen), the folders of the Ablage, and what a
// person does with them. The contract is docs/files.md.
import type { DocKind, DocList, DocPatch, DocSummary, FolderOut, FolderSummary, MoveIn, NewDocIn } from "../../shared/types";
import { api, post } from "./api";
import { RECORDINGS } from "./nav";
import { go } from "./state.svelte";

/** Each kind with its page, German name, the room it is painted in and its icon. */
export const KINDS = {
  doc: { path: "/dokumente", title: "Dokumente", one: "Dokument", room: "--esszimmer", icon: "dokumente" },
  sheet: { path: "/tabellen", title: "Tabellen", one: "Tabelle", room: "--garten", icon: "tabellen" },
  slides: { path: "/praesentationen", title: "Präsentationen", one: "Präsentation", room: "--seerosen", icon: "praesentationen" },
  book: { path: "/buecher", title: "Bücher", one: "Buch", room: "--atelier", icon: "buecher" },
  audio: { path: "/audio", title: "Audio", one: "Titel", room: "--teich", icon: "audio" },
  note: { path: "/notizen", title: "Notizen", one: "Notiz", room: "--atelier", icon: "notiz" },
  // no list of its own: other files live in the Ablage
  other: { path: "/ablage", title: "Dateien", one: "Datei", room: "--water", icon: "ablage" },
} as const satisfies Record<DocKind, { path: string; title: string; one: string; room: string; icon: string }>;

/** Audio opens on the tab that was open last, on this device. */
const TAB = "monet-audio-tab";
const audio = $state({ recordings: typeof localStorage !== "undefined" && localStorage.getItem(TAB) === "aufnahmen" });
export function keepAudioTab(recordings: boolean) {
  if (audio.recordings === recordings) return;
  audio.recordings = recordings;
  try { if (recordings) localStorage.setItem(TAB, "aufnahmen"); else localStorage.removeItem(TAB); } catch { /* no storage: it opens on Alles */ }
}
/** Where an entry of the navigation leads. */
export const homeOf = (f: { key: string; path: string }) => f.key === "audio" && audio.recordings ? RECORDINGS : f.path;
/** The tabs of Audio, for the head of both pages. */
export const audioTabs = (recordings: boolean) => [
  { path: KINDS.audio.path, label: "Alles", room: KINDS.audio.room, on: !recordings },
  { path: RECORDINGS, label: "Aufnahmen", room: KINDS.audio.room, on: recordings },
];

const SIGNS: Record<string, string> = { numbers: "NUM", markdown: "MD" };
/** The short label of a format for placeholders: "pdf" -> "PDF", "numbers" -> "NUM". */
export const fileSign = (format: string) => SIGNS[format.toLowerCase()] ?? format.toUpperCase().slice(0, 5);

const dfDay = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "short", year: "numeric" });
/** "22. Nov. 2026" */
export const dayLabel = (ms: number) => dfDay.format(ms);
/** The cover of a file (404 while it is still being rendered). */
export const coverUrl = (id: number) => `/media/doc/${id}/c`;

/** Runs `fn` when an upload brought something in (upload.svelte.ts says so every few seconds and at the end). Call it while a component starts. */
export function onUploaded(fn: () => void) {
  $effect(() => { addEventListener("monet-uploaded", fn); return () => removeEventListener("monet-uploaded", fn); });
}

/** A folder with what is in it (null: the top of the Ablage). */
export const loadFolder = (id: number | null) => api<FolderOut>(`/api/folders/${id ?? 0}`);
export const createFolder = (name: string, parentId: number | null) => post<FolderSummary>("/api/folders", { name, parentId });
export const renameFolder = (id: number, name: string) => api(`/api/folders/${id}`, { method: "PATCH", json: { name } });
/** Only an empty folder can go; the server says so otherwise. */
export const deleteFolder = (id: number) => api(`/api/folders/${id}`, { method: "DELETE" });
export const moveTo = (into: number | null, what: Omit<MoveIn, "into">) => post("/api/move", { into, ...what } satisfies MoveIn);
export const deleteDoc = (id: number) => api(`/api/docs/${id}`, { method: "DELETE" });
/** Its title (null: a recording takes its first words again), or whether it is one of the recordings. */
export const patchDoc = (id: number, p: DocPatch) => api<DocSummary>(`/api/docs/${id}`, { method: "PATCH", json: p });
export const restoreDoc = (id: number) => post(`/api/docs/${id}/restore`);

/** Where a file opens: a note on its own page, everything else in the viewer. */
export const fileHref = (d: Pick<DocSummary, "id" | "kind">, find = "") => d.kind === "note" ? `/notiz/${d.id}` : `/datei/${d.id}${find ? `?finde=${encodeURIComponent(find)}` : ""}`;

/** Whether a book or track has a cover picture to ask for (w and h stay 0 until one was made). */
export const hasCover = (d: DocSummary) => d.state === "ok" && d.w > 0 && d.h > 0;

const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
/** Tracks in album order: track number first (none last), then title. */
export const byTrack = (a: DocSummary, b: DocSummary) => (a.track ?? 1e9) - (b.track ?? 1e9) || collator.compare(a.title, b.title);
/** The album a track belongs to, in track order (a track without album: just itself). One request per page of 200. */
export async function albumOf(d: DocSummary): Promise<DocSummary[]> {
  if (!d.album) return [d];
  const out: DocSummary[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const r: DocList = await api<DocList>(`/api/docs?kind=audio&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    out.push(...r.docs.filter(x => x.album === d.album && (x.by ?? "") === (d.by ?? "")));
    if (!r.next) break; cursor = r.next;
  }
  return out.length ? out.sort(byTrack) : [d];
}

/** "Neu" (docs/files.md, "New files"): an empty file in a folder of your own (null: the top of the Ablage), then the
 *  editor, which comes back to this page. A presentation opens on its own page: Monet shows slides, it does not edit them. */
export async function newFile(format: NewDocIn["format"], folderId: number | null): Promise<void> {
  const d = await post<DocSummary>("/api/docs/new", { format, folderId } satisfies NewDocIn);
  if (d.kind === "note") { go(`/notiz/${d.id}`); return; }
  location.assign(format === "pptx" ? `/datei/${d.id}` : `/bearbeiten/${d.id}?back=${encodeURIComponent(location.pathname)}`);
}

// Versions and new files (docs/files.md, "Versions", "New files", "Editing in the browser"). A file's row is its current
// content; saving a new content keeps the old one as a doc_version row with its original where it was. Nothing here
// knows HTTP routes. Every write is the owner's; reads are the household's, as for every file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "./db";
import { sniffDoc, TEXT_FORMATS } from "./docsniff";
import { dropDerived, dropOriginal, ingestDoc, rename, rowById, setContent, storeOriginal, summaryById } from "./docs";
import { DATA, ORIGINALS } from "./ingest";
import { disk, DISK_RESERVE } from "./upload";
import { HttpError, localDay, now } from "./util";
import { blankFile, freshName, isBlankFormat } from "../viewer/edit/blank";
import type { DocSummary, DocVersion } from "../shared/types";

const GONE = "Das gibt es nicht (mehr).";
/** Versions younger than this are all kept; older ones only the last of each month. */
export const KEEP_ALL_MS = 30 * 86400_000;

/** The name the editor shows: the title with the format's extension. */
export const nameOf = (d: { title: string; format: string }) => `${d.title}.${d.format}`;

function own(owner: number, id: number) {
  const d = rowById(id);
  if (!d || d.owner_id !== owner || d.deleted_at != null) throw new HttpError(404, GONE);
  return d;
}
const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
function roomFor(bytes: number) {
  mkdirSync(join(DATA, "up"), { recursive: true }); // where the space is measured, made by the first upload otherwise
  if (disk.free() - bytes < DISK_RESERVE) throw new HttpError(507, "Auf dem Server ist kein Platz mehr frei.");
}
function tmpFile(bytes: Uint8Array): string {
  mkdirSync(join(DATA, "up"), { recursive: true });
  const t = join(DATA, "up", `save-${process.pid}-${now()}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(t, bytes);
  return t;
}
/** What the bytes are, which must be the file's own format: an editor never turns a sheet into something else. */
function typeOf(bytes: Uint8Array, format: string, mime: string): { mime: string } {
  if (!bytes.length && TEXT_FORMATS.has(format)) return { mime };
  const t = sniffDoc({ size: bytes.length, read: (o, l) => bytes.subarray(o, o + l) }, `x.${format}`);
  if (!t || t.format !== format) throw new HttpError(400, `Das ist keine ${format.toUpperCase()}-Datei.`);
  return { mime: t.mime };
}

export type Saved = { id: number; name: string; size: number; mtime: number };
const saved = (id: number): Saved => {
  const d = rowById(id)!;
  return { id, name: nameOf(d), size: d.bytes, mtime: d.modified_at };
};

/** The new content of a file. `base`: the size and time of the content the editor opened; when the file has changed since,
 *  that is a 409 with `conflict`, and nothing is written. The content it replaces becomes a version. */
export function saveContent(owner: number, id: number, bytes: Uint8Array, base: { size: number; mtime: number } | null, source = "web"): Saved {
  const d = own(owner, id);
  if (base && (d.bytes !== base.size || d.modified_at !== base.mtime)) throw new HttpError(409, "Die Datei wurde inzwischen geändert.", { conflict: true });
  const mime = d.kind === "note" ? d.mime : typeOf(bytes, d.format, d.mime).mime; // whatever a note says, it is a note
  const sha = sha256(bytes);
  if (sha === d.sha256) return saved(id); // nothing changed: no version
  roomFor(bytes.length);
  const at = Math.max(now(), d.modified_at + 1); // the time names the content: never the old one's
  const rel = storeOriginal(tmpFile(bytes), sha, d.format, at);
  // base null: written over a content the writer has not seen, which therefore always stays
  const keep = d.kind !== "note" || !base || worthKeeping(d, bytes.length);
  if (keep) keepAsVersion(d, source);
  setContent(id, { sha, rel, bytes: bytes.length, mime, at });
  if (!keep) dropOriginal(d.orig_path);
  return saved(id);
}
/** A note is saved while it is written (docs/notes.md, "Saving"): what a save replaces becomes a version when the last one
 *  is NOTE_KEEP_MS old, and when more than half of a longer note goes at once. An empty note never does. */
export const NOTE_KEEP_MS = 10 * 60_000;
function worthKeeping(d: { id: number; bytes: number; uploaded_at: number }, bytes: number): boolean {
  if (d.bytes <= 1) return false;
  if (d.bytes > 200 && bytes < d.bytes / 2) return true;
  const last = (db.query("SELECT max(coalesce(kept_at, saved_at)) AS t FROM doc_version WHERE doc_id = ?").get(d.id) as { t: number | null }).t;
  return now() - Math.max(d.uploaded_at, last ?? 0) >= NOTE_KEEP_MS;
}

function keepAsVersion(d: { id: number; sha256: string; format: string; mime: string; bytes: number; orig_path: string; modified_at: number }, source: string | null) {
  db.query("INSERT INTO doc_version (doc_id, sha256, format, mime, bytes, orig_path, saved_at, source, kept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(d.id, d.sha256, d.format, d.mime, d.bytes, d.orig_path, d.modified_at, source, now());
}

/** The current content first (id 0), then the earlier ones, newest first. */
export function versions(id: number): DocVersion[] {
  const d = rowById(id);
  if (!d) throw new HttpError(404, GONE);
  const rows = db.query("SELECT id, saved_at, bytes, source FROM doc_version WHERE doc_id = ? ORDER BY saved_at DESC, id DESC").all(id) as { id: number; saved_at: number; bytes: number; source: string | null }[];
  return [{ id: 0, savedAt: d.modified_at, bytes: d.bytes, source: null, current: true },
    ...rows.map(r => ({ id: r.id, savedAt: r.saved_at, bytes: r.bytes, source: r.source, current: false }))];
}

/** The original of one version, for a download. */
export function versionFile(id: number, vid: number): { path: string; mime: string; name: string; sha: string } | null {
  const d = rowById(id);
  const v = d && db.query("SELECT sha256, mime, orig_path, saved_at FROM doc_version WHERE id = ? AND doc_id = ?").get(vid, id) as { sha256: string; mime: string; orig_path: string; saved_at: number } | null;
  if (!d || !v) return null;
  return { path: join(ORIGINALS, v.orig_path), mime: v.mime, name: `${d.title} (${localDay(v.saved_at, null)}).${d.format}`, sha: v.sha256 };
}

/** An earlier content becomes the current one again. The current one is kept as a version first, so nothing is lost. */
export function restore(owner: number, id: number, vid: number): Saved {
  const d = own(owner, id);
  const v = db.query("SELECT sha256, mime, bytes, orig_path FROM doc_version WHERE id = ? AND doc_id = ?").get(vid, id) as { sha256: string; mime: string; bytes: number; orig_path: string } | null;
  if (!v) throw new HttpError(404, "Diese Version gibt es nicht (mehr).");
  if (v.sha256 === d.sha256) return saved(id);
  keepAsVersion(d, "restore");
  setContent(id, { sha: v.sha256, rel: v.orig_path, bytes: v.bytes, mime: v.mime, at: Math.max(now(), d.modified_at + 1) });
  return saved(id);
}

/** Versions older than KEEP_ALL_MS: only the last of each month stays. Their originals go when nothing points at them. */
export function pruneVersions(at = now()): number {
  const rows = db.query("SELECT id, doc_id, orig_path, sha256, saved_at FROM doc_version WHERE saved_at < ? ORDER BY doc_id, saved_at DESC, id DESC").all(at - KEEP_ALL_MS) as { id: number; doc_id: number; orig_path: string; sha256: string; saved_at: number }[];
  const seen = new Set<string>(), gone: typeof rows = [];
  for (const r of rows) {
    const k = `${r.doc_id}:${localDay(r.saved_at, null).slice(0, 7)}`;
    if (seen.has(k)) gone.push(r); else seen.add(k);
  }
  for (const r of gone) {
    db.query("DELETE FROM doc_version WHERE id = ?").run(r.id);
    dropOriginal(r.orig_path);
    dropDerived(r.sha256);
  }
  return gone.length;
}

/* ---------- new files and copies ---------- */
/** The folder a new file of `owner` goes into: theirs, or the top. */
function ownFolder(owner: number, folderId: unknown): number | null {
  if (folderId == null) return null;
  const f = Number(folderId);
  if (!Number.isInteger(f) || !db.query("SELECT 1 FROM folder WHERE id = ? AND owner_id = ?").get(f, owner)) throw new HttpError(404, "Den Ordner gibt es nicht (mehr).");
  return f;
}
/** True when the folder already has a file of that name (title and format). */
function taken(owner: number, folderId: number | null, name: string): boolean {
  const dot = name.lastIndexOf("."), title = name.slice(0, dot), format = name.slice(dot + 1).toLowerCase();
  return !!db.query(`SELECT 1 FROM doc WHERE owner_id = ? AND folder_id IS ? AND title = ? AND format = ? AND deleted_at IS NULL`).get(owner, folderId, title, format);
}
/** "Bericht.docx", then "Bericht 2.docx": the first name the folder does not have. */
function freeName(owner: number, folderId: number | null, name: string): string {
  const dot = name.lastIndexOf("."), stem = name.slice(0, dot), ext = name.slice(dot);
  let n = name;
  for (let k = 2; taken(owner, folderId, n); k++) n = `${stem} ${k}${ext}`;
  return n;
}
function addFile(owner: number, folderId: number | null, name: string, bytes: Uint8Array, source: string): Saved {
  const dot = name.lastIndexOf("."), format = name.slice(dot + 1).toLowerCase();
  const t = sniffDoc({ size: bytes.length, read: (o, l) => bytes.subarray(o, o + l) }, name);
  if (!t || t.format !== format) throw new HttpError(400, `Das ist keine ${format.toUpperCase()}-Datei.`);
  roomFor(bytes.length);
  const r = ingestDoc({ owner, sha: sha256(bytes), tmp: tmpFile(bytes), bytes: bytes.length, name, mtime: now(), source, deviceId: null, type: t, folderId, fresh: true });
  return saved(r.id);
}
/** A new note with its Markdown, in a folder of your own (null: the top of the Ablage). */
export function addNote(owner: number, folderId: unknown, md: string): number {
  const f = ownFolder(owner, folderId), bytes = new TextEncoder().encode(md);
  roomFor(bytes.length);
  return ingestDoc({ owner, sha: sha256(bytes), tmp: tmpFile(bytes), bytes: bytes.length, name: null, mtime: now(), source: "web", deviceId: null,
    type: { format: "md", kind: "note", mime: "text/markdown" }, folderId: f, fresh: true }).id;
}

/** "Neu": an empty file in a folder of your own, named "Neues Dokument", "Neues Dokument 2" and so on. */
export function newFile(owner: number, format: unknown, folderId: unknown): DocSummary {
  if (!isBlankFormat(format)) throw new HttpError(400, "Diese Art von Datei lässt sich nicht neu anlegen.");
  if (format === "md") return summaryById(owner, addNote(owner, folderId, ""))!;
  const f = ownFolder(owner, folderId);
  const name = freshName(format, n => taken(owner, f, n));
  return summaryById(owner, addFile(owner, f, name, blankFile(format), "web").id)!;
}

/** A new file next to `fromId` (in your own top level when that file is someone else's): "Kopie sichern", "Duplizieren"
 *  (`bytes` left out: the file's own), and "Neu" in the editor (an empty file of another format). The bytes must be what the
 *  name's extension says; a name the folder has gets " 2". */
export function copyFile(owner: number, fromId: number, name: string, bytes?: Uint8Array): Saved {
  const d = rowById(fromId);
  if (!d || d.deleted_at != null) throw new HttpError(404, GONE);
  const clean = name.replace(/[\r\n\t/\\]+/g, " ").trim();
  const dot = clean.lastIndexOf("."), ext = clean.slice(dot + 1).toLowerCase(), title = clean.slice(0, dot).trim().slice(0, 200);
  if (dot <= 0 || !title || !/^[a-z0-9]{1,12}$/.test(ext)) throw new HttpError(400, "Dieser Name geht nicht.");
  if (!bytes && ext !== d.format) throw new HttpError(400, `Der Name muss auf .${d.format} enden.`);
  const folder = d.owner_id === owner ? d.folder_id : null;
  const body = bytes ?? new Uint8Array(readFileSync(join(ORIGINALS, d.orig_path)));
  return addFile(owner, folder, freeName(owner, folder, `${title}.${ext}`), body, "web");
}

/** Umbenennen in the editor: the name without its extension is the title; the extension stays what the file is. */
export function renameFile(owner: number, id: number, name: string) {
  const d = own(owner, id);
  const clean = name.replace(/[\r\n\t]+/g, " ").trim(), dot = clean.lastIndexOf(".");
  if (dot <= 0 || clean.slice(dot + 1).toLowerCase() !== d.format) throw new HttpError(400, `Der Name muss auf .${d.format} enden.`);
  const title = clean.slice(0, dot).trim();
  if (!title || title.length > 200) throw new HttpError(400, "Dieser Name geht nicht.");
  if (title !== d.title && taken(owner, d.folder_id, `${title}.${d.format}`)) throw new HttpError(409, "Diesen Namen gibt es hier schon.");
  rename(owner, id, title);
}

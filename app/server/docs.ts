// Files: documents, sheets, slides, books, audio and the rest (docs/files.md). The row of an upload, the render queue, pages on
// demand, sheets, covers, text, list and detail, rename, soft delete, purge. Scoped by owner_id; nothing here knows HTTP routes.
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { db } from "./db";
import { CsvReader, decodeText, detectDelimiter, MAIL_FORMATS, sheetSvg, SHEET_MAX_COLS, SHEET_MAX_ROWS, sniffKnown, splitName, TEXT_FORMATS, zipRead, type DocType, type ZipEntry } from "./docsniff";
import { bookText, entryMap, parseBook, withSource } from "./epub";
import { titleWords } from "./chunks";
import { DATA, enqueue, ORIGINALS } from "./ingest";
import { fillNote } from "./noterow";
import { afterTitle, isFragmented, PEAKS, peaksOf, SPEECH_MAX_MS, spokenTitle, untitled, writePlayable } from "./recording";
import { HttpError, json, localDay, now, run, runText } from "./util";
import { kindOf } from "../viewer/read/kind";
import { iwaObjects, iwaText } from "./office/iwa";
import { boundedZip, fileBytes as bytesOf } from "./office/sheets";
import { addrText, mailText, readMail } from "../viewer/read/mail";
import type { BookOut, DocDetail, DocKind, DocList, DocPatch, DocSummary, NotePeek, SheetRows, Transcript } from "../shared/types";

const VIPS_ENV = { VIPS_CONCURRENCY: "1" };
const FAILED = "Diese Datei konnte nicht aufbereitet werden.";
const TEXT_CAP = 512 * 1024; // what doc.text keeps for search
const CSV_READ_MAX = 512 << 20; // bytes of a CSV that are read; the rest is cut (truncated)
const MAIL_READ_MAX = 100 << 20; // a mail is read whole, and the server has little memory
const SOFFICE = process.env.MONET_SOFFICE ?? "soffice";
const SOFFICE_MS = 180_000;
const SHEET_MS = 180_000;
const SHEET_CSV_FILTER = "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1";

/* ---------- paths ---------- */
const derivedDir = (sha: string) => join(DATA, "d", sha.slice(0, 2));
/** suffix: ".pdf", "-c.webp", "-p3.webp", "-t3.webp", "-s0.ndjson", "-s0.idx" */
export const derived = (sha: string, suffix: string) => join(derivedDir(sha), `${sha}${suffix}`);
type Row = { id: number; owner_id: number; sha256: string; kind: DocKind; format: string; mime: string; bytes: number; title: string; orig_name: string | null; folder_id: number | null;
  pages: number | null; width: number; height: number; modified_at: number; uploaded_at: number; orig_path: string; state: "pending" | "ok" | "failed"; error: string | null; sheets: string | null; deleted_at: number | null;
  by_name: string | null; album: string | null; track: number | null; duration_ms: number | null; is_text: number; book: string | null;
  note: string | null; titled: number; recorded: number };
export const pdfOf = (d: Pick<Row, "sha256" | "format" | "orig_path">) => d.format === "pdf" ? join(ORIGINALS, d.orig_path) : derived(d.sha256, ".pdf");
function readHeadSync(path: string, max: number): Uint8Array {
  const fd = openSync(path, "r"), b = new Uint8Array(max);
  try { return b.subarray(0, readSync(fd, b, 0, max, 0)); } finally { closeSync(fd); }
}
function place(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  try { renameSync(from, to); } catch (e: any) { if (e.code !== "EXDEV") throw e; copyFileSync(from, to); rmSync(from); }
}

/* ---------- rows ---------- */
export const COLS_DOC_SUMMARY = `d.id, d.owner_id, d.kind, d.format, d.title, d.bytes, d.pages, d.width, d.height, d.modified_at, d.state, d.folder_id, d.by_name, d.album, d.track, d.duration_ms, d.is_text,
  d.peek, d.titled, d.recorded, d.speech_ok, CASE WHEN d.recorded = 1 THEN (SELECT substr(t.text, 1, 400) FROM transcript t WHERE t.ref = 'doc' AND t.ref_id = d.id) END AS said, d.taken_at, d.stack_id, d.stack_rank, (SELECT count(*) FROM doc b WHERE b.stack_id = d.stack_id AND b.deleted_at IS NULL) AS stack_n`;
/** What lists and the timeline show of a stack: its top file only (docs/together.md, "Stacks"). */
export const DOC_TOP = "(d.stack_rank IS NULL OR d.stack_rank = 1)";
export function summary(r: any, viewer?: number): DocSummary {
  const s: DocSummary = { id: r.id, kind: r.kind, title: r.title, format: r.format, bytes: r.bytes, pages: r.pages, w: r.width, h: r.height, modifiedAt: r.modified_at, takenAt: r.taken_at ?? r.modified_at, state: r.state, folderId: r.folder_id };
  if (r.stack_id != null && r.stack_rank === 1 && r.stack_n > 1) s.stack = { count: r.stack_n };
  if (r.by_name) s.by = r.by_name;
  if (r.album) s.album = r.album;
  if (r.track != null) s.track = r.track;
  if (r.duration_ms != null) s.durationMs = r.duration_ms;
  if (r.kind === "other" && r.is_text) s.text = true;
  if (r.kind === "note") s.note = { ...json<Omit<NotePeek, "titled">>(r.peek, { lines: [], done: 0, total: 0, more: 0, photos: [], colors: [] }), titled: !!r.titled };
  if (r.recorded) s.rec = { titled: !!r.titled, peaks: json<{ peaks?: number[] }>(r.peek, {}).peaks ?? [], words: r.titled ? r.said ?? "" : afterTitle(r.said ?? "", r.title),
    heard: r.said ? "ok" : r.speech_ok || r.duration_ms > SPEECH_MAX_MS ? "none" : "wait" };
  if (viewer != null && r.owner_id !== viewer) s.owner = r.owner_id;
  return s;
}
export function summaryById(owner: number, id: number): DocSummary | null {
  const r = db.query(`SELECT ${COLS_DOC_SUMMARY} FROM doc d WHERE d.id = ? AND d.owner_id = ?`).get(id, owner);
  return r ? summary(r) : null;
}
/** The row of a file anywhere in the household (reads); null when there is none. */
export const rowById = (id: number) => db.query("SELECT * FROM doc WHERE id = ?").get(id) as Row | null;

/** The folders from the top down to `folderId` (all of them the owner's). */
export function folderPath(owner: number, folderId: number | null): { id: number; name: string }[] {
  const out: { id: number; name: string }[] = [];
  for (let id = folderId, k = 0; id != null && k < 64; k++) {
    const f = db.query("SELECT id, name, parent_id FROM folder WHERE id = ? AND owner_id = ?").get(id, owner) as { id: number; name: string; parent_id: number | null } | null;
    if (!f) break;
    out.unshift({ id: f.id, name: f.name }); id = f.parent_id;
  }
  return out;
}
export function detail(id: number): Omit<DocDetail, "notes"> | null {
  const r = rowById(id);
  if (!r) return null;
  return { ...summary(r) as Omit<DocSummary, "owner">, owner: r.owner_id, sha256: r.sha256, mime: r.mime, origName: r.orig_name, uploadedAt: r.uploaded_at, error: r.error,
    path: folderPath(r.owner_id, r.folder_id), sheets: json<{ name: string; rows: number; cols: number; truncated: boolean }[]>(r.sheets, []), deletedAt: r.deleted_at,
    transcript: transcriptRow("doc", id),
    labels: (db.query("SELECT label FROM doc_label WHERE doc_id = ? ORDER BY score DESC").all(id) as { label: string }[]).map(x => x.label),
    links: db.query(`SELECT l.kind, l.ref_id AS id, coalesce(p.name, pl.name) AS name FROM doc_link l LEFT JOIN person p ON l.kind = 'person' AND p.id = l.ref_id
      LEFT JOIN place pl ON l.kind = 'place' AND pl.id = l.ref_id WHERE l.doc_id = ? ORDER BY l.kind, name`).all(id) as { kind: "person" | "place"; id: number; name: string }[],
    editable: r.kind !== "note" && editable(r.format), versions: (db.query("SELECT count(*) AS n FROM doc_version WHERE doc_id = ?").get(id) as { n: number }).n };
}
/** The browser's editor (the viewer page, docs/files.md "Editing in the browser") can open and save this format. */
export function editable(format: string): boolean {
  return ["docx", "sheet", "csv", "html", "text", "markdown", "pdf"].includes(kindOf(`x.${format}`));
}
/** The transcript of a video (`item`) or a recording (`doc`), or null while there is none. */
export function transcriptRow(ref: "item" | "doc", id: number): Transcript | null {
  const t = db.query("SELECT lang, segments FROM transcript WHERE ref = ? AND ref_id = ?").get(ref, id) as { lang: string | null; segments: string } | null;
  return t ? { lang: t.lang, segments: json<Transcript["segments"]>(t.segments, []) } : null;
}

/* ---------- list and search ---------- */
/** A safe FTS5 query from free words: every token quoted, the last one a prefix. null when there is no word. */
export function ftsMatch(words: string): string | null {
  const t = (words.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  return t.length ? t.map((w, i) => `"${w}"${i === t.length - 1 ? "*" : ""}`).join(" ") : null;
}
const ids = (n: number[]) => `(${n.map(() => "?").join(",") || "NULL"})`;

export type ListQuery = { kind?: string | null; /** only recordings (docs/recordings.md) */ recorded?: boolean; q?: string | null; cursor?: string | null; limit?: number };
/** Newest modifiedAt first. Cursor: "<modified_at>:<id>"; with q (ordered by rank) "o<offset>". */
export function list(owner: number, q: ListQuery): DocList {
  const limit = Number.isFinite(q.limit) ? Math.max(1, Math.min(200, Math.floor(q.limit!))) : 60;
  if (q.kind && !["doc", "sheet", "slides", "book", "audio", "note"].includes(q.kind)) throw new HttpError(400, "Diese Art von Datei gibt es nicht.");
  const m = ftsMatch(String(q.q ?? "").slice(0, 200));
  const where = ["d.owner_id = ?", "d.deleted_at IS NULL"], args: any[] = [owner];
  if (q.kind) { where.push("d.kind = ?"); args.push(q.kind); }
  if (q.recorded) where.push("d.recorded = 1");
  let rows: any[];
  if (m) {
    const off = /^o(\d+)$/.exec(q.cursor ?? "");
    if (q.cursor && !off) throw new HttpError(400, "Ungültiger Cursor.");
    const o = off ? Number(off[1]) : 0;
    rows = db.query(`SELECT ${COLS_DOC_SUMMARY} FROM doc_fts JOIN doc d ON d.id = doc_fts.rowid WHERE doc_fts MATCH ? AND ${where.join(" AND ")} ORDER BY rank, d.modified_at DESC, d.id DESC LIMIT ? OFFSET ?`)
      .all(m, ...args, limit + 1, o) as any[];
    const more = rows.length > limit;
    return { docs: rows.slice(0, limit).map(r => summary(r)), next: more ? `o${o + limit}` : null };
  }
  where.push(DOC_TOP);
  const c = /^(\d+):(\d+)$/.exec(q.cursor ?? "");
  if (q.cursor && !c) throw new HttpError(400, "Ungültiger Cursor.");
  if (c) { where.push("(d.modified_at, d.id) < (?, ?)"); args.push(Number(c[1]), Number(c[2])); }
  rows = db.query(`SELECT ${COLS_DOC_SUMMARY} FROM doc d WHERE ${where.join(" AND ")} ORDER BY d.modified_at DESC, d.id DESC LIMIT ?`).all(...args, limit + 1) as any[];
  const more = rows.length > limit, page = rows.slice(0, limit);
  return { docs: page.map(r => summary(r)), next: more ? `${page[page.length - 1].modified_at}:${page[page.length - 1].id}` : null };
}
/* ---------- small writes ---------- */
/** The full-text row of one file: title, text, labels (docs/together.md), and the rest: the transcript and the people and
 *  places it names. Rebuilt whenever one of them changes. */
export function reindexDoc(id: number) {
  db.query("DELETE FROM doc_fts WHERE rowid = ?").run(id);
  const d = db.query("SELECT title, text FROM doc WHERE id = ?").get(id) as { title: string; text: string | null } | null;
  if (!d) return;
  const labels = (db.query("SELECT label FROM doc_label WHERE doc_id = ? ORDER BY score DESC").all(id) as { label: string }[]).map(r => r.label).join(" ");
  const spoken = (db.query("SELECT text FROM transcript WHERE ref = 'doc' AND ref_id = ?").get(id) as { text: string } | null)?.text ?? "";
  const named = (db.query(`SELECT coalesce(p.name, pl.name) AS name FROM doc_link l LEFT JOIN person p ON l.kind = 'person' AND p.id = l.ref_id
    LEFT JOIN place pl ON l.kind = 'place' AND pl.id = l.ref_id WHERE l.doc_id = ?`).all(id) as { name: string | null }[]).map(r => r.name).filter(Boolean).join(" ");
  db.query("INSERT INTO doc_fts (rowid, title, text, labels, extra) VALUES (?, ?, ?, ?, ?)").run(id, titleWords(d.title), d.text ?? "", labels, `${spoken} ${named}`.trim());
}
/** Called with the id of every file that was rendered (server/together.ts hangs its steps here: date, stack, links, vectors). */
export const rendered: ((id: number) => void | Promise<void>)[] = [];
export function rename(owner: number, id: number, title: unknown): DocSummary {
  const t = String(title ?? "").replace(/[\r\n\t]+/g, " ").trim();
  if (!t) throw new HttpError(400, "Der Titel fehlt.");
  if (t.length > 200) throw new HttpError(400, "Der Titel ist zu lang (höchstens 200 Zeichen).");
  const r = db.query("UPDATE doc SET title = ?, titled = 1 WHERE id = ? AND owner_id = ? RETURNING text").get(t, id, owner) as { text: string | null } | null;
  if (!r) throw new HttpError(404, "Das gibt es nicht (mehr).");
  reindexDoc(id);
  return summaryById(owner, id)!;
}
/** What was said in a recording became known, or its own title was taken away: the title follows, unless somebody gave one. */
export function retitle(id: number) {
  const r = db.query("SELECT d.modified_at, t.text FROM doc d LEFT JOIN transcript t ON t.ref = 'doc' AND t.ref_id = d.id WHERE d.id = ? AND d.recorded = 1 AND d.titled = 0").get(id) as { modified_at: number; text: string | null } | null;
  if (r) db.query("UPDATE doc SET title = ? WHERE id = ?").run(spokenTitle(r.text ?? "") || untitled(r.modified_at), id);
}
/** PATCH of a file: its title, and whether an audio file counts as a recording (a voice memo that was imported). */
export function patch(owner: number, id: number, b: DocPatch): DocSummary {
  const d = rowById(id);
  if (!d || d.owner_id !== owner) throw new HttpError(404, "Das gibt es nicht (mehr).");
  if (b.recorded !== undefined) {
    if (d.kind !== "audio") throw new HttpError(400, "Nur Audiodateien können Aufnahmen sein.");
    db.query("UPDATE doc SET recorded = ? WHERE id = ?").run(b.recorded ? 1 : 0, id);
    // its line is measured on the first time; until then the card shows none
    if (b.recorded && !d.recorded && d.state === "ok") void enqueue(() => measure(id)).catch(e => {
      console.error(`peaks of doc ${id}:`, (e as Error).message);
      db.query("UPDATE doc SET peek = ? WHERE id = ?").run(FLAT, id); // a flat line, so no page waits for it
    });
  }
  if (b.title === null) {
    if (!rowById(id)!.recorded) throw new HttpError(400, "Der Titel fehlt.");
    db.query("UPDATE doc SET titled = 0 WHERE id = ?").run(id); retitle(id); reindexDoc(id);
  } else if (b.title !== undefined) return rename(owner, id, b.title);
  return summaryById(owner, id)!;
}
export function softDelete(owner: number, id: number, restore = false) {
  if (!db.query("UPDATE doc SET deleted_at = ? WHERE id = ? AND owner_id = ?").run(restore ? null : now(), id, owner).changes) throw new HttpError(404, "Das gibt es nicht (mehr).");
}
/** Files deleted more than `olderThanMs` ago go for good: original, derived files, rows. Files another row still uses stay. */
export function purgeDocs(olderThanMs = 30 * 86400_000): number {
  const rows = db.query("SELECT id, sha256, orig_path FROM doc WHERE deleted_at IS NOT NULL AND deleted_at < ?").all(now() - olderThanMs) as { id: number; sha256: string; orig_path: string }[];
  for (const r of rows) {
    // its versions go with it: rows first, so the checks below no longer count them
    const old = db.query("DELETE FROM doc_version WHERE doc_id = ? RETURNING orig_path").all(r.id) as { orig_path: string }[];
    for (const p of new Set([r.orig_path, ...old.map(o => o.orig_path)])) dropOriginal(p, r.id);
    dropDerived(r.sha256, r.id);
    db.query("DELETE FROM doc_fts WHERE rowid = ?").run(r.id);
    db.query("DELETE FROM transcript WHERE ref = 'doc' AND ref_id = ?").run(r.id);
    db.query("DELETE FROM doc WHERE id = ?").run(r.id);
  }
  return rows.length;
}

/** An original goes when no file (other than `except`) and no version still points at it. */
export function dropOriginal(rel: string, except = 0) {
  if (db.query("SELECT 1 FROM doc WHERE orig_path = ? AND id != ?").get(rel, except) || db.query("SELECT 1 FROM doc_version WHERE orig_path = ?").get(rel)) return;
  rmSync(join(ORIGINALS, rel), { force: true });
}
/** What was made from a content (pages, cover, sheets) goes when no file (other than `except`) shows that content now. */
export function dropDerived(sha: string, except = 0) {
  if (db.query("SELECT 1 FROM doc WHERE sha256 = ? AND id != ?").get(sha, except)) return;
  let names: string[] = [];
  try { names = readdirSync(derivedDir(sha)); } catch { return; /* never rendered */ }
  for (const f of names) if (f.startsWith(sha + ".") || f.startsWith(sha + "-")) rmSync(join(derivedDir(sha), f), { force: true });
}

/* ---------- ingest: the row and the original ---------- */
export type DocIn = { owner: number; sha: string; tmp: string; bytes: number; name: string | null; mtime: number | null; source: string; deviceId: number | null; type: DocType;
  /** undefined: the client named no folder; null: the top of the Ablage */
  folderId: number | null | undefined;
  /** spoken into Monet just now (docs/recordings.md) */
  recorded?: boolean;
  /** a new file of its own even when the library has these bytes already ("Neu", a copy saved from the editor) */
  fresh?: boolean };
/** The upload is verified and sniffed: store the original, insert the row (pending) and queue the render. A known file keeps its
 *  row and goes into the folder only if it had none. */
export function ingestDoc(i: DocIn): { id: number; duplicate: boolean } {
  const have = i.fresh ? null : db.query("SELECT id, folder_id FROM doc WHERE owner_id = ? AND sha256 = ?").get(i.owner, i.sha) as { id: number; folder_id: number | null } | null;
  if (have) {
    rmSync(i.tmp, { force: true });
    if (i.folderId != null && have.folder_id == null) db.query("UPDATE doc SET folder_id = ? WHERE id = ?").run(i.folderId, have.id);
    return { id: have.id, duplicate: true };
  }
  const uploadedAt = now(), rel = storeOriginal(i.tmp, i.sha, i.type.format, uploadedAt), dest = join(ORIGINALS, rel);
  // a mtime in the future or before 1990 is a broken clock, not a date (as chooseDate treats it)
  const modified = i.mtime && i.mtime > 631152000_000 && i.mtime < uploadedAt + 86400_000 ? i.mtime : uploadedAt;
  const name = i.name ? basename(i.name).slice(0, 200) : null, title = splitName(i.name).title.slice(0, 200);
  // 'other' files need no rendering: ok at once, a text file brings its text for search
  const note = i.type.kind === "note", other = i.type.kind === "other", isText = other && !!i.type.isText;
  const text = isText ? decodeText(readHeadSync(dest, TEXT_CAP)).slice(0, TEXT_CAP) : null;
  const row = db.query(`INSERT INTO doc (owner_id, sha256, kind, format, mime, bytes, title, orig_name, folder_id, modified_at, uploaded_at, source, device_id, orig_path, state, is_text, text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(i.owner, i.sha, i.type.kind, i.type.format, i.type.mime, i.bytes, title, name, i.folderId ?? null, modified, uploadedAt, i.source, i.deviceId, rel, other || note ? "ok" : "pending", isText ? 1 : 0, text) as { id: number };
  if (note) {
    // a note stands on the day it was begun, among the photos of that day
    db.query("UPDATE doc SET titled = 0, taken_at = ?, taken_src = 'upload', day = ? WHERE id = ?").run(uploadedAt, localDay(uploadedAt, null), row.id);
    fillNote(row.id, readFileSync(dest, "utf8"));
  }
  if (i.recorded) { db.query("UPDATE doc SET recorded = 1, titled = 0 WHERE id = ?").run(row.id); retitle(row.id); }
  reindexDoc(row.id);
  if (note) { settleNote(row.id); return { id: row.id, duplicate: false }; }
  if (!other) queueRender(row.id); else void afterRender(row.id);
  return { id: row.id, duplicate: false };
}

/** The original of a new content goes to docs/<yyyy>/<mm>/<sha>.<format>; its path relative to ORIGINALS. One that is there
 *  already stays as it is (an original is never overwritten) and `tmp` goes. */
export function storeOriginal(tmp: string, sha: string, format: string, at: number): string {
  const day = localDay(at, null), rel = `docs/${day.slice(0, 4)}/${day.slice(5, 7)}/${sha}.${format}`, dest = join(ORIGINALS, rel);
  if (existsSync(dest)) rmSync(tmp, { force: true }); else { mkdirSync(dirname(dest), { recursive: true }); place(tmp, dest); }
  return rel;
}

/** A file's content is now another one (a version saved or restored, docs/files.md "Versions"): the row points at it, what was
 *  made from the old content is out of date (text, pages, vectors, words), and it is rendered again like a new upload. */
export function setContent(id: number, c: { sha: string; rel: string; bytes: number; mime: string; at: number }) {
  const d = rowById(id);
  if (!d) throw new HttpError(404, "Das gibt es nicht (mehr).");
  if (d.kind === "note") {
    db.query("UPDATE doc SET sha256 = ?, orig_path = ?, bytes = ?, modified_at = ? WHERE id = ?").run(c.sha, c.rel, c.bytes, c.at, id);
    fillNote(id, readFileSync(join(ORIGINALS, c.rel), "utf8"));
    reindexDoc(id); settleNote(id);
    return;
  }
  const other = d.kind === "other", isText = other && !!d.is_text;
  const text = isText ? decodeText(readHeadSync(join(ORIGINALS, c.rel), TEXT_CAP)).slice(0, TEXT_CAP) : null;
  db.transaction(() => {
    db.query(`UPDATE doc SET sha256 = ?, orig_path = ?, bytes = ?, mime = ?, modified_at = ?, state = ?, error = NULL, text = ?, vec_ok = 0, words_ok = 0 WHERE id = ?`)
      .run(c.sha, c.rel, c.bytes, c.mime, c.at, other ? "ok" : "pending", text, id);
    db.query("DELETE FROM doc_vec WHERE doc_id = ?").run(id);
  })();
  reindexDoc(id);
  if (d.sha256 !== c.sha) dropDerived(d.sha256);
  if (!other) queueRender(id); else void afterRender(id);
}

/* ---------- rendering ---------- */
const queueRender = (id: number) => { void enqueue(() => renderDoc(id)).catch(() => {}); };

/** Startup: render what is still pending, one at a time, so a photo ingest can slip in between. Leftover work dirs go. */
export async function sweepDocs(): Promise<number> {
  try { for (const f of readdirSync(join(DATA, "up"))) if (f.startsWith("doc-")) rmSync(join(DATA, "up", f), { recursive: true, force: true }); } catch { /* no up dir yet */ }
  // sheets from before the NDJSON storage have no -s0.ndjson: they are rendered again (renderSheet drops the old .json files)
  for (const r of db.query("SELECT id, sha256 FROM doc WHERE kind = 'sheet' AND state = 'ok'").all() as { id: number; sha256: string }[])
    if (!existsSync(derived(r.sha256, "-s0.ndjson"))) db.query("UPDATE doc SET state = 'pending' WHERE id = ?").run(r.id);
  // mails from before Monet read them were kept as 'other': they become documents
  for (const r of db.query(`SELECT id, orig_path, format FROM doc WHERE kind = 'other' AND format IN (${[...MAIL_FORMATS].map(f => `'${f}'`).join(",")})`).all() as { id: number; orig_path: string; format: string }[]) {
    let t: DocType | null = null;
    try { t = withSource(join(ORIGINALS, r.orig_path), src => sniffKnown(src, `x.${r.format}`)); } catch { /* the original is gone: nothing to read */ }
    if (t) db.query("UPDATE doc SET kind = ?, mime = ?, is_text = 0, state = 'pending', vec_ok = 0, words_ok = 0 WHERE id = ?").run(t.kind, t.mime, r.id);
  }
  const list = (db.query("SELECT id FROM doc WHERE state = 'pending' ORDER BY id").all() as { id: number }[]).map(r => r.id);
  for (const id of list) { try { await enqueue(() => renderDoc(id)); } catch (e) { console.error(`sweep doc ${id}:`, (e as Error).message); } }
  return list.length;
}

const loDir = () => resolve(DATA, "lo");
/** One soffice run. A timeout kills the whole program, not only the wrapper script, or the next job would wait for it. */
async function soffice(args: string[]): Promise<string> {
  try {
    return await runText([SOFFICE, `-env:UserInstallation=${Bun.pathToFileURL(loDir()).href}`, "--headless", "--norestore", ...args], SOFFICE_MS, { HOME: process.env.HOME ?? resolve(DATA) });
  } catch (e) {
    if (/timeout/.test((e as Error).message)) {
      const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await run(["pkill", "-9", "-f", `UserInstallation=.*${esc(loDir())}`], 10_000).catch(() => {});
      // the program itself, wherever MONET_SOFFICE points (soffice.bin lives beside the wrapper)
      if (isAbsolute(SOFFICE)) { let bin = SOFFICE; try { bin = realpathSync(SOFFICE); } catch { /* as given */ } await run(["pkill", "-9", "-f", esc(dirname(bin)) + "/"], 10_000).catch(() => {}); }
    }
    throw e;
  }
}
const vipsInt = async (field: string, file: string) => Number((await runText(["vipsheader", "-f", field, file], 30_000, VIPS_ENV)).trim());
async function vipsWebp(input: string, out: string, size: string, q = 80) {
  mkdirSync(dirname(out), { recursive: true });
  const tmp = out.replace(/\.webp$/, ".part.webp");
  await run(["vipsthumbnail", input, "-s", size, "-o", `${tmp}[Q=${q},strip]`], 120_000, VIPS_ENV);
  renameSync(tmp, out);
}
async function readHead(path: string, max: number): Promise<Uint8Array> { return new Uint8Array(await Bun.file(path).slice(0, max).arrayBuffer()); }

type Rendered = { kind: DocKind; pages: number | null; w: number; h: number; text: string | null; sheets: string | null;
  by?: string | null; album?: string | null; track?: number | null; durationMs?: number | null; book?: string | null;
  /** a title from the file's own tags; it replaces the title only when the file still carries the title its name gave it */
  title?: string | null };

/** Everything for one pending file (docs/files.md, "Rendering"). A failure marks the row failed; the original stays. */
export async function renderDoc(id: number) {
  const d = rowById(id);
  if (!d || d.state !== "pending") return;
  const work = join(DATA, "up", `doc-${d.sha256}-${id}`);
  try {
    mkdirSync(work, { recursive: true });
    const r = d.kind === "sheet" ? await renderSheet(d, work) : d.kind === "book" ? await renderBook(d, work) : d.kind === "audio" ? await renderAudio(d, work)
      : d.kind === "other" ? { kind: "other", pages: null, w: 0, h: 0, text: null, sheets: null } satisfies Rendered : await renderPages(d, work);
    const named = splitName(d.orig_name).title, tag = r.title?.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) || null;
    db.query(`UPDATE doc SET state = 'ok', error = NULL, kind = ?, pages = ?, width = ?, height = ?, text = ?, sheets = ?, by_name = ?, album = ?, track = ?, duration_ms = ?, book = ?,
      title = CASE WHEN ? IS NOT NULL AND title = ? THEN ? ELSE title END WHERE id = ? AND sha256 = ?`)
      .run(r.kind, r.pages, r.w, r.h, r.text, r.sheets, r.by ?? null, r.album ?? null, r.track ?? null, r.durationMs ?? null, r.book ?? null, tag, named, tag, id, d.sha256);
    // (sha256: a version saved while this one was rendered is newer; its own render, queued behind this one, fills the row)
    // the title is read again: a rename while the file was being rendered must not be undone in the search index
    reindexDoc(id);
  } catch (e) {
    console.error(`render doc ${id} (${d.title}.${d.format}):`, (e as Error).message);
    db.query("UPDATE doc SET state = 'failed', error = ? WHERE id = ? AND sha256 = ?").run(FAILED, id, d.sha256);
  } finally { rmSync(work, { recursive: true, force: true }); }
  await afterRender(id);
}
/** A note is saved every other second while it is written: its links, its vectors and the rest that hangs on a render
 *  follow once it has been left alone for a moment. */
const SETTLE_MS = Number(process.env.MONET_NOTE_SETTLE_MS ?? 5000);
const settling = new Map<number, Timer>();
function settleNote(id: number) {
  clearTimeout(settling.get(id));
  settling.set(id, setTimeout(() => { settling.delete(id); void afterRender(id); }, SETTLE_MS));
}
/** At start: files that a migration turned into notes are read in, and what was rendered of them goes. */
export function sweepNotes(): number {
  const rows = db.query("SELECT id, sha256, orig_path FROM doc WHERE kind = 'note' AND note IS NULL").all() as { id: number; sha256: string; orig_path: string }[];
  for (const r of rows) {
    const path = join(ORIGINALS, r.orig_path);
    if (!existsSync(path)) { console.error(`note ${r.id}: its original is gone`); continue; }
    fillNote(r.id, readFileSync(path, "utf8")); reindexDoc(r.id); dropDerived(r.sha256, r.id);
  }
  return rows.length;
}
async function afterRender(id: number) {
  for (const f of rendered) { try { await f(id); } catch (e) { console.error(`after render of doc ${id}:`, (e as Error).message); } }
}

async function renderPages(d: Row, work: string): Promise<Rendered> {
  mkdirSync(derivedDir(d.sha256), { recursive: true });
  const orig = join(ORIGINALS, d.orig_path);
  let text: string | null = null, pdf = orig, by: string | null = null;
  if (d.format !== "pdf") {
    let src = join(work, `${d.sha256}.${d.format}`);
    if (TEXT_FORMATS.has(d.format) || MAIL_FORMATS.has(d.format)) {
      // plain text is decoded here (UTF-8 or windows-1252) and handed over as UTF-8 with a BOM, which soffice reads for sure;
      // of a mail that is its head and its words (its HTML stays out of soffice, which would fetch the pictures it names)
      if (MAIL_FORMATS.has(d.format)) {
        if (d.bytes > MAIL_READ_MAX) throw new Error(`mail of ${d.bytes} bytes`);
        const m = readMail(new Uint8Array(await Bun.file(orig).arrayBuffer()));
        text = mailText(m).slice(0, 4 << 20); by = m.from ? m.from.name || addrText(m.from) : null;
      } else text = decodeText(await readHead(orig, 4 << 20));
      src = join(work, `${d.sha256}.txt`);
      await Bun.write(src, "﻿" + text);
    } else symlinkSync(resolve(orig), src); // soffice needs the real extension
    const out = join(work, `${d.sha256}.pdf`);
    try {
      await soffice(["--convert-to", "pdf", "--outdir", work, src]);
      if (!existsSync(out)) throw new Error("soffice wrote no pdf");
    } catch (e) {
      // Pages and Keynote change faster than soffice reads them
      const shown = d.format === "pages" || d.format === "key" ? await renderPreview(d, work) : null;
      if (!shown) throw e;
      return shown;
    }
    pdf = derived(d.sha256, ".pdf");
    place(out, pdf);
  }
  const pages = await vipsInt("n-pages", pdf), w = await vipsInt("width", pdf), h = await vipsInt("height", pdf);
  if (!(pages >= 1) || !(w > 0) || !(h > 0)) throw new Error(`pdf has ${pages} pages, ${w}x${h}`);
  await vipsWebp(`${pdf}[page=0]`, derived(d.sha256, "-c.webp"), "480x");
  if (text == null) {
    // search text is a help: a missing pdftotext or a pdf without text does not fail the file
    try { text = new TextDecoder().decode(await run(["pdftotext", "-l", "200", "-enc", "UTF-8", pdf, "-"], 60_000)); } catch (e) { console.error(`pdftotext ${d.id}:`, (e as Error).message); }
  }
  // the kind of a PDF is fixed after the first page is known: wider than tall is a presentation
  return { kind: d.format === "pdf" ? (w > h ? "slides" : "doc") : d.kind, pages, w, h, text: text == null ? null : text.slice(0, TEXT_CAP), sheets: null, by };
}

/** A Pages or Keynote file as the one picture and the words inside it (server/office/iwa.ts). null: it has no picture. */
async function renderPreview(d: Row, work: string): Promise<Rendered | null> {
  const zip = await boundedZip(await bytesOf(join(ORIGINALS, d.orig_path)));
  const name = ["preview.jpg", "QuickLook/Thumbnail.jpg", "preview-web.jpg"].find(n => (zip.entries.get(n)?.size ?? Infinity) < 32 << 20);
  const picture = name && await zip.bytes(name);
  if (!picture) return null;
  const file = join(work, "preview.jpg");
  await Bun.write(file, picture);
  await vipsWebp(file, derived(d.sha256, "-c.webp"), "480x>");
  await vipsWebp(file, derived(d.sha256, "-p1.webp"), "1600x>");
  await vipsWebp(file, derived(d.sha256, "-t1.webp"), "320x>");
  let text: string | null = null;
  try { text = iwaText(await iwaObjects(zip), TEXT_CAP) || null; } catch (e) { console.error(`text of doc ${d.id}:`, (e as Error).message); }
  return { kind: d.kind, pages: 1, w: await vipsInt("width", derived(d.sha256, "-p1.webp")), h: await vipsInt("height", derived(d.sha256, "-p1.webp")), text, sheets: null };
}

/** The webp cover of a picture file (480 px wide) and its size; null when the picture cannot be read (the file is complete without a cover). */
async function coverFrom(d: Row, picture: string): Promise<{ w: number; h: number } | null> {
  try {
    const out = derived(d.sha256, "-c.webp");
    await vipsWebp(picture, out, "480x>"); // never enlarged
    return { w: await vipsInt("width", out), h: await vipsInt("height", out) };
  } catch (e) { console.error(`cover of doc ${d.id}:`, (e as Error).message); return null; }
}

async function renderBook(d: Row, work: string): Promise<Rendered> {
  mkdirSync(derivedDir(d.sha256), { recursive: true });
  const r = withSource(join(ORIGINALS, d.orig_path), src => {
    const map = entryMap(src), book = map && parseBook(src, map);
    if (!map || !book) return null;
    const ce = book.cover ? map.get(book.cover) : undefined;
    return { book, text: bookText(src, map, book.spine.map(s => s.href), TEXT_CAP), cover: ce ? zipRead(src, ce) : null };
  });
  if (!r) throw new Error("not a readable epub");
  let size: { w: number; h: number } | null = null;
  if (r.cover) {
    const pic = join(work, "cover" + (/\.[A-Za-z0-9]{1,5}$/.exec(r.book.cover!)?.[0] ?? ""));
    await Bun.write(pic, r.cover);
    size = await coverFrom(d, pic);
  }
  // no cover: 0 x 0, so the client draws one instead of asking for a picture that is not there
  return { kind: "book", pages: r.book.spine.length, w: size?.w ?? 0, h: size?.h ?? 0, text: r.text, sheets: null, by: r.book.by, title: r.book.name,
    book: JSON.stringify({ spine: r.book.spine, toc: r.book.toc }) };
}

const COVER_EXT: Record<string, string> = { mjpeg: "jpg", png: "png", bmp: "bmp", gif: "gif", webp: "webp", tiff: "tif" };
async function renderAudio(d: Row, work: string): Promise<Rendered> {
  mkdirSync(derivedDir(d.sha256), { recursive: true });
  const orig = join(ORIGINALS, d.orig_path);
  const probe = JSON.parse(await runText(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", orig], 60_000));
  const streams: any[] = probe.streams ?? [], audio = streams.filter(s => s.codec_type === "audio");
  if (!audio.length) throw new Error("no audio stream");
  // tag keys come in any case (ID3 "TITLE", Vorbis "title", MP4 "Title"); the container's tags first, then the audio streams'
  const tags: Record<string, string> = {};
  for (const t of [probe.format?.tags, ...audio.map(s => s.tags)]) for (const [k, v] of Object.entries(t ?? {})) {
    const key = k.toLowerCase();
    if (typeof v === "string" && v.trim() && !(key in tags)) tags[key] = v.trim();
  }
  const secs = Number(probe.format?.duration ?? audio[0].duration);
  const track = parseInt(tags.track ?? tags.tracknumber ?? "", 10); // "3/12" is track 3
  let size: { w: number; h: number } | null = null;
  const pic = streams.find(s => s.codec_type === "video" && COVER_EXT[s.codec_name]);
  if (pic) {
    const img = join(work, `cover.${COVER_EXT[pic.codec_name]}`);
    try {
      await run(["ffmpeg", "-v", "error", "-y", "-i", orig, "-an", "-c:v", "copy", "-frames:v", "1", "-update", "1", img], 60_000);
      size = await coverFrom(d, img);
    } catch (e) { console.error(`cover art of doc ${d.id}:`, (e as Error).message); }
  }
  const durationMs = secs > 0 && Number.isFinite(secs) ? Math.round(secs * 1000) : null;
  if (d.recorded) return { kind: "audio", pages: null, w: 0, h: 0, sheets: null, text: null, durationMs: await readRecording(d, work, audio[0].codec_name, durationMs) };
  const artist = tags.artist ?? tags.album_artist ?? tags.albumartist ?? null;
  return { kind: "audio", pages: null, w: size?.w ?? 0, h: size?.h ?? 0, sheets: null, title: tags.title ?? null, by: artist, album: tags.album ?? null,
    track: Number.isInteger(track) && track > 0 ? track : null, durationMs,
    text: [tags.title, artist, tags.album].filter(Boolean).join(" ").slice(0, TEXT_CAP) || null };
}

/** A recording: the copy that can be sought, where the original is a stream, and the line of its loudness. Returns its length. */
async function readRecording(d: Row, work: string, codec: string, durationMs: number | null): Promise<number | null> {
  const orig = join(ORIGINALS, d.orig_path);
  if (d.format === "weba" || d.format === "aac" || (d.format === "m4a" && isFragmented(orig))) {
    const tmp = join(work, "play.m4a"), out = derived(d.sha256, "-play.m4a");
    await writePlayable(orig, tmp, codec);
    place(tmp, out);
    // a stream does not know how long it is; its copy does
    const s = Number((await runText(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], 60_000)).trim());
    if (s > 0) durationMs = Math.round(s * 1000);
  }
  if (!durationMs) throw new Error("the recording is empty");
  db.query("UPDATE doc SET duration_ms = ? WHERE id = ?").run(durationMs, d.id);
  await measure(d.id);
  return durationMs;
}
const FLAT = JSON.stringify({ peaks: Array(PEAKS).fill(0) });
async function measure(id: number) {
  const d = rowById(id);
  if (!d) return;
  const peek = d.duration_ms ? JSON.stringify({ peaks: await peaksOf(playOf(d).path, d.duration_ms) }) : FLAT;
  db.query("UPDATE doc SET peek = ? WHERE id = ?").run(peek, id);
}
/** The file that plays: a recording's own copy when it has one, else the original. */
export function playOf(d: Pick<Row, "sha256" | "format" | "mime" | "orig_path">): { path: string; mime: string; ext: string; tag: string } {
  const copy = derived(d.sha256, "-play.m4a");
  return existsSync(copy) ? { path: copy, mime: "audio/mp4", ext: "m4a", tag: `${d.sha256}-play` } : { path: join(ORIGINALS, d.orig_path), mime: d.mime, ext: d.format, tag: `${d.sha256}-o` };
}

/* ---------- sheets: NDJSON on disk ---------- */
const IDX_STEP = 256; // the .idx file holds the byte offset of every 256th row
/** Writes one sheet as `<sha>-s<i>.ndjson` (a JSON array per row, trailing empty cells cut) and `.idx` (float64 LE offsets), row by row:
 *  the grid is never in memory. Padding to `cols` happens when a window is read. */
class SheetOut {
  rows = 0; cols = 0; truncated = false; head: string[][] = []; parts: string[] = [];
  private fd: number; private buf = ""; private off = 0; private empty = 0; private idx: number[] = []; private textSize = 0;
  constructor(private path: string) { this.fd = openSync(path + ".part", "w"); }
  private line(s: string) {
    if (this.rows % IDX_STEP === 0) this.idx.push(this.off + Buffer.byteLength(this.buf));
    this.buf += s + "\n"; this.rows++;
    if (this.buf.length > 1 << 20) this.flush();
  }
  private flush() { writeSync(this.fd, this.buf); this.off += Buffer.byteLength(this.buf); this.buf = ""; }
  /** one parsed row; false: nothing more is wanted */
  add(raw: string[]): boolean {
    let w = raw.length;
    while (w > 0 && raw[w - 1] === "") w--;
    if (this.rows + this.empty >= SHEET_MAX_ROWS) { if (w > 0) { this.truncated = true; return false; } return true; }
    if (w === 0) { this.empty++; return true; } // trailing empty rows are dropped: they are written only when a full one follows
    if (w > SHEET_MAX_COLS) { this.truncated = true; w = SHEET_MAX_COLS; }
    const row = w < raw.length ? raw.slice(0, w) : raw;
    for (; this.empty > 0; this.empty--) { if (this.rows < 10) this.head.push([]); this.line("[]"); }
    if (w > this.cols) this.cols = w;
    if (this.rows < 10) this.head.push(row);
    for (const c of row) if (c && this.textSize < TEXT_CAP) { this.parts.push(c); this.textSize += c.length + 1; }
    this.line(JSON.stringify(row));
    return true;
  }
  /** closes the files; the sheet is only there under its real names from now on */
  done() {
    this.flush(); closeSync(this.fd);
    writeFileSync(this.path.replace(/\.ndjson$/, ".idx.part"), new Uint8Array(new Float64Array(this.idx).buffer));
    renameSync(this.path.replace(/\.ndjson$/, ".idx.part"), this.path.replace(/\.ndjson$/, ".idx"));
    renameSync(this.path + ".part", this.path);
  }
  abort() { try { closeSync(this.fd); } catch { /* closed */ } rmSync(this.path + ".part", { force: true }); }
}

/** One CSV file into `out`, in 1 MiB pieces: valid UTF-8 as a whole is read as UTF-8, else as windows-1252. */
async function csvToSheet(path: string, out: SheetOut, delim: string | null, format: string) {
  const f = Bun.file(path), size = Math.min(f.size, CSV_READ_MAX), CH = 1 << 20;
  if (f.size > CSV_READ_MAX) out.truncated = true;
  const piece = async (o: number) => new Uint8Array(await f.slice(o, Math.min(o + CH, size)).arrayBuffer());
  let utf8 = true;
  try { const v = new TextDecoder("utf-8", { fatal: true }); for (let o = 0; o < size; o += CH) v.decode(await piece(o), { stream: true }); } catch { utf8 = false; }
  const dec = new TextDecoder(utf8 ? "utf-8" : "windows-1252");
  let reader: CsvReader | null = null;
  for (let o = 0; o < size && !reader?.stopped; o += CH) {
    const text = dec.decode(await piece(o), { stream: true });
    reader ??= new CsvReader(delim ?? detectDelimiter(text, format), r => out.add(r));
    reader.feed(text);
    Bun.gc(true); // the rows of the piece are garbage by now: a collector left alone let them pile up to 100 MB per 4 MiB
  }
  reader?.end();
}

/** One CSV per sheet by LibreOffice: "Writing sheet <name> -> <path>" on stdout, in the order of the workbook. */
async function sofficeSheets(d: Row, orig: string, work: string): Promise<{ name: string; path: string }[]> {
  const src = join(work, `${d.sha256}.${d.format}`), out = join(work, "lo-csv");
  mkdirSync(out);
  symlinkSync(resolve(orig), src);
  const log = await soffice(["--convert-to", SHEET_CSV_FILTER, "--outdir", out, src]);
  let files = log.split(/\r?\n/).flatMap(l => {
    const k = l.startsWith("Writing sheet ") ? l.lastIndexOf(" -> ") : -1;
    return k >= 0 ? [{ name: l.slice("Writing sheet ".length, k), path: l.slice(k + 4).trim() }] : [];
  });
  if (!files.length) files = readdirSync(out).filter(f => f.endsWith(".csv")).sort().map(f => ({ name: f.replace(/\.csv$/, ""), path: join(out, f) }));
  if (!files.length || files.some(f => !existsSync(f.path))) throw new Error("soffice wrote no csv");
  return files.slice(0, 100);
}

async function renderSheet(d: Row, work: string): Promise<Rendered> {
  mkdirSync(derivedDir(d.sha256), { recursive: true });
  const orig = join(ORIGINALS, d.orig_path);
  const sources: { name: string; path: string; delim: string | null }[] = [];
  if (d.format === "csv" || d.format === "tsv") sources.push({ name: "Tabelle 1", path: orig, delim: null });
  else {
    // Monet reads spreadsheets itself, in a process of its own (server/office/sheets.ts); what it cannot, soffice does
    const out = join(work, "csv");
    mkdirSync(out);
    const main = Bun.main.includes("$bunfs") ? [process.execPath] : [process.execPath, join(import.meta.dir, "main.ts")];
    let files: { name: string; path: string }[];
    try { files = JSON.parse(await runText([...main, "sheets-read", d.format, resolve(orig), out], SHEET_MS)); }
    catch (e) {
      console.error(`sheets of doc ${d.id}, handed to soffice:`, (e as Error).message);
      files = await sofficeSheets(d, orig, work);
    }
    for (const f of files) sources.push({ name: f.name || "Tabelle", path: f.path, delim: "," });
  }
  const outs: SheetOut[] = [], parts: string[] = [];
  let size = 0;
  try {
    for (let i = 0; i < sources.length; i++) {
      const o = new SheetOut(derived(d.sha256, `-s${i}.ndjson`));
      outs.push(o);
      await csvToSheet(sources[i].path, o, sources[i].delim, d.format);
      o.done();
      for (const c of o.parts) if (size < TEXT_CAP) { parts.push(c); size += c.length + 1; }
      o.parts = [];
    }
  } catch (e) { for (const o of outs) o.abort(); throw e; }
  // sheets made before the NDJSON storage left -s<i>.json files
  for (const f of readdirSync(derivedDir(d.sha256))) if (f.startsWith(d.sha256 + "-s") && f.endsWith(".json")) rmSync(join(derivedDir(d.sha256), f), { force: true });
  // the cover is a nicety: without svg support in libvips the sheet is still complete
  try {
    const svg = join(work, "cover.svg");
    await Bun.write(svg, sheetSvg(outs[0].head));
    await vipsWebp(svg, derived(d.sha256, "-c.webp"), "480x");
  } catch (e) { console.error(`cover of sheet ${d.id}:`, (e as Error).message); }
  return { kind: "sheet", pages: null, w: 4, h: 3, text: parts.join(" ").slice(0, TEXT_CAP),
    sheets: JSON.stringify(outs.map((o, i) => ({ name: sources[i].name, rows: o.rows, cols: o.cols, truncated: o.truncated }))) };
}

/* ---------- pages on demand ---------- */
const inflight = new Map<string, Promise<string | null>>();
/** The webp of page `n` (1-based): `p` 1600 px wide, `t` 320. Made when first asked for, one at a time, and two requests for the
 *  same page render it once. null: no such page (or none can be made). */
export async function pageFile(d: Row, k: "p" | "t", n: number): Promise<string | null> {
  if (d.state !== "ok" || d.kind === "sheet" || !d.pages || !Number.isInteger(n) || n < 1 || n > d.pages) return null;
  const out = derived(d.sha256, `-${k}${n}.webp`);
  if (existsSync(out)) return out;
  const pdf = pdfOf(d);
  if (!existsSync(pdf)) return null;
  let p = inflight.get(out);
  if (!p) {
    p = enqueue(async () => { if (!existsSync(out)) await vipsWebp(`${pdf}[page=${n - 1}]`, out, k === "p" ? "1600x" : "320x"); return out; })
      .catch((e): null => { console.error(`page ${n} of doc ${d.id}:`, (e as Error).message); return null; })
      .finally(() => inflight.delete(out));
    inflight.set(out, p);
  }
  return p;
}

/* ---------- pages for the browser's editor (docs/files.md, "Editing in the browser") ---------- */
// The editor draws a PDF from page images of the current content, before and after the render of the file: so these come
// straight from the original, not from the rendered pages, and are cached under the content's hash.
const sizesOf = new Map<string, [number, number][]>();
/** Every page's size in PDF points, from pdfinfo; when that fails, the first page's size (vips) for all of them. */
export const pdfSizes = async (d: Row) => d.format === "pdf" ? sizesOfPdf(d.sha256, join(ORIGINALS, d.orig_path)) : null;
/** The page sizes of the PDF at `pdf`; `key` names its content. */
export async function sizesOfPdf(key: string, pdf: string): Promise<[number, number][] | null> {
  const hit = sizesOf.get(key);
  if (hit) return hit;
  let out: [number, number][] = [];
  try {
    const t = await runText(["pdfinfo", "-f", "1", "-l", "100000", pdf], 30_000);
    for (const m of t.matchAll(/^Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/gm)) out.push([Number(m[1]), Number(m[2])]);
    const rot = [...t.matchAll(/^Page\s+(\d+)\s+rot:\s+(\d+)/gm)];
    for (const m of rot) { const k = Number(m[1]) - 1; if (out[k] && Number(m[2]) % 180) out[k] = [out[k][1], out[k][0]]; }
  } catch { out = []; }
  if (!out.length) {
    try {
      const n = await vipsInt("n-pages", pdf), w = await vipsInt("width", pdf), h = await vipsInt("height", pdf);
      if (n >= 1 && w > 0 && h > 0) out = Array.from({ length: n }, () => [w, h]);
    } catch { return null; }
  }
  if (!out.length) return null;
  if (sizesOf.size > 64) sizesOf.delete(sizesOf.keys().next().value!);
  sizesOf.set(key, out);
  return out;
}
/** Page `p` (0-based) at about `w` pixels wide (rounded up to 200, at most 2400), as webp; null when there is none. */
export const pdfPageAt = async (d: Row, p: number, w: number) =>
  d.format === "pdf" ? pageOfPdf(d.sha256, join(ORIGINALS, d.orig_path), p, w, wq => derived(d.sha256, `-e${p}-${wq}.webp`)) : null;
/** The same of the PDF at `pdf`, whose content `key` names; `to` says where the picture of a width is kept. */
export async function pageOfPdf(key: string, pdf: string, p: number, w: number, to: (wq: number) => string): Promise<string | null> {
  const sizes = await sizesOfPdf(key, pdf);
  if (!sizes || !Number.isInteger(p) || p < 0 || p >= sizes.length) return null;
  const wq = Math.min(2400, Math.max(200, Math.ceil((Number.isFinite(w) ? w : 1200) / 200) * 200));
  return makeOnce(to(wq), out => vipsWebp(`${pdf}[page=${p}]`, out, `${wq}x`, 85));
}
/** The file `out`, made by `make` in the queue when it is not there yet; requests at the same time make it once. null: it cannot be made. */
export function makeOnce(out: string, make: (out: string) => Promise<unknown>): Promise<string | null> {
  if (existsSync(out)) return Promise.resolve(out);
  let job = inflight.get(out);
  if (!job) {
    job = enqueue(async () => { if (!existsSync(out)) await make(out); return out; })
      .catch((e): null => { console.error(`${basename(out)}:`, (e as Error).message); return null; })
      .finally(() => inflight.delete(out));
    inflight.set(out, job);
  }
  return job;
}
/** A picture at most `w` pixels on its longest side, turned upright. */
export const pictureAt = (path: string, w: number, out: string) => makeOnce(out, o => vipsWebp(path, o, `${w}x${w}>`, 85));
/** An office file at `src` (its name ends in its format) as a PDF at `out`. */
export const officeToPdf = (src: string, out: string) => makeOnce(out, async o => {
  const work = join(DATA, "up", `pdf-${process.pid}-${now()}`);
  mkdirSync(work, { recursive: true });
  try {
    await soffice(["--convert-to", "pdf", "--outdir", work, resolve(src)]);
    const made = readdirSync(work).find(f => f.endsWith(".pdf"));
    if (!made) throw new Error("soffice wrote no pdf");
    place(join(work, made), o);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

/* ---------- sheets ---------- */
/** rows [from, from + n) of sheet i, n at most 1000: read from the NDJSON by seeking to the nearest indexed row before `from` */
export async function sheetRows(d: Row, i: number, from: number, n: number): Promise<SheetRows> {
  const meta = json<{ rows: number; cols: number }[]>(d.sheets, []);
  if (d.state !== "ok" || d.kind !== "sheet" || !Number.isInteger(i) || i < 0 || i >= meta.length) throw new HttpError(404, "Das gibt es nicht (mehr).");
  const a = Math.max(0, Math.floor(from) || 0), len = Math.max(1, Math.min(1000, Math.floor(n) || 200));
  const end = Math.min(meta[i].rows, a + len), base = derived(d.sha256, `-s${i}`);
  const idxFile = Bun.file(base + ".idx"), data = Bun.file(base + ".ndjson");
  if (a >= end || !(await idxFile.exists())) return { from: a, rows: [] };
  const idx = new Float64Array(await idxFile.arrayBuffer()), block = Math.floor(a / IDX_STEP), skip = a - block * IDX_STEP, need = end - block * IDX_STEP;
  if (!(block < idx.length)) return { from: a, rows: [] };
  // read pieces from the block's first row until `need` lines are in
  const pieces: Buffer[] = [];
  let at = idx[block], lines = 0;
  while (lines < need && at < data.size) {
    const b = Buffer.from(await data.slice(at, at + (256 << 10)).arrayBuffer());
    if (!b.length) break;
    pieces.push(b); at += b.length;
    for (let k = b.indexOf(10); k >= 0 && lines < need; k = b.indexOf(10, k + 1)) lines++;
  }
  const all = Buffer.concat(pieces), rows: string[][] = [];
  for (let start = 0, k = 0; k < need && start < all.length; k++) {
    let e = all.indexOf(10, start);
    if (e < 0) e = all.length;
    if (k >= skip) {
      const r = JSON.parse(all.toString("utf8", start, e)) as string[];
      while (r.length < meta[i].cols) r.push("");
      rows.push(r);
    }
    start = e + 1;
  }
  return { from: a, rows };
}

/* ---------- books ---------- */
export const bookOf = (d: Row): BookOut | null => json<BookOut | null>(d.book, null);
const zipCache = new Map<string, Map<string, ZipEntry>>(); // the directories of the last few books
/** One entry of a book's zip by the path of the URL (percent-escapes decoded, `..` and absolute paths refused): its name and a reader that inflates it. */
export function bookEntry(d: Row, raw: string): { name: string; read: () => Uint8Array | null } | null {
  let path: string;
  try { path = decodeURIComponent(raw); } catch { return null; }
  if (path.startsWith("/") || path.includes("\0")) return null;
  const parts = path.split("/").filter(p => p !== "" && p !== ".");
  if (!parts.length || parts.includes("..")) return null;
  const name = parts.join("/"), file = join(ORIGINALS, d.orig_path);
  let map = zipCache.get(d.sha256);
  if (!map) {
    if (!existsSync(file)) return null;
    map = withSource(file, src => entryMap(src)) ?? undefined;
    if (!map) return null;
    zipCache.set(d.sha256, map);
    while (zipCache.size > 8) zipCache.delete(zipCache.keys().next().value!);
  }
  const z = map.get(name);
  return z ? { name, read: () => withSource(file, src => zipRead(src, z)) } : null;
}

/* ---------- text ---------- */
/** The decoded text of txt, md, tex, csv and tsv files and of 'other' files that read as text (at most 8 MiB). null for every other file. */
export async function textOf(d: Row): Promise<string | null> {
  if (d.kind === "other" ? !d.is_text : !TEXT_FORMATS.has(d.format)) return null;
  const p = join(ORIGINALS, d.orig_path);
  return existsSync(p) ? decodeText(await readHead(p, 8 << 20)) : null;
}

export const counts = (owner: number) => db.query("SELECT count(*) AS n, coalesce(sum(state = 'pending'), 0) AS pending FROM doc WHERE owner_id = ? AND deleted_at IS NULL").get(owner) as { n: number; pending: number };

// What is inside a zip of the Ablage (docs/files.md, "Archives"): its folders for the file page, and its files for the
// viewer page, which reads them through the same bridge as the editor (server/edit.ts), here read only. Nothing is
// unpacked ahead: a file inside is inflated into a cache when it is opened, under a name of our own, so the names in
// the archive never become paths on the disk. A zip inside a zip is opened the same way.
// An address: the archive's id, a chain ("r", or "r-12-5": the zips to go through, by entry number) and an entry number.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import * as docs from "./docs";
import { FORMATS, extOf, formatOfName, looksText } from "./docsniff";
import { DATA, ORIGINALS } from "./ingest";
import { attachment, fileResponse, IMMUTABLE } from "./respond";
import { disk, DISK_RESERVE } from "./upload";
import { berlinWallToUtc, HttpError, J } from "./util";
import { kindOf } from "../viewer/read/kind";
import { openZip } from "../viewer/read/zip";
import type { ArchiveOut } from "../shared/types";
import type { FileRef, Kind, Zip, ZipEntry } from "../viewer/types";

const GONE = "Das gibt es nicht (mehr).";
const ROOT = join(DATA, "ar");
/** A single file bigger than this is only downloaded, not opened. */
const OPEN_MAX = 2 * 1024 ** 3;
/** What the cache may hold, and how long something nobody looked at stays. */
const CACHE_MAX = Number(process.env.MONET_ARCHIVE_CACHE ?? 4 * 1024 ** 3), CACHE_MS = 7 * 86400_000;
/** The files of one folder that are listed, and the files around the opened one the viewer can step through. */
const LIST_MAX = 5000, ROW_MAX = 200;
const DEPTH = 5;
/** Folders in folders: every level keeps its whole path, so a name of thousands of them would take the memory. */
const NEST_MAX = 64;
/** LibreOffice makes a PDF of these; the viewer shows that. */
const OFFICE = new Set(["doc", "odt", "rtf", "pptx", "ppt", "odp", "xls", "ods", "pages", "key", "numbers"]);
const MEDIA: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", "3gp": "video/3gpp" };

/** `at`: the folder it is in, "" at the top. */
interface Item { i: number; en: ZipEntry; name: string; at: string; kind?: Kind }
interface Folder { dirs: Map<string, { n: number; bytes: number }>; files: Item[]; sorted?: boolean }
interface Archive { key: string; zip: Zip; items: (Item | undefined)[]; tree: Map<string, Folder>; n: number; bytes: number }

/* ---------- the directory ---------- */
/** The parts of a name in the archive, or null for what packers leave behind and what is nested past NEST_MAX. */
export function partsOf(name: string): string[] | null {
  const p = (name.includes("/") ? name : name.replace(/\\/g, "/")).split("/").filter(x => x && x !== "." && x !== "..");
  return !p.length || p.length > NEST_MAX || p[0] === "__MACOSX" || p.at(-1) === ".DS_Store" || p.at(-1) === "Thumbs.db" || p.at(-1)!.startsWith("._") ? null : p;
}
function build(key: string, zip: Zip): Archive {
  const tree = new Map<string, Folder>([["", { dirs: new Map(), files: [] }]]), items: Archive["items"] = [];
  let i = -1, n = 0, bytes = 0;
  for (const en of zip.entries.values()) {
    items[++i] = undefined;
    const parts = partsOf(en.name);
    if (!parts) continue;
    const isDir = /[\\/]$/.test(en.name), name = isDir ? "" : parts.pop()!;
    let at = "";
    for (const p of parts) {
      const f = tree.get(at)!, d = f.dirs.get(p) ?? { n: 0, bytes: 0 };
      if (!isDir) { d.n++; d.bytes += en.size; }
      f.dirs.set(p, d);
      at = at ? `${at}/${p}` : p;
      if (!tree.has(at)) tree.set(at, { dirs: new Map(), files: [] });
    }
    if (isDir) continue;
    const it = { i, en, name, at };
    items[i] = it; tree.get(at)!.files.push(it);
    n++; bytes += en.size;
  }
  return { key, zip, items, tree, n, bytes };
}
const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
/** The files of a folder in name order, sorted when someone looks: an archive can hold a million names. */
function filesOf(f: Folder): Item[] {
  if (!f.sorted) { f.files.sort((a, b) => collator.compare(a.name, b.name) || a.i - b.i); f.sorted = true; }
  return f.files;
}

/** The archives looked at last: a directory of ten thousand names is read once, not for every picture. A million names
 *  take some 300 MB, so nothing stays open that nobody looks at. */
const open_ = new Map<string, Promise<Archive | null>>();
let rest: Timer | undefined;
function opened(key: string, path: string): Promise<Archive | null> {
  let a = open_.get(key);
  if (a) open_.delete(key);
  else {
    const f = Bun.file(path);
    a = openZip({ size: f.size, read: async (o, l) => new Uint8Array(await f.slice(o, o + l).arrayBuffer()) }).then(z => z && build(key, z));
    a.then(z => { if (!z) open_.delete(key); }, () => open_.delete(key));
  }
  open_.set(key, a);
  clearTimeout(rest); rest = setTimeout(() => open_.clear(), 5 * 60_000); rest.unref();
  while (open_.size > 3) open_.delete(open_.keys().next().value!);
  return a;
}
/** The archive an address names: the file itself, then down through the zips of the chain. */
async function archiveAt(id: number, chain: string): Promise<{ a: Archive; title: string; crumbs: { chain: string; name: string }[] }> {
  const d = docs.rowById(id);
  if (!d || d.deleted_at != null || d.format !== "zip") throw new HttpError(404, GONE);
  const steps = chain.split("-").slice(1).map(Number);
  if (steps.length > DEPTH) throw new HttpError(400, "So tief geht es hier nicht hinein.");
  let a = await opened(d.sha256, join(ORIGINALS, d.orig_path)), at = "r";
  const crumbs: { chain: string; name: string }[] = [];
  for (const i of steps) {
    const it = a?.items[i];
    if (!a || !it || extOf(it.name) !== "zip") throw new HttpError(404, GONE);
    a = await opened(`${a.key}-${i}`, await unpack(a, it));
    crumbs.push({ chain: at += `-${i}`, name: it.name });
  }
  if (!a) throw new HttpError(422, "Dieses Archiv lässt sich nicht lesen.");
  return { a, title: `${d.title}.zip`, crumbs };
}

const timeOf = (dos = 0): number => {
  const y = (dos >>> 25) + 1980, mo = (dos >>> 21) & 15, d = (dos >>> 16) & 31;
  return mo >= 1 && mo <= 12 && d >= 1 ? berlinWallToUtc(y, mo, d, (dos >>> 11) & 31, (dos >>> 5) & 63, (dos & 31) * 2) : 0;
};
const readable = (en: ZipEntry) => !en.locked && (en.method === 0 || en.method === 8);

/** GET /api/archiv/<id>/<chain>/liste?pfad=: one folder of the archive. */
export async function list(id: number, chain: string, path: string): Promise<ArchiveOut> {
  const { a, crumbs } = await archiveAt(id, chain), f = a.tree.get(path);
  if (!f) throw new HttpError(404, "Den Ordner gibt es in diesem Archiv nicht.");
  return {
    path, crumbs, total: a.n, totalBytes: a.bytes,
    folders: [...f.dirs].map(([name, d]) => ({ name, files: d.n, bytes: d.bytes })).sort((x, y) => collator.compare(x.name, y.name)),
    files: filesOf(f).slice(0, LIST_MAX).map(it => ({ i: it.i, name: it.name, bytes: it.en.size, at: timeOf(it.en.dos), ...(extOf(it.name) === "zip" ? { zip: true } : {}), ...(readable(it.en) ? {} : { locked: true }) })),
    more: Math.max(0, f.files.length - LIST_MAX),
  };
}

/* ---------- the cache ---------- */
const extFor = (name: string) => { const e = extOf(name); return e ? `.${e}` : ""; };
const cached = (a: Archive, i: number, suffix: string) => join(ROOT, a.key.slice(0, 2), `${a.key}-${i}${suffix}`);
const touch = (p: string) => { try { const t = new Date(); utimesSync(p, t, t); } catch { /* gone meanwhile */ } };
const working = new Map<string, Promise<string>>();
/** The file inside as a file on the disk. */
async function unpack(a: Archive, it: Item): Promise<string> {
  const out = cached(a, it.i, extFor(it.name));
  if (existsSync(out)) { touch(out); return out; }
  let job = working.get(out);
  if (!job) { job = inflate(a, it, out).finally(() => working.delete(out)); working.set(out, job); }
  return job;
}
async function inflate(a: Archive, it: Item, out: string): Promise<string> {
  if (it.en.size > OPEN_MAX) throw new HttpError(413, "Die Datei ist zu groß zum Ansehen. Du kannst sie herunterladen.");
  const s = readable(it.en) ? a.zip.stream(it.en.name) : null;
  if (!s) throw new HttpError(422, "Diese Datei ist geschützt oder so gepackt, dass Monet sie nicht lesen kann.");
  mkdirSync(join(ROOT, a.key.slice(0, 2)), { recursive: true });
  mkdirSync(join(DATA, "up"), { recursive: true });
  if (disk.free() - it.en.size < DISK_RESERVE) throw new HttpError(507, "Auf dem Server ist kein Platz mehr frei.");
  const tmp = `${out}.part`, w = Bun.file(tmp).writer();
  let n = 0;
  try {
    // the directory says how big the file is; one that goes on longer is a trap for the disk
    for await (const c of s) { n += c.length; if (n > it.en.size) throw new Error("longer than its directory says"); w.write(c); await w.flush(); }
    await w.end();
    if (n !== it.en.size) throw new Error(`${n} of ${it.en.size} bytes`);
    renameSync(tmp, out);
  } catch (e) {
    try { await w.end(); } catch { /* closed already */ }
    rmSync(tmp, { force: true });
    if ((e as any)?.code === "ENOSPC") throw new HttpError(507, "Auf dem Server ist kein Platz mehr frei.");
    console.error(`archive ${a.key.slice(0, 12)} entry ${it.i}:`, (e as Error).message);
    throw new HttpError(422, "Diese Datei ist beschädigt.");
  }
  evict();
  return out;
}
/** The oldest go when the cache is over its size, and what nobody looked at for a week. What was just used stays. */
export function evict(max = CACHE_MAX, at = Date.now(), root = ROOT) {
  if (!existsSync(root)) return;
  const all: { p: string; t: number; b: number }[] = [];
  for (const d of readdirSync(root)) for (const f of readdirSync(join(root, d))) {
    const p = join(root, d, f);
    try { const s = statSync(p); all.push({ p, t: s.mtimeMs, b: s.size }); } catch { /* gone meanwhile */ }
  }
  let sum = 0;
  for (const x of all.sort((x, y) => y.t - x.t)) {
    sum += x.b;
    if (at - x.t > CACHE_MS || (sum > max && at - x.t > 10 * 60_000)) rmSync(x.p, { force: true });
  }
}

/* ---------- the viewer's bridge (docs/viewer.md), read only ---------- */
/** What the viewer draws the file as: by its name, else by whether its first bytes are text. */
async function kindIn(a: Archive, it: Item): Promise<Kind> {
  if (it.kind) return it.kind;
  let k = kindOf(it.name);
  if (k === "other" && OFFICE.has(extOf(it.name) ?? "")) k = "pdf";
  else if (k === "other" && it.en.size > 0 && readable(it.en) && (formatOfName(it.name) ?? "tex") === "tex") {
    const rd = a.zip.stream(it.en.name)?.getReader();
    try { const c = await rd?.read(); if (c?.value && looksText(c.value.subarray(0, 4096))) k = "text"; } catch { /* broken: it stays other */ }
    void rd?.cancel().catch(() => {});
  }
  return (it.kind = k);
}
async function row(a: Archive, i: number, title: string) {
  const at = a.items[i]?.at;
  if (at === undefined) throw new HttpError(404, GONE);
  const files = filesOf(a.tree.get(at)!).filter(x => x.i === i || (readable(x.en) && extOf(x.name) !== "zip")), k = files.findIndex(x => x.i === i);
  const from = Math.max(0, Math.min(k - (ROW_MAX >> 1), files.length - ROW_MAX));
  const items: FileRef[] = [];
  for (const x of files.slice(from, from + ROW_MAX)) items.push({ i: x.i, name: x.name, size: x.en.size, mtime: timeOf(x.en.dos), w: false, k: await kindIn(a, x) });
  return { items, start: k - from, folder: at ? at.slice(at.lastIndexOf("/") + 1) : title, canWiden: false, ro: true };
}

const no = () => new Response("no", { status: 404 });
const webp = (req: Request, path: string | null, tag: string) => { if (!path) return no(); touch(path); return fileResponse(req, path, "image/webp", `"${tag}"`); };
/** GET /api/archiv/<id>/<chain>/<i>/<rest>: the row around entry i, and the bytes, pictures, pages and sound of its files. */
export async function get(req: Request, url: URL, id: number, chain: string, anchor: number, rest: string): Promise<Response> {
  const { a, crumbs, title } = await archiveAt(id, chain);
  if (rest === "row") return J(await row(a, anchor, crumbs.at(-1)?.name ?? title));
  const m = /^f\/(\d+)(?:\/(thumb|image|media|pdf|laden)(?:\/(\d+))?)?$/.exec(rest), it = m && a.items[Number(m[1])];
  if (!m || !it) throw new HttpError(404, GONE);
  const tag = `${a.key}-${it.i}`, q = url.searchParams;
  if (m[2] === "laden") { // the download goes out as it is inflated: nothing is kept, and no size is too big
    const s = readable(it.en) ? a.zip.stream(it.en.name) : null;
    if (!s) throw new HttpError(422, "Diese Datei ist geschützt oder so gepackt, dass Monet sie nicht lesen kann.");
    return new Response(s, { headers: { "content-type": "application/octet-stream", "content-length": String(it.en.size), "content-disposition": attachment(it.name), "cache-control": "no-store" } });
  }
  const kind = await kindIn(a, it);
  if (m[2] === "thumb" && kind !== "image" && extOf(it.name) !== "pdf") return no(); // the viewer draws the sign of its kind
  const path = await unpack(a, it);
  if (!m[2]) {
    const f = Bun.file(path), o = Math.max(0, Number(q.get("o") ?? 0) || 0), l = q.get("l");
    return new Response(l === null ? f : f.slice(o, Math.min(f.size, o + Math.min(Math.max(0, Number(l) || 0), 16 << 20))), { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
  }
  if (m[2] === "media") return fileResponse(req, path, MEDIA[extOf(it.name) ?? ""] ?? FORMATS[formatOfName(it.name) ?? ""]?.mime ?? "application/octet-stream", `"${tag}"`);
  if (m[2] === "image" || (m[2] === "thumb" && kind === "image")) {
    const w = m[2] === "thumb" ? 200 : Math.min(8192, Math.max(200, Math.ceil((Number(q.get("w")) || 1600) / 400) * 400));
    return webp(req, await docs.pictureAt(path, w, cached(a, it.i, `-i${w}.webp`)), `${tag}-i${w}`);
  }
  // a PDF, or an office file by way of one
  const pdf = extOf(it.name) === "pdf" ? path : kind === "pdf" ? await docs.officeToPdf(path, cached(a, it.i, "-o.pdf")) : null;
  if (!pdf) return no();
  if (m[2] === "pdf" && m[3] === undefined) { const pages = await docs.sizesOfPdf(tag, pdf); return pages ? J({ pages }) : no(); }
  const p = m[2] === "thumb" ? 0 : Number(m[3]), w = m[2] === "thumb" ? 200 : Number(q.get("w") ?? 1200);
  return webp(req, await docs.pageOfPdf(tag, pdf, p, w, wq => cached(a, it.i, `-p${p}-${wq}.webp`)), `${tag}-p${p}-${w}`);
}
/** POST .../w/<i> and .../act/<name>: a file in an archive is looked at and downloaded, never changed. */
export function post(id: number, chain: string, anchor: number, rest: string, i: number): Response {
  if (rest === "act/ready" || rest === "act/shown") return J({ ok: true });
  if (rest === "act/edit") return J({ ok: true, url: `/api/archiv/${id}/${chain}/${anchor}/f/${i}/laden` });
  return J({ ok: false, message: "In einem Archiv lässt sich nichts ändern. Lade die Datei herunter." });
}

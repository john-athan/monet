// The viewer's bridge protocol (docs/viewer.md) served for the browser (docs/files.md, "Editing in the browser"): the page
// /bearbeiten/<id> is the same viewer.html the Mac and Android apps carry, and its requests go to /api/edit/<id>/... The
// row is the files of the opened file's folder that the editor can open; an item's `i` is the file's id, so a row that
// changed in between never points a write at another file. Reads: the household's. Writes: the owner's own files.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { db } from "./db";
import * as docs from "./docs";
import * as versions from "./versions";
import { ORIGINALS } from "./ingest";
import { HttpError, J } from "./util";

const DIST = process.env.MONET_DIST ?? "dist";
const NO_STORE = { "cache-control": "no-store" };
/** At most this many files in a row; a bigger folder shows the opened file and the newest others. */
export const ROW_MAX = 200;

type Doc = NonNullable<ReturnType<typeof docs.rowById>>;
const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
const stem = (n: string) => n.slice(0, Math.max(0, n.lastIndexOf(".")) || n.length);

function readable(id: number): Doc {
  const d = docs.rowById(id);
  if (!d || d.deleted_at != null || d.kind === "note" || !docs.editable(d.format)) throw new HttpError(404, "Das gibt es nicht (mehr).");
  return d;
}

/** The row of the file `anchor`: its folder's files the editor can open, in name order. */
export function row(viewer: number, anchor: number) {
  const a = readable(anchor);
  let rows = (db.query("SELECT id, title, format, bytes, modified_at, owner_id FROM doc WHERE owner_id = ? AND folder_id IS ? AND kind != 'note' AND deleted_at IS NULL ORDER BY modified_at DESC, id DESC")
    .all(a.owner_id, a.folder_id) as { id: number; title: string; format: string; bytes: number; modified_at: number; owner_id: number }[]).filter(r => docs.editable(r.format));
  if (rows.length > ROW_MAX) rows = [...rows.filter(r => r.id === anchor), ...rows.filter(r => r.id !== anchor).slice(0, ROW_MAX - 1)];
  if (!rows.some(r => r.id === anchor)) rows.push({ id: a.id, title: a.title, format: a.format, bytes: a.bytes, modified_at: a.modified_at, owner_id: a.owner_id });
  const items = rows.map(r => ({ i: r.id, name: versions.nameOf(r), size: r.bytes, mtime: r.modified_at, w: r.owner_id === viewer }))
    // Finder's order: the name first, then its extension ("Brief" before "Brief 2" before "Brief Kopie")
    .sort((x, y) => collator.compare(stem(x.name), stem(y.name)) || collator.compare(x.name, y.name) || x.i - y.i);
  const folder = a.folder_id == null ? "Ablage" : (db.query("SELECT name FROM folder WHERE id = ?").get(a.folder_id) as { name: string } | null)?.name ?? null;
  return { items, start: Math.max(0, items.findIndex(x => x.i === anchor)), folder, canWiden: false };
}

/** A file of the row: any readable file the editor can open (the row is only what is shown together). */
const file = (id: number) => readable(id);

/** GET /api/edit/<anchor>/<rest>: the row, bytes, thumbnails, PDF pages. */
export async function get(req: Request, url: URL, viewer: number, anchor: number, rest: string): Promise<Response> {
  if (rest === "row") return J(row(viewer, anchor));
  const m = /^f\/(\d+)(?:\/(thumb|image|pdf)(?:\/(\d+))?)?$/.exec(rest);
  if (!m) throw new HttpError(404, "Das gibt es nicht.");
  const d = file(Number(m[1]));
  if (!m[2]) {
    const f = Bun.file(join(ORIGINALS, d.orig_path));
    const o = Math.max(0, Number(url.searchParams.get("o") ?? 0) || 0), l = url.searchParams.get("l");
    const body = l === null ? f : f.slice(o, Math.min(f.size, o + Math.min(Math.max(0, Number(l) || 0), 16 << 20)));
    // the bytes of a content never change (a new content is a new hash), so a stale cache can only be of another version
    return new Response(body, { headers: { "content-type": "application/octet-stream", etag: `"${d.sha256}-${o}-${l}"`, ...NO_STORE } });
  }
  if (m[2] === "thumb") {
    const c = docs.derived(d.sha256, "-c.webp");
    return existsSync(c) ? new Response(Bun.file(c), { headers: { "content-type": "image/webp", ...NO_STORE } }) : new Response("no", { status: 404 });
  }
  if (m[2] === "pdf" && m[3] === undefined) {
    const pages = await docs.pdfSizes(d);
    return pages ? J({ pages }) : new Response("no", { status: 404 });
  }
  if (m[2] === "pdf") {
    const p = await docs.pdfPageAt(d, Number(m[3]), Number(url.searchParams.get("w") ?? 1200));
    return p ? new Response(Bun.file(p), { headers: { "content-type": "image/webp", "cache-control": "private, max-age=31536000, immutable" } }) : new Response("no", { status: 404 });
  }
  return new Response("no", { status: 404 }); // images are photos, not files of the Ablage
}

/** The answer of a write: what the bridge expects, also for a refusal. */
function answer(f: () => Record<string, unknown>): Response {
  try { return J({ ok: true, ...f() }); }
  catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return J({ ok: false, message: e.message, ...(e.extra.conflict ? { conflict: true } : {}) });
  }
}

/** POST /api/edit/<anchor>/<rest>: a save (w/<i>) or an action (act/<name>). */
export async function post(req: Request, url: URL, viewer: number, anchor: number, rest: string): Promise<Response> {
  const q = url.searchParams;
  let m = /^w\/(\d+)$/.exec(rest);
  if (m) {
    const id = Number(m[1]), body = new Uint8Array(await req.arrayBuffer()), copy = q.get("copy");
    return answer(() => {
      const s = copy ? versions.copyFile(viewer, id, copy, body)
        : versions.saveContent(viewer, id, body, { size: Number(q.get("size")), mtime: Number(q.get("mtime")) });
      return { i: s.id, name: s.name, size: s.size, mtime: s.mtime };
    });
  }
  m = /^act\/(\w+)$/.exec(rest);
  if (!m) throw new HttpError(404, "Das gibt es nicht.");
  const i = Number(q.get("i"));
  switch (m[1]) {
    case "rename": return answer(() => { versions.renameFile(viewer, i, q.get("name") ?? ""); return { i }; });
    case "duplicate": return answer(() => { const d = file(i); return { i: versions.copyFile(viewer, i, `${d.title} Kopie.${d.format}`).id }; });
    case "trash": return answer(() => { docs.softDelete(viewer, i); return {}; });
    case "edit": return answer(() => { file(i); return { url: `/media/doc/${i}/o` }; });
    case "ready": case "shown": return J({ ok: true });
    default: return J({ ok: false, message: "Das geht im Browser nicht." });
  }
}

/* ---------- the page ---------- */
let page: { html: string; csp: string; mtime: number } | null = null;
/** dist/viewer.html (written by build.ts) with a policy that allows exactly its one inline script. */
export function pageHtml(): { html: string; csp: string } | null {
  const path = join(DIST, "viewer.html");
  if (!existsSync(path)) return null;
  const mtime = statSync(path).mtimeMs;
  if (page?.mtime === mtime) return page;
  const html = readFileSync(path, "utf8");
  const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(x => x[1]);
  const hashes = scripts.map(s => `'sha256-${new Bun.CryptoHasher("sha256").update(s).digest("base64")}'`).join(" ");
  const csp = `default-src 'self'; img-src 'self' blob: data:; script-src ${hashes}; connect-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
  page = { html, csp, mtime };
  return page;
}
/** The query the viewer reads: the web platform, the bridge's path, the owner's style, where closing goes. */
export function pageQuery(id: number, theme: string, back: string | null, base = `/api/edit/${id}`): string {
  const b = back && /^\/(?![\/\\])[^\s]*$/.test(back) ? back : `/datei/${id}`;
  return new URLSearchParams({ platform: "web", base, style: theme, back: b }).toString();
}

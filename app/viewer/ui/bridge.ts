// The page's side of the bridge protocol (docs/viewer.md): /row, bytes, image urls, actions.
import type { Bytes, FileRef, Row } from "../types";
import { BlockCache } from "./blockcache";
import { localBytes } from "../../shared/bytes";

export const params = new URLSearchParams(typeof location === "undefined" ? "" : location.search); // tests import this without a page
export const platform = params.get("platform") ?? "dev";
/** The web app serves the bridge under a path of its own (docs/files.md, "Editing in the browser"); native and dev at the root. */
const rawBase = params.get("base") ?? "";
export const base = /^\/[A-Za-z0-9/_-]*$/.test(rawBase) ? rawBase.replace(/\/+$/, "") : "";
const web = platform === "web";
/** Where the web viewer goes when it closes: a path of this site, never another one. */
const back = (() => { const b = params.get("back") ?? ""; return /^\/(?![\/\\])[^\s]*$/.test(b) ? b : "/"; })();

/** URLSearchParams writes a space as "+", which the native sides read as a plus: "Plan 2.txt" would be saved as "Plan+2.txt". */
export const query = (q: URLSearchParams) => q.toString().replace(/\+/g, "%20");

export interface ActResult { ok: boolean; message?: string; url?: string; [k: string]: unknown }

export async function getRow(): Promise<Row> {
  const r = await fetch(`${base}/row`, { cache: "no-store" });
  if (!r.ok) throw new Error("row " + r.status);
  return r.json();
}

const cache = new BlockCache(async (i, off, len) => {
  const r = await fetch(`${base}/f/${i}?o=${off}&l=${len}`);
  if (!r.ok) throw new Error(`file ${i}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
});
export const blockCache = cache;

export function fileBytes(f: FileRef): Bytes {
  return { size: f.size, read: (off, len) => cache.read(f.i, f.size, off, len) };
}

export const imageUrl = (i: number, w: number) => `${base}/f/${i}/image?w=${Math.round(w)}`;
export const thumbUrl = (i: number, w: number) => `${base}/f/${i}/thumb?w=${Math.round(w)}`;
/** The bytes with the file's own type and with ranges, for a player. */
export const mediaUrl = (i: number) => `${base}/f/${i}/media`;
export const pdfUrl = (i: number) => `${base}/f/${i}/pdf`;
export const pdfPageUrl = (i: number, p: number, w: number) => `${base}/f/${i}/pdf/${p}?w=${Math.round(w)}`;

export async function act(name: string, args: Record<string, string | number> = {}): Promise<ActResult> {
  const q = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]));
  // the web page has no window of its own to close: it goes back to where it was opened from
  if (web && name === "close") { location.assign(back); return { ok: true }; }
  try {
    // on the web an action changes the server's files, so it is a POST (the server refuses a state change by GET)
    const r = await fetch(`${base}/act/${name}?${query(q)}`, { method: web ? "POST" : "GET", cache: "no-store" });
    return await r.json();
  } catch { return { ok: false }; }
}

/* ---------- writing (docs/viewer.md, "Editing") ---------- */
export interface SaveResult { ok: boolean; message?: string; conflict?: boolean; pending?: boolean; i?: number; name?: string; size?: number; mtime?: number }

interface AndroidWriter {
  writeBegin(i: number, size: number, mtime: number, copy: string): string;
  writeChunk(token: string, base64: string): boolean;
  writeCommit(token: string): string;
  writeOpen(token: string): string;
}

function b64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** An attachment of `item`, shown in a viewer of its own from a temporary file; nothing lands next to `item`. */
export const openBytes = (item: FileRef, bytes: Uint8Array, name: string) => writeFile(item, bytes, { copy: name, open: true });

/** The new bytes replace the file, or become a sibling named `copy`. One call for every format and platform. */
export async function writeFile(item: FileRef, bytes: Uint8Array, mode: { replace: true } | { copy: string; open?: boolean }): Promise<SaveResult> {
  const copy = "copy" in mode ? mode.copy : "", open = "copy" in mode && !!mode.open;
  const aw = (globalThis as any).monetAndroid as AndroidWriter | undefined;
  try {
    let r: SaveResult;
    if (aw?.writeBegin) {
      // Android: shouldInterceptRequest has no request bodies, so the bytes go through the JS interface in pieces
      const tok = aw.writeBegin(item.i, item.size, item.mtime, copy);
      if (!tok) return { ok: false, message: "Das ließ sich nicht schreiben." };
      for (let p = 0; p < bytes.length; p += 1 << 20) if (!aw.writeChunk(tok, b64(bytes.subarray(p, p + (1 << 20))))) return { ok: false, message: "Das ließ sich nicht schreiben." };
      r = JSON.parse(open ? aw.writeOpen(tok) : aw.writeCommit(tok));
    } else {
      const q = new URLSearchParams({ size: String(item.size), mtime: String(item.mtime) });
      if (copy) q.set("copy", copy);
      if (open) q.set("open", "1");
      const res = await fetch(`${base}/w/${item.i}?${query(q)}`, { method: "POST", body: localBytes(bytes), cache: "no-store" });
      r = await res.json();
    }
    if (!r.ok && r.conflict && !r.message) r.message = "Die Datei wurde inzwischen geändert.";
    if (!r.ok && !r.message) r.message = "Das ließ sich nicht schreiben.";
    return r;
  } catch { return { ok: false, message: "Das ließ sich nicht schreiben." }; }
}

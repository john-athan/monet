// The page's side of the bridge protocol (docs/viewer.md): /row, bytes, image urls, actions.
import type { Bytes, FileRef, Row } from "../types";
import { BlockCache } from "./blockcache";

export const params = new URLSearchParams(typeof location === "undefined" ? "" : location.search); // tests import this without a page
export const platform = params.get("platform") ?? "dev";

export interface ActResult { ok: boolean; message?: string; url?: string; [k: string]: unknown }

export async function getRow(): Promise<Row> {
  const r = await fetch("/row", { cache: "no-store" });
  if (!r.ok) throw new Error("row " + r.status);
  return r.json();
}

const cache = new BlockCache(async (i, off, len) => {
  const r = await fetch(`/f/${i}?o=${off}&l=${len}`);
  if (!r.ok) throw new Error(`file ${i}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
});
export const blockCache = cache;

export function fileBytes(f: FileRef): Bytes {
  return { size: f.size, read: (off, len) => cache.read(f.i, f.size, off, len) };
}

export const imageUrl = (i: number, w: number) => `/f/${i}/image?w=${Math.round(w)}`;
export const thumbUrl = (i: number, w: number) => `/f/${i}/thumb?w=${Math.round(w)}`;
export const pdfUrl = (i: number) => `/f/${i}/pdf`;
export const pdfPageUrl = (i: number, p: number, w: number) => `/f/${i}/pdf/${p}?w=${Math.round(w)}`;

export async function act(name: string, args: Record<string, string | number> = {}): Promise<ActResult> {
  const q = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]));
  try {
    const r = await fetch(`/act/${name}?${q}`, { cache: "no-store" });
    return await r.json();
  } catch { return { ok: false }; }
}

/* ---------- writing (docs/viewer.md, "Editing") ---------- */
export interface SaveResult { ok: boolean; message?: string; conflict?: boolean; pending?: boolean; i?: number; name?: string; size?: number; mtime?: number }

interface AndroidWriter {
  writeBegin(i: number, size: number, mtime: number, copy: string): string;
  writeChunk(token: string, base64: string): boolean;
  writeCommit(token: string): string;
}

function b64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The new bytes replace the file, or become a sibling named `copy`. One call for every format and platform. */
export async function writeFile(item: FileRef, bytes: Uint8Array, mode: { replace: true } | { copy: string }): Promise<SaveResult> {
  const copy = "copy" in mode ? mode.copy : "";
  const aw = (globalThis as any).monetAndroid as AndroidWriter | undefined;
  try {
    let r: SaveResult;
    if (aw?.writeBegin) {
      // Android: shouldInterceptRequest has no request bodies, so the bytes go through the JS interface in pieces
      const tok = aw.writeBegin(item.i, item.size, item.mtime, copy);
      if (!tok) return { ok: false, message: "Das ließ sich nicht schreiben." };
      for (let p = 0; p < bytes.length; p += 1 << 20) if (!aw.writeChunk(tok, b64(bytes.subarray(p, p + (1 << 20))))) return { ok: false, message: "Das ließ sich nicht schreiben." };
      r = JSON.parse(aw.writeCommit(tok));
    } else {
      const q = new URLSearchParams({ size: String(item.size), mtime: String(item.mtime) });
      if (copy) q.set("copy", copy);
      const res = await fetch(`/w/${item.i}?${q}`, { method: "POST", body: bytes, cache: "no-store" });
      r = await res.json();
    }
    if (!r.ok && r.conflict && !r.message) r.message = "Die Datei wurde inzwischen geändert.";
    if (!r.ok && !r.message) r.message = "Das ließ sich nicht schreiben.";
    return r;
  } catch { return { ok: false, message: "Das ließ sich nicht schreiben." }; }
}

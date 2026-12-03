// The page's side of the bridge protocol (docs/viewer.md): /row, bytes, image urls, actions.
import type { Bytes, FileRef, Row } from "../types";
import { BlockCache } from "./blockcache";

export const params = new URLSearchParams(location.search);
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

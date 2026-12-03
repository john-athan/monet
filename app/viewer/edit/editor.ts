// What a view hands the shell when its file can be changed: the log, and how to save. docs/viewer.md, "Editing".
import type { FileRef } from "../types";
import { writeFile, type SaveResult } from "../ui/bridge";
import type { EditLog } from "./log";

export type SaveMode = { replace: true } | { copy: string };

export interface Editor {
  log: EditLog;
  /** Writes the changes. The shell calls markSaved on success; on a replace the editor may also rebase its model. */
  save(item: FileRef, mode: SaveMode): Promise<SaveResult>;
  /** Set when the format can only be saved as a copy (the save of a replace becomes a copy with this name). */
  copyOnly?: string;
}

/** The save of every byte format: the whole new file, written back through the bridge. */
export function saveBytes(serialize: () => Promise<Uint8Array>, after?: (bytes: Uint8Array, r: SaveResult) => void) {
  return async (item: FileRef, mode: SaveMode): Promise<SaveResult> => {
    let bytes: Uint8Array;
    try { bytes = await serialize(); }
    catch (e) { return { ok: false, message: "Das ließ sich nicht schreiben." + (e instanceof Error && e.message ? ` (${e.message})` : "") }; }
    const r = await writeFile(item, bytes, mode);
    if (r.ok) after?.(bytes, r);
    return r;
  };
}

/** "Bericht.xlsx" -> "Bericht Kopie.xlsx"; the native side adds " 2" when that exists. */
export function copyName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} Kopie${name.slice(dot)}` : `${name} Kopie`;
}

// The contract between the readers (viewer/read/, pure, no DOM) and the UI (viewer/ui/). docs/viewer.md is the whole picture.

/** One file of the row, as GET /row reports it. `w`: it can be written back (docs/viewer.md, "Editing"). */
export interface FileRef { i: number; name: string; size: number; mtime: number; w?: boolean; /** how to show it, when the bridge knows better than the name */ k?: Kind }
export interface Row { items: FileRef[]; start: number; folder: string | null; canWiden: boolean; /** nothing in it can be changed (the files inside an archive) */ ro?: boolean }

/** A file seen through ranged reads (GET /f/<i>?o=&l= in the UI, a Uint8Array in tests). */
export interface Bytes {
  size: number;
  read(off: number, len: number): Promise<Uint8Array>;
}

export type Kind = "image" | "pdf" | "sheet" | "csv" | "docx" | "mail" | "html" | "text" | "markdown" | "video" | "audio" | "other";

/* ---------- zip ---------- */
// the zip entry shape the server already reads with (server/docsniff.ts, pure)
import type { ZipEntry } from "../server/docsniff";
export type { ZipEntry };
export interface Zip {
  entries: Map<string, ZipEntry>;
  /** The entry's inflated bytes as a stream, or null when it is missing. */
  stream(name: string): ReadableStream<Uint8Array> | null;
  bytes(name: string): Promise<Uint8Array | null>;
  text(name: string): Promise<string | null>;
}

/* ---------- sheets (xlsx and csv share this) ---------- */
export interface CellStyle {
  bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean;
  /** '#rrggbb' */ color?: string; fill?: string;
  align?: "left" | "center" | "right";
  wrap?: boolean;
}
export interface Cell {
  /** What the cell shows: the stored value with its number format applied. */
  v: string;
  /** The number behind it, when it is one (dates included). */
  n?: number;
  /** Index into Sheet.styles. */
  s?: number;
}
export interface Sheet {
  name: string;
  /** Grows while loading. */
  rows: number;
  cols: number;
  /** null for an empty cell. Row and column 0-based. */
  cell(r: number, c: number): Cell | null;
  /** CSS pixels at zoom 1. */
  colWidth(c: number): number;
  rowHeight(r: number): number;
  styles: CellStyle[];
  merges: { r0: number; c0: number; r1: number; c1: number }[];
  frozen: { rows: number; cols: number };
  /** True once the whole sheet has been read. */
  done: boolean;
  /** Set when the sheet was cut at a limit (rows, cells). */
  truncated?: boolean;
}
export interface Workbook {
  sheets: { name: string; hidden: boolean }[];
  /** The sheet that was active when the file was saved. */
  active: number;
  /**
   * Starts reading sheet `index`. `onProgress` is called with the same growing Sheet object: first after the first
   * screenful (about 60 rows), then at most every 50 ms, and once with done = true. Resolves with the finished sheet.
   * Loading a sheet twice returns the same Sheet.
   */
  load(index: number, onProgress?: (s: Sheet) => void, signal?: AbortSignal): Promise<Sheet>;
}

/* ---------- docx: the reading view ---------- */
export interface Run {
  text: string;
  b?: boolean; i?: boolean; u?: boolean; s?: boolean;
  sup?: boolean; sub?: boolean;
  /** '#rrggbb' */ color?: string; mark?: string;
  href?: string;
  /** a tracked change: the run is inserted (`ins`) or deleted (`del`) text, `tid` the change's w:id */
  tc?: "ins" | "del"; tid?: string;
  /** a line break inside the paragraph comes as its own run with text "\n" */
}
export type Block =
  | { t: "p"; style: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "title" | "quote" | "code"; runs: Run[];
      /** list item: nesting level from 0 and the marker to draw ("•", "1.", "a)") */
      list?: { level: number; marker: string };
      /** numbering id of the list (renumbering after an edit) */ num?: string;
      /** the paragraph's number in document order (w:p elements outside the subtrees the reader skips): ties the block to its XML for the editor */
      pi?: number;
      /** a picture or page break cut the paragraph into several blocks (they share `pi`) */ split?: boolean;
      align?: "left" | "center" | "right" | "justify" }
  | { t: "table"; rows: { cells: { blocks: Block[]; span?: number }[] }[] }
  | { t: "img"; id: string; w: number; h: number; alt?: string; /** paragraph number and the picture's order in it, for deleting it */ pi?: number; ord?: number }
  | { t: "break" };
export interface DocOutlineEntry { level: number; text: string; block: number }
export interface Doc {
  /** Grows while loading (top level blocks only). */
  blocks: Block[];
  outline: DocOutlineEntry[];
  done: boolean;
  /** The picture behind an img block, read from the zip when asked. */
  image(id: string): Promise<Blob | null>;
  /** For the editor: reads a piece of body XML (paragraphs) with this document's styles, numbering and relationships. */
  env?: DocEnv;
}
export interface DocEnv {
  /** Blocks of a fragment; `pi` counts from 0 inside the fragment. */
  fragment(xml: string): Block[];
  /** The style of each kind, as the document defines it (null when it has none). */
  styles(): Map<string, import("./read/docx").StyleDef>;
  /** Replace styles.xml / numbering.xml after the editor added to them. */
  setStyles(xml: string): void;
  setNumbering(xml: string): void;
  numbering(): import("./read/docx").Numbering;
  /** Markers for list paragraphs in document order (null where the list is unknown). */
  markers(items: { num: string; level: number }[]): (string | null)[];
}

/* ---------- mail (eml, emlx, msg, oft) ---------- */
export interface Addr { name: string; mail: string }
export interface MailAtt {
  name: string; mime: string; /** bytes, 0 when unknown */ size: number;
  /** The content, decoded when asked. null: a message inside an Outlook file, which is no file of its own. */
  bytes: (() => Uint8Array) | null;
  /** the id the HTML body shows it by (cid:...) */ cid?: string;
  /** Outlook hides it: a picture of the body */ hidden?: boolean;
  /** an attached message, read */ mail?: Mail;
}
export interface Mail {
  subject: string; from: Addr | null; to: Addr[]; cc: Addr[]; bcc: Addr[];
  /** when it was sent, ms */ date: number | null;
  html: string | null; text: string | null;
  attachments: MailAtt[];
}

/* ---------- text ---------- */
export interface TextDoc {
  /** Grows while loading. */
  lines: string[];
  done: boolean;
  truncated?: boolean;
}

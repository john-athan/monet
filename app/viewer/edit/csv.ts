// Writing csv and tsv back the way they were read: the delimiter, the quoting rule, the encoding with or without BOM,
// the line ending (edit/text.ts holds the last three). docs/viewer.md, "Editing".
import { detectDelimiter, extOf } from "../../server/docsniff";
import type { Bytes } from "../types";
import { Grid } from "../read/grid";
import { Book, type EditSheet } from "./sheetmodel";
import { encodeText, textFormat, type TextFormat } from "./text";

export interface CsvFormat extends TextFormat { delim: string; quoteAll: boolean }

/** The format of a csv file from its first 64 KiB and its last byte. */
export async function csvFormatOf(src: Bytes, name: string): Promise<CsvFormat> {
  const head = await src.read(0, Math.min(src.size, 65536));
  const tail = src.size ? (await src.read(src.size - 1, 1))[0] : null;
  const tf = textFormat(head, tail ?? null);
  const text = new TextDecoder(tf.encoding).decode(head.subarray(tf.bom ? 3 : 0));
  const delim = detectDelimiter(text, extOf(name) === "tsv" ? "tsv" : "csv");
  const first = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  // every field of the first line quoted: the file quotes everything
  const quoteAll = first.startsWith('"') && first.endsWith('"') && first.length > 1 && (first.split(delim).length === 1 || first.includes(`"${delim}"`));
  return { ...tf, delim, quoteAll };
}

/** The editing model of a csv: a book of one sheet over the grid the reader made. */
export function openCsvBook(g: Grid, name: string): { book: Book; model: EditSheet } {
  const book = new Book("csv", { sheets: [{ name, hidden: false }] });
  return { book, model: book.attach(book.sheets[0], g) };
}

function field(s: string, f: CsvFormat): string {
  if (f.quoteAll || s.includes(f.delim) || s.includes('"') || s.includes("\n") || s.includes("\r")) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** The whole file: rows up to the last one with content, every row as wide as the widest. */
export function saveCsv(model: EditSheet, f: CsvFormat): Uint8Array {
  const R = model.usedRows, C = model.usedCols;
  const last = new Int32Array(R).fill(-1);
  let lastRow = -1, wide = -1;
  for (let r = 0; r < R; r++) {
    for (let c = C - 1; c >= 0; c--) { const x = model.cell(r, c); if (x && x.v !== "") { last[r] = c; break; } }
    if (last[r] >= 0) { lastRow = r; if (last[r] > wide) wide = last[r]; }
  }
  const lines: string[] = [];
  for (let r = 0; r <= lastRow; r++) {
    if (last[r] < 0) { lines.push(""); continue; }
    const cells: string[] = [];
    for (let c = 0; c <= wide; c++) cells.push(field(model.cell(r, c)?.v ?? "", f));
    lines.push(cells.join(f.delim));
  }
  return encodeText(lines, f);
}

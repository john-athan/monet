// Spreadsheets to one CSV per sheet, in a process of its own (`monet sheets-read`, server/docs.ts): a broken or hostile
// file can take that process with it, not the server.
import { closeSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { T_BOOL, type Grid } from "../../viewer/read/grid";
import { openXlsx } from "../../viewer/read/xlsx";
import { openZip } from "../../viewer/read/zip";
import { unreadable } from "../../viewer/read/util";
import type { Bytes, Zip } from "../../viewer/types";
import { SHEET_MAX_COLS, SHEET_MAX_ROWS } from "../docsniff";
import { iwaObjects } from "./iwa";
import { bool, byCode, german } from "./shown";
import { numbersTables, type TableOut } from "./numbers";
import { NoResult, odsTables } from "./ods";
import { xlsTables } from "./xls";

const MAX_INFLATED = 1 << 30, MAX_ENTRIES = 20_000, MAX_XLS = 64 << 20;

export function fileBytes(path: string): Bytes {
  const fd = openSync(path, "r"), size = statSync(path).size;
  return { size, async read(off, len) {
    const b = new Uint8Array(Math.max(0, Math.min(len, size - off)));
    let n = 0;
    while (n < b.length) { const k = readSync(fd, b, n, b.length - n, off + n); if (!k) break; n += k; }
    return b.subarray(0, n);
  } };
}
/** A zip within bounds: no more entries, and no more bytes when all are inflated, than an office program writes. */
export async function boundedZip(src: Bytes): Promise<Zip> {
  const zip = await openZip(src);
  if (!zip || zip.entries.size > MAX_ENTRIES) throw unreadable();
  let total = 0;
  for (const e of zip.entries.values()) total += e.size;
  if (total > MAX_INFLATED) throw unreadable();
  // an entry may claim less than it holds: every part a reader parses is inflated once and counted against its claim
  for (const e of zip.entries.values()) {
    if (e.method !== 8 || !/\.(xml|rels|iwa|jpg)$/i.test(e.name)) continue;
    const rd = zip.stream(e.name)!.getReader();
    for (let left = e.size;;) {
      const { done, value } = await rd.read();
      if (done) break;
      if ((left -= value.length) < 0) { void rd.cancel().catch(() => {}); throw unreadable(); }
    }
  }
  return zip;
}

async function* tables(format: string, path: string): AsyncGenerator<TableOut> {
  const src = fileBytes(path);
  if (format === "xls") {
    if (src.size > MAX_XLS) throw unreadable();
    yield* xlsTables(await src.read(0, src.size));
    return;
  }
  const zip = await boundedZip(src); // also before xlsx, which opens the zip again itself
  if (format === "ods") yield* await odsTables(zip);
  else if (format === "numbers") yield* numbersTables(await iwaObjects(zip)); // iWork '09 has no .iwa: it throws
  else {
    const book = await openXlsx(src), date1904 = /date1904="(1|true)"/.test((await zip.text("xl/workbook.xml")) ?? "");
    for (let i = 0; i < Math.min(book.sheets.length, 100); i++) {
      const s = await book.load(i);
      yield { name: s.name, rows: s.rows, cols: s.cols, row: r => {
        const out: string[] = [];
        for (let c = 0; c < Math.min(s.cols, SHEET_MAX_COLS + 1); c++) {
          const cell = s.cell(r, c), grid = s as Grid;
          // some programs write formulas without what they came to, and nothing here computes
          if (!cell?.v && grid.hasFormula(r, c)) throw new NoResult("xlsx: a formula without a result");
          // a number as ./shown.ts writes it; booleans come from the reader in German; text stands as typed
          if (!cell) out.push("");
          else if (cell.n !== undefined) out.push(byCode(cell.n, grid.fmtCodes[cell.s ?? 0], date1904));
          else out.push(!german() && grid.rawAt(r, c)?.t === T_BOOL ? bool(cell.v === "WAHR") : cell.v);
        }
        return out;
      } };
    }
  }
}

const quote = (s: string) => /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
/** Writes `<i>.csv` into `dir`. One row and one column more than Monet keeps are written, so that it can say it cut. */
export async function sheetsToCsv(format: string, path: string, dir: string): Promise<{ name: string; path: string }[]> {
  const out: { name: string; path: string }[] = [];
  for await (const t of tables(format, path)) {
    const file = join(dir, `${out.length}.csv`), fd = openSync(file, "w");
    try {
      let buf = "";
      for (let r = 0; r < Math.min(t.rows, SHEET_MAX_ROWS + 1); r++) {
        buf += t.row(r).slice(0, SHEET_MAX_COLS + 1).map(quote).join(",") + "\n";
        if (buf.length > 1 << 20) { writeSync(fd, buf); buf = ""; }
      }
      writeSync(fd, buf);
    } finally { closeSync(fd); }
    out.push({ name: t.name, path: file });
    if (out.length >= 100) break;
  }
  if (!out.length) throw unreadable();
  return out;
}

// OpenDocument spreadsheets: content.xml streamed. Every cell carries the text it shows (text:p), formulas and formats
// already applied by the program that wrote it, so that text is what Monet shows.
import type { Zip } from "../../viewer/types";
import { XmlScanner, attr, decodeEntities, textPieces, unreadable } from "../../viewer/read/util";
import type { TableOut } from "./numbers";

const MAX_ROWS = 1_000_000, MAX_COLS = 1000, MAX_CELLS = 8_000_000, MAX_CHARS = 50_000_000;
const count = (a: string, name: string) => Math.max(1, Math.floor(Number(attr(a, name) ?? 1)) || 1);

export async function odsTables(zip: Zip): Promise<TableOut[]> {
  const s = zip.stream("content.xml");
  if (!s) throw unreadable();
  const out: TableOut[] = [];
  let name = "", grid = new Map<number, string[]>(), rows = 0, cols = 0;
  let y = 0, x = 0, inTable = false, row: string[] = [], rowTimes = 1, colTimes = 1, cell: string | null = null, paras = 0, inP = 0, skip = 0, cells = 0, chars = 0;
  const sc = new XmlScanner({
    open(n, a) {
      if (skip || n === "office:annotation" || n === "table:shapes") { skip++; return; }
      if (n === "table:table" && !inTable) { inTable = true; name = attr(a, "table:name") ?? "Tabelle"; grid = new Map(); rows = cols = y = 0; }
      else if (n === "table:table-row") { row = []; x = 0; rowTimes = count(a, "table:number-rows-repeated"); }
      else if (n === "table:table-cell" || n === "table:covered-table-cell") { cell = ""; paras = 0; colTimes = count(a, "table:number-columns-repeated"); }
      else if (cell === null) return;
      else if (n === "text:p") { if (paras++) cell += "\n"; inP++; }
      else if (n === "text:s") cell += " ".repeat(Math.min(count(a, "text:c"), 1000));
      else if (n === "text:tab") cell += "\t";
      else if (n === "text:line-break") cell += "\n";
    },
    close(n) {
      if (skip) { skip--; return; }
      if (n === "text:p") inP = Math.max(0, inP - 1);
      else if (n === "table:table-cell" || n === "table:covered-table-cell") {
        if (cell) {
          for (let k = 0; k < colTimes && x + k < MAX_COLS; k++) { while (row.length < x + k) row.push(""); row[x + k] = cell; }
        }
        x += colTimes; cell = null;
      } else if (n === "table:table-row") {
        if (row.length) {
          const len = row.reduce((a, c) => a + c.length, 0);
          for (let k = 0; k < rowTimes && y + k < MAX_ROWS; k++) {
            if ((cells += row.length) > MAX_CELLS || (chars += len) > MAX_CHARS) throw unreadable();
            grid.set(y + k, row);
          }
          rows = Math.min(MAX_ROWS, y + rowTimes); cols = Math.max(cols, row.length);
        }
        y += rowTimes;
      } else if (n === "table:table" && inTable) {
        const g = grid;
        out.push({ name, rows, cols, row: r => g.get(r) ?? [] });
        inTable = false;
      }
    },
    text(t) {
      if (skip || !inP || cell === null) return;
      cell += decodeEntities(t);
      if (cell.length > 1 << 20) throw unreadable();
    },
  });
  for await (const piece of textPieces(s)) sc.feed(piece);
  if (!out.length) throw unreadable();
  return out;
}

// csv and tsv through docsniff's CsvReader, 1 MiB at a time, into the same compact grid the xlsx reader uses.
import { CsvReader, detectDelimiter, extOf } from "../../server/docsniff";
import type { Bytes, Sheet } from "../types";
import { Grid, MAX_CHARS, MAX_ROWS } from "./grid";
import { Reporter, Slicer, chunksOf, pickEncoding, throwIfAborted } from "./util";

const NUM = /^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/, NUM_DE = /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/;
/** A cell that is a number written as text: 12, -3,5, 1.234,56. Leading zeros stay text (ids, postcodes). */
function numberOf(s: string): number {
  if (!NUM.test(s) && !NUM_DE.test(s)) return NaN;
  return Number(NUM.test(s) ? s.replace(",", ".") : s.replace(/\./g, "").replace(",", "."));
}

export async function openCsv(src: Bytes, name: string, onProgress?: (s: Sheet) => void, signal?: AbortSignal): Promise<Sheet> {
  const g = new Grid(name);
  g.styles = [{}, { align: "right" }];
  g.textNumberStyle = 1; g.parseTextNumber = numberOf;
  const rep = new Reporter<Sheet>(onProgress ? [onProgress] : [], 60), slicer = new Slicer(10);
  const widths: number[] = [];
  let reader: CsvReader | null = null, dec: TextDecoder | null = null, row = 0, stop = false;
  const finishWidths = () => { for (let c = 0; c < widths.length; c++) g.colW[c] = Math.min(360, Math.max(48, widths[c] * 7 + 16)); };
  const onRow = (r: string[]): boolean => {
    if (row >= MAX_ROWS || g.chars > MAX_CHARS) { g.truncated = true; stop = true; return false; }
    g.beginRow(row);
    for (let c = 0; c < r.length; c++) {
      const t = r[c];
      if (t === "") continue;
      g.addText(c, !Number.isNaN(numberOf(t)) ? 1 : 0, t);
      if (row < 200 && t.length > (widths[c] ?? 0)) widths[c] = t.length;
    }
    if (++row === 200) finishWidths();
    return true;
  };
  let first = true;
  for await (const chunk of chunksOf(src, 1 << 20)) {
    throwIfAborted(signal);
    let bytes = chunk;
    if (first) {
      first = false;
      const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      dec = new TextDecoder(pickEncoding(bytes.subarray(0, 65536)));
      if (bom) bytes = bytes.subarray(3);
      const text = dec.decode(bytes, { stream: true });
      reader = new CsvReader(detectDelimiter(text, extOf(name) === "tsv" ? "tsv" : "csv"), onRow);
      reader.feed(text);
    } else reader!.feed(dec!.decode(bytes, { stream: true }));
    if (stop) break;
    rep.tick(g, g.rows);
    await slicer.maybe(signal);
  }
  if (reader && !stop) { reader.feed(dec!.decode()); reader.end(); }
  if (row < 200) finishWidths();
  g.endRow();
  g.done = true;
  rep.done(g);
  return g;
}

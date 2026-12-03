// The incremental update writer: new and changed objects are appended to the file with a new xref section (a table
// when the file used tables, a stream when it used streams) and a trailer with /Prev. The original bytes stay as
// they were. A file that had to be rebuilt (its xref was wrong) gets a complete new section instead, with no /Prev.
import { Name, Out, Ref, Stream, isDict, writeIndirect, writeObj, type Dict, type PObj } from "./objects";
import type { PdfDoc } from "./reader";

export class Update {
  next: number;
  readonly changed = new Map<number, PObj>();
  private helv: Ref | null = null;
  constructor(readonly doc: PdfDoc) { this.next = doc.nextNumber; }

  /** A new indirect object. */
  add(o: PObj): Ref { const n = this.next++; this.changed.set(n, o); return new Ref(n, 0); }
  set(r: Ref, o: PObj) { this.changed.set(r.n, o); }
  /** The object as it is now (changed or from the file). */
  get(r: PObj): PObj { return r instanceof Ref ? (this.changed.has(r.n) ? this.changed.get(r.n)! : this.doc.get(r)) : r; }
  /** A writable copy of a dictionary object; later calls give the same copy. */
  dictFor(r: Ref): Dict {
    const have = this.changed.get(r.n);
    if (isDict(have)) return have;
    const cur = this.doc.get(r);
    const d: Dict = isDict(cur) ? new Map(cur) : new Map();
    this.changed.set(r.n, d);
    return d;
  }
  /** The Helvetica every appearance stream shares. */
  helvetica(): Ref {
    return (this.helv ??= this.add(new Map<string, PObj>([["Type", new Name("Font")], ["Subtype", new Name("Type1")], ["BaseFont", new Name("Helvetica")], ["Encoding", new Name("WinAnsiEncoding")]])));
  }

  /** The whole new file: the original bytes plus the appended section. */
  serialize(): Uint8Array {
    const doc = this.doc, out = new Out();
    out.bytes(doc.bytes);
    const last = doc.bytes[doc.bytes.length - 1];
    if (last !== 10 && last !== 13) out.put("\n");
    const base = doc.base;
    const at = new Map<number, number>();
    const nums = [...this.changed.keys()].sort((a, b) => a - b);
    for (const n of nums) {
      at.set(n, out.length - base);
      const e = doc.xref.get(n);
      writeIndirect(n, e && e.t === 1 ? e.b : 0, this.changed.get(n)!, out);
    }
    const full = doc.rebuilt;
    // every entry of the new section: only the changed ones, or (rebuilt) all of them
    const entries = new Map<number, { t: 0 | 1 | 2; a: number; b: number }>();
    if (full) for (const [n, e] of doc.xref) entries.set(n, e);
    for (const n of nums) { const e = doc.xref.get(n); entries.set(n, { t: 1, a: at.get(n)!, b: e && e.t === 1 ? e.b : 0 }); }
    const useStream = doc.streamSections || (full && [...entries.values()].some(e => e.t === 2));
    const size = Math.max(doc.nextNumber, this.next) + (useStream ? 1 : 0);
    const tr: Dict = new Map();
    for (const k of ["Root", "Info", "ID"]) { const v = doc.trailer.get(k); if (v !== undefined) tr.set(k, v); }
    if (!full) tr.set("Prev", doc.lastStart);
    const xrefAt = out.length - base;
    if (useStream) {
      const xn = size - 1;
      entries.set(xn, { t: 1, a: xrefAt, b: 0 });
      if (full) entries.set(0, { t: 0, a: 0, b: 65535 });
      const keys = [...entries.keys()].sort((a, b) => a - b);
      const index: number[] = [], data: number[] = [];
      let run = -1, count = 0;
      for (const n of keys) {
        if (n !== run + count || count === 0) { if (count) index.push(run, count); run = n; count = 0; }
        count++;
        const e = entries.get(n)!;
        data.push(e.t, (e.a >>> 24) & 255, (e.a >>> 16) & 255, (e.a >>> 8) & 255, e.a & 255, (e.b >> 8) & 255, e.b & 255);
      }
      if (count) index.push(run, count);
      const d: Dict = new Map(tr);
      d.set("Type", new Name("XRef")); d.set("Size", size); d.set("W", [1, 4, 2]); d.set("Index", index);
      writeIndirect(xn, 0, new Stream(d, Uint8Array.from(data)), out);
    } else {
      if (full) entries.set(0, { t: 0, a: 0, b: 65535 });
      const keys = [...entries.keys()].sort((a, b) => a - b);
      out.put("xref\n");
      for (let i = 0; i < keys.length;) {
        let j = i;
        while (j + 1 < keys.length && keys[j + 1] === keys[j] + 1) j++;
        out.put(`${keys[i]} ${j - i + 1}\n`);
        for (let k = i; k <= j; k++) {
          const e = entries.get(keys[k])!;
          out.put(`${String(e.t === 1 ? e.a : 0).padStart(10, "0")} ${String(e.b).padStart(5, "0")} ${e.t === 1 ? "n" : "f"} \n`);
        }
        i = j + 1;
      }
      tr.set("Size", size);
      out.put("trailer\n"); writeObj(tr, out); out.put("\n");
    }
    out.put(`startxref\n${xrefAt}\n%%EOF\n`);
    return out.done();
  }
}

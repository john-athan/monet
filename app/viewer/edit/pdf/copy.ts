// A new file from chosen pages of one or several PDFs ("Seiten herauslösen", "Zusammenfügen"). Everything reachable
// from the pages is copied once and renumbered; pages that are not chosen are never reached (a reference to one
// becomes null), so nothing dangles. Streams are copied as they are, filters and all.
import { Name, Out, Ref, Stream, dict, isDict, isName, str, textOf, writeIndirect, type Dict, type PObj } from "./objects";
import type { PdfDoc } from "./reader";

export interface Source { doc: PdfDoc; /** 0-based page indexes in the order they go into the new file */ pages: number[] }

export function pagesLabel(nums: number[]): string {
  const s = [...new Set(nums)].sort((a, b) => a - b), parts: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i ? `${s[i]}-${s[j]}` : String(s[i]));
    i = j + 1;
  }
  return parts.join(",");
}

export function buildCopy(sources: Source[]): Uint8Array {
  for (const s of sources) if (s.doc.encrypted) throw new Error("Diese PDF ist verschlüsselt.");
  const objs = new Map<number, PObj>();
  let next = 3; // 1 catalog, 2 page tree
  const maps = new Map<PdfDoc, Map<number, number>>();
  const queue: { doc: PdfDoc; n: number; newN: number }[] = [];
  const pageNums = new Map<PdfDoc, Map<number, number>>(); // doc -> original page object number -> new number (chosen only)
  const survive = new Map<PdfDoc, Set<number>>();
  const kids: Ref[] = [];

  const want = (doc: PdfDoc, n: number): Ref => {
    let m = maps.get(doc);
    if (!m) maps.set(doc, m = new Map());
    let t = m.get(n);
    if (t === undefined) { t = next++; m.set(n, t); queue.push({ doc, n, newN: t }); }
    return new Ref(t, 0);
  };

  /** Deep copy with references remapped. */
  const conv = (doc: PdfDoc, o: PObj, depth = 0): PObj => {
    if (depth > 200) return null;
    if (o instanceof Ref) {
      const target = doc.getNum(o.n);
      if (target === null || target === undefined) return null;
      const all = allPages.get(doc)!;
      if (all.has(o.n)) {
        // a page object: only the chosen ones come along, and they are already numbered
        const n = pageNums.get(doc)!.get(o.n);
        return n === undefined ? null : new Ref(n, 0);
      }
      return want(doc, o.n);
    }
    if (Array.isArray(o)) return o.map(x => conv(doc, x, depth + 1));
    if (o instanceof Stream) return new Stream(conv(doc, o.dict, depth + 1) as Dict, o.raw);
    if (isDict(o)) {
      const d: Dict = new Map();
      const keep = survive.get(doc)!;
      for (const [k, v] of o) {
        if (k === "Kids" && Array.isArray(v) && (o.has("T") || o.has("FT") || o.has("Parent"))) {
          // a field node keeps only the widgets and nodes that live on the chosen pages
          d.set(k, v.filter(x => x instanceof Ref && keep.has(x.n)).map(x => conv(doc, x, depth + 1)));
        } else d.set(k, conv(doc, v, depth + 1));
      }
      return d;
    }
    return o;
  };

  const allPages = new Map<PdfDoc, Set<number>>();
  // 1. number the chosen pages, in order
  for (const s of sources) {
    allPages.set(s.doc, new Set(s.doc.pages().map(p => p.ref.n)));
    const m = pageNums.get(s.doc) ?? new Map<number, number>();
    pageNums.set(s.doc, m);
    for (const i of s.pages) {
      const p = s.doc.pages()[i];
      if (!p) continue;
      if (m.has(p.ref.n)) throw new Error("page twice");
      const n = next++; m.set(p.ref.n, n); kids.push(new Ref(n, 0));
    }
  }
  // 2. which form nodes live on chosen pages
  for (const s of sources) {
    const keep = survive.get(s.doc) ?? new Set<number>();
    survive.set(s.doc, keep);
    for (const i of s.pages) {
      const p = s.doc.pages()[i];
      const an = p && s.doc.get(p.dict.get("Annots"));
      if (!Array.isArray(an)) continue;
      for (const a of an) {
        const ad = s.doc.get(a);
        if (!(a instanceof Ref) || !isDict(ad) || !isName(ad.get("Subtype"), "Widget")) continue;
        keep.add(a.n);
        let par = ad.get("Parent");
        for (let k = 0; k < 20 && par instanceof Ref && !keep.has(par.n); k++) { keep.add(par.n); const pd = s.doc.get(par); par = isDict(pd) ? pd.get("Parent") : null; }
      }
    }
  }
  // 3. the pages
  for (const s of sources) {
    const m = pageNums.get(s.doc)!;
    const chosen = new Set(m.keys());
    for (const i of s.pages) {
      const p = s.doc.pages()[i];
      if (!p) continue;
      const d: Dict = new Map(p.dict);
      for (const k of ["Resources", "MediaBox", "CropBox"]) if (!d.has(k) && p.inherited[k] !== undefined) d.set(k, p.inherited[k]);
      d.set("Rotate", p.rotate);
      d.delete("Parent"); d.delete("Thumb");
      const an = s.doc.get(d.get("Annots"));
      if (Array.isArray(an)) d.set("Annots", an.filter(a => !deadLink(s.doc, a, chosen)));
      const out = conv(s.doc, d) as Dict;
      out.set("Parent", new Ref(2, 0));
      out.set("Type", new Name("Page"));
      objs.set(m.get(p.ref.n)!, out);
    }
  }
  // 4. everything they reach
  while (queue.length) {
    const q = queue.shift()!;
    objs.set(q.newN, conv(q.doc, q.doc.getNum(q.n)));
  }
  // 5. the form: top-level nodes, names made unique across the sources, resources merged by name (the first one
  //    wins, since every field also gets /NeedAppearances so viewers redraw them with their own fonts)
  const top: Ref[] = [], used = new Set<string>(), fonts: Dict = new Map();
  let da: PObj = null;
  const doneDocs = new Set<PdfDoc>();
  for (const s of sources) {
    if (doneDocs.has(s.doc)) continue;
    doneDocs.add(s.doc);
    const keep = survive.get(s.doc)!, m = maps.get(s.doc);
    const mine = new Set<string>();
    for (const n of keep) {
      const d = s.doc.getNum(n);
      if (!isDict(d) || d.get("Parent") instanceof Ref || !m?.has(n)) continue;
      const nr = m.get(n)!, od = objs.get(nr);
      if (isDict(od) && od.has("T")) {
        let t = textOf(od.get("T") as PObj), c = 1;
        const base = t;
        mine.add(base);
        while (used.has(t)) t = `${base}_${++c}`;
        if (t !== base) od.set("T", str(t));
        used.add(t);
      }
      top.push(new Ref(nr, 0));
    }
    const af = s.doc.acroForm();
    if (af && keep.size) {
      const dr = s.doc.get(af.get("DR")), fd = isDict(dr) ? s.doc.get(dr.get("Font")) : null;
      if (isDict(fd)) for (const [k, v] of fd) if (!fonts.has(k)) fonts.set(k, conv(s.doc, v));
      if (da === null && af.has("DA")) da = conv(s.doc, af.get("DA") ?? null);
    }
  }
  // fonts converted after step 4 may have queued objects
  while (queue.length) { const q = queue.shift()!; objs.set(q.newN, conv(q.doc, q.doc.getNum(q.n))); }
  const cat: Dict = dict({ Type: new Name("Catalog"), Pages: new Ref(2, 0) });
  if (top.length) cat.set("AcroForm", dict({ Fields: top, NeedAppearances: true, DA: da ?? undefined, DR: fonts.size ? dict({ Font: fonts }) : undefined }));
  objs.set(1, cat);
  objs.set(2, dict({ Type: new Name("Pages"), Kids: kids, Count: kids.length }));

  // write: header, objects in number order, a classic table
  const out = new Out();
  out.put("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
  const at = new Map<number, number>();
  const nums = [...objs.keys()].sort((a, b) => a - b);
  for (const n of nums) { at.set(n, out.length); writeIndirect(n, 0, objs.get(n)!, out); }
  const size = nums[nums.length - 1] + 1, xr = out.length;
  out.put(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let n = 1; n < size; n++) out.put(at.has(n) ? `${String(at.get(n)).padStart(10, "0")} 00000 n \n` : "0000000000 00000 f \n");
  out.put(`trailer\n<</Size ${size}/Root 1 0 R>>\nstartxref\n${xr}\n%%EOF\n`);
  return out.done();
}

/** A link whose target page is not in the new file would point nowhere. */
function deadLink(doc: PdfDoc, a: PObj, chosen: Set<number>): boolean {
  const d = doc.get(a);
  if (!isDict(d) || !isName(d.get("Subtype"), "Link")) return false;
  const first = (x: PObj): PObj => { const v = doc.get(x); return Array.isArray(v) ? v[0] : null; };
  let t = first(d.get("Dest") ?? null);
  const act = doc.get(d.get("A"));
  if (t === null && isDict(act)) t = first(act.get("D") ?? null);
  const all = new Set(doc.pages().map(p => p.ref.n));
  return t instanceof Ref && all.has(t.n) && !chosen.has(t.n);
}

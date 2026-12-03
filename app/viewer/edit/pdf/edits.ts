// What the view holds until the file is saved (annotations added, field values, pages turned, deleted and moved)
// and how it becomes an incremental update. The view's Ops only change this state; `buildUpdate` is the one writer.
import { Name, Ref, Stream, dict, isDict, num, str, type PObj } from "./objects";
import { buildAnnot, formXObject, showText, type Annot } from "./annots";
import type { Field, PdfDoc } from "./reader";
import { Update } from "./update";

export interface PageSlot { orig: number; /** extra rotation on top of the page's own, 0, 90, 180, 270 */ turn: number }
export interface EditState {
  /** the pages that remain, in their new order */
  slots: PageSlot[];
  annots: Annot[];
  /** field name -> text, or for a check box "on" or "off", for a radio button the on state of the chosen widget */
  fields: Map<string, string>;
}
export const newState = (doc: PdfDoc): EditState => ({ slots: doc.pages().map(p => ({ orig: p.index, turn: 0 })), annots: [], fields: new Map() });

/** True when the page list changed in a way that needs the page tree rewritten. */
export function treeChanged(doc: PdfDoc, st: EditState): boolean {
  const n = doc.pages().length;
  return st.slots.length !== n || st.slots.some((s, i) => s.orig !== i);
}
export function hasChanges(doc: PdfDoc, st: EditState): boolean {
  return st.annots.length > 0 || st.fields.size > 0 || treeChanged(doc, st) || st.slots.some(s => s.turn !== 0);
}

export async function buildUpdate(doc: PdfDoc, st: EditState): Promise<Update> {
  if (doc.encrypted) throw new Error("Diese PDF ist verschlüsselt.");
  const u = new Update(doc);
  const pages = doc.pages();
  const kept = new Set(st.slots.map(s => s.orig));

  // annotations, appended to each page's /Annots
  const added = new Map<number, Ref[]>();
  for (const a of st.annots) {
    const p = pages[a.page];
    if (!p || !kept.has(a.page)) continue;
    const r = await buildAnnot(u, a, p.ref);
    (added.get(a.page) ?? added.set(a.page, []).get(a.page)!).push(r);
  }
  for (const [pi, refs] of added) {
    const p = pages[pi], pd = u.dictFor(p.ref), cur = pd.get("Annots");
    if (cur instanceof Ref && Array.isArray(doc.get(cur))) {
      u.set(cur, [...(u.get(cur) as PObj[]), ...refs]);
    } else {
      const arr = Array.isArray(cur) ? cur : Array.isArray(doc.get(cur ?? null)) ? (doc.get(cur ?? null) as PObj[]) : [];
      pd.set("Annots", [...arr, ...refs]);
    }
  }

  // form fields
  if (st.fields.size) {
    const byName = new Map(doc.fields().map(f => [f.name, f]));
    for (const [name, value] of st.fields) { const f = byName.get(name); if (f) setField(u, f, value); }
    needAppearances(u);
  }

  // page rotation, then the tree
  const tree = treeChanged(doc, st);
  for (const s of st.slots) {
    const p = pages[s.orig];
    if (s.turn || tree) {
      const pd = u.dictFor(p.ref);
      pd.set("Rotate", (p.rotate + s.turn) % 360);
      if (tree) {
        // the nodes in between are gone: what a page inherited becomes its own
        for (const k of ["Resources", "MediaBox", "CropBox"]) if (!pd.has(k) && p.inherited[k] !== undefined) pd.set(k, p.inherited[k]);
      }
    }
  }
  if (tree) {
    const rootRef = doc.catalog.get("Pages");
    if (!(rootRef instanceof Ref)) throw new Error("page tree");
    const root = u.dictFor(rootRef);
    root.set("Kids", st.slots.map(s => pages[s.orig].ref));
    root.set("Count", st.slots.length);
    root.delete("Parent");
    for (const s of st.slots) u.dictFor(pages[s.orig].ref).set("Parent", rootRef);
  }
  return u;
}

/** The page dictionary's /Rotate and everything else stay; this only makes viewers redraw fields. */
function needAppearances(u: Update) {
  const doc = u.doc, cat = doc.catalog, af = cat.get("AcroForm");
  if (af instanceof Ref) u.dictFor(af).set("NeedAppearances", true);
  else if (isDict(af)) { const c = new Map(af); c.set("NeedAppearances", true); u.dictFor(doc.trailer.get("Root") as Ref).set("AcroForm", c); }
}

/** A field's value: /V, the widgets' /AS for check boxes and radio buttons, a simple appearance for text. */
export function setField(u: Update, f: Field, value: string) {
  const fd = u.dictFor(f.ref);
  if (f.type === "text" || f.type === "choice") {
    fd.set("V", str(value));
    if (f.type === "text") for (const w of f.widgets) {
      const wd = u.dictFor(w.ref);
      wd.set("AP", dict({ N: u.add(textAppearance(u, f, w.rect, value)) }));
    }
  } else if (f.type === "check") {
    const on = f.widgets.find(w => w.on)?.on ?? "Yes", v = value === "on" ? on : "Off";
    fd.set("V", new Name(v));
    for (const w of f.widgets) u.dictFor(w.ref).set("AS", new Name(value === "on" ? (w.on ?? on) : "Off"));
  } else if (f.type === "radio") {
    fd.set("V", new Name(value || "Off"));
    for (const w of f.widgets) u.dictFor(w.ref).set("AS", new Name(w.on && w.on === value ? value : "Off"));
  }
}

/** The simple appearance of a text field, from its /DA (font size and color) and its rectangle. */
function textAppearance(u: Update, f: Field, rect: [number, number, number, number], value: string): Stream {
  const w = rect[2] - rect[0], h = rect[3] - rect[1];
  const m = /([\d.]+)\s+Tf/.exec(f.da);
  let fs = m ? parseFloat(m[1]) : 0;
  if (!(fs > 0)) fs = f.multiline ? 12 : Math.max(6, Math.min(12, h * 0.7));
  const color = f.da.replace(/\/\S+\s+[\d.]+\s+Tf/, "").trim() || "0 g";
  const lines = f.multiline ? value.split("\n") : [value.replace(/\n/g, " ")];
  const y0 = f.multiline ? h - 2 - fs * 0.9 : (h - fs) / 2 + fs * 0.22;
  const body = lines.map(l => showText(l)).join(` T* `);
  const cs = `/Tx BMC q 1 1 ${num(w - 2)} ${num(h - 2)} re W n BT /Helv ${num(fs)} Tf ${color} ${num(fs * 1.15)} TL 2 ${num(y0)} Td ${body} ET Q EMC`;
  return formXObject([0, 0, w, h], cs, dict({ Font: dict({ Helv: u.helvetica() }) }));
}

export function isEncryptedMessage(doc: PdfDoc): string | null { return doc.encrypted ? "Diese PDF ist verschlüsselt." : null; }

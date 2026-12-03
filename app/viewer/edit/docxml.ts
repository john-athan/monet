// A small XML reader for the docx editor: it finds elements by position and never rebuilds what it did not change.
// Everything the editor leaves alone stays the bytes it was, so the scanner only measures.

export const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

export interface XEl {
  name: string;
  /** start of `<`, end after `>` of the closing tag (or of the self-closing tag) */
  s: number; e: number;
  /** content between the tags: [ts, te) (empty for a self-closing tag) */
  ts: number; te: number;
  self: boolean;
  /** the raw text between the name and `>` (without the closing slash) */
  attrs: string;
}

interface Tag { kind: "open" | "close" | "self" | "skip"; name: string; attrs: string; end: number }

/** The tag or markup starting at `i` (a `<`). `end` is the index after its `>`; -1 when the text ends inside it. */
function tagAt(x: string, i: number): Tag {
  const c = x.charCodeAt(i + 1);
  if (c === 33) { // <! comment, CDATA, doctype
    const cm = x.startsWith("<!--", i), cd = x.startsWith("<![CDATA[", i);
    const e = x.indexOf(cm ? "-->" : cd ? "]]>" : ">", i + 2);
    return { kind: "skip", name: "", attrs: "", end: e < 0 ? -1 : e + (cm || cd ? 3 : 1) };
  }
  if (c === 63) { const e = x.indexOf("?>", i); return { kind: "skip", name: "", attrs: "", end: e < 0 ? -1 : e + 2 }; }
  let j = i + 1, q = 0;
  for (; j < x.length; j++) {
    const ch = x.charCodeAt(j);
    if (q) { if (ch === q) q = 0; continue; }
    if (ch === 34 || ch === 39) q = ch;
    else if (ch === 62) break;
  }
  if (j >= x.length) return { kind: "skip", name: "", attrs: "", end: -1 };
  if (c === 47) return { kind: "close", name: x.slice(i + 2, j).trim(), attrs: "", end: j + 1 };
  let k = i + 1;
  while (k < j) { const ch = x.charCodeAt(k); if (ch <= 32 || ch === 47) break; k++; }
  const self = x.charCodeAt(j - 1) === 47;
  return { kind: self ? "self" : "open", name: x.slice(i + 1, k), attrs: x.slice(k, self ? j - 1 : j), end: j + 1 };
}

/** The index after the element that opens at `start` (its open tag ends at `after`); -1 when it never closes. */
function endOf(x: string, name: string, after: number): { te: number; e: number } {
  let depth = 1;
  for (let i = x.indexOf("<", after); i >= 0; i = x.indexOf("<", i)) {
    const t = tagAt(x, i);
    if (t.end < 0) break;
    if (t.kind === "open") depth++;
    else if (t.kind === "close" && --depth === 0) return t.name === name ? { te: i, e: t.end } : { te: -1, e: -1 };
    i = t.end;
  }
  return { te: -1, e: -1 };
}

/** The child elements of x[from, to): text and comments between them are skipped. Throws when the markup is broken. */
export function kids(x: string, from: number, to: number): XEl[] {
  const out: XEl[] = [];
  for (let i = x.indexOf("<", from); i >= 0 && i < to; i = x.indexOf("<", i)) {
    const t = tagAt(x, i);
    if (t.end < 0 || t.kind === "close") throw new Error("xml");
    if (t.kind === "skip") { i = t.end; continue; }
    if (t.kind === "self") { out.push({ name: t.name, s: i, e: t.end, ts: t.end, te: t.end, self: true, attrs: t.attrs }); i = t.end; continue; }
    const r = endOf(x, t.name, t.end);
    if (r.e < 0) throw new Error("xml");
    out.push({ name: t.name, s: i, e: r.e, ts: t.end, te: r.te, self: false, attrs: t.attrs });
    i = r.e;
  }
  return out;
}

export interface Span {
  /** the paragraph, from `<w:p` to after `</w:p>` */
  s: number; e: number;
  /** start of the nearest enclosing element (a cell, the body, a content control): only paragraphs of one parent join */
  parent: number;
  /** another paragraph lies inside it (a text box) or it lies inside one */
  nested: boolean;
}

/**
 * Every `w:p` in document order, outside the subtrees `skip` names. The reader numbers its paragraphs the same way
 * (`Block.pi`), so index k here is the paragraph the reader called k.
 */
export function paragraphs(x: string, skip: Set<string>): Span[] {
  const out: Span[] = [];
  const stack: { name: string; s: number; span: number }[] = [];
  let skipAt = -1;
  for (let i = x.indexOf("<"); i >= 0; i = x.indexOf("<", i)) {
    const t = tagAt(x, i);
    if (t.end < 0) throw new Error("xml");
    if (t.kind === "skip") { i = t.end; continue; }
    if (t.kind === "close") {
      const top = stack.pop();
      if (top) {
        if (top.span >= 0) out[top.span].e = t.end;
        if (skipAt === stack.length) skipAt = -1;
      }
      i = t.end; continue;
    }
    if (skipAt < 0 && t.name === "w:p") {
      const inP = stack.some(f => f.span >= 0);
      const span: Span = { s: i, e: t.kind === "self" ? t.end : -1, parent: stack.length ? stack[stack.length - 1].s : -1, nested: inP };
      if (inP) { for (const f of stack) if (f.span >= 0) out[f.span].nested = true; }
      out.push(span);
      if (t.kind === "open") stack.push({ name: t.name, s: i, span: out.length - 1 });
    } else if (t.kind === "open") {
      if (skipAt < 0 && skip.has(t.name)) skipAt = stack.length;
      stack.push({ name: t.name, s: i, span: -1 });
    }
    i = t.end;
  }
  if (stack.length) throw new Error("xml");
  return out;
}

/** The first child element called `name`, with the position of its text. */
export function child(x: string, el: XEl, name: string): XEl | null {
  return kids(x, el.ts, el.te).find(k => k.name === name) ?? null;
}

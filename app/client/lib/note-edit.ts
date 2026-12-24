// What the keys do to a note, as pure steps from blocks to blocks (docs/notes.md, "The editor"): Enter, Backspace, lists,
// marks, moving, the signs that turn into a list while typing. The DOM side is lib/note-editor.ts. A place is a block and
// an offset into its text; a reference inside a line is as long as its words and never cut.
import { asCard, isList, isOwn, linkify, marks, MAX_DEPTH, parse, runsText, tidyRuns, type Block, type BlockKind, type Run } from "../../shared/note";

export interface Pos { b: number; o: number }
export interface Sel { a: Pos; f: Pos }
export interface Step { doc: Block[]; sel: Sel; /** a photo row, card or rule that is marked instead of a place in the text */ pick?: number }

export const isAtom = (b: Block | undefined) => !!b && (b.k === "hr" || b.k === "photos" || b.k === "card");
export const at = (b: number, o: number): Sel => ({ a: { b, o }, f: { b, o } });
export const len = (b: Block) => runsText(b.runs).length;
export const collapsed = (s: Sel) => s.a.b === s.f.b && s.a.o === s.f.o;
export const ordered = (s: Sel): [Pos, Pos] => s.a.b < s.f.b || (s.a.b === s.f.b && s.a.o <= s.f.o) ? [s.a, s.f] : [s.f, s.a];
const para = (runs: Run[] = []): Block => ({ k: "p", runs });
/** The editor always ends in a line to write on, also below a photo. `write` leaves it out again. */
export const withTail = (doc: Block[]): Block[] => !doc.length || isAtom(doc.at(-1)) ? [...doc, para()] : doc;

export function cut(runs: Run[] | undefined, from: number, to = Infinity): Run[] {
  const out: Run[] = [];
  let i = 0;
  for (const r of runs ?? []) {
    const a = Math.max(0, from - i), z = Math.min(r.t.length, to - i);
    if (z > a) out.push({ ...r, t: r.t.slice(a, z) });
    i += r.t.length;
  }
  return out;
}
const splice = (doc: Block[], at: number, n: number, ...blocks: Block[]) => [...doc.slice(0, at), ...blocks, ...doc.slice(at + n)];
/** A list line without its list: the text on its own. */
const plainOf = (b: Block): Block => para(b.runs);

/** The text between two places goes; what is left of the first and the last line joins. */
export function remove(doc: Block[], sel: Sel): Step {
  const [s, e] = ordered(sel);
  if (collapsed(sel)) return { doc, sel };
  const first = doc[s.b], last = doc[e.b];
  const tail = isAtom(last) ? [] : cut(last.runs, e.o);
  const head = isAtom(first) ? para(tail) : { ...first, runs: tidyRuns([...cut(first.runs, 0, s.o), ...tail]) };
  return { doc: withTail(splice(doc, s.b, e.b - s.b + 1, head)), sel: at(s.b, isAtom(first) ? 0 : s.o) };
}
/** Puts runs where the caret is, over what is selected. */
export function insertRuns(doc0: Block[], sel0: Sel, runs: Run[]): Step {
  const { doc, sel } = remove(doc0, sel0), { b, o } = sel.a, cur = doc[b], n = runs.reduce((k, r) => k + r.t.length, 0);
  if (isAtom(cur)) return { doc: splice(doc, b + 1, 0, para(runs)), sel: at(b + 1, n) };
  return { doc: splice(doc, b, 1, { ...cur, runs: tidyRuns([...cut(cur.runs, 0, o), ...runs, ...cut(cur.runs, o)]) }), sel: at(b, o + n) };
}
/** The marks the next letter gets: those of the letter before the caret. */
export function marksAt(doc: Block[], p: Pos): string {
  let i = 0;
  for (const r of doc[p.b]?.runs ?? []) { i += r.t.length; if (i >= p.o && p.o > 0) return r.m ?? ""; }
  return "";
}
/** Several blocks at the caret (a paste, a photo): the first and the last text join the line they land in. */
export function insertBlocks(doc0: Block[], sel0: Sel, blocks: Block[]): Step {
  if (!blocks.length) return { doc: doc0, sel: sel0 };
  if (blocks.length === 1 && blocks[0].k === "p") return insertRuns(doc0, sel0, blocks[0].runs ?? []);
  const { doc, sel } = remove(doc0, sel0), { b, o } = sel.a, cur = doc[b];
  if (isAtom(cur)) { const d = withTail(splice(doc, b + 1, 0, ...blocks)); return { doc: d, sel: endOf(d, b + blocks.length) }; }
  const before = cut(cur.runs, 0, o), after = cut(cur.runs, o), put = blocks.slice();
  // an empty line gives way; a line with words keeps them and its kind, and takes a first paragraph in
  const empty = !runsText(before).trim() && !runsText(after).trim();
  if (empty) { const d = withTail(splice(doc, b, 1, ...put)); return { doc: d, sel: endOf(d, b + put.length - 1) }; }
  const out: Block[] = [];
  if (before.length) {
    if (put[0].k === "p") { out.push({ ...cur, runs: tidyRuns([...before, ...(put.shift()!.runs ?? [])]) }); }
    else out.push({ ...cur, runs: before });
  }
  out.push(...put);
  let end = b + out.length - 1, eo = isAtom(out.at(-1)) ? 0 : len(out.at(-1)!);
  if (after.length) {
    const last = out.at(-1)!;
    if (!isAtom(last) && last.k === "p") out[out.length - 1] = { ...last, runs: tidyRuns([...(last.runs ?? []), ...after]) };
    else { out.push(before.length ? para(after) : { ...cur, runs: after }); if (isAtom(last)) { end++; eo = 0; } }
  }
  const d = withTail(splice(doc, b, 1, ...out));
  return isAtom(d[end]) ? { doc: d, sel: at(end + 1, 0) } : { doc: d, sel: at(end, eo) };
}
/** Behind block `b`: at the end of its text, or in the line below a photo or a card. */
function endOf(doc: Block[], b: number): Sel { return isAtom(doc[b]) ? at(b + 1, 0) : at(b, len(doc[b])); }

/** Enter. */
export function enter(doc0: Block[], sel0: Sel): Step {
  const { doc, sel } = remove(doc0, sel0), { b, o } = sel.a, cur = doc[b], n = len(cur);
  if (isAtom(cur)) return { doc: splice(doc, b + 1, 0, para()), sel: at(b + 1, 0) };
  if (!n && isList(cur.k)) return { doc: splice(doc, b, 1, cur.d ? { ...cur, d: cur.d - 1 } : para()), sel: at(b, 0) };
  if (!n && cur.k !== "p") return { doc: splice(doc, b, 1, para()), sel: at(b, 0) };
  if (cur.k === "p" && o === n) {
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(runsText(cur.runs).trim())) return { doc: splice(doc, b, 1, { k: "hr" }, para()), sel: at(b + 1, 0) };
    // a line that is one address or one reference and nothing else becomes a card
    const card = asCard(tidyRuns(linkify(trimmed(cur.runs ?? []))));
    if (card) return { doc: splice(doc, b, 1, card, para()), sel: at(b + 1, 0) };
  }
  const { n: _, ...same } = cur, fresh: Block = isList(cur.k) ? { ...same, ...(cur.k === "todo" ? { done: false } : {}), runs: [] } : cur.k === "quote" ? { k: "quote", runs: [] } : para();
  if (o === 0 && n) return { doc: splice(doc, b, 0, cur.k === "ol" && cur.n ? { ...fresh, n: cur.n } : fresh).map((x, i) => i === b + 1 && x.n ? same : x), sel: at(b + 1, 0) };
  return { doc: splice(doc, b, 1, { ...cur, runs: cut(cur.runs, 0, o) }, { ...fresh, runs: cut(cur.runs, o) }), sel: at(b + 1, 0) };
}
const trimmed = (runs: Run[]) => { const out = runs.map(r => ({ ...r })); if (out[0]) out[0].t = out[0].t.trimStart(); if (out.length) out[out.length - 1].t = out.at(-1)!.t.trimEnd(); return out; };

/** Backspace with the caret at the start of a line: first the line loses its list or its size, then it joins the one above. */
export function backAtStart(doc: Block[], b: number): Step {
  const cur = doc[b];
  if (isList(cur.k) && cur.d) return { doc: splice(doc, b, 1, { ...cur, d: cur.d - 1 }), sel: at(b, 0) };
  if (cur.k !== "p") return { doc: splice(doc, b, 1, plainOf(cur)), sel: at(b, 0) };
  if (!b) return { doc, sel: at(0, 0) };
  const prev = doc[b - 1];
  if (isAtom(prev)) return { doc, sel: at(b, 0), pick: b - 1 };
  if (!len(prev)) return { doc: splice(doc, b - 1, 1), sel: at(b - 1, 0) };
  return { doc: splice(doc, b - 1, 2, { ...prev, runs: tidyRuns([...(prev.runs ?? []), ...(cur.runs ?? [])]) }), sel: at(b - 1, len(prev)) };
}
/** Delete with the caret at the end of a line. */
export function deleteAtEnd(doc: Block[], b: number): Step {
  const cur = doc[b], next = doc[b + 1], o = len(cur);
  if (!next) return { doc, sel: at(b, o) };
  if (isAtom(next)) return !o && cur.k === "p" ? { doc: splice(doc, b, 1), sel: at(b, 0), pick: b } : { doc, sel: at(b, o), pick: b + 1 };
  return { doc: splice(doc, b, 2, { ...cur, runs: tidyRuns([...(cur.runs ?? []), ...(next.runs ?? [])]) }), sel: at(b, o) };
}
/** A photo row, a card or a rule goes; the caret stands where it was. */
export function dropAtom(doc: Block[], b: number): Step {
  const d = withTail(splice(doc, b, 1)), to = Math.min(b, d.length - 1);
  return isAtom(d[to]) ? { doc: d, sel: b > 0 && !isAtom(d[b - 1]) ? endOf(d, b - 1) : at(to, 0), pick: b > 0 && !isAtom(d[b - 1]) ? undefined : to } : { doc: d, sel: at(to, 0) };
}
export function dropPhoto(doc: Block[], b: number, i: number): Step {
  const photos = (doc[b].photos ?? []).filter((_, k) => k !== i);
  return photos.length ? { doc: splice(doc, b, 1, { k: "photos", photos }), sel: endOf(doc, b) } : dropAtom(doc, b);
}

const range = (sel: Sel): [number, number] => { const [s, e] = ordered(sel); return [s.b, e.o === 0 && e.b > s.b ? e.b - 1 : e.b]; };
/** The lines of a selection become `k`, or plain text again when all of them already are. */
export function setKind(doc: Block[], sel: Sel, k: BlockKind): Step {
  const [from, to] = range(sel), text = doc.slice(from, to + 1).filter(b => !isAtom(b)), off = text.length > 0 && text.every(b => b.k === k);
  return { sel, doc: doc.map((b, i) => {
    if (i < from || i > to || isAtom(b)) return b;
    if (off) return plainOf(b);
    return { k, ...(isList(k) ? { d: b.d ?? 0 } : {}), ...(k === "todo" ? { done: false } : {}), runs: b.runs ?? [] };
  }) };
}
export function tickAt(doc: Block[], b: number, done = !doc[b].done): Block[] { return splice(doc, b, 1, { ...doc[b], done }); }
/** Tab and Shift+Tab in a list: never deeper than one step below the line above. */
export function indent(doc: Block[], sel: Sel, by: 1 | -1): Step {
  const [from, to] = range(sel), out = doc.slice();
  for (let i = from; i <= to; i++) {
    const b = out[i];
    if (!isList(b.k)) continue;
    const above = out[i - 1], max = above && isList(above.k) ? Math.min(MAX_DEPTH, (above.d ?? 0) + 1) : 0;
    out[i] = { ...b, d: Math.max(0, by > 0 ? Math.min(max, (b.d ?? 0) + 1) : (b.d ?? 0) - 1) };
  }
  return { doc: out, sel };
}
/** Sets a mark on the selection, or takes it off when all of it has it. References and code keep out of it. */
export function toggleMark(doc: Block[], sel: Sel, m: "b" | "i" | "s" | "c"): Step {
  const [s, e] = ordered(sel);
  const part = (b: Block, i: number): [Run[], Run[], Run[]] => { const a = i === s.b ? s.o : 0, z = i === e.b ? e.o : Infinity; return [cut(b.runs, 0, a), cut(b.runs, a, z), cut(b.runs, z)]; };
  const inside = doc.slice(s.b, e.b + 1).flatMap((b, k) => isAtom(b) ? [] : part(b, s.b + k)[1]).filter(r => r.t.trim() && !(r.href && isOwn(r.href)));
  const off = inside.length > 0 && inside.every(r => r.m?.includes(m));
  return { sel, doc: doc.map((b, i) => {
    if (i < s.b || i > e.b || isAtom(b)) return b;
    const [x, y, z] = part(b, i);
    return { ...b, runs: tidyRuns([...x, ...y.map(r => r.href && isOwn(r.href) ? r : { ...r, m: marks(off ? [...(r.m ?? "")].filter(q => q !== m) : [...(r.m ?? ""), m]) }), ...z]) };
  }) };
}
/** Alt+arrows and the grip: blocks `from` to `to` move in front of block `into`. */
export function move(doc: Block[], from: number, to: number, into: number, sel: Sel): Step {
  if (into >= from && into <= to + 1) return { doc, sel };
  const part = doc.slice(from, to + 1), rest = splice(doc, from, to - from + 1), n = into > to ? into - part.length : into, by = n - from;
  // a list line that lands under something flatter does not hang in the air
  const above = rest[n - 1], cap = above && isList(above.k) ? (above.d ?? 0) + 1 : 0, over = Math.max(0, (part[0].d ?? 0) - cap);
  const put = over ? part.map(b => b.d ? { ...b, d: Math.max(0, b.d - over) } : b) : part;
  return { doc: withTail([...rest.slice(0, n), ...put, ...rest.slice(n)]), sel: { a: { b: sel.a.b + by, o: sel.a.o }, f: { b: sel.f.b + by, o: sel.f.o } } };
}
/** The lines that belong to block `b`: a list line takes what hangs below it along. */
export function family(doc: Block[], b: number): number {
  let e = b;
  if (isList(doc[b].k)) while (doc[e + 1] && isList(doc[e + 1].k) && (doc[e + 1].d ?? 0) > (doc[b].d ?? 0)) e++;
  return e;
}

const SIGNS: [RegExp, (m: RegExpExecArray) => Partial<Block>][] = [
  [/^(?:[-*+] )?\[( |x|X)?\] $/, m => ({ k: "todo", d: 0, done: /x/i.test(m[1] ?? "") })],
  [/^[-*+] $/, () => ({ k: "ul", d: 0 })],
  [/^(\d{1,4})[.)] $/, m => ({ k: "ol", d: 0, ...(m[1] === "1" ? {} : { n: Number(m[1]) }) })],
  [/^# $/, () => ({ k: "h1" })], [/^#{2,3} $/, () => ({ k: "h2" })], [/^> $/, () => ({ k: "quote" })],
];
const PAIRS: [RegExp, "b" | "s" | "c"][] = [[/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*$/, "b"], [/~~([^\s~](?:[^~]*[^\s~])?)~~$/, "s"], [/`([^\s`](?:[^`]*[^\s`])?)`$/, "c"]];
/** After a letter: "- ", "[] ", "1. ", "# ", "> " at the start of a line, **bold**, an address followed by a space. null: nothing. */
export function signs(doc: Block[], p: Pos): Step | null {
  const b = doc[p.b];
  if (!b || isAtom(b)) return null;
  const all = runsText(b.runs), t = all.slice(0, p.o);
  if (b.k === "p" || (b.k === "ul" && /^\[/.test(t))) for (const [re, make] of SIGNS) {
    const m = re.exec(t);
    if (!m) continue;
    const { d, ...as } = make(m);
    return { doc: splice(doc, p.b, 1, { ...as, ...(d !== undefined ? { d: b.d ?? d } : {}), runs: cut(b.runs, p.o) } as Block), sel: at(p.b, 0) };
  }
  for (const [re, m] of PAIRS) {
    const x = re.exec(t);
    if (!x) continue;
    const w = m === "c" ? 1 : 2, inner = cut(b.runs, x.index + w, p.o - w);
    if (inner.some(r => r.href) || cut(b.runs, x.index, p.o).some(r => r.m?.includes("c"))) continue;
    return { doc: splice(doc, p.b, 1, { ...b, runs: tidyRuns([...cut(b.runs, 0, x.index), ...inner.map(r => ({ ...r, m: marks([...(r.m ?? ""), m]) })), ...cut(b.runs, p.o)]) }), sel: at(p.b, p.o - 2 * w) };
  }
  if (/\s$/.test(t)) { const runs = linkify(b.runs ?? []); if (runs.length !== tidyRuns(b.runs ?? []).length) return { doc: splice(doc, p.b, 1, { ...b, runs }), sel: at(p.b, p.o) }; }
  return null;
}

/** "@Ber" before the caret: the words to look for and where they start; null: no reference is being typed. */
export function asking(doc: Block[], sel: Sel): { q: string; from: Pos } | null {
  if (!collapsed(sel) || isAtom(doc[sel.a.b])) return null;
  const { b, o } = sel.a, t = runsText(cut(doc[b].runs, 0, o)), m = /(?:^|[\s(])@([^\s@][^@\n]{0,40}|)$/u.exec(t);
  return m && !/\s{2}$|\s\S+\s\S+\s\S+\s/.test(m[1]) ? { q: m[1], from: { b, o: o - m[1].length - 1 } } : null;
}
/** Something of Monet at the caret: alone on its line a card (photos: a row), else in the line. */
export function insertRef(doc: Block[], sel: Sel, r: { href: string; title: string }): Step {
  const s = remove(doc, sel), cur = s.doc[s.sel.a.b];
  if (cur && cur.k === "p" && !runsText(cur.runs).trim()) return insertBlocks(s.doc, s.sel, [{ k: "card", href: r.href, title: r.title }]);
  const next = runsText(cut(cur?.runs, s.sel.a.o))[0];
  return insertRuns(s.doc, s.sel, [{ t: r.title || r.href, href: r.href }, ...(next && /[\s.,;:!?)]/.test(next) ? [] : [{ t: " " }])]);
}
export function insertPhotos(doc: Block[], sel: Sel, ids: number[], pick?: number): Step {
  const photos = ids.map(id => ({ id, alt: "" }));
  if (pick !== undefined && doc[pick]?.k === "photos") { const d = splice(doc, pick, 1, { k: "photos", photos: [...doc[pick].photos!, ...photos] }); return { doc: d, sel: endOf(d, pick) }; }
  return insertBlocks(doc, sel, [{ k: "photos", photos }]);
}

/** Pasted plain text: every line its own block, Markdown signs understood. */
export const fromText = (t: string): Block[] => parse(t.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "").split("\n").join("\n\n"));
/** For another app: the words with simple signs, nothing escaped. */
export function toText(blocks: Block[], name: (href: string, t: string) => string = (_, t) => t, origin = ""): string {
  const count: number[] = [], full = (h: string) => h.startsWith("/") ? origin + h : h;
  return blocks.map(b => {
    const d = b.d ?? 0, pad = "  ".repeat(d), t = (b.runs ?? []).map(r => r.href && isOwn(r.href) ? name(r.href, r.t) : r.href && r.href !== r.t ? `${r.t} (${r.href})` : r.t).join("");
    if (b.k === "ol") { count.length = Math.min(count.length, d + 1); while (count.length < d) count.push(0); count[d] = count[d] === undefined ? b.n ?? 1 : count[d] + 1; } else count.length = isList(b.k) ? Math.min(count.length, d) : 0;
    switch (b.k) {
      case "ul": return `${pad}- ${t}`;
      case "ol": return `${pad}${count[d]}. ${t}`;
      case "todo": return `${pad}${b.done ? "[x]" : "[ ]"} ${t}`;
      case "quote": return t.split("\n").map(l => `> ${l}`).join("\n");
      case "hr": return "---";
      case "photos": return b.photos!.map(p => full(`/foto/${p.id}`)).join("\n");
      case "card": { const n = name(b.href!, b.title ?? ""); return [n, full(b.href!)].filter(Boolean).join(": "); }
      default: return t;
    }
  }).join("\n");
}
/** The blocks of a selection, for copy and cut. */
export function between(doc: Block[], sel: Sel): Block[] {
  const [s, e] = ordered(sel);
  return doc.slice(s.b, e.b + 1).map((b, k) => isAtom(b) ? b : { ...b, runs: cut(b.runs, k === 0 ? s.o : 0, s.b + k === e.b ? e.o : Infinity) });
}

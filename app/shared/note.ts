// A note is a Markdown file (docs/notes.md). This is its model: Markdown -> blocks -> Markdown, for the server (cards,
// search text, links, ticking) and the editor. Pure, no DOM. What the editor makes, `write` puts down so that `parse` reads
// the same blocks back; Markdown from elsewhere loses no words, only forms a note does not have (tables, code blocks).
//
// Photos, files, people, places, albums and so on stand in a note as links to Monet's own paths: `![Text](/foto/12)`,
// `[Rechnung](/datei/45)`. A link alone on its line is a card, a line of photos is a row of photos.

/** m: the marks of a run, in the order b (bold), i (italic), s (struck), c (code) */
export interface Run { t: string; m?: string; href?: string }
export type BlockKind = "p" | "h1" | "h2" | "ul" | "ol" | "todo" | "quote" | "hr" | "photos" | "card";
export interface Block {
  k: BlockKind;
  /** list items: how deep, 0 to 3 */
  d?: number;
  done?: boolean;
  /** the first item of a numbered list that does not start at 1 */
  n?: number;
  runs?: Run[];
  /** photos: one row, in order */
  photos?: { id: number; alt: string }[];
  /** card: where it leads and what it says when that cannot be looked up */
  href?: string; title?: string;
}
export const MAX_DEPTH = 3;
const LISTS = new Set<BlockKind>(["ul", "ol", "todo"]);
export const isList = (k: BlockKind) => LISTS.has(k);

/* ---------- links ---------- */
/** Monet's own pages a note can lead to. Moments, series and places belong to a library: they may carry its /bei/<id>. */
const OWN = /^(?:\/(?:foto|datei|notiz|personen|orte|alben|ablage)\/\d{1,12}|\/(?:serie\/[^\/\s?#()]{1,80}|moment\/\d{4}-\d{2}-\d{2})|\/suche\?q=[^\s()#&]{1,300})$/;
const BEI = /^\/bei\/\d{1,12}(?=\/)/;
export const isOwn = (href: string) => OWN.test(href.replace(BEI, ""));
export const isWeb = (href: string) => /^https?:\/\/[^\s]/i.test(href);
/** The id of a photo path, or null. */
export const photoId = (href: string): number | null => { const m = /^\/foto\/(\d+)$/.exec(href); return m ? Number(m[1]) : null; };
/** A link as a note keeps it: an own path (the /bei prefix only where the page needs it), a web, mail or phone address
 *  with the characters escaped that Markdown would trip over. null: nothing a note links to (javascript:, file: ...). */
export function cleanHref(raw: string): string | null {
  const h = raw.trim();
  if (!h || h.length > 4000) return null;
  if (h.startsWith("/")) {
    if (!isOwn(h)) return null;
    return /^\/bei\/\d+\/(moment|serie|orte|suche)\b/.test(h) ? h : h.replace(BEI, "");
  }
  if (!isWeb(h) && !/^mailto:[^\s@]+@[^\s@]+$/i.test(h) && !/^tel:[+\d][\d\s()\/-]{2,40}$/i.test(h)) return null;
  return h.replace(/[\s()<>"\\]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}
/** The address of a pasted Monet page, when it is this Monet's: "https://monet.example/foto/12?x" -> "/foto/12". */
export function ownPath(url: string, origin: string): string | null {
  if (!url.startsWith(origin + "/")) return null;
  const rest = url.slice(origin.length).replace(/#.*$/, "");
  return cleanHref(rest) ?? cleanHref(rest.replace(/\?.*$/, ""));
}
/** "https://www.example.org/a/b?c" -> what a card shows: the host large, the way small. */
export function webParts(href: string): { host: string; rest: string } {
  try {
    const u = new URL(href);
    let rest = u.pathname + u.search;
    try { rest = decodeURIComponent(rest); } catch { /* as it is */ }
    return { host: u.host.replace(/^www\./, ""), rest: rest === "/" ? "" : rest };
  } catch { return { host: href, rest: "" }; }
}

const URL_AT = /https?:\/\/[^\s<>"`\\]+/iy;
/** The web address that starts at `i`, without the punctuation of the sentence around it; "" when there is none. */
export function urlAt(s: string, i: number): string {
  URL_AT.lastIndex = i;
  let u = URL_AT.exec(s)?.[0] ?? "";
  for (;;) {
    const last = u.at(-1);
    if (!last) return "";
    if (/[.,;:!?'*_~\]]/.test(last)) { u = u.slice(0, -1); continue; }
    if (last === ")" && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) { u = u.slice(0, -1); continue; }
    return /^https?:\/\/[^\/?#]/i.test(u) ? u : "";
  }
}
const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/* ---------- runs ---------- */
const ORDER = "bisc";
export const marks = (set: Iterable<string>) => { const s = new Set(set); return [...ORDER].filter(m => s.has(m)).join(""); };
/** Joins neighbours that look alike, drops empty ones. */
export function tidyRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.t) continue;
    const m = r.m || "", last = out.at(-1);
    if (last && (last.m ?? "") === m && last.href === r.href) last.t += r.t;
    else out.push({ t: r.t, ...(m ? { m } : {}), ...(r.href ? { href: r.href } : {}) });
  }
  return out;
}
/** Web addresses in plain text become links. */
export function linkify(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (r.href || r.m?.includes("c") || !/https?:\/\//i.test(r.t)) { out.push(r); continue; }
    let at = 0;
    for (const m of r.t.matchAll(/https?:\/\//gi)) {
      if (m.index < at || word(r.t[m.index - 1])) continue;
      const u = urlAt(r.t, m.index), href = u && cleanHref(u);
      if (!href) continue;
      out.push({ ...r, t: r.t.slice(at, m.index) }, { ...r, t: u, href });
      at = m.index + u.length;
    }
    out.push({ ...r, t: r.t.slice(at) });
  }
  return tidyRuns(out);
}
export const runsText = (runs: Run[] | undefined) => (runs ?? []).map(r => r.t).join("");

/* ---------- reading ---------- */
type Tok = { t: string; m: Set<string>; href?: string; delim?: { ch: string; n: number } };
const MARK: Record<string, string> = { "*1": "i", "*2": "b", "_1": "i", "_2": "b", "~2": "s" };
export function parseRuns(s: string): Run[] {
  const toks: Tok[] = [], open: number[] = [];
  let buf = "";
  const flush = () => { if (buf) { toks.push({ t: buf, m: new Set() }); buf = ""; } };
  const push = (t: string, href?: string, mark?: string) => { flush(); toks.push({ t, m: new Set(mark ? [mark] : []), href }); };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && /[!-\/:-@\[-`{-~]/.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if (c === "`") {
      let n = 1; while (s[i + n] === "`") n++;
      const fence = "`".repeat(n);
      let e = s.indexOf(fence, i + n);
      while (e >= 0 && s[e + n] === "`") { while (s[e] === "`") e++; e = s.indexOf(fence, e); }
      if (e > i) { let t = s.slice(i + n, e); if (n > 1 && /^ .* $/s.test(t)) t = t.slice(1, -1); push(t, undefined, "c"); i = e + n; continue; }
      buf += fence; i += n; continue;
    }
    if (c === "[" || (c === "!" && s[i + 1] === "[")) {
      const l = linkAt(s, c === "!" ? i + 1 : i);
      if (l) { push(l.text || l.href, l.href); i = l.end; continue; }
    }
    if (c === "<") {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(s.slice(i, i + 4000)), href = m && cleanHref(m[1]);
      if (m && href) { push(m[1], href); i += m[0].length; continue; }
    }
    if ((c === "h" || c === "H") && !word(s[i - 1])) {
      const u = urlAt(s, i), href = u && cleanHref(u);
      if (href) { push(u, href); i += u.length; continue; }
    }
    if (c === "*" || c === "_" || c === "~") {
      let n = 1; while (s[i + n] === c) n++;
      const prev = s[i - 1], next = s[i + n];
      let canOpen = next !== undefined && !/\s/.test(next), canClose = prev !== undefined && !/\s/.test(prev);
      if (c === "_") { canOpen &&= !word(prev); canClose &&= !word(next); }
      i += n;
      if (c === "~" && n !== 2) { buf += c.repeat(n); continue; }
      flush();
      while (n > 0) {
        const k = canClose ? open.findLastIndex(x => toks[x].delim!.ch === c && toks[x].delim!.n <= n) : -1;
        // the innermost one of this sign; a bigger one inside means this run opens instead
        const inner = open.findLastIndex(x => toks[x].delim!.ch === c);
        if (k >= 0 && k === inner) {
          const o = open[k], size = toks[o].delim!.n;
          for (let x = o + 1; x < toks.length; x++) toks[x].m.add(MARK[c + size]);
          toks[o].t = ""; toks[o].delim = undefined; open.length = k; n -= size; continue;
        }
        if (canOpen) { const size = n >= 2 ? 2 : 1; open.push(toks.length); toks.push({ t: c.repeat(size), m: new Set(), delim: { ch: c, n: size } }); n -= size; continue; }
        toks.push({ t: c.repeat(n), m: new Set() }); n = 0;
      }
      continue;
    }
    buf += c; i++;
  }
  flush();
  return tidyRuns(toks.map(t => ({ t: t.t, m: marks(t.m), href: t.href })));
}
/** `[text](href)` at `i`, when it leads somewhere a note links to. */
function linkAt(s: string, i: number): { text: string; href: string; end: number } | null {
  let depth = 0, e = -1;
  for (let k = i; k < s.length && k < i + 2000; k++) {
    if (s[k] === "\\") { k++; continue; }
    if (s[k] === "[") depth++;
    else if (s[k] === "]" && --depth === 0) { e = k; break; }
  }
  if (e < 0 || s[e + 1] !== "(") return null;
  let p = 0, f = -1;
  for (let k = e + 1; k < s.length && k < e + 4200; k++) { if (s[k] === "(") p++; else if (s[k] === ")" && --p === 0) { f = k; break; } }
  if (f < 0) return null;
  // a title in quotes after the address is not kept
  const raw = s.slice(e + 2, f).trim().replace(/^<(.*)>$/, "$1").replace(/\s+"[^"]*"$/, "");
  const href = cleanHref(raw);
  return href ? { text: runsText(parseRuns(s.slice(i + 1, e))).replace(/\s+/g, " ").trim(), href, end: f + 1 } : null;
}

const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const PHOTO = /!\[((?:\\.|[^\]\\])*)\]\((\/foto\/\d{1,12})\)/g;
/** Trims the spaces round every line of a text's runs: Markdown does not keep them. */
function trimRuns(runs: Run[]): Run[] {
  const out = runs.map(r => ({ ...r, t: r.t.replace(/[^\S\n]*\n[^\S\n]*/g, "\n") }));
  for (let i = 1; i < out.length; i++) {
    if (out[i - 1].t.endsWith("\n")) out[i].t = out[i].t.replace(/^[^\S\n]+/, "");
    if (out[i].t.startsWith("\n")) out[i - 1].t = out[i - 1].t.replace(/[^\S\n]+$/, "");
  }
  const t = tidyRuns(out);
  while (t.length && !(t[0].t = t[0].t.trimStart())) t.shift();
  while (t.length && !(t[t.length - 1].t = t[t.length - 1].t.trimEnd())) t.pop();
  return t;
}
/** What a paragraph's text is: a row of photos, a card, or words. */
function paragraph(s: string): Block {
  if (s.startsWith("![")) {
    const photos: { id: number; alt: string }[] = [];
    const rest = s.replace(PHOTO, (_, alt: string, href: string) => { photos.push({ id: photoId(href)!, alt: runsText(parseRuns(alt)) }); return ""; });
    if (photos.length && !rest.trim()) return { k: "photos", photos };
  }
  const runs = trimRuns(parseRuns(s));
  return asCard(runs) ?? { k: "p", runs };
}
/** A paragraph that is one link and nothing else stands as a card. */
export function asCard(runs: Run[]): Block | null {
  const r = runs.length === 1 ? runs[0] : null;
  return r?.href && !r.m && (isOwn(r.href) || isWeb(r.href)) ? { k: "card", href: r.href, title: r.t === r.href ? "" : r.t } : null;
}

export function parse(md: string): Block[] {
  const lines = md.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").split("\n");
  const out: Block[] = [];
  let blanks = 0, indents: number[] = [];
  /** a line and the ones it runs into: a backslash at its end breaks the line inside the block */
  let i = 0;
  const take = (first: string): string => { let s = first; while (/(?:^|[^\\])(?:\\\\)*\\$/.test(s) && i + 1 < lines.length && lines[i + 1].trim()) s = s.slice(0, -1) + "\n" + lines[++i].trim(); return s; };
  const add = (b: Block) => {
    // one blank line stands between blocks; two more are an empty paragraph the writer left there
    const spare = out.length ? Math.floor((blanks - 1) / 2) : Math.floor(blanks / 2);
    for (let k = 0; k < spare && k < 50; k++) out.push({ k: "p", runs: [] });
    blanks = 0;
    if (!isList(b.k)) indents = [];
    out.push(b);
  };
  const depth = (ws: string) => {
    const w = ws.replace(/\t/g, "    ").length;
    while (indents.length && indents[indents.length - 1] >= w) indents.pop();
    indents.push(w);
    return Math.min(MAX_DEPTH, indents.length - 1);
  };
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) { blanks++; continue; }
    let m: RegExpExecArray | null;
    if (HR.test(l)) { add({ k: "hr" }); continue; }
    if ((m = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(l))) { add({ k: m[1].length === 1 ? "h1" : "h2", runs: trimRuns(parseRuns(m[2])) }); continue; }
    if ((m = /^(\s*)[-*+](?:\s+\[([ xX])\])(?:\s+(.*))?$/.exec(l))) {
      const d = depth(m[1]), t = take(m[3] ?? "");
      add({ k: "todo", d, done: m[2] !== " ", runs: trimRuns(parseRuns(t)) }); continue;
    }
    if ((m = /^(\s*)[-*+](?:\s+(.*))?$/.exec(l))) { const d = depth(m[1]), t = take(m[2] ?? ""); add({ k: "ul", d, runs: trimRuns(parseRuns(t)) }); continue; }
    if ((m = /^(\s*)(\d{1,9})[.)](?:\s+(.*))?$/.exec(l))) {
      const d = depth(m[1]), t = take(m[3] ?? ""), prev = out.at(-1), n = Number(m[2]);
      const goesOn = prev && isList(prev.k) && ((prev.d ?? 0) > d || (prev.k === "ol" && prev.d === d)) && blanks < 3;
      add({ k: "ol", d, ...(!goesOn && n !== 1 ? { n } : {}), runs: trimRuns(parseRuns(t)) }); continue;
    }
    if (/^ {0,3}>/.test(l)) {
      const part: string[] = [take(l.replace(/^ {0,3}> ?/, ""))];
      while (i + 1 < lines.length && /^ {0,3}>\s*\S/.test(lines[i + 1])) { i++; part.push(take(lines[i].replace(/^ {0,3}> ?/, "").replace(/^\s+/, ""))); }
      const runs = trimRuns(parseRuns(part.join("\n")));
      if (runs.length || !out.length || out[out.length - 1].k !== "quote") add({ k: "quote", runs });
      continue;
    }
    // words: the lines up to the next blank one or the next block
    const part = [take(l.trim())];
    while (i + 1 < lines.length && lines[i + 1].trim() && !HR.test(lines[i + 1]) && !/^\s*(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>)/.test(lines[i + 1])) { i++; part.push(take(lines[i].trim())); }
    add(paragraph(part.join("\n")));
  }
  return out;
}

/* ---------- writing ---------- */
const escText = (t: string) => t.replace(/[\\`*\[\]<]/g, "\\$&").replace(/~~/g, "\\~\\~")
  .replace(/_/g, (_, k: number) => (word(t[k - 1]) && word(t[k + 1]) ? "_" : "\\_"));
/** What would make a line another block keeps its sign as a sign. */
const escStart = (s: string) => s.replace(/^(\s*)([-+>]|#{1,6}(?=\s|$))/, "$1\\$2").replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
const DELIM: Record<string, string> = { b: "**", i: "*", s: "~~" };

export function writeRuns(input: Run[]): string {
  // spaces at the edge of a marked run stand outside its signs, or they would not read as signs
  const runs: Run[] = [];
  const src = tidyRuns(input);
  const both = (a = "", b = "") => marks([...a].filter(x => b.includes(x) && x !== "c"));
  src.forEach((r, k) => {
    if (r.href || !r.m || r.m.includes("c")) { runs.push(r); return; }
    const [, a, mid, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.t)!;
    if (!mid) { runs.push({ t: a + z, m: both(src[k - 1]?.m, src[k + 1]?.m) }); return; }
    runs.push({ t: a, m: both(src[k - 1]?.m, r.m) }, { ...r, t: mid }, { t: z, m: both(r.m, src[k + 1]?.m) });
  });
  const list = tidyRuns(runs), open: string[] = [];
  let out = "";
  list.forEach((r, k) => {
    const want = [...(r.m ?? "")].filter(m => m !== "c");
    let keep = 0; while (keep < open.length && open[keep] === want[keep]) keep++;
    while (open.length > keep) out += DELIM[open.pop()!];
    for (const m of want.slice(keep)) { out += DELIM[m]; open.push(m); }
    if (r.href) {
      const after = list[k + 1]?.t ?? "";
      const plain = r.t === r.href && isWeb(r.href);
      if (plain && !open.length && urlAt(r.href, 0) === r.href && !word(list[k - 1]?.t.at(-1)) && /^(?:[.,;:!?]*(?:\s|$))/.test(after)) out += r.href;
      else if (plain) out += `<${r.href}>`;
      else out += `[${escText(r.t.replace(/\s+/g, " "))}](${r.href})`;
    } else if (r.m?.includes("c")) {
      const t = r.t.replace(/\n/g, " "), n = Math.max(0, ...(t.match(/`+/g) ?? []).map(x => x.length)) + 1;
      out += n === 1 ? `\`${t}\`` : `${"`".repeat(n)} ${t} ${"`".repeat(n)}`;
    } else out += escText(r.t);
  });
  while (open.length) out += DELIM[open.pop()!];
  return out;
}

export function write(blocks: Block[]): string {
  let list = blocks.slice();
  while (list.length && !isList(list.at(-1)!.k) && list.at(-1)!.runs && !runsText(list.at(-1)!.runs).trim()) list.pop();
  const parts: { s: string; k: BlockKind }[] = [], count: number[] = [];
  let before: BlockKind | null = null;
  for (const b of list) {
    const text = (cont: string) => writeRuns(trimRuns(linkify(b.runs ?? []))).split("\n").map(l => escStart(l.trim())).join(`\\\n${cont}`);
    const d = Math.min(MAX_DEPTH, b.d ?? 0), pad = "    ".repeat(d);
    if (b.k !== "ol") { if (isList(b.k)) count.length = Math.min(count.length, d); else count.length = 0; }
    let s = "";
    if (b.k === "hr") s = "---";
    else if (b.k === "h1" || b.k === "h2") s = `${b.k === "h1" ? "#" : "##"} ${text("").replace(/\\\n/g, " ").replace(/(#+)$/, "\\$1")}`.trimEnd();
    else if (b.k === "ul") s = `${pad}- ${text(pad + "  ")}`.trimEnd();
    else if (b.k === "todo") s = `${pad}- [${b.done ? "x" : " "}] ${text(pad + "  ")}`.trimEnd();
    else if (b.k === "ol") {
      if (!before || !isList(before)) count.length = 0;
      count.length = Math.min(count.length, d + 1);
      while (count.length < d) count.push(0);
      count[d] = count[d] === undefined ? b.n ?? 1 : count[d] + 1;
      s = `${pad}${count[d]}. ${text(pad + "   ")}`.trimEnd();
    } else if (b.k === "quote") s = text("").split("\\\n").map(l => `> ${l}`.trimEnd()).join("\n") || ">";
    else if (b.k === "photos") s = (b.photos ?? []).map(p => `![${escText(p.alt)}](/foto/${p.id})`).join(" ");
    else if (b.k === "card") s = b.title && b.title !== b.href ? `[${escText(b.title.replace(/\s+/g, " "))}](${b.href})` : isWeb(b.href!) ? (urlAt(b.href!, 0) === b.href ? b.href! : `<${b.href}>`) : `[](${b.href})`;
    else s = text("");
    parts.push({ s, k: b.k }); before = b.k;
  }
  return parts.map((p, i) => p.s + (i === parts.length - 1 ? "\n" : isList(p.k) && isList(parts[i + 1].k) ? "\n" : "\n\n")).join("");
}

/* ---------- what the rest of Monet reads off a note ---------- */
/** The words of a note, for the search and the vectors: no signs, web addresses with their links. */
export function plain(blocks: Block[]): string {
  return blocks.map(b => b.k === "photos" ? b.photos!.map(p => p.alt).filter(Boolean).join(" ") : b.k === "card" ? [b.title, isWeb(b.href!) ? b.href : ""].filter(Boolean).join(" ")
    : (b.runs ?? []).map(r => r.href && isWeb(r.href) && r.href !== r.t ? `${r.t} (${r.href})` : r.t).join("")).filter(Boolean).join("\n");
}
/** Every link of a note, once, in order. */
export function hrefs(blocks: Block[]): string[] {
  const out = new Set<string>();
  for (const b of blocks) {
    for (const p of b.photos ?? []) out.add(`/foto/${p.id}`);
    if (b.href) out.add(b.href);
    for (const r of b.runs ?? []) if (r.href) out.add(r.href);
  }
  return [...out];
}
export interface NoteLine { k: "p" | "h" | "ul" | "ol" | "todo" | "quote" | "card"; t: string; d?: number; done?: boolean; /** todo: which one of the note, from 0; ol: its number */ n?: number }
export const PEEK_LINES = 12, PEEK_CHARS = 180;
/** The first lines of a note for its card, how many of its boxes are ticked, and whether there is more. */
export function peekLines(blocks: Block[]): { lines: NoteLine[]; done: number; total: number; more: number } {
  const lines: NoteLine[] = [], count: number[] = [];
  let todo = 0, done = 0, more = 0;
  for (const b of blocks) {
    const d = b.d ?? 0;
    if (b.k === "ol") { count.length = Math.min(count.length, d + 1); while (count.length < d) count.push(0); count[d] = count[d] === undefined ? b.n ?? 1 : count[d] + 1; }
    else count.length = isList(b.k) ? Math.min(count.length, d) : 0;
    const n = b.k === "todo" ? todo++ : b.k === "ol" ? count[d] : undefined;
    if (b.k === "todo" && b.done) done++;
    if (b.k === "hr" || b.k === "photos") continue;
    const t = (b.k === "card" ? b.title || (isWeb(b.href!) ? webParts(b.href!).host : "") : runsText(b.runs)).replace(/\s+/g, " ").trim();
    if (!t) continue;
    if (lines.length >= PEEK_LINES) { more++; continue; }
    lines.push({ k: b.k === "h1" || b.k === "h2" ? "h" : b.k, t: t.length > PEEK_CHARS ? t.slice(0, PEEK_CHARS).trimEnd() + "…" : t, ...(d ? { d } : {}), ...(b.done ? { done: true } : {}), ...(n !== undefined ? { n } : {}) });
  }
  return { lines, done, total: todo, more };
}
/** The title of a note that was given none: its first words, cut at a word. "" for an empty one. */
export function firstWords(blocks: Block[], max = 60): string {
  return cutWords(peekLines(blocks).lines[0]?.t ?? "", max);
}
/** A text as a title: whole when it is short, else cut after a word. */
export function cutWords(t: string, max = 60): string {
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1), sp = cut.lastIndexOf(" ");
  return (sp > max / 2 ? cut.slice(0, sp) : t.slice(0, max)).replace(/[\s.,;:]+$/, "") + "…";
}
/** Ticks (or unticks) box `n` when it still says `text`; null when the note has moved on. */
export function tick(md: string, n: number, text: string, done: boolean): string | null {
  const blocks = parse(md), b = blocks.filter(x => x.k === "todo")[n];
  const said = b && runsText(b.runs).replace(/\s+/g, " ").trim();
  if (!b || !(said === text || (text.endsWith("…") && said!.startsWith(text.slice(0, -1))))) return null;
  b.done = done;
  return write(blocks);
}

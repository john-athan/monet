// What is this piece of text? For a selection sent from another app (docs/viewer.md, "Auswahl"): the extension it would
// have as a file, and the same text laid out when it came as one long line. Pure. When in doubt it is plain text: a wrong
// guess hides what was selected, a missing one only shows it as it is.
import { detectDelimiter, parseCsv } from "../../server/docsniff";
import { looksMail } from "./eml";

export type TextExt = "html" | "xml" | "json" | "sql" | "md" | "csv" | "tsv" | "eml" | "txt";

const TAGS = "html|head|body|div|p|span|table|thead|tbody|tr|td|th|ul|ol|li|dl|h[1-6]|a|b|i|u|em|strong|img|br|hr|pre|code|blockquote|section|article|header|footer|main|nav|aside|form|button|input|label|select|figure|figcaption|style|script|link|meta|title|center|font|small|sub|sup|svg|video|details|summary|iframe";
const HTML_START = new RegExp(`^(?:<!--[\\s\\S]*?-->\\s*)*<(?:!doctype\\s+html|(?:${TAGS})\\b[^<>]*>)`, "i");
const HTML_PAIR = new RegExp(`<(${TAGS})\\b[^<>]*>[\\s\\S]*?</\\1\\s*>`, "i");
const XML_START = /^(?:<\?xml\b[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<([A-Za-z_][\w.:-]*)(?:\s[^<>]*)?(\/?)>/;
const SQL_LEAD = /^(?:\s*--[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*\s*\(?\s*/;
const SQL = [
  /^select\s+(?:distinct\s+|top\s*\(?\d+\)?\s+|all\s+)?(?:\*|[\s\S]+?\sfrom\s|[\w.]+\s*\(|'|\d)/i, /^insert\s+(?:or\s+\w+\s+)?into\s+[\w."`[\]]+/i, /^update\s+[\w."`[\]]+(?:\s+(?:as\s+)?\w+)?\s+set\s+[\w."`[\]]+\s*=/i,
  /^delete\s+from\s+[\w."`[\]]+/i, /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary|unique|unlogged|materialized|global|local)\s+)*(?:table|view|index|function|procedure|trigger|schema|database|sequence|type|extension|virtual\s+table)\s+/i,
  /^(?:alter|drop|truncate)\s+(?:table|view|index|function|procedure|trigger|schema|database|sequence|type)\s+/i, /^with\s+(?:recursive\s+)?[\w"]+(?:\s*\([^)]*\))?\s+as\s+(?:(?:not\s+)?materialized\s+)?\(/i, /^merge\s+into\s+/i, /^explain\s+(?:analyze\s+)?(?:select|with|insert|update|delete)\b/i,
];
/** "Select files from the menu" is English: SQL has punctuation or a clause that a sentence has not, or shouts. */
const SQL_SURE = /[=*;]|\w\(|\btable\s+[\w."`]+\s*\(|\b(?:where\s+[\w."`]+\s*(?:=|<|>|in\b|like\b|is\b|between\b)|(?:left|right|inner|outer|cross)\s+join|group\s+by|order\s+by|limit\s+\d)/i;
const SQL_LOUD = /\b(?:SELECT|INSERT INTO|DELETE FROM|CREATE|ALTER|DROP|TRUNCATE)\b/;

function isJson(t: string): boolean {
  if (!/^[[{]/.test(t)) return false;
  try { JSON.parse(t); return true; } catch { /* perhaps one value per line */ }
  const l = t.split("\n").filter(x => x.trim());
  return l.length > 1 && l.every(x => { try { return typeof JSON.parse(x) === "object"; } catch { return false; } });
}
function isMail(t: string): boolean {
  if (!looksMail(t.slice(0, 2048))) return false;
  const head = t.split(/\r?\n\r?\n/, 1)[0];
  return (head.match(/^(?:from|to|cc|subject|date|received|return-path|message-id|mime-version|content-type|delivered-to|reply-to):/gim) ?? []).length >= 3;
}
function markdownSigns(t: string): number {
  const has = (r: RegExp, n = 1) => ((t.match(r) ?? []).length >= n ? 1 : 0);
  return has(/^#{1,6} \S/gm) + has(/^\s*(?:[-*+]|\d+\.) \S/gm, 2) + 2 * has(/^```/gm, 2) + has(/\[[^\]\n]+\]\([^)\s]+\)/g) + has(/\*\*[^*\n]+\*\*/g) + has(/(?:^|\s)`[^`\n]+`/gm) + has(/^> \S/gm) + 2 * has(/^\|?\s*:?-{3,}:?\s*\|[\s:|-]*$/gm);
}
/** Every line has the same number of cells, and there is more than one of each. */
function table(t: string): "csv" | "tsv" | null {
  const lines = t.split(/\r?\n/).filter(l => l !== "");
  if (lines.length < 2) return null;
  const tabs = lines[0].split("\t").length - 1;
  if (tabs > 0 && lines.every(l => l.split("\t").length - 1 === tabs)) return "tsv";
  const d = detectDelimiter(t, "csv"), rows = parseCsv(t, d, 200), n = rows[0]?.length ?? 0;
  // two commas in every line of a text happen; code and prose have long or uneven pieces
  if (n < (d === "," ? 3 : 2) || rows.length < 2 || !rows.every((r, i) => r.length === n || (i === rows.length - 1 && rows.length === 200))) return null;
  const cells = rows.flat();
  return cells.every(c => c.length < 200) && cells.reduce((a, c) => a + c.length, 0) / cells.length < 40 && !/[{};]\s*$/m.test(t) ? "csv" : null;
}

export function detectText(text: string): TextExt {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return "txt";
  if (isJson(t)) return "json";
  if (t[0] === "<") {
    if (HTML_START.test(t)) return "html";
    const m = XML_START.exec(t);
    if (m) return m[1].toLowerCase() === "html" ? "html" : m[2] || t.endsWith(">") ? "xml" : "txt";
  }
  if (isMail(t)) return "eml";
  const q = t.replace(SQL_LEAD, "");
  if (SQL.some(r => r.test(q)) && (SQL_SURE.test(q) || SQL_LOUD.test(q))) return "sql";
  if (markdownSigns(t) >= 2) return "md";
  const tab = table(t);
  if (tab) return tab;
  return HTML_PAIR.test(t) && !/[{};]\s*$/m.test(t.replace(/<[^>]*>/g, "")) ? "html" : "txt";
}

/* ---------- one long line, laid out ---------- */

/** Indents without touching a value: numbers keep their digits and keys their order, which JSON.parse would not promise. */
export function layJson(t: string): string {
  let out = "", d = 0;
  const nl = () => "\n" + "  ".repeat(d);
  for (const m of t.matchAll(/"(?:[^"\\]|\\.)*"|[{[]\s*[}\]]|[{}[\],:]|[^\s"{}[\],:]+/g)) {
    const x = m[0];
    if (x === "{" || x === "[") { d++; out += x + nl(); }
    else if (x === "}" || x === "]") { d = Math.max(0, d - 1); out += nl() + x; }
    else if (x === ",") out += x + nl();
    else if (x === ":") out += ": ";
    else out += /^[{[]/.test(x) ? x.replace(/\s+/g, "") : x;
  }
  return out;
}
export function layXml(t: string): string {
  const parts = t.match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<[^>]*>|[^<]+/g) ?? [], out: string[] = [];
  let d = 0;
  for (let i = 0; i < parts.length; i++) {
    const x = parts[i].trim();
    if (!x) continue;
    if (x.startsWith("</")) { d = Math.max(0, d - 1); out.push("  ".repeat(d) + x); continue; }
    const opens = /^<[^!?/]/.test(x) && !x.endsWith("/>");
    // an element with only text in it, or nothing, stays on its line
    if (opens && parts[i + 1]?.startsWith("</")) { out.push("  ".repeat(d) + x + parts[++i]); continue; }
    if (opens && parts[i + 2]?.startsWith("</") && parts[i + 1][0] !== "<") { out.push("  ".repeat(d) + x + parts[i + 1] + parts[i + 2]); i += 2; continue; }
    out.push("  ".repeat(d) + x);
    if (opens) d++;
  }
  return out.join("\n");
}
const CLAUSE = /^(?:from|where|group\s+by|order\s+by|having|limit|offset|union(?:\s+all)?|except|intersect|values|set|returning|on\s+conflict|(?:(?:left|right|full|inner|cross|natural)\s+(?:outer\s+)?)?join|and|or)\b/i;
/** A new line before each clause outside of parentheses, strings and comments; nothing else is changed. */
export function laySql(t: string): string {
  let out = "", d = 0, between = false;
  for (let i = 0; i < t.length;) {
    const lit = /^(?:'(?:[^']|'')*'|"[^"]*"|`[^`]*`|\/\*[\s\S]*?\*\/)/.exec(t.slice(i, i + 100_000));
    if (lit) { out += lit[0]; i += lit[0].length; continue; }
    const c = t[i];
    if (c === "(") d++; else if (c === ")") d = Math.max(0, d - 1);
    if (c === ";" && d === 0) { out += ";" + (t.slice(i + 1).trim() ? "\n\n" : ""); i++; while (/\s/.test(t[i] ?? "")) i++; continue; }
    if (/[A-Za-z]/.test(c) && !/[\w.]/.test(t[i - 1] ?? " ")) {
      const m = CLAUSE.exec(t.slice(i, i + 60)), w = m?.[0] ?? /^\w+/.exec(t.slice(i, i + 200))![0];
      if (/^between$/i.test(w)) between = true;
      const and = /^(?:and|or)$/i.test(w), skip = and && between;
      if (and) between = false;
      if (m && d === 0 && out.trim() && !skip) out = out.trimEnd() + (and ? "\n  " : "\n");
      out += w; i += w.length; continue;
    }
    out += c; i++;
  }
  return out;
}
/** Only what has (almost) no line breaks of its own is laid out: a text somebody formatted stays theirs. */
export function layOut(text: string, ext: TextExt): string {
  const t = text.trim();
  if ((t.match(/\n/g) ?? []).length > 1 || t.length > 5_000_000 || t.includes("--") && ext === "sql") return text;
  return ext === "json" ? layJson(t) + "\n" : ext === "xml" ? layXml(t) + "\n" : ext === "sql" ? laySql(t) + "\n" : text;
}

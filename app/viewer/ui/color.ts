// A little colour for sql, json, xml and html as text: words, strings, numbers, comments. Line by line, since only the
// lines on the screen exist; a string or comment over several lines is coloured only where it begins.
import { h } from "./dom";
type Rule = { re: RegExp; cls: (m: RegExpExecArray) => string };
const SQL_WORDS = "select|from|where|and|or|not|in|is|null|like|ilike|between|exists|join|left|right|inner|outer|full|cross|on|using|as|distinct|group|order|by|having|limit|offset|union|all|except|intersect|insert|into|values|update|set|delete|create|replace|table|view|index|unique|primary|foreign|key|references|constraint|default|check|alter|add|column|drop|truncate|with|recursive|case|when|then|else|end|asc|desc|returning|conflict|do|nothing|begin|commit|rollback|if|function|procedure|trigger|returns|language|declare|cast|over|partition|merge|matched|temporary|temp|materialized|explain|analyze|true|false|top";
const XML: Rule = { re: /(<!--.*?(?:-->|$))|(<\/?[\w.:-]+|\/?>|<[!?][\w-]*|\?>)|("[^"<]*"|'[^'<]*')(?=[^<>]*>)|([\w.:-]+)(?==["'])|(&#?\w+;)/g, cls: m => (m[1] ? "c" : m[2] ? "k" : m[3] ? "s" : m[4] ? "a" : "n") };
const RULES: Record<string, Rule> = {
  sql: { re: new RegExp(`(--.*|/\\*.*?(?:\\*/|$))|('(?:[^']|'')*'?)|\\b(${SQL_WORDS})\\b|\\b(\\d+(?:\\.\\d+)?)\\b`, "gi"), cls: m => (m[1] ? "c" : m[2] ? "s" : m[3] ? "k" : "n") },
  json: { re: /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g, cls: m => (m[1] ? (m[2] ? "a" : "s") : m[3] ? "k" : "n") },
  xml: XML, html: XML, htm: XML,
};
export const colours = (ext: string | null) => !!ext && Object.hasOwn(RULES, ext);
export function colourLines(text: string, ext: string): Node[] {
  const r = RULES[ext], out: Node[] = [];
  text.split("\n").forEach((line, i) => {
    let p = 0;
    if (i) out.push(document.createTextNode("\n"));
    for (const m of line.matchAll(r.re) as Iterable<RegExpExecArray>) {
      // a JSON key without its colon
      const len = m[0].length - (r === RULES.json && m[2] ? m[2].length : 0);
      if (m.index > p) out.push(document.createTextNode(line.slice(p, m.index)));
      out.push(h("span", { class: "tk-" + r.cls(m) }, m[0].slice(0, len)));
      p = m.index + len;
    }
    if (p < line.length) out.push(document.createTextNode(line.slice(p)));
  });
  return out;
}

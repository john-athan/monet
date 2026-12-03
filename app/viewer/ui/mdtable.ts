// GFM tables for the markdown view. client/lib/markdown.ts (shared with the web app) has none, so the viewer cuts
// the tables out of the source first and hands the rest to parseMarkdown. Pure, tested.
export type Seg = { t: "md"; src: string } | { t: "table"; head: string[]; align: ("left" | "center" | "right" | "")[]; rows: string[][] };

/** "| a | b \| c |" into ["a", "b | c"]. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; }
    else if (s[i] === "|") { cells.push(cur.trim()); cur = ""; }
    else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}
const SEP = /^\s{0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

export function splitTables(lines: string[]): Seg[] {
  const out: Seg[] = [];
  let buf: string[] = [], fence = "";
  const flush = () => { if (buf.length) { out.push({ t: "md", src: buf.join("\n") }); buf = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ""; }
    if (!fence && !f && l.includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && SEP.test(lines[i + 1])) {
      const head = splitRow(l), sep = splitRow(lines[i + 1]);
      if (head.length === sep.length && head.length > 0) {
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length && lines[j].trim() && lines[j].includes("|")) rows.push(splitRow(lines[j++]));
        flush();
        out.push({ t: "table", head, align: sep.map(c => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : "")), rows });
        i = j - 1;
        continue;
      }
    }
    buf.push(l);
  }
  flush();
  return out;
}

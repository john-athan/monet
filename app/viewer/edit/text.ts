// Text written back the way it was read: the same encoding (UTF-8 or windows-1252), BOM and line ending. The CSV
// writer uses the same pieces. docs/viewer.md, "Editing".
import { pickEncoding } from "../read/util";

export interface TextFormat { encoding: "utf-8" | "windows-1252"; bom: boolean; eol: "\n" | "\r\n" | "\r"; finalEol: boolean }

/** From the first 64 KiB and the last byte of the file. */
export function textFormat(head: Uint8Array, lastByte: number | null): TextFormat {
  const bom = head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
  const encoding = pickEncoding(head.subarray(bom ? 3 : 0, 65536));
  let eol: TextFormat["eol"] = "\n";
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 0x0a) { eol = "\n"; break; }
    if (head[i] === 0x0d) { eol = head[i + 1] === 0x0a ? "\r\n" : "\r"; break; }
  }
  return { encoding, bom, eol, finalEol: lastByte === 0x0a || lastByte === 0x0d };
}

// windows-1252's 0x80..0x9f as code points (0 where the byte is undefined); the rest of 0xa0..0xff is Latin-1
const CP1252_HIGH = [0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178];
let rev: Map<number, number> | null = null;
function cp1252(s: string): Uint8Array | null {
  if (!rev) { rev = new Map(); CP1252_HIGH.forEach((cp, i) => { if (cp) rev!.set(cp, 0x80 + i); }); }
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) { out[i] = c; continue; }
    const b = rev.get(c);
    if (b === undefined) return null;
    out[i] = b;
  }
  return out;
}

/** Lines joined with the file's line ending, encoded like the original. A character windows-1252 cannot hold turns
 *  the file into UTF-8 (with a BOM, so every program reads it as such) rather than losing the character. */
export function encodeText(lines: string[], f: TextFormat): Uint8Array {
  const s = lines.join(f.eol) + (f.finalEol && lines.length ? f.eol : "");
  if (f.encoding === "windows-1252") { const b = cp1252(s); if (b) return b; return encodeText(lines, { ...f, encoding: "utf-8", bom: true }); }
  const body = new TextEncoder().encode(s);
  if (!f.bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]); out.set(body, 3);
  return out;
}

/** The changed span between two strings: what replaced [from, from+removed.length). Used for typing ops. */
export function diff(a: string, b: string): { from: number; removed: string; added: string } {
  let p = 0;
  const n = Math.min(a.length, b.length);
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let q = 0;
  while (q < n - p && a.charCodeAt(a.length - 1 - q) === b.charCodeAt(b.length - 1 - q)) q++;
  return { from: p, removed: a.slice(p, a.length - q), added: b.slice(p, b.length - q) };
}

// An internet message (.eml, and Apple Mail's .emlx): headers, MIME parts, encodings. Pure.
import type { Addr, Mail, MailAtt } from "../types";
import { binary, decodeBytes, unbinary } from "./charset";
import { unreadable } from "./util";

const DEEP = 20, PARTS = 2000;

export type Headers = Map<string, string>;
/** The header lines, folded ones joined, names in lower case; the first of each name counts (Received repeats, nothing else we read). */
export function parseHeaders(s: string): Headers {
  const h: Headers = new Map();
  for (const line of s.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const m = /^([!-9;-~]+)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (m && !h.has(m[1].toLowerCase())) h.set(m[1].toLowerCase(), m[2]);
  }
  return h;
}

const b64 = (s: string): Uint8Array => {
  const c = s.replace(/[^A-Za-z0-9+/]/g, "");
  try { return unbinary(atob(c.length % 4 === 1 ? c.slice(0, -1) : c)); } catch { return new Uint8Array(0); }
};
const qp = (s: string) => s.replace(/[ \t]+(?=\r?\n|$)/g, "").replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, x: string) => String.fromCharCode(parseInt(x, 16)));

/** =?utf-8?Q?...?= and raw bytes. Neighbouring encoded words are joined before decoding: a character may be cut in two. */
export function decodeWords(v: string): string {
  const raw = (t: string) => (/[\x80-\xff]/.test(t) ? decodeBytes(unbinary(t)) : t);
  let out = "", last = 0, cs = "", buf = "";
  const flush = () => { if (buf) out += decodeBytes(unbinary(buf), cs); buf = ""; };
  for (const m of v.matchAll(/=\?([^?*\s]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g)) {
    const gap = v.slice(last, m.index);
    if (gap.trim() || !last) { flush(); out += raw(gap); }
    if (cs.toLowerCase() !== m[1].toLowerCase()) flush();
    cs = m[1];
    buf += /b/i.test(m[2]) ? binary(b64(m[3])) : qp(m[3].replace(/_/g, " ").replace(/ $/, "=20"));
    last = m.index! + m[0].length;
  }
  flush();
  return out + raw(v.slice(last));
}

/** "text/html; charset=utf-8; name*0*=utf-8''a%20b" into its value and its parameters (RFC 2231 pieces joined). */
export function parseParams(v: string | undefined): { value: string; params: Record<string, string> } {
  const src = v ?? "", semi = src.indexOf(";"), params: Record<string, string> = {}, parts: Record<string, { n: number; enc: boolean; v: string }[]> = {};
  if (semi >= 0) for (const m of src.slice(semi).matchAll(/;\s*([^\s=;*]+)(?:\*(\d+))?(\*)?\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g)) {
    const k = m[1].toLowerCase(), val = m[4] !== undefined ? m[4].replace(/\\(["\\])/g, "$1") : (m[5] ?? "").trim();
    if (m[2] === undefined && !m[3]) params[k] ??= decodeWords(val);
    else (parts[k] ??= []).push({ n: Number(m[2] ?? 0), enc: !!m[3], v: val });
  }
  for (const [k, l] of Object.entries(parts)) {
    l.sort((a, b) => a.n - b.n);
    let cs = "", bytes = "";
    l.forEach((p, i) => {
      let t = p.v;
      if (i === 0 && p.enc) { const c = /^([^']*)'[^']*'/.exec(t); if (c) { cs = c[1]; t = t.slice(c[0].length); } }
      bytes += p.enc ? t.replace(/%([0-9A-Fa-f]{2})/g, (_, x: string) => String.fromCharCode(parseInt(x, 16))) : t;
    });
    params[k] = decodeBytes(unbinary(bytes), cs);
  }
  return { value: (semi < 0 ? src : src.slice(0, semi)).trim().toLowerCase(), params };
}

export function parseAddrs(v: string | undefined): Addr[] {
  if (!v) return [];
  const out: Addr[] = [];
  let cur = "", q = false, angle = false, par = 0;
  const push = () => {
    const t = cur.trim(); cur = "";
    if (!t) return;
    const m = /^([\s\S]*?)<([^<>]*)>\s*$/.exec(t);
    const name = decodeWords((m ? m[1] : "").trim().replace(/^"([\s\S]*)"$/, "$1").replace(/\\(["\\])/g, "$1")).trim();
    const mail = decodeWords((m ? m[2] : t.replace(/\([^()]*\)/g, "")).trim());
    if (name || mail) out.push({ name: name.replace(/^'(.*)'$/, "$1"), mail });
  };
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === "\\" && q) { cur += c + (v[++i] ?? ""); continue; }
    if (c === '"') q = !q;
    else if (!q && c === "(") par++;
    else if (!q && c === ")") par = Math.max(0, par - 1);
    else if (!q && !par) {
      if (c === "<") angle = true; else if (c === ">") angle = false;
      else if (!angle && (c === "," || c === ";")) { push(); continue; }
      else if (!angle && c === ":") { cur = ""; continue; } // "Team: a@b.de, c@d.de;" is a group: its name is dropped
    }
    cur += c;
  }
  push();
  return out;
}

const MON = "janfebmaraprmayjunjulaugsepoctnovdec";
const ZONE: Record<string, number> = { EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420, CET: 60, CEST: 120, MEZ: 60, MESZ: 120 };
/** "Tue, 1 Dec 2026 10:15:00 +0100 (CET)" in ms, or null. */
export function mailDate(v: string | undefined): number | null {
  const m = /(\d{1,2})[ -]+([A-Za-z]{3})[a-z]*[ -]+(\d{2,4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Z]{1,4})?/.exec(v ?? "");
  if (!m) return null;
  const mo = MON.indexOf(m[2].toLowerCase());
  if (mo < 0 || mo % 3) return null;
  const y = +m[3] < 50 ? 2000 + +m[3] : +m[3] < 1000 ? 1900 + +m[3] : +m[3], z = m[7] ?? "";
  const off = /^[+-]/.test(z) ? (z[0] === "-" ? -1 : 1) * (+z.slice(1, 3) * 60 + +z.slice(3)) : ZONE[z] ?? 0;
  return Date.UTC(y, mo / 3, +m[1], +m[4], +m[5], +(m[6] ?? 0)) - off * 60000;
}

/** format=flowed: a line that ends in a space goes on in the next one. */
function unflow(t: string, delsp: boolean): string {
  const out: string[] = [];
  let open = false;
  for (const l of t.split(/\r?\n/)) {
    const quoted = l.startsWith(">"), line = !quoted && l.startsWith(" ") ? l.slice(1) : l;
    if (open && !quoted) out[out.length - 1] += line; else out.push(line);
    open = !quoted && line.endsWith(" ") && line !== "-- ";
    if (open && delsp) out[out.length - 1] = out[out.length - 1].slice(0, -1);
  }
  return out.join("\n");
}

const EXT: Record<string, string> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "text/calendar": ".ics", "text/plain": ".txt", "text/html": ".html", "message/rfc822": ".eml", "application/pkcs7-signature": ".p7s" };
interface Got { html: string[]; text: string[]; att: MailAtt[]; n: number }

function split(body: string, boundary: string): string[] {
  const out: string[] = [], mark = "--" + boundary;
  let from = -1;
  for (let i = body.startsWith(mark) ? 0 : body.indexOf("\n" + mark) + 1 || -1; i >= 0;) {
    if (from >= 0) out.push(body.slice(from, i).replace(/\r?\n$/, ""));
    const rest = i + mark.length, eol = body.indexOf("\n", rest);
    if (body.startsWith("--", rest) || eol < 0) return out;
    from = eol + 1;
    const n = body.startsWith(mark, from) ? from : body.indexOf("\n" + mark, eol) + 1 || -1;
    if (n < 0) { out.push(body.slice(from)); return out; } // cut off: the last part goes to the end
    i = n;
  }
  return out;
}

function part(src: string, got: Got, depth: number, digest = false) {
  if (depth > DEEP || ++got.n > PARTS) return;
  const gap = /^\r?\n/.exec(src) ?? /\r?\n\r?\n/.exec(src);
  const h = parseHeaders(gap ? src.slice(0, gap.index) : src), body = gap ? src.slice(gap.index + gap[0].length) : "";
  const ct = parseParams(h.get("content-type") ?? (digest ? "message/rfc822" : "text/plain")), cd = parseParams(h.get("content-disposition"));
  const type = ct.value || "text/plain", enc = (h.get("content-transfer-encoding") ?? "").trim().toLowerCase();
  if (type.startsWith("multipart/") && ct.params.boundary) {
    const kids = split(body, ct.params.boundary);
    if (type === "multipart/alternative") {
      // the same body several times: what comes last and is HTML wins, the plain one is kept beside it
      const alt = kids.map(k => { const g: Got = { html: [], text: [], att: [], n: got.n }; part(k, g, depth + 1); got.n = g.n; return g; });
      got.html.push(...(alt.findLast(g => g.html.length)?.html ?? []));
      got.text.push(...(alt.find(g => g.text.length)?.text ?? []));
      for (const g of alt) got.att.push(...g.att);
    } else for (const k of kids) part(k, got, depth + 1, type === "multipart/digest");
    return;
  }
  const bytes = () => (enc === "base64" ? b64(body) : enc === "quoted-printable" ? unbinary(qp(body)) : unbinary(body));
  const name = cd.params.filename ?? ct.params.name;
  if ((type === "text/plain" || type === "text/html") && cd.value !== "attachment" && !(name && cd.value !== "inline")) {
    const b = bytes();
    if (type === "text/html") {
      const cs = ct.params.charset ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(binary(b.subarray(0, 4096)))?.[1];
      got.html.push(decodeBytes(b, cs));
    } else {
      const t = decodeBytes(b, ct.params.charset);
      got.text.push(/flowed/i.test(ct.params.format ?? "") ? unflow(t, /yes/i.test(ct.params.delsp ?? "")) : t);
    }
    return;
  }
  const cid = h.get("content-id")?.trim().replace(/^<|>$/g, "");
  if (type === "message/rfc822") {
    const raw = enc === "base64" || enc === "quoted-printable" ? binary(bytes()) : body;
    const mail = message(raw, depth + 1);
    got.att.push({ name: name || `${mail.subject || "Nachricht"}.eml`, mime: type, size: raw.length, bytes: () => unbinary(raw), mail });
    return;
  }
  const size = enc === "base64" ? Math.floor(body.replace(/\s+|=+\s*$/g, "").length * 3 / 4) : enc === "quoted-printable" ? qp(body).length : body.length;
  got.att.push({ name: name || `Anhang${EXT[type] ?? ""}`, mime: type, size, bytes, ...(cid ? { cid } : {}) });
}

function message(s: string, depth: number): Mail {
  const end = /\r?\n\r?\n/.exec(s), h = parseHeaders(end ? s.slice(0, end.index) : s), got: Got = { html: [], text: [], att: [], n: 0 };
  part(s, got, depth);
  return {
    subject: decodeWords(h.get("subject") ?? "").trim(), from: parseAddrs(h.get("from") ?? h.get("sender"))[0] ?? null,
    to: parseAddrs(h.get("to")), cc: parseAddrs(h.get("cc")), bcc: parseAddrs(h.get("bcc")), date: mailDate(h.get("date")),
    html: got.html.length ? got.html.join("\n<hr>\n") : null, text: got.text.length ? got.text.join("\n") : null, attachments: got.att,
  };
}

/** Does this start like a mail: a header line, "From " of an mbox, or the byte count of an .emlx? */
export const looksMail = (head: string) => /^(?:\uFEFF|\xEF\xBB\xBF)?\s*(?:\d+\s*\r?\n)?(?:>?From [^\n]*\n)?[!-9;-~]+[ \t]*:/.test(head);

export function readEml(b: Uint8Array): Mail {
  let s = binary(b).replace(/^\xEF\xBB\xBF/, "").replace(/^\s+/, "");
  if (!looksMail(s.slice(0, 2048))) throw unreadable();
  const x = /^(\d+)\s*\r?\n/.exec(s);
  if (x) s = s.slice(x[0].length, x[0].length + Number(x[1])); // .emlx: the count, the message, then a property list
  s = s.replace(/^>?From [^\n]*\n/, "");
  if (!s.includes("\n") && s.includes("\r")) s = s.replace(/\r/g, "\n");
  return message(s, 0);
}

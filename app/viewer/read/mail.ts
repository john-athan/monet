// A mail file, whatever wrote it: the bytes say whether it is Outlook's or an internet message. Shared by the viewer, the
// Ablage's page and the server (search text, date). Pure.
import type { Addr, Bytes, Mail } from "../types";
import { isCfb } from "./cfb";
import { decodeBytes } from "./charset";
import { looksMail, readEml } from "./eml";
import { readMsg } from "./msg";
import { readRange, throwIfAborted, unreadable } from "./util";

export const MAIL_MAX = 256 << 20;

export function readMail(b: Uint8Array): Mail {
  if (isCfb(b)) {
    const m = readMsg(b);
    if (!m.subject && !m.from && !m.html && !m.text && !m.attachments.length) throw unreadable(); // a compound file, but no mail
    return m;
  }
  if (looksMail(decodeBytes(b.subarray(0, 2048), "windows-1252"))) return readEml(b);
  // a text that only shares the name: ROS calls its message definitions .msg too
  if (b.length && b.indexOf(0) < 0) return { subject: "", from: null, to: [], cc: [], bcc: [], date: null, html: null, text: decodeBytes(b), attachments: [] };
  throw unreadable();
}

export async function openMail(src: Bytes, signal?: AbortSignal): Promise<Mail> {
  if (!src.size || src.size > MAIL_MAX) throw unreadable();
  const b = await readRange(src, 0, src.size);
  throwIfAborted(signal);
  return readMail(b);
}

export const addrText = (a: Addr) => (a.name && a.mail ? `${a.name} <${a.mail}>` : a.name || a.mail);

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", euro: "€", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", copy: "©", reg: "®", deg: "°", sect: "§", middot: "·", bull: "•", hellip: "...", ndash: "-", mdash: "-", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„", laquo: "«", raquo: "»", zwnj: "", shy: "" };
/** The words of an HTML body, for search and for a mail that has no plain text of its own. Never shown as markup. */
export function htmlText(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/\s+/g, " ")
    .replace(/<br\b[^>]*>|<\/(?:p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n").replace(/<\/t[dh]\s*>/gi, "\t").replace(/<li\b[^>]*>/gi, "- ").replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
      if (e[0] !== "#") return NAMED[e] ?? m;
      const c = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(c); } catch { return ""; }
    })
    .replace(/[\u00a0\u200b\u200c\ufeff]/g, " ").replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const when = new Intl.DateTimeFormat("de-DE", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Berlin" });
export const mailWhen = (ms: number) => when.format(ms);

/** The mail as one text: what the server searches, and what its pages are made of. */
export function mailText(m: Mail, depth = 0): string {
  const line = (k: string, v: string) => (v ? `${k}: ${v}\n` : "");
  const head = line("Betreff", m.subject) + line("Von", m.from ? addrText(m.from) : "") + line("An", m.to.map(addrText).join(", ")) + line("Kopie", m.cc.map(addrText).join(", "))
    + line("Datum", m.date ? mailWhen(m.date) : "") + line("Anhänge", m.attachments.filter(a => !a.hidden && !a.mail).map(a => a.name).join(", "));
  const body = (m.text ?? (m.html ? htmlText(m.html) : "")).replace(/\r\n?/g, "\n").trim();
  return [head.trim(), body, ...(depth < 5 ? m.attachments.filter(a => a.mail).map(a => mailText(a.mail!, depth + 1)) : [])].filter(Boolean).join("\n\n");
}

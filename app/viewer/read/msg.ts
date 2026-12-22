// An Outlook item (.msg, and its template .oft): MAPI properties in a compound file (MS-OXMSG). Pure.
import type { Addr, Mail, MailAtt } from "../types";
import { openCfb, type Cfb, type CfbNode } from "./cfb";
import { codepage, decodeBytes } from "./charset";
import { mailDate, parseAddrs, parseHeaders } from "./eml";
import { readRtf, unpackRtf } from "./rtf";

const DEEP = 10;
const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

/** The properties of one storage: fixed ones in a table, long ones in a stream each. */
class Props {
  private table = new Map<number, { type: number; at: number }>();
  private dv: DataView;
  constructor(private f: Cfb, readonly node: CfbNode, head: number, private cp: () => string) {
    const n = node.kids.get("__properties_version1.0"), b = n ? f.bytes(n) : new Uint8Array(0);
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let p = head; p + 16 <= b.length; p += 16) this.table.set(this.dv.getUint16(p + 2, true), { type: this.dv.getUint16(p, true), at: p + 8 });
  }
  int(id: number): number | null { const e = this.table.get(id); return e && (e.type === 3 || e.type === 11 || e.type === 2) ? (e.type === 3 ? this.dv.getInt32(e.at, true) : this.dv.getUint16(e.at, true)) : null; }
  /** A FILETIME: 100 ns steps since 1601. */
  time(id: number): number | null {
    const e = this.table.get(id);
    if (e?.type !== 0x40) return null;
    const t = this.dv.getUint32(e.at + 4, true) * 429496.7296 + this.dv.getUint32(e.at, true) / 10000 - 11644473600000;
    return t > 0 && t < 4102444800000 ? Math.round(t) : null;
  }
  stream(id: number, type: number): Uint8Array | null { const n = this.node.kids.get(`__substg1.0_${hex(id)}${hex(type)}`); return n && !n.dir ? this.f.bytes(n) : null; }
  size(id: number): number { return this.node.kids.get(`__substg1.0_${hex(id)}0102`)?.size ?? 0; }
  str(id: number): string | null {
    const u = this.stream(id, 0x1f);
    if (u) return new TextDecoder("utf-16le").decode(u).replace(/\0+$/, "");
    const a = this.stream(id, 0x1e);
    return a ? decodeBytes(a, this.cp()).replace(/\0+$/, "") : null;
  }
}

/** An address people can read: the internet one, not the Exchange server's own path ("/O=FIRMA/OU=..."). */
const internet = (...c: (string | null)[]) => c.find(x => x && x.includes("@") && !x.startsWith("/")) ?? "";
const clean = (s: string | null) => (s ?? "").replace(/^'(.*)'$/, "$1").trim();

function item(f: Cfb, node: CfbNode, head: number, depth: number): Mail {
  let cp = "";
  const p = new Props(f, node, head, () => cp), web = codepage(p.int(0x3fde));
  cp = codepage(p.int(0x3ffd)) || web;
  const h = parseHeaders(p.str(0x007d) ?? "");
  const storages = (pre: string) => [...node.kids.values()].filter(k => k.dir && k.name.startsWith(pre)).sort((a, b) => (a.name < b.name ? -1 : 1));

  const lists: Addr[][] = [[], [], [], []];
  for (const s of storages("__recip_version1.0_")) {
    const r = new Props(f, s, 8, () => cp), mail = internet(r.str(0x39fe), r.str(0x3003), r.str(0x403e)), name = clean(r.str(0x3001) ?? r.str(0x5ff6));
    lists[(r.int(0x0c15) ?? 1) & 3].push({ name: name === mail ? "" : name, mail });
  }
  const name = clean(p.str(0x0042) ?? p.str(0x0c1a)), sent = parseAddrs(h.get("from"))[0];
  const mail = internet(p.str(0x5d02), p.str(0x5d01), p.str(0x0065), p.str(0x0c1f), sent?.mail ?? null);
  const from = name || mail ? { name: name === mail ? "" : name, mail } : sent ?? null;

  // the body: HTML when Outlook stored it, else the HTML inside the RTF, else the plain text, else the RTF's own text
  const text = p.str(0x1000);
  const raw = p.stream(0x1013, 0x102);
  let html = raw ? decodeBytes(raw, web || /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(String.fromCharCode(...raw.subarray(0, 4096)))?.[1]) : p.str(0x1013), rtfText: string | null = null;
  if (!html) {
    const z = p.stream(0x1009, 0x102), rtf = z && unpackRtf(z);
    if (rtf) { const r = readRtf(rtf); html = r.html; rtfText = r.text; }
  }

  const attachments: MailAtt[] = [];
  for (const s of storages("__attach_version1.0_")) {
    const a = new Props(f, s, 8, () => cp), sub = s.kids.get("__substg1.0_3701000D");
    const title = a.str(0x3707) || a.str(0x3704) || a.str(0x3001) || "Anhang";
    if (sub?.dir && sub.kids.has("__properties_version1.0")) {
      if (depth < DEEP) attachments.push({ name: title, mime: "application/vnd.ms-outlook", size: 0, bytes: null, mail: item(f, sub, 24, depth + 1) });
      continue;
    }
    const cid = a.str(0x3712)?.replace(/^<|>$/g, ""), loc = a.str(0x3713), data = s.kids.has("__substg1.0_37010102");
    if (!data) continue; // a link to a file somewhere else, or an embedded object no one else can open
    attachments.push({ name: title, mime: (a.str(0x370e) ?? "").toLowerCase() || "application/octet-stream", size: a.size(0x3701), bytes: () => a.stream(0x3701, 0x102) ?? new Uint8Array(0), ...(cid || loc ? { cid: cid || loc! } : {}), ...(a.int(0x7ffe) ? { hidden: true } : {}) });
  }
  return { subject: (p.str(0x0037) ?? "").trim(), from, to: lists[1], cc: lists[2], bcc: lists[3], date: p.time(0x0039) ?? mailDate(h.get("date")) ?? p.time(0x0e06), html: html || null, text: text?.trim() ? text : rtfText, attachments };
}

export function readMsg(b: Uint8Array): Mail { const f = openCfb(b); return item(f, f.root, 32, 0); }

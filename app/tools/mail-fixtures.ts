// Mails made up for the tests: an .eml with everything a mail can carry, and a small writer for Outlook's .msg.
//   bun tools/mail-fixtures.ts <folder>     writes them, to look at with tools/viewer-dev.ts
import { join } from "node:path";
import { writeFileSync } from "node:fs";

const enc = new TextEncoder(), u16 = (s: string) => new Uint8Array(Buffer.from(s, "utf16le"));
export const PIXELS = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM4wcDAwMDAxAAFJxgYAA3UAVFzQvYcAAAAAElFTkSuQmCC";

export const HTML_BODY = `<html><head><style>p{margin:0 0 12px}</style><script>parent.HACKED = 1</script></head><body onload="parent.HACKED = 2">
<p>Hallo Käthe,</p><p>hier ist das <b>Angebot</b> für den Gartenzaun. Mehr steht auf <a href="https://zaun.example/angebot">unserer Seite</a>.</p>
<p><img src="cid:logo@zaun" width="120" height="60" alt="Logo"></p>
<p><img src="https://zaun.example/banner.png" width="400" height="80"><img src="https://zaun.example/z.gif" width="1" height="1"></p>
<table border="1" cellpadding="6"><tr><td>Latten</td><td>120</td></tr><tr><td>Pfosten</td><td>14</td></tr></table>
<form action="https://zaun.example/x"><input name="a"><button>Senden</button></form>
<p>Viele Grüße<br>Jörg</p></body></html>`;

export const EML = [
  `From: =?utf-8?Q?J=C3=B6rg_Zaun?= <joerg@zaun.example>`, `To: "Garten, Käthe" <kaethe@garten.example>,`, ` Otto <otto@garten.example>`,
  `Cc: =?iso-8859-1?Q?B=FCro?= <buero@garten.example>`, `Subject: =?utf-8?B?${Buffer.from("Angebot für den Gar").toString("base64")}?=`, ` =?utf-8?B?${Buffer.from("tenzaun").toString("base64")}?=`,
  `Date: Tue, 1 Dec 2026 10:15:00 +0100`, `MIME-Version: 1.0`, `Content-Type: multipart/mixed; boundary="AA"`, ``,
  `--AA`, `Content-Type: multipart/related; boundary=BB`, ``,
  `--BB`, `Content-Type: multipart/alternative; boundary="CC"`, ``,
  `--CC`, `Content-Type: text/plain; charset=utf-8`, `Content-Transfer-Encoding: quoted-printable`, ``, `Hallo K=C3=A4the, hier ist das Ange=`, `bot.`, `> alte Zeile`,
  `--CC`, `Content-Type: text/html; charset=utf-8`, `Content-Transfer-Encoding: base64`, ``, Buffer.from(HTML_BODY).toString("base64").replace(/(.{76})/g, "$1\r\n"), `--CC--`,
  `--BB`, `Content-Type: image/png; name="logo.png"`, `Content-ID: <logo@zaun>`, `Content-Disposition: inline`, `Content-Transfer-Encoding: base64`, ``, PIXELS, `--BB--`,
  `--AA`, `Content-Type: application/pdf`, `Content-Disposition: attachment; filename*0*=utf-8''Angebot%20f%C3%BCr; filename*1*=%20K%C3%A4the.pdf`, `Content-Transfer-Encoding: base64`, ``, Buffer.from("%PDF-1.4 kein echtes").toString("base64"),
  `--AA`, `Content-Type: message/rfc822`, ``, `From: Otto <otto@garten.example>`, `Subject: Anfrage`, `Date: Mon, 30 Nov 2026 08:00:00 GMT`, ``, `Was kostet ein Zaun?`, `--AA--`, ``,
].join("\r\n");

/* ---------- a compound file ---------- */
export type Tree = { [name: string]: Uint8Array | Tree };
export function cfbFile(tree: Tree): Uint8Array {
  const SS = 512, END = 0xfffffffe, FREE = 0xffffffff;
  type E = { name: string; type: number; right: number; child: number; start: number; size: number; data?: Uint8Array };
  const es: E[] = [{ name: "Root Entry", type: 5, right: FREE, child: FREE, start: END, size: 0 }];
  const add = (t: Tree): number => { // siblings hang on one another's right side: a valid if lopsided tree
    let first = FREE, prev = -1;
    for (const [name, v] of Object.entries(t)) {
      const leaf = v instanceof Uint8Array, i = es.push({ name, type: leaf ? 2 : 1, right: FREE, child: FREE, start: END, size: leaf ? v.length : 0, ...(leaf ? { data: v } : {}) }) - 1;
      if (prev < 0) first = i; else es[prev].right = i;
      prev = i;
      if (!leaf) es[i].child = add(v);
    }
    return first;
  };
  es[0].child = add(tree);
  const fat: number[] = [], secs: Uint8Array[] = [];
  const put = (b: Uint8Array): number => {
    if (!b.length) return END;
    const start = secs.length, n = Math.ceil(b.length / SS);
    for (let i = 0; i < n; i++) { const s = new Uint8Array(SS); s.set(b.subarray(i * SS, i * SS + SS)); secs.push(s); fat.push(i === n - 1 ? END : start + i + 1); }
    return start;
  };
  const mini: number[] = [], minis: number[] = [];
  for (const e of es) if (e.data?.length) {
    if (e.data.length >= 4096) { e.start = put(e.data); continue; }
    const n = Math.ceil(e.data.length / 64), at = minis.length;
    e.start = at;
    for (let i = 0; i < n; i++) minis.push(i === n - 1 ? END : at + i + 1);
    const pad = new Uint8Array(n * 64); pad.set(e.data); mini.push(...pad);
  }
  es[0].start = put(Uint8Array.from(mini)); es[0].size = mini.length;
  const mfat = put(new Uint8Array(Uint32Array.from([...minis, ...Array((128 - (minis.length % 128)) % 128).fill(FREE)]).buffer));
  const dir = new Uint8Array(Math.ceil(es.length / 4) * SS), dv = new DataView(dir.buffer);
  es.forEach((e, i) => {
    const p = i * 128, n = u16(e.name);
    dir.set(n, p); dv.setUint16(p + 64, n.length + 2, true); dir[p + 66] = e.type; dir[p + 67] = 1;
    dv.setUint32(p + 68, FREE, true); dv.setUint32(p + 72, e.right, true); dv.setUint32(p + 76, e.child, true); dv.setUint32(p + 116, e.start, true); dv.setUint32(p + 120, e.size, true);
  });
  const dirAt = put(dir), nf = Math.ceil((secs.length + 8) / 128), fatAt = secs.length;
  for (let i = 0; i < nf; i++) fat.push(0xfffffffd);
  while (fat.length < nf * 128) fat.push(FREE);
  const f = new Uint8Array(Uint32Array.from(fat).buffer), out = new Uint8Array(SS * (1 + secs.length + nf)), hv = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(24, 0x3e, true); hv.setUint16(26, 3, true); hv.setUint16(28, 0xfffe, true); hv.setUint16(30, 9, true); hv.setUint16(32, 6, true);
  hv.setUint32(44, nf, true); hv.setUint32(48, dirAt, true); hv.setUint32(56, 4096, true); hv.setUint32(60, mfat, true); hv.setUint32(64, minis.length ? 1 : 0, true); hv.setUint32(68, END, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + i * 4, i < nf ? fatAt + i : FREE, true);
  secs.forEach((s, i) => out.set(s, SS * (i + 1)));
  out.set(f, SS * (1 + fatAt));
  return out;
}

/** Fixed properties: [id, type, value]. */
function props(head: number, list: [number, number, number][]): Uint8Array {
  const b = new Uint8Array(head + list.length * 16), dv = new DataView(b.buffer);
  list.forEach(([id, type, v], i) => {
    const p = head + i * 16;
    dv.setUint16(p, type, true); dv.setUint16(p + 2, id, true); dv.setUint32(p + 4, 6, true);
    if (type === 0x40) { const t = BigInt(v + 11644473600000) * 10000n; dv.setBigUint64(p + 8, t, true); } else dv.setUint32(p + 8, v, true);
  });
  return b;
}
const S = (id: string, v: string) => ({ [`__substg1.0_${id}001F`]: u16(v) }), B = (id: string, v: Uint8Array) => ({ [`__substg1.0_${id}0102`]: v });
/** RTF as Outlook stores it, without the compression ("MELA"). */
export function rtfStored(rtf: string): Uint8Array {
  const b = new Uint8Array(16 + rtf.length), dv = new DataView(b.buffer);
  dv.setUint32(0, rtf.length + 12, true); dv.setUint32(4, rtf.length, true); dv.setUint32(8, 0x414c454d, true);
  for (let i = 0; i < rtf.length; i++) b[16 + i] = rtf.charCodeAt(i);
  return b;
}
export const RTF_HTML = String.raw`{\rtf1\ansi\ansicpg1252\fromhtml1 \deff0{\fonttbl{\f0\fswiss\fcharset0 Arial;}{\f1\fswiss\fcharset204 Arial;}}{\colortbl\red0\green0\blue0;}
{\*\htmltag64 <html>}{\*\htmltag64 <body>}{\*\htmltag64 <p>}\htmlrtf {\htmlrtf0 Gr\'fc\'dfe, 5 {\*\htmltag84 &lt;}\htmlrtf <\htmlrtf0  6 {\f1 \'cf\'f0}\u8364 ?{\*\htmltag72 </p>}\htmlrtf \par}\htmlrtf0
{\*\htmltag84 <img src="cid:bild@1">}{\*\htmltag72 </body></html>}}`;

const DATE = Date.UTC(2026, 11, 1, 9, 15);
function inner(head: number): Tree {
  return { "__properties_version1.0": props(head, [[0x0039, 0x40, DATE - 86400000]]), ...S("0037", "Anfrage"), ...S("0042", "Otto"), ...S("5D02", "otto@garten.example"), ...S("1000", "Was kostet ein Zaun?") };
}
export function msgFile(o: { body?: Tree } = {}): Uint8Array {
  return cfbFile({
    "__properties_version1.0": props(32, [[0x0039, 0x40, DATE], [0x3ffd, 3, 1252], [0x3fde, 3, 65001]]),
    ...S("0037", "Angebot für den Gartenzaun"), ...S("0042", "Jörg Zaun"), ...S("0065", "/O=ZAUN/OU=X/CN=JOERG"), ...S("5D02", "joerg@zaun.example"),
    ...(o.body ?? { ...S("1000", "Grüße, 5 < 6"), ...B("1009", rtfStored(RTF_HTML)) }),
    "__recip_version1.0_#00000000": { "__properties_version1.0": props(8, [[0x0c15, 3, 1]]), ...S("3001", "Käthe Garten"), ...S("3003", "/O=ZAUN/CN=K"), ...S("39FE", "kaethe@garten.example") },
    "__recip_version1.0_#00000001": { "__properties_version1.0": props(8, [[0x0c15, 3, 2]]), ...S("3001", "'buero@garten.example'"), ...S("3003", "buero@garten.example") },
    "__attach_version1.0_#00000000": { "__properties_version1.0": props(8, [[0x3705, 3, 1]]), ...S("3707", "Plan für Käthe.txt"), ...S("3704", "PLANF~1.TXT"), ...B("3701", enc.encode("Zaun ".repeat(2000))) },
    "__attach_version1.0_#00000001": { "__properties_version1.0": props(8, [[0x3705, 3, 1], [0x7ffe, 11, 1]]), ...S("3707", "bild.png"), ...S("3712", "bild@1"), ...S("370E", "image/png"), ...B("3701", new Uint8Array(Buffer.from(PIXELS, "base64"))) },
    "__attach_version1.0_#00000002": { "__properties_version1.0": props(8, [[0x3705, 3, 5]]), ...S("3001", "Anfrage"), "__substg1.0_3701000D": inner(24) },
  });
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) { console.error("bun tools/mail-fixtures.ts <folder>"); process.exit(2); }
  writeFileSync(join(dir, "Angebot.eml"), EML);
  writeFileSync(join(dir, "Angebot.msg"), msgFile());
  writeFileSync(join(dir, "Nur Text.eml"), "From: Otto <otto@garten.example>\r\nTo: kaethe@garten.example\r\nSubject: Nur Text\r\nDate: Mon, 30 Nov 2026 08:00:00 GMT\r\n\r\nHallo,\r\n\r\nkommst du morgen?\r\n\r\n> Ja, gern.\r\n> Bis dann\r\n");
}

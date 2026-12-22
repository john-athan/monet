// viewer/read/mail.ts and what it stands on, with made-up mails (tools/mail-fixtures.ts).
import { describe, expect, test } from "bun:test";
import { cfbFile, EML, msgFile, rtfStored } from "../tools/mail-fixtures";
import { htmlText, mailText, readMail } from "../viewer/read/mail";
import { decodeWords, looksMail, mailDate, parseAddrs, parseParams } from "../viewer/read/eml";
import { readRtf, unpackRtf } from "../viewer/read/rtf";
import { safeName } from "../viewer/ui/mailel";

const enc = new TextEncoder(), dec = new TextDecoder();
const SENT = Date.UTC(2026, 11, 1, 9, 15);

describe("eml", () => {
  const m = readMail(enc.encode(EML));
  test("head: encoded words, a character cut between two of them, quoted commas, folded lines", () => {
    expect(m.subject).toBe("Angebot für den Gartenzaun");
    expect(m.from).toEqual({ name: "Jörg Zaun", mail: "joerg@zaun.example" });
    expect(m.to).toEqual([{ name: "Garten, Käthe", mail: "kaethe@garten.example" }, { name: "Otto", mail: "otto@garten.example" }]);
    expect(m.cc).toEqual([{ name: "Büro", mail: "buero@garten.example" }]);
    expect(m.date).toBe(SENT);
  });
  test("both bodies, attachments with a split RFC 2231 name, the picture's id, the attached message", () => {
    expect(m.text).toBe("Hallo Käthe, hier ist das Angebot.\r\n> alte Zeile");
    expect(m.html).toContain("Viele Grüße");
    expect(m.attachments.map(a => a.name)).toEqual(["logo.png", "Angebot für Käthe.pdf", "Anfrage.eml"]);
    expect(m.attachments[0].cid).toBe("logo@zaun");
    expect(dec.decode(m.attachments[1].bytes!())).toBe("%PDF-1.4 kein echtes");
    expect(m.attachments[1].size).toBe(20);
    expect(m.attachments[2].mail).toMatchObject({ subject: "Anfrage", text: "Was kostet ein Zaun?", date: Date.UTC(2026, 10, 30, 8) });
  });
  test("emlx: the count before and the property list after are not the message", () => {
    const body = "Subject: Kurz\n\nHallo\n";
    expect(readMail(enc.encode(`${body.length}       \n${body}<?xml version="1.0"?><plist/>`))).toMatchObject({ subject: "Kurz", text: "Hallo\n" });
  });
  test("charsets: a wrong or missing one falls back to UTF-8, then windows-1252", () => {
    const raw = (cs: string, b: number[]) => readMail(Uint8Array.from([...enc.encode(`Subject: x\nContent-Type: text/plain${cs}\n\n`), ...b])).text;
    expect(raw("; charset=iso-8859-1", [0xfc])).toBe("ü"); expect(raw("; charset=quatsch", [0xc3, 0xbc])).toBe("ü"); expect(raw("", [0xfc])).toBe("ü");
    expect(raw("; charset=us-ascii", [0xc3, 0xbc])).toBe("ü");
  });
  test("format=flowed joins soft breaks and leaves quotes and the signature mark alone", () => {
    expect(readMail(enc.encode("Subject: x\nContent-Type: text/plain; format=flowed\n\nEin langer \nSatz.\n> Zitat \n> weiter\n-- \nOtto")).text).toBe("Ein langer Satz.\n> Zitat \n> weiter\n-- \nOtto");
  });
  test("a mail that was cut off in a part keeps what is there", () => {
    const m = readMail(enc.encode(EML.slice(0, EML.indexOf("--AA\r\nContent-Type: message"))));
    expect(m.attachments.map(a => a.name)).toEqual(["logo.png", "Angebot für Käthe.pdf"]);
  });
  test("parts nested without end are given up, not followed", () => {
    let s = "Content-Type: text/plain\n\nx";
    for (let i = 0; i < 200; i++) s = `Content-Type: multipart/mixed; boundary=b${i}\n\n--b${i}\n${s}\n--b${i}--`;
    expect(readMail(enc.encode("Subject: tief\n" + s)).subject).toBe("tief");
  });
  test("small readers", () => {
    expect(parseAddrs("Team: a@b.example, \"C\" <c@d.example>;")).toEqual([{ name: "", mail: "a@b.example" }, { name: "C", mail: "c@d.example" }]);
    expect(parseAddrs("undisclosed-recipients:;")).toEqual([]);
    expect(decodeWords("=?utf-8?Q?a_b?= und =?utf-8?Q?=C3=A4?=")).toBe("a b und ä");
    expect(parseParams('text/plain; name="a\\"b;c.txt"; charset=utf-8').params).toEqual({ name: 'a"b;c.txt', charset: "utf-8" });
    expect(mailDate("1 Jan 26 00:00 EST")).toBe(Date.UTC(2026, 0, 1, 5)); expect(mailDate("gestern")).toBeNull();
    expect(looksMail("Received: from x")).toBe(true); expect(looksMail("Lieber Otto, du")).toBe(false);
  });
});

describe("msg", () => {
  const m = readMail(msgFile());
  test("head: Exchange paths are replaced by the internet address", () => {
    expect(m).toMatchObject({ subject: "Angebot für den Gartenzaun", from: { name: "Jörg Zaun", mail: "joerg@zaun.example" }, to: [{ name: "Käthe Garten", mail: "kaethe@garten.example" }], cc: [{ name: "", mail: "buero@garten.example" }], date: SENT });
  });
  test("the HTML comes out of the RTF: tags, umlauts, another font's code page, \\u, nothing of the RTF's own", () => {
    expect(m.html!.replace(/\n/g, "")).toBe('<html><body><p>Grüße, 5 &lt; 6 Пр€</p><img src="cid:bild@1"></body></html>');
    expect(m.text).toBe("Grüße, 5 < 6");
  });
  test("attachments: large and small streams, the hidden picture, the message inside", () => {
    expect(m.attachments.map(a => [a.name, a.size, !!a.hidden])).toEqual([["Plan für Käthe.txt", 10000, false], ["bild.png", m.attachments[1].bytes!().length, true], ["Anfrage", 0, false]]);
    expect(dec.decode(m.attachments[0].bytes!())).toBe("Zaun ".repeat(2000));
    expect(m.attachments[1].cid).toBe("bild@1");
    expect(m.attachments[2].mail).toMatchObject({ subject: "Anfrage", from: { name: "Otto", mail: "otto@garten.example" }, text: "Was kostet ein Zaun?", date: SENT - 86400000 });
  });
  test("RTF that never was HTML gives its text", () => {
    expect(readRtf(unpackRtf(rtfStored(String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}{\*\generator Riched20;}Hallo\par Gr\'fc\'dfe}`))!)).toEqual({ html: null, text: "Hallo\nGrüße" });
  });
  test("compressed RTF: the example of MS-OXRTFCP", () => {
    const b = Uint8Array.from("2d0000002b0000004c5a4675f1c5c7a703000a007263706731323542320af32068656c090020627705b06c647d0a800fa0".match(/../g)!, x => parseInt(x, 16));
    expect(dec.decode(unpackRtf(b)!)).toBe("{\\rtf1\\ansi\\ansicpg1252\\pard hello world}\r\n");
  });
  test("broken files end in the German message, not in a loop", () => {
    const f = msgFile();
    for (const cut of [600, 2000, 5000]) { try { readMail(f.slice(0, cut)); } catch (e) { expect(e).toBeInstanceOf(Error); } }
    const ring = f.slice(); new DataView(ring.buffer).setUint32(48, 0, true); // the directory starts somewhere else
    try { readMail(ring); } catch (e) { expect(e).toBeInstanceOf(Error); }
    expect(() => readMail(cfbFile({ WordDocument: enc.encode("x") }))).toThrow("Diese Datei lässt sich nicht lesen.");
    expect(() => readMail(Uint8Array.from([1, 2, 0, 3]))).toThrow("Diese Datei lässt sich nicht lesen.");
  });
  test("a .msg that is no mail but text (a ROS message definition) shows its text", () => {
    expect(readMail(enc.encode("# Punkt\nfloat64 x\nfloat64 y\n"))).toMatchObject({ subject: "", from: null, text: "# Punkt\nfloat64 x\nfloat64 y\n" });
  });
});

test("the words of a mail: no style, no script, no markup, the attached message too", () => {
  expect(htmlText("<style>p{}</style><p>Gr&uuml;&szlig;e&nbsp;an<br>alle</p><script>x</script><p>&#8364; &lt;b&gt;</p>")).toBe("Grüße an\nalle\n€ <b>");
  const t = mailText(readMail(enc.encode(EML)));
  for (const w of ["Betreff: Angebot für den Gartenzaun", "Von: Jörg Zaun <joerg@zaun.example>", "Angebot für Käthe.pdf", "Was kostet ein Zaun?"]) expect(t).toContain(w);
});
test("a name to save under has no path and is not hidden", () => {
  expect(safeName("../../.ssh/id")).toBe("-..-.ssh-id"); expect(safeName(".profile")).toBe("profile"); expect(safeName("a\u202Efdp.exe")).toBe("afdp.exe"); expect(safeName("...")).toBe("Anhang");
  expect(safeName("x".repeat(300) + ".pdf")).toHaveLength(150); expect(safeName("x".repeat(300) + ".pdf")).toEndWith(".pdf");
});

test("a name in a query keeps its spaces and its plus for a reader that only knows %XX", async () => {
  const { query } = await import("../viewer/ui/bridge");
  const q = query(new URLSearchParams({ copy: "Plan für A+B 2.txt" }));
  expect(q).not.toContain("+"); expect(decodeURIComponent(q)).toBe("copy=Plan für A+B 2.txt");
});

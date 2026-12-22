import { describe, expect, test } from "bun:test";
import { detectText, layJson, layOut, laySql, layXml, type TextExt } from "../viewer/read/detect";

const CASES: [TextExt, string][] = [
  ["html", "<!DOCTYPE html>\n<html><body>Hallo</body></html>"], ["html", '<div class="a"><p>Hallo</p></div>'], ["html", "  <table><tr><td>1</td></tr></table>"],
  ["html", "Ein <b>fetter</b> Satz mit <a href=\"x\">Link</a>"], ["html", "<!-- Kopf --><p>Hallo</p>"],
  ["xml", '<?xml version="1.0"?><note><to>A</to></note>'], ["xml", "<project><id>1</id></project>"], ["xml", '<item id="1"/>'],
  ["json", '{"a": [1, 2]}'], ["json", "[1, 2, 3]"], ["json", '{"a":1}\n{"a":2}'],
  ["sql", "SELECT a, b FROM t WHERE a = 1"], ["sql", "select * from users"], ["sql", "with x as (select 1) select * from x"], ["sql", "-- alle\nupdate t set a = 1 where b in (1,2)"],
  ["sql", "INSERT INTO t (a) VALUES (1)"], ["sql", "create table t (id int primary key)"],
  ["md", "# Titel\n\n- eins\n- zwei\n"], ["md", "Siehe [hier](https://x.example) und **dort**."],
  ["csv", "Name;Ort\nA;Bonn\nB;Ulm"], ["csv", "a,b,c\n1,2,3"], ["tsv", "a\tb\n1\t2"],
  ["eml", "From: a@b.example\nTo: c@d.example\nSubject: Hallo\nDate: Tue, 1 Dec 2026 10:15:00 +0100\n\nText"],
  ["txt", ""], ["txt", "Hallo Welt"], ["txt", "Select files from the menu and press OK."], ["txt", "Update the page, then set it aside."],
  ["txt", "Hallo Anna, Bernd,\nwir kommen morgen, danke."], ["txt", "if (a < b && c > d) {\n  run();\n}"], ["txt", "[1] Quelle"], ["txt", "a < b und b > c"],
  ["txt", "const x = \"<b>fett</b>\";\nreturn x;"], ["txt", "From: mir\nHallo"], ["txt", "with this in mind, select one from the list"],
];

describe("detectText", () => {
  for (const [ext, t] of CASES) test(`${ext}: ${JSON.stringify(t.slice(0, 40))}`, () => expect(detectText(t)).toBe(ext));
  test("is quick on long text", () => {
    const t0 = performance.now();
    for (const t of ["<".repeat(200_000), "<div>".repeat(60_000), "<a ".repeat(100_000), "select ".repeat(40_000), "wort, ".repeat(100_000), "<!--".repeat(60_000)]) detectText(t);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe("layOut", () => {
  test("JSON keeps its digits and its keys", () => {
    expect(layJson('{"b":12345678901234567890,"a":[1.0,{}],"b":"x, {y}"}')).toBe('{\n  "b": 12345678901234567890,\n  "a": [\n    1.0,\n    {}\n  ],\n  "b": "x, {y}"\n}');
  });
  test("XML", () => expect(layXml("<a><b>1</b><c/><d><e></e></d></a>")).toBe("<a>\n  <b>1</b>\n  <c/>\n  <d>\n    <e></e>\n  </d>\n</a>"));
  test("SQL: clauses, not strings, parentheses or BETWEEN", () => {
    expect(laySql("select a, (select 1 from u where x) from t where b = 'x from y' and c between 1 and 2 order by a; select 2"))
      .toBe("select a, (select 1 from u where x)\nfrom t\nwhere b = 'x from y'\n  and c between 1 and 2\norder by a;\n\nselect 2");
  });
  test("a text with its own lines stays as it is", () => {
    const t = '{\n"a":1,\n"b":2}';
    expect(layOut(t, "json")).toBe(t);
    expect(layOut("Hallo Welt", "txt")).toBe("Hallo Welt");
  });
});

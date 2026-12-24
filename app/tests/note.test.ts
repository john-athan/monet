// The model of a note (shared/note.ts): what the editor writes comes back as the same blocks, foreign Markdown loses no
// words, links lead only where a note may link to, and the card's lines, title and ticking are right.
import { describe, expect, test } from "bun:test";
import { asCard, cleanHref, firstWords, hrefs, linkify, ownPath, parse, parseRuns, peekLines, plain, tick, urlAt, webParts, write, writeRuns, type Block, type Run } from "../shared/note";

const p = (t: string): Block => ({ k: "p", runs: t ? [{ t }] : [] });
const back = (b: Block[]) => parse(write(b));

describe("round trip", () => {
  const cases: Record<string, Block[]> = {
    text: [p("Hallo"), p("Welt")],
    "empty paragraphs between": [p("a"), p(""), p(""), p("b")],
    "an empty paragraph first": [p(""), p("a")],
    "a line break": [{ k: "p", runs: [{ t: "eins\nzwei\n- drei\n4. vier" }] }],
    headings: [{ k: "h1", runs: [{ t: "Groß" }] }, { k: "h2", runs: [{ t: "Klein #" }] }],
    lists: [{ k: "ul", d: 0, runs: [{ t: "a" }] }, { k: "ul", d: 1, runs: [{ t: "b" }] }, { k: "ul", d: 2, runs: [{ t: "c" }] }, { k: "ul", d: 3, runs: [{ t: "d" }] }, { k: "ul", d: 0, runs: [{ t: "e" }] }],
    todos: [{ k: "todo", d: 0, done: false, runs: [{ t: "Milch" }] }, { k: "todo", d: 1, done: true, runs: [{ t: "Brot" }] }, { k: "todo", d: 0, done: false, runs: [] }],
    numbers: [{ k: "ol", d: 0, runs: [{ t: "a" }] }, { k: "ol", d: 1, runs: [{ t: "b" }] }, { k: "ol", d: 0, runs: [{ t: "c" }] }],
    "numbers from three": [{ k: "ol", d: 0, n: 3, runs: [{ t: "c" }] }, { k: "ol", d: 0, runs: [{ t: "d" }] }],
    "a list, text, a list": [{ k: "ul", d: 0, runs: [{ t: "a" }] }, p("x"), { k: "ul", d: 0, runs: [{ t: "b" }] }],
    "two lists apart": [{ k: "ul", d: 0, runs: [{ t: "a" }] }, p(""), { k: "ul", d: 0, runs: [{ t: "b" }] }],
    "a quote of two lines": [{ k: "quote", runs: [{ t: "eins\nzwei" }] }, { k: "quote", runs: [{ t: "drei" }] }],
    rule: [p("a"), { k: "hr" }, p("b")],
    photos: [{ k: "photos", photos: [{ id: 1, alt: "" }, { id: 22, alt: "am [See]" }] }],
    cards: [{ k: "card", href: "/datei/4", title: "Rechnung [1]" }, { k: "card", href: "https://example.org/a_b", title: "" }, { k: "card", href: "https://example.org/", title: "Beispiel" }, { k: "card", href: "/bei/2/moment/2019-08-06", title: "" }],
    "signs that are only signs": [p("# keine Überschrift"), p("- keine Liste"), p("+ 1"), p("24. Dezember"), p("1) x"), p("> kein Zitat"), p("---"), p("2 * 3 * 4 = 24, a_b_c, _x_, **y**, ~~z~~, `c`, [a](b), \\ und <b>"), p("[ ] kein Kästchen"), { k: "ul", d: 0, runs: [{ t: "[x] auch nicht" }] }, p("!") , p("***")],
  };
  for (const [name, b] of Object.entries(cases)) test(name, () => expect(back(b)).toEqual(b));

  test("a line that is only a backslash or ends in one", () => {
    expect(back([p("a\\"), p("b")])).toEqual([p("a\\"), p("b")]);
    expect(back([p("\\"), p("b")])).toEqual([p("\\"), p("b")]);
  });
  test("writing twice changes nothing", () => {
    for (const b of Object.values(cases)) { const md = write(b); expect(write(parse(md))).toBe(md); }
  });
});

describe("marks", () => {
  const same = (r: Run[]) => expect(parseRuns(writeRuns(r))).toEqual(r);
  test("side by side, nested, overlapping", () => {
    same([{ t: "fett", m: "b" }]); same([{ t: "a " }, { t: "b", m: "bi" }, { t: " c" }]);
    same([{ t: "a", m: "b" }, { t: "b", m: "i" }]); same([{ t: "a", m: "i" }, { t: "b", m: "b" }]);
    same([{ t: "a", m: "bi" }, { t: "b", m: "b" }]); same([{ t: "a", m: "bi" }, { t: "b", m: "i" }]);
    same([{ t: "a", m: "b" }, { t: "b", m: "bi" }, { t: "c", m: "i" }]); same([{ t: "a", m: "i" }, { t: "c", m: "bi" }]);
    same([{ t: "a", m: "bs" }, { t: "b", m: "s" }]); same([{ t: "weg", m: "s" }, { t: " da" }]);
    same([{ t: "x" }, { t: "a`b", m: "c" }, { t: "y" }]);
    same([{ t: "hier", href: "https://example.org/a" }, { t: "x" }]); same([{ t: "fett ", m: "b" }, { t: "hier", m: "b", href: "/foto/1" }]);
  });
  test("a space at the edge leaves the mark", () => {
    expect(writeRuns([{ t: "a" }, { t: " fett ", m: "b" }, { t: "b" }])).toBe("a **fett** b");
    expect(writeRuns([{ t: "eins ", m: "b" }, { t: "zwei", m: "bi" }])).toBe("**eins *zwei***");
  });
  test("signs without a partner stay signs", () => {
    expect(parseRuns("5 * 3 und **offen")).toEqual([{ t: "5 * 3 und **offen" }]);
    expect(parseRuns("snake_case_name")).toEqual([{ t: "snake_case_name" }]);
    expect(parseRuns("~ungefähr~")).toEqual([{ t: "~ungefähr~" }]);
  });
  test("random runs come back", () => {
    let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const bits = ["a", "ö", "*", "_", "**", " ", "~~", "[", "](", "\\", "<", "1.", "-", "x y", "!", "#", "`"], ms = ["", "b", "i", "s", "bi", "bs", "is", "bis"];
    for (let k = 0; k < 3000; k++) {
      const runs = Array.from({ length: 1 + rnd(5) }, () => ({ t: Array.from({ length: 1 + rnd(4) }, () => bits[rnd(bits.length)]).join(""), m: ms[rnd(ms.length)] }));
      const md = write([{ k: "p", runs }]);
      expect(plain(parse(md)).replace(/\s+/g, " ")).toBe(runs.map(r => r.t).join("").trim().replace(/\s+/g, " "));
      expect(write(parse(md))).toBe(md);
    }
  });
});

describe("links", () => {
  test("where a note may lead", () => {
    for (const ok of ["/foto/1", "/datei/2", "/notiz/3", "/personen/4", "/orte/5", "/alben/6", "/ablage/7", "/serie/12-sommer", "/moment/2019-08-06", "/suche?q=Bergen%20im%20Juli", "https://a.de", "mailto:a@b.de", "tel:+49 89 1"]) expect(cleanHref(ok)).toBeTruthy();
    for (const no of ["javascript:alert(1)", "data:text/html,x", "/api/docs", "/foto/x", "//evil.example", "/../etc", "file:///etc/passwd", "foto/1", ""]) expect(cleanHref(no)).toBeNull();
    expect(cleanHref("/bei/3/foto/9")).toBe("/foto/9");
    expect(cleanHref("/bei/3/moment/2019-08-06")).toBe("/bei/3/moment/2019-08-06");
    expect(cleanHref("https://a.de/x (1)")).toBe("https://a.de/x%20%281%29");
    expect(parseRuns("[x](javascript:alert(1))")).toEqual([{ t: "[x](javascript:alert(1))" }]);
  });
  test("a page of this Monet is a reference", () => {
    expect(ownPath("https://m.example/bei/3/foto/9?x=1", "https://m.example")).toBe("/foto/9");
    expect(ownPath("https://m.example/suche?q=Berge", "https://m.example")).toBe("/suche?q=Berge");
    expect(ownPath("https://m.example/haushalt", "https://m.example")).toBeNull();
    expect(ownPath("https://m.example.evil/foto/9", "https://m.example")).toBeNull();
  });
  test("addresses in a sentence", () => {
    expect(urlAt("https://a.de/b).", 0)).toBe("https://a.de/b");
    expect(urlAt("https://a.de/b_(c).", 0)).toBe("https://a.de/b_(c)");
    expect(linkify([{ t: "Siehe https://a.de/b, dann (https://c.de)." }])).toEqual([{ t: "Siehe " }, { t: "https://a.de/b", href: "https://a.de/b" }, { t: ", dann (" }, { t: "https://c.de", href: "https://c.de" }, { t: ")." }]);
    const md = write([p("Siehe https://a.de/b_c_ und https://d.de.")]);
    expect(plain(parse(md))).toBe("Siehe https://a.de/b_c_ und https://d.de.");
  });
  test("alone it is a card, in a sentence it is not", () => {
    expect(parse("https://a.de/x\n")).toEqual([{ k: "card", href: "https://a.de/x", title: "" }]);
    expect(parse("[Oma](/personen/3)")).toEqual([{ k: "card", href: "/personen/3", title: "Oma" }]);
    expect(parse("mit [Oma](/personen/3)")[0].k).toBe("p");
    expect(asCard([{ t: "a@b.de", href: "mailto:a@b.de" }])).toBeNull();
    expect(hrefs(parse("![](/foto/1) ![](/foto/2)\n\nmit [Oma](/personen/3), [Oma](/personen/3)"))).toEqual(["/foto/1", "/foto/2", "/personen/3"]);
    expect(webParts("https://www.a.de/b%20c?d=1")).toEqual({ host: "a.de", rest: "/b c?d=1" });
  });
});

describe("Markdown from elsewhere", () => {
  test("loses no words", () => {
    const md = "Titel\n=====\n\n* eins\n* zwei\n   * drei\n\n1) a\n2) b\n\n| a | b |\n|---|---|\n| c | d |\n\n```js\nlet x = 1;\n```\n\n![außen](https://a.de/x.png)\n";
    const t = plain(parse(md));
    for (const w of ["Titel", "eins", "zwei", "drei", "| c | d |", "let x = 1;", "außen"]) expect(t).toContain(w);
    expect(parse("* a\n  * b\n    * c").map(b => b.d)).toEqual([0, 1, 2]);
    expect(parse("a  \nb")[0].runs).toEqual([{ t: "a\nb" }]);
  });
  test("huge and hostile input ends quickly", () => {
    const t = performance.now();
    for (const s of ["*".repeat(50_000), "[".repeat(50_000), "`".repeat(50_000), "**a ".repeat(20_000), "![".repeat(20_000), "> ".repeat(20_000), "- ".repeat(20_000), "\\".repeat(50_001)]) write(parse(s));
    expect(performance.now() - t).toBeLessThan(4000);
  });
});

describe("card and title", () => {
  const md = "Einkauf\n\n- [ ] Milch\n- [x] Brot\n    - [ ] Vollkorn\n\n![](/foto/3)\n\n[Rezept](/datei/9)\n";
  test("lines, boxes, first words", () => {
    const k = peekLines(parse(md));
    expect([k.done, k.total, k.more]).toEqual([1, 3, 0]);
    expect(k.lines).toEqual([{ k: "p", t: "Einkauf" }, { k: "todo", t: "Milch", n: 0 }, { k: "todo", t: "Brot", done: true, n: 1 }, { k: "todo", t: "Vollkorn", d: 1, n: 2 }, { k: "card", t: "Rezept" }]);
    expect(firstWords(parse(md))).toBe("Einkauf");
    expect(firstWords(parse("Das ist ein ziemlich langer erster Satz, der nicht mehr in eine Titelzeile passt."))).toBe("Das ist ein ziemlich langer erster Satz, der nicht mehr in…");
    expect(firstWords([])).toBe("");
  });
  test("ticking", () => {
    expect(tick(md, 0, "Milch", true)).toBe(md.replace("[ ] Milch", "[x] Milch"));
    expect(tick(md, 0, "Käse", true)).toBeNull();
    expect(tick(md, 9, "Milch", true)).toBeNull();
  });
});

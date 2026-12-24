// What the keys do to a note (client/lib/note-edit.ts), without a browser.
import { describe, expect, test } from "bun:test";
import { asking, at, backAtStart, between, deleteAtEnd, dropAtom, dropPhoto, enter, family, fromText, indent, insertBlocks, insertPhotos, insertRef, insertRuns, move, remove, setKind, signs, tickAt, toggleMark, toText, type Sel, type Step } from "../client/lib/note-edit";
import { parse, write, type Block } from "../shared/note";

/** Markdown in, Markdown out; the place as block and offset */
const doc = (md: string) => parse(md);
const md = (s: Step | { doc: Block[] }) => write(s.doc).trimEnd();
const sel = (b1: number, o1: number, b2 = b1, o2 = o1): Sel => ({ a: { b: b1, o: o1 }, f: { b: b2, o: o2 } });

describe("Enter", () => {
  test("splits a line, keeps the list, starts unticked", () => {
    let s = enter(doc("eins zwei"), sel(0, 5));
    expect([md(s), s.sel]).toEqual(["eins\n\nzwei", at(1, 0)]);
    s = enter(doc("- [x] Milch"), sel(0, 5));
    expect(s.doc[1]).toEqual({ k: "todo", d: 0, done: false, runs: [] });
    s = enter(doc("3. a"), sel(0, 1));
    expect(s.doc[1].n).toBeUndefined();
  });
  test("at the start it opens a line above and the tick stays with its words", () => {
    const s = enter(doc("- [x] Milch"), sel(0, 0));
    expect(s.doc.map(b => b.done)).toEqual([false, true]);
    expect(s.sel).toEqual(at(1, 0));
  });
  test("on an empty list line it steps out, then ends the list; a heading is followed by text", () => {
    let s = enter([{ k: "ul", d: 1, runs: [] }], sel(0, 0));
    expect(s.doc[0].d).toBe(0);
    s = enter(s.doc, s.sel);
    expect(s.doc).toEqual([{ k: "p", runs: [] }]);
    expect(enter(doc("# Groß"), sel(0, 4)).doc.map(b => b.k)).toEqual(["h1", "p"]);
  });
  test("an address or a reference alone becomes a card, three dashes a rule", () => {
    expect(enter([{ k: "p", runs: [{ t: "https://a.de/x" }] }], sel(0, 14)).doc[0]).toEqual({ k: "card", href: "https://a.de/x", title: "" });
    expect(enter([{ k: "p", runs: [{ t: "Oma", href: "/personen/1" }, { t: " " }] }], sel(0, 4)).doc[0]).toEqual({ k: "card", href: "/personen/1", title: "Oma" });
    expect(enter([{ k: "p", runs: [{ t: "---" }] }], sel(0, 3)).doc.map(b => b.k)).toEqual(["hr", "p"]);
  });
});
describe("Backspace and Delete", () => {
  test("first the list goes, then the lines join", () => {
    let s = backAtStart(doc("a\n\n- b"), 1);
    expect(s.doc[1].k).toBe("p");
    s = backAtStart(s.doc, 1);
    expect([md(s), s.sel]).toEqual(["ab", at(0, 1)]);
    expect(backAtStart(doc("a"), 0).doc).toEqual(doc("a"));
  });
  test("a photo is marked before it goes", () => {
    const d = [...doc("![](/foto/1) ![](/foto/2)"), { k: "p", runs: [] } as Block];
    expect(backAtStart(d, 1).pick).toBe(0);
    expect(dropPhoto(d, 0, 0).doc[0].photos).toEqual([{ id: 2, alt: "" }]);
    expect(dropAtom(d, 0).doc).toEqual([{ k: "p", runs: [] }]);
    expect(deleteAtEnd([{ k: "p", runs: [{ t: "a" }] }, d[0], d[1]], 0).pick).toBe(1);
  });
  test("over several blocks", () => {
    const s = remove(doc("- eins\n- zwei\n\n![](/foto/1)\n\ndrei"), sel(0, 2, 3, 2));
    expect([md(s), s.sel]).toEqual(["- eiei", at(0, 2)]);
    // backwards is the same
    expect(md(remove(doc("abc"), sel(0, 2, 0, 1)))).toBe("ac");
  });
});
describe("signs while typing", () => {
  const typed = (t: string, k: Block["k"] = "p") => signs([{ k, ...(k === "ul" ? { d: 1 } : {}), runs: [{ t }] }], { b: 0, o: t.length });
  test("lists, boxes, headings, quotes", () => {
    expect(typed("- ")!.doc[0]).toEqual({ k: "ul", d: 0, runs: [] });
    expect(typed("[] ")!.doc[0]).toEqual({ k: "todo", d: 0, done: false, runs: [] });
    expect(typed("[x] ", "ul")!.doc[0]).toEqual({ k: "todo", d: 1, done: true, runs: [] });
    expect(typed("4. ")!.doc[0]).toEqual({ k: "ol", d: 0, n: 4, runs: [] });
    expect(typed("## ")!.doc[0].k).toBe("h2");
    expect(typed("> ")!.doc[0].k).toBe("quote");
    expect(typed("- ", "h1")).toBeNull();
    expect(typed("a - ")).toBeNull();
  });
  test("marks and addresses", () => {
    expect(typed("ganz **wichtig**")).toMatchObject({ doc: [{ runs: [{ t: "ganz " }, { t: "wichtig", m: "b" }] }], sel: at(0, 12) });
    expect(typed("2 ** 3 **")).toBeNull();
    expect(typed("auf https://a.de ")!.doc[0].runs).toEqual([{ t: "auf " }, { t: "https://a.de", href: "https://a.de" }, { t: " " }]);
    expect(typed("nichts ")).toBeNull();
  });
  test("@ asks for a name", () => {
    const ask = (t: string) => asking([{ k: "p", runs: [{ t }] }], at(0, t.length));
    expect(ask("mit @Ann")).toEqual({ q: "Ann", from: { b: 0, o: 4 } });
    expect(ask("@")).toEqual({ q: "", from: { b: 0, o: 0 } });
    expect(ask("@Bad Tölz")?.q).toBe("Bad Tölz");
    expect(ask("a@b")).toBeNull();
    expect(ask("@ ")).toBeNull();
  });
});
describe("lists, marks, moving", () => {
  test("kinds switch on and off, ticks, depth", () => {
    const d = doc("a\n\nb"), s = setKind(d, sel(0, 0, 1, 1), "todo");
    expect(md(s)).toBe("- [ ] a\n- [ ] b");
    expect(md(setKind(s.doc, s.sel, "todo"))).toBe("a\n\nb");
    expect(tickAt(s.doc, 1)[1].done).toBe(true);
    expect(indent(s.doc, sel(1, 0), 1).doc[1].d).toBe(1);
    expect(indent(indent(s.doc, sel(1, 0), 1).doc, sel(1, 0), 1).doc[1].d).toBe(1);
    expect(indent(s.doc, sel(0, 0), 1).doc[0].d).toBe(0);
  });
  test("a mark over several lines, on and off, never on a reference", () => {
    const s = toggleMark(doc("eins\n\nzwei"), sel(0, 2, 1, 2), "b");
    expect(md(s)).toBe("ei**ns**\n\n**zw**ei");
    expect(md(toggleMark(s.doc, s.sel, "b"))).toBe("eins\n\nzwei");
    expect(md(toggleMark(doc("mit [Oma](/personen/1) da"), sel(0, 0, 0, 10), "b"))).toBe("**mit** [Oma](/personen/1) **da**");
  });
  test("a list line moves with what hangs below it and never floats", () => {
    const d = doc("- a\n    - b\n- c\n\ntext");
    expect(family(d, 0)).toBe(1);
    const s = move(d, 0, 1, 3, sel(0, 1));
    expect([md(s), s.sel]).toEqual(["- c\n- a\n    - b\n\ntext", at(1, 1)]);
    expect(move(d, 1, 1, 0, sel(1, 0)).doc[0].d).toBe(0);
    expect(move(d, 0, 0, 1, sel(0, 0)).doc).toBe(d);
  });
});
describe("putting things in", () => {
  test("a reference: a card on an empty line, words in a line", () => {
    const s = insertRef([{ k: "p", runs: [] }], sel(0, 0), { href: "/alben/1", title: "Küche" });
    expect(s.doc.map(b => b.k)).toEqual(["card", "p"]); expect(s.sel).toEqual(at(1, 0));
    expect(md(insertRef(doc("mit @An"), sel(0, 4, 0, 7), { href: "/personen/1", title: "Anna" }))).toBe("mit [Anna](/personen/1)");
    expect(md(insertRef(doc("mit , ja"), sel(0, 4), { href: "/personen/1", title: "Anna" }))).toBe("mit [Anna](/personen/1), ja");
  });
  test("photos open the line they land in, and join a marked row", () => {
    const s = insertPhotos(doc("ab"), sel(0, 1), [1, 2]);
    expect(md(s)).toBe("a\n\n![](/foto/1) ![](/foto/2)\n\nb"); expect(s.sel).toEqual(at(2, 0));
    expect(insertPhotos(s.doc, s.sel, [3], 1).doc[1].photos!.map(p => p.id)).toEqual([1, 2, 3]);
  });
  test("a paste of several lines joins at both ends", () => {
    const s = insertBlocks(doc("[]"), sel(0, 1), fromText("eins\nzwei\n\ndrei"));
    expect(s.doc.map(b => b.runs?.map(r => r.t).join(""))).toEqual(["[eins", "zwei", "", "drei]"]);
    expect(s.sel).toEqual(at(3, 4));
    expect(fromText("- [ ] a\n- [x] b").map(b => b.k)).toEqual(["todo", "todo"]);
    expect(md(insertBlocks(doc("- a"), sel(0, 1), fromText("- b\n- c")))).toBe("- a\n- b\n- c");
    expect(md(insertRuns(doc("a"), sel(0, 1), [{ t: "b" }]))).toBe("ab");
  });
  test("copying out: words with simple signs", () => {
    const d = doc("# T\n\n- [x] a_b\n1. x\n2. y\n\n![](/foto/3)\n\nmit [Anna](/personen/1) auf [hier](https://a.de)");
    expect(toText(d, (_, t) => t, "https://m.example")).toBe("T\n[x] a_b\n1. x\n2. y\nhttps://m.example/foto/3\nmit Anna auf hier (https://a.de)");
    expect(write(between(d, sel(1, 1, 2, 1)))).toBe("- [x] \\_b\n1. x\n");
  });
});

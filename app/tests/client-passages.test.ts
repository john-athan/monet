import { expect, test } from "bun:test";
import { passages, spokenAt } from "../client/lib/passages";
const seg = (s: number, e: number, t: string) => ({ s, e, t });

test("a pause starts a paragraph, a short breath does not", () => {
  const p = passages([seg(0, 900, "Eins."), seg(1000, 1900, "Zwei."), seg(5000, 6000, "Drei.")]);
  expect(p.map(x => x.map(s => s.t))).toEqual([["Eins.", "Zwei."], ["Drei."]]);
  expect(passages([])).toEqual([]);
});
test("a long stretch without a pause breaks after a sentence, never inside one", () => {
  const long = "Wort ".repeat(100).trim();
  const p = passages([seg(0, 9, long), seg(10, 19, "geht noch weiter."), seg(20, 29, "Neuer Satz.")]);
  expect(p.map(x => x.length)).toEqual([2, 1]);
});
test("the passage that is spoken now", () => {
  const s = [seg(500, 900, "a"), seg(1000, 1900, "b"), seg(5000, 6000, "c")];
  expect([0, 500, 999, 3000, 9000].map(ms => spokenAt(s, ms))).toEqual([-1, 0, 0, 1, 2]);
  expect(spokenAt([], 5)).toBe(-1);
});

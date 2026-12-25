import { expect, test } from "bun:test";
import { freshness } from "../client/lib/fresh";

test("every change is told at once, the end of it once", () => {
  const log: string[] = [], f = freshness({ changed: () => log.push("changed"), settled: () => log.push("settled") });
  f.see("a"); f.see("a");
  expect(log).toEqual([]);                      // the first mark is what the page already shows
  f.see("b"); f.see("c"); f.see("c"); f.see("c");
  expect(log).toEqual(["changed", "changed", "settled"]);
});

test("another library starts anew", () => {
  const log: string[] = [], f = freshness({ changed: () => log.push("changed"), settled: () => log.push("settled") });
  f.see("a"); f.see("b"); f.forget(); f.see("z"); f.see("z");
  expect(log).toEqual(["changed"]);
});

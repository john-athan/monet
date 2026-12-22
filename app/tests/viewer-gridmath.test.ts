import { expect, test } from "bun:test";
import { firstLine } from "../viewer/ui/gridmath";

test("lines of a wrapped cell: one line where its neighbours' is, several centred, too many from the top", () => {
  expect(firstLine(17, 1, 16)).toBe(9);           // a low row: the middle, not pushed down
  expect(firstLine(40, 2, 16)).toBe(4 + 8 + 0.5);
  expect(firstLine(20, 3, 16)).toBe(8.5);
});

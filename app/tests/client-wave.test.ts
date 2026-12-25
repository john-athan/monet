import { expect, test } from "bun:test";
import { fit, loudness, strokes } from "../client/lib/wave";

test("fit keeps a loud moment and still shows a pause, narrower and wider", () => {
  expect(fit([1, 9, 2, 3, 0, 7], 3)).toEqual([7, 3, 5]);
  expect(fit([4, 8], 4)).toEqual([4, 4, 8, 8]);
  expect(fit([], 5)).toEqual([]);
  expect(fit([1, 2], 0)).toEqual([]);
});
test("a stroke per value around the middle; silence is a dot; only a hand leans", () => {
  expect(strokes([0, 99])).toBe("M0.5 50.5L0.5 49.5M1.5 95.5L1.5 4.5");
  const [, x1, x2] = /M([\d.]+) [\d.]+L([\d.]+)/.exec(strokes([80], .3))!;
  expect(Number(x2)).toBeGreaterThan(Number(x1));
});
test("loudness runs from the hum of a room to a loud voice", () => {
  const tone = (a: number) => new Float32Array(2048).map((_, i) => a * Math.sin(i / 5));
  expect(loudness(new Float32Array(2048))).toBe(0);
  expect(loudness(tone(.001))).toBe(0);
  expect(loudness(tone(.05))).toBeGreaterThan(30); expect(loudness(tone(.05))).toBeLessThan(70);
  expect(loudness(tone(.9))).toBe(99);
});

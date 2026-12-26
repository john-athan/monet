import { expect, test } from "bun:test";
import { IDLE, meter } from "../client/lib/usage";

const MIN = 60_000;
test("counts while the page is visible and in use", () => {
  const m = meter(0);
  m.tick(MIN, true, false); expect(m.take()).toBe(MIN);
  expect(m.take()).toBe(0);
  m.tick(2 * MIN, false, false); expect(m.take()).toBe(0);
});
test("two minutes after the last input it stops, unless something plays", () => {
  const m = meter(0);
  m.touch(30_000);
  for (let t = MIN; t <= 5 * MIN; t += MIN) m.tick(t, true, false);
  expect(m.take()).toBe(30_000 + IDLE);
  m.tick(6 * MIN, true, true); expect(m.take()).toBe(MIN);
});
test("a computer that slept adds nothing", () => {
  const m = meter(0);
  m.touch(8 * 3600_000); m.tick(8 * 3600_000, true, true);
  expect(m.take()).toBe(0);
});

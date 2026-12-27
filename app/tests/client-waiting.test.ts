import { expect, test } from "bun:test";
import { fromApp, isWaiting, keyOf, merge, moved, read, type PhoneApp, type Waiting } from "../client/lib/waiting";

const now = new Date(2026, 11, 25, 12, 0, 0), at = (d: number, h: number, s = 0) => new Date(2026, 11, d, h, 0, s).getTime();
const real = (id: number, takenAt: number) => ({ id, kind: "photo" as const, w: 3, h: 4, color: "#888888", takenAt, favorite: false });
const day = (date: string, title: string, ...items: any[]) => ({ date, title, place: "München", sign: "#1", signNight: "#2", items, docs: [] });
const told = (id: number, t: number, more = {}) => (read(JSON.stringify({ id, at: t, w: 270, h: 360, src: "data:image/webp;base64,AAAA", ...more })) as { photo: Waiting }).photo;
const days = [day("2026-12-24", "Gestern", real(9, at(24, 18)), real(8, at(24, 9)))];

test("a waiting photo stands in its place, on a day of its own when the server knows none", () => {
  const r = merge(days, [told(1, at(24, 12)), told(2, at(25, 8)), told(3, at(20, 8))], false, now);
  expect(r.map(d => [d.date, d.title])).toEqual([["2026-12-25", "Heute"], ["2026-12-24", "Gestern"], ["2026-12-20", "Sonntag, 20. Dezember"]]);
  expect(r[1].items.map(i => i.id)).toEqual([9, keyOf(1), 8]);
  expect(r[1].place).toBe("München");
  expect(days[0].items.length).toBe(2);         // what the server said stays as it was
  expect(merge(days, [], false, now)).toBe(days);
});

test("it gives way to the real photo of the same second", () => {
  const r = merge(days, [told(1, at(24, 18) + 730), told(2, at(24, 18, 30))], false, now);
  expect(r[0].items.filter(isWaiting).map(i => i.id)).toEqual([keyOf(2)]);
  expect(merge(days, [told(1, at(24, 18), { video: true })], false, now)[0].items.length).toBe(3); // a video is not that photo
});

test("a photo older than the loaded days waits for them", () => {
  expect(merge(days, [told(1, at(3, 8))], true, now)).toHaveLength(1);
  expect(merge([], [told(1, at(25, 8))], false, now).map(d => d.title)).toEqual(["Heute"]);
});

test("only the app's own messages are understood", () => {
  expect(fromApp("android-app://monet.kaleve.dev", "monet.kaleve.dev")).toBe(true);
  for (const o of ["https://monet.kaleve.dev", "android-app://evil.example", "null", ""]) expect(fromApp(o, "monet.kaleve.dev")).toBe(false);
  expect(read(JSON.stringify({ ids: [4, "5", "x"], why: "wifi" }))).toEqual({ ids: [4, 5], why: "wifi" });
  expect(read(JSON.stringify({ ids: [], why: "constructor" }))).toEqual({ ids: [], why: "" });
  for (const bad of ["", "First message", "{", 7, null, "{}", JSON.stringify({ id: 1, at: 1, w: 1, h: 1, src: "https://evil.example/x.png" }), JSON.stringify({ id: 1, at: 1, w: 1, h: 1, src: "data:image/svg+xml;base64,AAAA" })]) expect(read(bad)).toBeNull();
});

const told0 = { device: 5, access: "all", folders: [{ id: "-1739773001", name: "Camera", photos: 3, videos: 1, on: true }, { id: "7", name: "WhatsApp Images", photos: 254, videos: 0, on: false }],
  wifi: true, power: false, copies: false, private: [{ id: "a", name: "Steuer" }], report: "" };
test("the app's switches are read, and a switch shows at once where it leads", () => {
  const a = (read(JSON.stringify({ phone: told0 })) as { app: PhoneApp }).app;
  expect(a).toEqual(told0 as PhoneApp);
  expect(moved(a, { what: "folder", id: "7", on: true }).folders.map(f => f.on)).toEqual([true, true]);
  expect(moved(a, { what: "wifi", on: false })).toEqual({ ...a, wifi: false });
  expect(moved(a, { what: "forget", id: "a" }).private).toEqual([]);
  expect(a.folders[1].on).toBe(false);           // the state before is kept, to go back to it
  expect(read(JSON.stringify({ phone: null }))).toEqual({ app: null });    // not paired any more
  expect(read(JSON.stringify({ phone: { folders: "x" } }))).toEqual({ app: null });
  expect((read(JSON.stringify({ phone: { folders: [], access: "root", device: "5" } })) as { app: PhoneApp }).app).toMatchObject({ access: "none", device: 0, wifi: false });
});

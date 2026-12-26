// What a person did on a day (docs/activity.md), and that a phone does not bring back what was erased for good.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { pairDevice, seedSession, startServer, type Srv } from "./helpers";
import type { Activity } from "../server/activity";

let srv: Srv, cookie: string, n = 0;
beforeAll(async () => { srv = await startServer(); cookie = await seedSession(srv); }, 60_000);
afterAll(async () => { await srv?.stop(); });

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
const sha = () => (++n).toString(16).padStart(64, "0");
const day = async (d = today(), auth: object = { cookie }) => await (await srv.fetch(`/api/activity?day=${d}`, auth)).json() as Activity;
const line = (a: Activity, text: string) => a.lines.find(l => l.text === text);
const photo = (o: { at?: number; owner?: number; taken?: string; hash?: string; deleted?: number } = {}) => (srv.db().query(`INSERT INTO item (owner_id, sha256, kind, mime, ext, bytes, taken_at, taken_src, day, source, uploaded_at, orig_path, deleted_at)
  VALUES (?, ?, 'photo', 'image/jpeg', 'jpg', 1, 1, 'upload', ?, 'android', ?, 'nowhere.jpg', ?) RETURNING id`).get(o.owner ?? 1, o.hash ?? sha(), o.taken ?? "2026-11-07", o.at ?? Date.now(), o.deleted ?? null) as { id: number }).id;
const doc = (title: string, kind = "doc") => (srv.db().query(`INSERT INTO doc (owner_id, sha256, kind, format, mime, bytes, title, modified_at, uploaded_at, source, orig_path, state)
  VALUES (1, ?, ?, 'txt', 'text/plain', 1, ?, 1, ?, 'web', 'nowhere.txt', 'ok') RETURNING id`).get(sha(), kind, title, Date.now()) as { id: number }).id;
const ok = async (path: string, method: string, json?: unknown) => { const r = await srv.fetch(path, { method, cookie, json }); expect(r.status).toBe(200); return r.json() as any; };

test("a day in Munich: added, opened, starred, deleted, restored, and files by their kind", async () => {
  const a = photo(), b = photo(), c = photo({ taken: "2026-11-08" });
  photo({ at: Date.parse("2026-11-20T22:59:59Z") }); photo({ at: Date.parse("2026-11-20T23:00:00Z") }); // either side of midnight
  const lease = doc("Lease"), sums = doc("Sums", "sheet");
  await ok(`/api/items/${a}`, "GET"); await ok(`/api/items/${a}`, "GET");
  await ok(`/api/items/${a}`, "PATCH", { favorite: true });
  await ok(`/api/items/${b}`, "DELETE"); await ok(`/api/items/${c}`, "DELETE"); await ok(`/api/items/${c}/restore`, "POST");
  await ok(`/api/docs/${lease}`, "PATCH", { title: "Old lease" });
  await ok(`/api/docs/${sums}`, "DELETE");
  const album = await ok("/api/albums", "POST", { name: "Lake" });
  await ok(`/api/albums/${album.id}/items`, "POST", { ids: [a, c] }); await ok(`/api/albums/${album.id}`, "DELETE");
  const r = await day();
  expect(line(r, "Photos added")).toEqual({ text: "Photos added", n: 3, items: ["2 from 7 Nov 2026", "1 from 8 Nov 2026"] });
  expect(line(r, "Photos opened")?.n).toBe(1);
  expect(line(r, "Photos marked as favourite")?.n).toBe(1);
  expect(line(r, "Photos deleted")?.n).toBe(2);
  expect(line(r, "Photos restored")?.n).toBe(1);
  expect(line(r, "Documents renamed")?.items).toEqual(["Old lease"]);
  expect(line(r, "Spreadsheets deleted")?.items).toEqual(["Sums"]);
  expect(line(r, "Albums created")?.items).toEqual(["Lake"]);
  expect(line(r, "Albums deleted")?.items).toEqual(["Lake"]);
  expect(line(r, "Photos and videos put into albums")).toEqual({ text: "Photos and videos put into albums", n: 2, items: ["2 × Lake"] });
  expect(line(r, "Photos and videos taken out of albums")).toBeUndefined(); // the album went, nobody took them out
  expect(r.alerts).toEqual([]);
  expect(line(await day("2026-11-20"), "Photos added")?.n).toBe(1);
  expect(line(await day("2026-11-21"), "Photos added")?.n).toBe(1);
  expect((await srv.fetch("/api/activity?day=2026-02-30", { cookie })).status).toBe(400);
});

test("Monet's own changes are not told as something a person did", async () => {
  const d = doc("Scan 1");
  srv.db().query("UPDATE doc SET title = 'Read out of the file' WHERE id = ?").run(d);
  expect(line(await day(), "Documents renamed")?.items).toEqual(["Old lease"]);
});

test("a program's token reads its owner's days and nothing else; other devices do not read them", async () => {
  const token = (await srv.cli("connect", "activity", "Journal")).trim().split(/\s+/).pop()!;
  const lina = srv.db().query("INSERT INTO owner (name, role, created_at) VALUES ('Lina', 'member', 1) RETURNING id").get() as { id: number };
  photo({ owner: lina.id, taken: "2020-01-01" });
  const mine = await day(today(), { token });
  expect(mine.lines.length).toBeGreaterThan(3);
  expect(JSON.stringify(mine)).not.toContain("2020");
  for (const [m, p] of [["GET", "/api/timeline"], ["GET", "/api/status"], ["GET", "/media/1/s"], ["POST", "/api/upload/check"], ["POST", "/api/activity/time"], ["GET", "/api/export/list"], ["DELETE", "/api/items/1"]]) expect([p, (await srv.fetch(p, { method: m, token, ...(m === "POST" ? { json: {} } : {}) })).status]).toEqual([p, 403]);
  const phone = await pairDevice(srv, cookie, "android");
  expect((await srv.fetch("/api/activity", { token: phone.token })).status).toBe(403);
  expect((await srv.fetch("/api/activity")).status).toBe(401);
});

test("time is added up, five minutes a report at most", async () => {
  expect((await day()).minutes).toBeNull();
  await ok("/api/activity/time", "POST", { ms: 60_000 }); await ok("/api/activity/time", "POST", { ms: 9e9 });
  expect((await day()).minutes).toBe(6);
  for (const ms of [-1, "x", null]) expect((await srv.fetch("/api/activity/time", { method: "POST", cookie, json: { ms } })).status).toBe(400);
});

test("many deletions are a warning, on the day and again before they are erased", async () => {
  for (let i = 0; i < 20; i++) await ok(`/api/items/${photo()}`, "DELETE");
  expect((await day()).alerts).toEqual([expect.stringMatching(/^2\d photos and files were moved to the trash \(from: browser\)/)]);
  const later = (days: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + days * 86400_000));
  expect((await day(later(20))).alerts).toEqual([]);
  expect((await day(later(28))).alerts).toEqual([expect.stringMatching(/will be erased for good from/)]);
});

test("a phone does not bring back what was erased for good, a person can", async () => {
  const hash = "ab".repeat(32), { token } = await pairDevice(srv, cookie, "android");
  const id = photo({ hash, deleted: 1 });
  const missing = async (auth: object) => (await (await srv.fetch("/api/upload/check", { method: "POST", json: { hashes: [hash] }, ...auth })).json() as { missing: string[] }).missing;
  expect(await missing({ token })).toEqual([]);
  srv.db().query("DELETE FROM item WHERE id = ?").run(id); // what purge() does after 30 days
  expect(await missing({ token })).toEqual([]);
  expect(await missing({ cookie })).toEqual([hash]);
  expect(line(await day(), "Photos erased for good")?.n).toBe(1);
  photo({ hash });
  expect(srv.db().query("SELECT count(*) AS n FROM gone").get()).toEqual({ n: 0 });
});

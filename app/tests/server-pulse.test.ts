// /api/pulse: one mark for the whole library, asked for every few seconds by an open page (client/lib/fresh.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { seedSession, startServer, type Srv } from "./helpers";

let srv: Srv, cookie: string;
beforeAll(async () => { srv = await startServer(); cookie = await seedSession(srv); }, 60_000);
afterAll(async () => { await srv?.stop(); });

const mark = async () => (await (await srv.fetch("/api/pulse", { cookie })).json() as { mark: string }).mark;
const add = (owner: number, sha: string) => srv.db().query(`INSERT INTO item (owner_id, sha256, kind, mime, ext, bytes, taken_at, taken_src, day, source, uploaded_at, orig_path)
  VALUES (?, ?, 'photo', 'image/jpeg', 'jpg', 1, 1, 'upload', '2026-12-25', 'android', ?, 'x') RETURNING id`).get(owner, sha, Date.now()) as { id: number };

test("the mark moves with an upload, its preview and a deletion, and only then", async () => {
  let last = await mark();
  const moved = async () => { const m = await mark(); expect(m).not.toBe(last); last = m; expect(await mark()).toBe(m); };
  expect(await mark()).toBe(last);
  const { id } = add(1, "aa"); await moved();
  srv.db().query("UPDATE item SET thumbs_ok = 1 WHERE id = ?").run(id); await moved();
  srv.db().query("UPDATE item SET deleted_at = 5 WHERE id = ?").run(id); await moved();
});

test("another person's photos leave it alone, and strangers get none", async () => {
  const before = await mark();
  const lina = srv.db().query("INSERT INTO owner (name, role, created_at) VALUES ('Lina', 'member', 1) RETURNING id").get() as { id: number };
  add(lina.id, "bb");
  expect(await mark()).toBe(before);
  expect((await srv.fetch("/api/pulse")).status).toBe(401);
});

// Notes (docs/notes.md) on a real server: made, saved while written, versions only now and then, the conflict check, the
// title that follows the first words, what a note leads to and the way back, ticking on the card, the household, and the
// Markdown files that became notes with the migration.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { seedSession, startServer, type Srv } from "./helpers";

let srv: Srv, cookie: string, me: number, other: string, otherId: number;
const j = (r: Response) => r.json() as Promise<any>;
const post = async (path: string, json: unknown, c = cookie, method = "POST") => srv.fetch(path, { method, cookie: c, json });
const make = async (md?: string, more: object = {}) => (await j(await post("/api/notes", { ...(md === undefined ? {} : { md }), ...more }))).id as number;
const get = async (id: number, c = cookie) => j(await srv.fetch(`/api/notes/${id}`, { cookie: c }));
const put = (id: number, b: object, c = cookie) => post(`/api/notes/${id}`, b, c, "PUT");
const save = async (id: number, md: string) => { const r = await put(id, { md, mtime: (await get(id)).doc.modifiedAt }); expect(r.status).toBe(200); return j(r); };
function photo(owner: number, day = "2024-07-03") {
  const db = srv.db(), at = Date.parse(day + "T10:00:00Z");
  return (db.query(`INSERT INTO item (owner_id, sha256, kind, mime, ext, bytes, width, height, color, colors, taken_at, taken_src, day, uploaded_at, source, orig_path, thumbs_ok)
    VALUES (?, ?, 'photo', 'image/jpeg', 'jpg', 1, 400, 300, '#336699', '["#336699","#cc4422"]', ?, 'exif', ?, ?, 'web', 'x', 1) RETURNING id`)
    .get(owner, crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"), at, day, at) as { id: number }).id;
}
const originals = () => { const root = join(srv.env.MONET_ORIGINALS, "docs"); return existsSync(root) ? readdirSync(root, { recursive: true }).filter(f => String(f).endsWith(".md")).length : 0; };

beforeAll(async () => {
  srv = await startServer({ MONET_NOTE_SETTLE_MS: "50" }); cookie = await seedSession(srv);
  me = (srv.db().query("SELECT id FROM owner").get() as { id: number }).id;
  otherId = (srv.db().query("INSERT INTO owner (name, role, created_at) VALUES ('Zwei', 'member', ?) RETURNING id").get(Date.now()) as { id: number }).id;
  other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  srv.db().query("INSERT INTO auth_session (hash, account_id, kind, created_at, expires_at, last_seen_at) VALUES (?, ?, 'browser', ?, ?, ?)")
    .run(new Bun.CryptoHasher("sha256").update(other).digest("hex"), otherId, Date.now(), Date.now() + 86400_000, Date.now());
});
afterAll(async () => { await srv.stop(); });

describe("writing", () => {
  test("a new note is empty, stands on today, and has no title of its own", async () => {
    const id = await make(), n = await get(id);
    expect(n).toMatchObject({ md: "", refs: [], from: [], doc: { kind: "note", format: "md", state: "ok", title: "Neue Notiz", versions: 0, editable: false, note: { titled: false, lines: [], total: 0 } } });
    expect(srv.db().query("SELECT taken_src, day IS NOT NULL AS d FROM doc WHERE id = ?").get(id)).toEqual({ taken_src: "upload", d: 1 });
    // two empty notes share their (empty) original and stay two
    expect(await make()).not.toBe(id);
  });
  test("saving while writing: the title follows the first words until one is given", async () => {
    const id = await make();
    expect((await save(id, "Packen für Bergen\n")).title).toBe("Packen für Bergen");
    expect((await save(id, "Packen für Oslo\n\n- [ ] Jacke\n")).title).toBe("Packen für Oslo");
    expect(await j(await put(id, { title: "  Norwegen  " }))).toMatchObject({ title: "Norwegen" });
    expect((await save(id, "Etwas anderes\n")).title).toBe("Norwegen");
    expect(await j(await put(id, { title: "" }))).toMatchObject({ title: "Etwas anderes" });
    const n = await get(id);
    expect(n.md).toBe("Etwas anderes\n");
    expect(await (await srv.fetch(`/media/doc/${id}/o`, { cookie })).text()).toBe("Etwas anderes\n");
  });
  test("versions: not one for every save, but after ten minutes and when much goes at once", async () => {
    const before = originals(), id = await make("a\n");
    for (const t of ["ab\n", "abc\n", "abcd\n"]) expect((await save(id, t)).versions).toBe(0);
    expect(originals()).toBe(before + 1);
    srv.db().query("UPDATE doc SET uploaded_at = uploaded_at - 700000 WHERE id = ?").run(id);
    expect((await save(id, "abcde\n")).versions).toBe(1);
    expect((await save(id, "abcdef\n")).versions).toBe(1);
    await save(id, "x".repeat(900) + "\n");
    expect((await save(id, "weg\n")).versions).toBe(2);
    const v = (await j(await srv.fetch(`/api/docs/${id}/versions`, { cookie }))).versions;
    expect((await srv.fetch(`/api/docs/${id}/versions/${v[1].id}/restore`, { method: "POST", cookie })).status).toBe(200);
    expect(await get(id)).toMatchObject({ md: "x".repeat(900) + "\n", doc: { title: "x".repeat(60) + "…" } });
  });
  test("two devices: the older one is told, and its own text over it keeps the other as a version", async () => {
    const id = await make("eins\n"), at = (await get(id)).doc.modifiedAt;
    await save(id, "zwei\n");
    const r = await put(id, { md: "drei\n", mtime: at });
    expect(r.status).toBe(409);
    expect(await j(r)).toMatchObject({ conflict: true });
    expect((await get(id)).md).toBe("zwei\n");
    // the same text twice is no conflict
    expect((await put(id, { md: "zwei\n", mtime: at })).status).toBe(200);
    expect(await j(await put(id, { md: "drei\n", mtime: at, force: true }))).toMatchObject({ versions: 1 });
    expect((await get(id)).md).toBe("drei\n");
  });
  test("what is no text or too long is refused", async () => {
    const id = await make();
    expect((await put(id, { md: 5, mtime: 0 })).status).toBe(400);
    expect((await put(id, { md: "x".repeat((1 << 20) + 1), mtime: 0 })).status).toBe(413);
    expect((await srv.fetch("/api/notes/99999", { cookie })).status).toBe(404);
    expect((await srv.fetch(`/api/notes/${id}`)).status).toBe(401);
  });
  test("found by its words, listed under its kind, deleted and restored like a file", async () => {
    const id = await make("Zwetschgendatschi für Sonntag\n");
    const hit = await j(await srv.fetch("/api/docs?kind=note&q=zwetschgendat", { cookie }));
    expect(hit.docs.map((d: any) => d.id)).toEqual([id]);
    expect(hit.docs[0].note.lines).toEqual([{ k: "p", t: "Zwetschgendatschi für Sonntag" }]);
    expect((await j(await srv.fetch("/api/docs?kind=doc", { cookie }))).docs).toEqual([]);
    expect((await srv.fetch("/api/timeline?kind=note", { cookie })).status).toBe(200);
    expect((await srv.fetch(`/api/docs/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await put(id, { md: "x\n", mtime: 0 })).status).toBe(404);
    expect((await srv.fetch(`/api/docs/${id}/restore`, { method: "POST", cookie })).status).toBe(200);
  });
  test("the editor for files sends a note to its own page and leaves it out of its row", async () => {
    const id = await make("x\n"), r = await srv.fetch(`/bearbeiten/${id}`, { cookie, redirect: "manual" });
    expect([r.status, r.headers.get("location")]).toEqual([302, `/notiz/${id}`]);
    expect((await srv.fetch(`/api/edit/${id}/row`, { cookie })).status).toBe(404);
  });
});

describe("what it leads to", () => {
  test("photos, a person, an album, a file; the card's pictures and colours; what is gone", async () => {
    const db = srv.db(), a = photo(me), b = photo(otherId);
    const anna = (db.query("INSERT INTO person (owner_id, name, created_at) VALUES (?, 'Anna', 0) RETURNING id").get(me) as { id: number }).id;
    db.query("INSERT INTO face (item_id, x, y, w, h, quality, vec, person_id) VALUES (?, 0, 0, 1, 1, 1, x'00', ?)").run(a, anna);
    const album = (await j(await post("/api/albums", { name: "Küche" }))).id, target = await make("Ziel\n");
    const id = await make(`![](/foto/${a}) ![](/foto/${b})\n\nMit [Anna](/personen/${anna}) und [Küche](/alben/${album}), siehe [alt](/notiz/${target}), [weg](/foto/99999)\n`);
    const n = await get(id), by = Object.fromEntries(n.refs.map((r: any) => [r.href, r]));
    expect(by[`/foto/${a}`]).toMatchObject({ kind: "foto", title: "Foto vom 3. Juli 2024", item: { id: a, w: 400 } });
    expect(by[`/foto/${a}`].owner).toBeUndefined();
    expect(by[`/foto/${b}`].owner).toBe(otherId);
    expect(by[`/personen/${anna}`]).toMatchObject({ kind: "person", title: "Anna" });
    expect(by[`/alben/${album}`]).toMatchObject({ kind: "album", title: "Küche", sub: "0 Fotos" });
    expect(by[`/notiz/${target}`]).toMatchObject({ kind: "notiz", title: "Ziel" });
    expect(by["/foto/99999"]).toMatchObject({ gone: true });
    expect(n.doc.note.photos.map((p: any) => p.id)).toEqual([a, b]);
    expect(n.doc.note.colors.length).toBeGreaterThan(0);
    // and back
    const back = async (path: string) => (await j(await srv.fetch(path, { cookie }))).notes.map((x: any) => x.id);
    expect(await back(`/api/items/${a}`)).toEqual([id]);
    expect(await back(`/api/albums/${album}`)).toEqual([id]);
    expect((await get(target)).from.map((x: any) => x.id)).toEqual([id]);
    // the person is linked like in every other file, once the note has settled
    for (let k = 0; k < 40 && !(await get(id)).doc.links.length; k++) await Bun.sleep(50);
    expect((await get(id)).doc.links).toEqual([{ kind: "person", id: anna, name: "Anna" }]);
    await save(id, "nichts mehr\n");
    expect(await back(`/api/items/${a}`)).toEqual([]);
  });
  test("names while writing, without minding umlauts or case; paths looked up", async () => {
    const names = async (q: string) => (await j(await srv.fetch(`/api/refs?q=${encodeURIComponent(q)}`, { cookie }))).refs.map((r: any) => r.title);
    expect(await names("kuch")).toContain("Küche");
    expect((await names("ann"))[0]).toBe("Anna");
    expect(await names("gibtesnicht")).toEqual([]);
    expect((await names("")).length).toBeGreaterThan(0);
    const r = await j(await post("/api/refs", { hrefs: ["/alben/1", "javascript:alert(1)", "/api/docs", "/suche?q=Berge%20im%20Juli"] }));
    expect(r.refs.map((x: any) => [x.kind, x.title])).toEqual([["album", "Küche"], ["suche", "Berge im Juli"]]);
  });
});

describe("ticking on the card", () => {
  test("the box with these words, and only that one", async () => {
    const id = await make("- [ ] Milch\n- [ ] Brot\n");
    const r = await post(`/api/notes/${id}/tick`, { n: 1, text: "Brot", done: true });
    expect((await j(r)).note).toMatchObject({ done: 1, total: 2 });
    expect((await get(id)).md).toBe("- [ ] Milch\n- [x] Brot\n");
    expect((await post(`/api/notes/${id}/tick`, { n: 0, text: "Brot", done: true })).status).toBe(409);
  });
});

describe("the household", () => {
  test("reads, but neither writes nor ticks nor deletes", async () => {
    const id = await make("- [ ] Milch\n");
    expect((await get(id, other)).doc.owner).toBe(me);
    expect((await put(id, { md: "x\n", mtime: 0, force: true }, other)).status).toBe(404);
    expect((await put(id, { title: "x" }, other)).status).toBe(404);
    expect((await post(`/api/notes/${id}/tick`, { n: 0, text: "Milch", done: true }, other)).status).toBe(404);
    expect((await get(id)).md).toBe("- [ ] Milch\n");
  });
});

test("folders count notes but use only rendered images in the miniature", async () => {
  const { id } = await j(await post("/api/folders", { name: "Sommer", parentId: null }));
  await make("Am See", { folderId: id });
  const preview = async () => (await j(await srv.fetch("/api/folders/0", { cookie }))).folders.find((f: { id: number }) => f.id === id);
  expect(await preview()).toMatchObject({ count: 1, peek: [] });
  const item = photo(me);
  expect((await post("/api/move", { items: [item], into: id })).status).toBe(200);
  expect(await preview()).toMatchObject({ count: 2, peek: [{ item }] });
});

describe("files that became notes", () => {
  test("are read in at start, with their title and their links", async () => {
    const db = srv.db(), a = photo(me), id = await make(`Alt\n\n![](/foto/${a})\n`);
    db.query("UPDATE doc SET note = NULL, peek = NULL, text = NULL, taken_src = NULL, day = NULL WHERE id = ?").run(id);
    db.query("DELETE FROM note_ref WHERE doc_id = ?").run(id);
    expect((await srv.fetch(`/api/notes/${id}`, { cookie })).status).toBe(404);
    const p = Bun.spawn(["bun", "-e", `const d = await import("./server/docs.ts"); console.log(d.sweepNotes()); process.exit(0)`], { cwd: join(import.meta.dir, ".."), env: srv.env, stdout: "pipe" });
    expect((await new Response(p.stdout).text()).trim()).toBe("1");
    expect(await get(id)).toMatchObject({ md: `Alt\n\n![](/foto/${a})\n`, doc: { note: { photos: [{ id: a }] } } });
  });
  test("the migration turns the empty Markdown files of the web into notes and leaves uploads alone", async () => {
    process.env.MONET_DB ??= ":memory:";
    const { MIGRATIONS } = await import("../server/db"), { Database } = await import("bun:sqlite");
    const db = new Database(":memory:");
    const run = (m: any) => { const off = typeof m !== "string"; if (off) db.exec("PRAGMA foreign_keys = OFF"); db.exec(off ? m.foreignKeysOff : m); };
    MIGRATIONS.slice(0, 10).forEach(run);
    db.exec("INSERT INTO owner (id, name, created_at) VALUES (1, 'T', 0)");
    const ins = db.query(`INSERT INTO doc (owner_id, sha256, kind, format, mime, bytes, title, orig_name, modified_at, uploaded_at, source, orig_path, state) VALUES (1, ?, 'doc', 'md', 'text/markdown', 1, ?, ?, 5, 5, ?, 'x', 'ok')`);
    ins.run("a", "Neue Notiz 2", "Neue Notiz 2.md", "web"); ins.run("b", "Einkauf", "Neue Notiz.md", "web"); ins.run("c", "README", "README.md", "web");
    db.exec("INSERT INTO doc_version (doc_id, sha256, format, mime, bytes, orig_path, saved_at, source) VALUES (1, 'z', 'md', 'text/markdown', 1, 'y', 1, 'web')");
    run(MIGRATIONS[10]);
    expect(db.query("SELECT kind, title, titled, orig_name FROM doc ORDER BY id").all()).toEqual([
      { kind: "note", title: "Neue Notiz 2", titled: 0, orig_name: null }, { kind: "note", title: "Einkauf", titled: 1, orig_name: null }, { kind: "doc", title: "README", titled: 1, orig_name: "README.md" }]);
    expect(db.query("SELECT count(*) AS n FROM doc_version").get()).toEqual({ n: 1 });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

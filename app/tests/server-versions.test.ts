// Versions, new files and editing in the browser (docs/files.md): a real server. Saving through the editor's bridge
// (/api/edit/<id>/...), the conflict check, versions to list, download and restore, "Neu", copies, rename and trash,
// owner scoping, and the editor page with its own script policy.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedSession, startServer, type Srv } from "./helpers";

let srv: Srv, cookie: string, other: string, otherId: number;
const enc = new TextEncoder();
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const j = (r: Response) => r.json() as Promise<any>;

async function upload(text: string, name: string, token = cookie): Promise<number> {
  const b = enc.encode(text);
  const r = await srv.fetch(`/api/upload/${sha(b)}?offset=0&total=${b.length}&name=${encodeURIComponent(name)}`, { method: "PUT", cookie: token, body: b });
  expect(r.status).toBe(200);
  return (await j(r)).doc.id;
}
const row = async (id: number, token = cookie) => j(await srv.fetch(`/api/edit/${id}/row`, { cookie: token }));
const detail = async (id: number, token = cookie) => j(await srv.fetch(`/api/docs/${id}`, { cookie: token }));
async function save(id: number, text: string | Uint8Array, base: { size: number; mtime: number }, token = cookie, copy?: string) {
  const q = new URLSearchParams({ size: String(base.size), mtime: String(base.mtime) });
  if (copy) q.set("copy", copy);
  return j(await srv.fetch(`/api/edit/${id}/w/${id}?${q}`, { method: "POST", cookie: token, body: typeof text === "string" ? enc.encode(text) : text }));
}
const act = async (anchor: number, name: string, args: Record<string, string | number>, token = cookie) =>
  j(await srv.fetch(`/api/edit/${anchor}/act/${name}?${new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]))}`, { method: "POST", cookie: token }));

beforeAll(async () => {
  srv = await startServer(); cookie = await seedSession(srv);
  otherId = (srv.db().query("INSERT INTO owner (name, role, created_at) VALUES ('Zwei', 'member', ?) RETURNING id").get(Date.now()) as { id: number }).id;
  other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  srv.db().query("INSERT INTO auth_session (hash, account_id, kind, created_at, expires_at, last_seen_at) VALUES (?, ?, 'browser', ?, ?, ?)")
    .run(new Bun.CryptoHasher("sha256").update(other).digest("hex"), otherId, Date.now(), Date.now() + 86400_000, Date.now());
});
afterAll(async () => { await srv.stop(); });

describe("saving a new content", () => {
  let id: number, first: { size: number; mtime: number };
  const v1 = "Name;Betrag\nMiete;900\n", v2 = "Name;Betrag\nMiete;950\nStrom;80\n";
  test("the row: the file, writable for its owner, its bytes as they are", async () => {
    id = await upload(v1, "Haushalt.csv");
    const r = await row(id);
    expect(r.items).toEqual([{ i: id, name: "Haushalt.csv", size: v1.length, mtime: expect.any(Number), w: true }]);
    expect(r.start).toBe(0);
    expect(r.folder).toBe("Ablage");
    first = { size: r.items[0].size, mtime: r.items[0].mtime };
    const b = await srv.fetch(`/api/edit/${id}/f/${id}?o=6&l=6`, { cookie });
    expect(await b.text()).toBe(v1.slice(6, 12));
    expect((await detail(id))).toMatchObject({ editable: true, versions: 0 });
  });
  test("a save with the opened size and time becomes the content; the old one a version", async () => {
    const r = await save(id, v2, first);
    expect(r).toMatchObject({ ok: true, i: id, name: "Haushalt.csv", size: v2.length });
    expect(r.mtime).toBeGreaterThan(first.mtime);
    expect(await (await srv.fetch(`/api/edit/${id}/f/${id}`, { cookie })).text()).toBe(v2);
    const d = await detail(id);
    expect(d).toMatchObject({ bytes: v2.length, versions: 1, sha256: sha(enc.encode(v2)) });
    const v = (await j(await srv.fetch(`/api/docs/${id}/versions`, { cookie }))).versions;
    expect(v.map((x: any) => [x.current, x.bytes])).toEqual([[true, v2.length], [false, v1.length]]);
    expect(v[1].savedAt).toBe(first.mtime);
  });
  test("the same bytes again make no version", async () => {
    const d = await detail(id);
    expect(await save(id, v2, { size: d.bytes, mtime: d.modifiedAt })).toMatchObject({ ok: true, mtime: d.modifiedAt });
    expect((await detail(id)).versions).toBe(1);
  });
  test("a save from the content before is a conflict, and nothing changes", async () => {
    const r = await save(id, "Name;Betrag\nanders;1\n", first);
    expect(r).toMatchObject({ ok: false, conflict: true, message: "Die Datei wurde inzwischen geändert." });
    expect((await detail(id)).bytes).toBe(v2.length);
  });
  test("bytes of another format are refused", async () => {
    const d = await detail(id);
    const r = await save(id, enc.encode("%PDF-1.4\n"), { size: d.bytes, mtime: d.modifiedAt });
    expect(r).toMatchObject({ ok: false, message: "Das ist keine CSV-Datei." });
  });
  test("a version downloads as its original; restoring it keeps the current one as a version", async () => {
    const v = (await j(await srv.fetch(`/api/docs/${id}/versions`, { cookie }))).versions;
    const dl = await srv.fetch(`/media/doc/${id}/v/${v[1].id}`, { cookie });
    expect(dl.headers.get("content-disposition")).toContain("attachment");
    expect(await dl.text()).toBe(v1);
    const r = await srv.fetch(`/api/docs/${id}/versions/${v[1].id}/restore`, { method: "POST", cookie });
    expect(r.status).toBe(200);
    const d = await detail(id);
    expect(d).toMatchObject({ bytes: v1.length, versions: 2, sha256: sha(enc.encode(v1)) });
    expect(await (await srv.fetch(`/api/edit/${id}/f/${id}`, { cookie })).text()).toBe(v1);
  });
  test("someone else in the household reads, but saves only a copy, into their own Ablage", async () => {
    const r = await row(id, other);
    expect(r.items[0]).toMatchObject({ i: id, w: false });
    const d = await detail(id, other);
    expect(await save(id, "x;y\n", { size: d.bytes, mtime: d.modifiedAt }, other)).toMatchObject({ ok: false });
    expect(srv.db().query("SELECT bytes FROM doc WHERE id = ?").get(id)).toEqual({ bytes: v1.length });
    const c = await save(id, "x;y\n", { size: 0, mtime: 0 }, other, "Haushalt Kopie.csv");
    expect(c).toMatchObject({ ok: true, name: "Haushalt Kopie.csv" });
    expect(srv.db().query("SELECT owner_id, folder_id FROM doc WHERE id = ?").get(c.i)).toEqual({ owner_id: otherId, folder_id: null });
    expect(await act(id, "rename", { i: id, name: "Fremd.csv" }, other)).toMatchObject({ ok: false });
    expect(await act(id, "trash", { i: id }, other)).toMatchObject({ ok: false });
  });
  test("a state change by GET or from another origin is refused", async () => {
    expect((await srv.fetch(`/api/edit/${id}/act/trash?i=${id}`, { cookie })).status).toBe(404);
    expect((await srv.fetch(`/api/edit/${id}/act/trash?i=${id}`, { method: "POST", cookie, origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await detail(id)).deletedAt).toBeNull();
  });
});

describe("new files, copies, rename, trash", () => {
  let folder: number;
  test("Neu: an empty file of the format, the next free name, in your own folder only", async () => {
    folder = (await j(await srv.fetch("/api/folders", { method: "POST", cookie, json: { name: "Briefe", parentId: null } }))).id;
    const a = await j(await srv.fetch("/api/docs/new", { method: "POST", cookie, json: { format: "docx", folderId: folder } }));
    const b = await j(await srv.fetch("/api/docs/new", { method: "POST", cookie, json: { format: "docx", folderId: folder } }));
    expect([a.title, b.title]).toEqual(["Neues Dokument", "Neues Dokument 2"]);
    expect([a.format, a.folderId]).toEqual(["docx", folder]);
    expect(a.id).not.toBe(b.id);
    const m = await j(await srv.fetch("/api/docs/new", { method: "POST", cookie, json: { format: "md", folderId: null } }));
    expect(m).toMatchObject({ title: "Neue Notiz", format: "md" });
    expect((await srv.fetch("/api/docs/new", { method: "POST", cookie: other, json: { format: "xlsx", folderId: folder } })).status).toBe(404);
    expect((await srv.fetch("/api/docs/new", { method: "POST", cookie, json: { format: "exe", folderId: null } })).status).toBe(400);
    // the row is the folder's files, in name order
    const r = await row(b.id);
    expect(r.items.map((x: any) => x.name)).toEqual(["Neues Dokument.docx", "Neues Dokument 2.docx"]);
    expect(r.start).toBe(1);
    expect(r.folder).toBe("Briefe");
  });
  test("rename keeps the format; duplicate and trash", async () => {
    const r0 = await row((await j(await srv.fetch(`/api/folders/${folder}`, { cookie }))).docs[0].id);
    const id = r0.items[0].i;
    expect(await act(id, "rename", { i: id, name: "Brief an Anna.docx" })).toMatchObject({ ok: true, i: id });
    expect((await detail(id)).title).toBe("Brief an Anna");
    expect(await act(id, "rename", { i: id, name: "Brief an Anna.pdf" })).toMatchObject({ ok: false, message: "Der Name muss auf .docx enden." });
    expect(await act(id, "rename", { i: id, name: "Neues Dokument 2.docx" })).toMatchObject({ ok: false, message: "Diesen Namen gibt es hier schon." });
    const dup = await act(id, "duplicate", { i: id });
    expect(dup.ok).toBe(true);
    expect((await detail(dup.i))).toMatchObject({ title: "Brief an Anna Kopie", folderId: folder });
    expect((await row(id)).items.map((x: any) => x.name)).toEqual(["Brief an Anna.docx", "Brief an Anna Kopie.docx", "Neues Dokument 2.docx"]);
    expect(await act(id, "trash", { i: dup.i })).toMatchObject({ ok: true });
    expect((await detail(dup.i)).deletedAt).toBeGreaterThan(0);
    expect(await act(id, "edit", { i: id })).toEqual({ ok: true, url: `/media/doc/${id}/o` });
  });
});

describe("the editor page", () => {
  test("no session: to the login; with one: the viewer's query, then the page with a policy for exactly its script", async () => {
    const id = await upload("eins\n", "Notiz.md");
    const anon = await srv.fetch(`/bearbeiten/${id}`, { redirect: "manual" });
    expect([anon.status, anon.headers.get("location")]).toEqual([302, "/"]);
    const r = await srv.fetch(`/bearbeiten/${id}?back=${encodeURIComponent("/ablage")}`, { cookie, redirect: "manual" });
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("location")!, srv.origin);
    expect(Object.fromEntries(loc.searchParams)).toEqual({ platform: "web", base: `/api/edit/${id}`, style: "monet", back: "/ablage" });
    // another site as `back` is not taken
    const bad = new URL((await srv.fetch(`/bearbeiten/${id}?back=${encodeURIComponent("//evil.example")}`, { cookie, redirect: "manual" })).headers.get("location")!, srv.origin);
    expect(bad.searchParams.get("back")).toBe(`/datei/${id}`);
    mkdirSync(srv.env.MONET_DIST, { recursive: true });
    const script = "document.title = 'x';";
    writeFileSync(join(srv.env.MONET_DIST, "viewer.html"), `<!doctype html><title>t</title><script type="module">${script}</script>`);
    const pg = await srv.fetch(loc.pathname + loc.search, { cookie });
    expect(pg.status).toBe(200);
    const hash = new Bun.CryptoHasher("sha256").update(script).digest("base64");
    expect(pg.headers.get("content-security-policy")).toContain(`script-src 'sha256-${hash}';`);
    expect(await pg.text()).toContain(script);
  });
});

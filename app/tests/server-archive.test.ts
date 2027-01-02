// What is inside a zip (docs/files.md, "Archives"): a real server. The folders of an archive, its files through the
// viewer's bridge, a zip in a zip, old names, passwords, what packers leave behind, a lying size, and that nothing in an
// archive can be changed.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { zipWrite, type ZipIn } from "../tools/viewer-fixtures";
import { evict, partsOf } from "../server/archive";
import { openZip } from "../viewer/read/zip";
import { bytesOf } from "../tools/viewer-fixtures";
import { seedSession, startServer, type Srv } from "./helpers";

const haveVips = !!Bun.which("vips");
let srv: Srv, cookie: string, id: number;
const enc = new TextEncoder(), j = (r: Response) => r.json() as Promise<any>;
async function upload(b: Uint8Array, name: string): Promise<any> {
  const sha = new Bun.CryptoHasher("sha256").update(b).digest("hex");
  const r = await srv.fetch(`/api/upload/${sha}?offset=0&total=${b.length}&name=${encodeURIComponent(name)}`, { method: "PUT", cookie, body: b as any });
  expect(r.status).toBe(200);
  return (await j(r)).doc;
}
const get = (path: string) => srv.fetch(`/api/archiv/${path}`, { cookie });
const list = async (chain = "r", path = "", of = id) => j(await get(`${of}/${chain}/liste?pfad=${encodeURIComponent(path)}`));
const entry = (l: any, name: string) => l.files.find((f: any) => f.name === name).i as number;
/** Changes one field of every directory entry (offset from its start). */
function patch(zip: Uint8Array, at: number, f: (dv: DataView, p: number) => void) {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let p = 0; p + 46 < zip.length; p++) if (dv.getUint32(p, true) === 0x02014b50) f(dv, p + at);
  return zip;
}

const inner = zipWrite([{ name: "tief/innen.txt", data: "ganz innen" }]);
const FILES: ZipIn[] = [
  { name: "Bericht/", data: "" },
  { name: "Bericht/text 10.txt", data: "zehn" }, { name: "Bericht/text 2.txt", data: "zwei" },
  { name: "Bericht/Bilder/leer.csv", data: "a;b\n1;2\n" },
  { name: "main.tex", data: "\\documentclass{article}" }, { name: "Makefile", data: "all:\n\techo hi\n" }, { name: "blob.xyz", data: new Uint8Array([1, 0, 2, 0]) },
  { name: "innen.zip", data: inner, store: true }, { name: "../../boese.txt", data: "raus" },
  { name: "__MACOSX/._main.tex", data: "x" }, { name: ".DS_Store", data: "x" },
];

beforeAll(async () => {
  srv = await startServer(); cookie = await seedSession(srv);
  const d = await upload(zipWrite(FILES), "Abgabe.zip");
  expect(d).toMatchObject({ kind: "other", format: "zip", title: "Abgabe" });
  id = d.id;
});
afterAll(() => srv.stop());

describe("the folders", () => {
  test("the top: folders with what is below them, files in order, nothing a packer left behind", async () => {
    const l = await list();
    expect(l).toMatchObject({ path: "", crumbs: [], total: 8, more: 0 });
    expect(l.folders).toEqual([{ name: "Bericht", files: 3, bytes: 16 }]);
    expect(l.files.map((f: any) => f.name)).toEqual(["blob.xyz", "boese.txt", "innen.zip", "main.tex", "Makefile"]);
    expect(l.files.find((f: any) => f.name === "innen.zip").zip).toBe(true);
    const b = await list("r", "Bericht");
    expect(b.files.map((f: any) => f.name)).toEqual(["text 2.txt", "text 10.txt"]);
    expect(b.folders.map((f: any) => f.name)).toEqual(["Bilder"]);
    expect((await get(`${id}/r/liste?pfad=fehlt`)).status).toBe(404);
  });
  test("a zip in a zip", async () => {
    const i = entry(await list(), "innen.zip"), l = await list(`r-${i}`);
    expect(l.crumbs).toEqual([{ chain: `r-${i}`, name: "innen.zip" }]);
    expect(l.folders).toEqual([{ name: "tief", files: 1, bytes: 10 }]);
    const t = await list(`r-${i}`, "tief"), k = entry(t, "innen.txt");
    expect(await (await get(`${id}/r-${i}/${k}/f/${k}`)).text()).toBe("ganz innen");
    expect((await get(`${id}/r-${entry(await list(), "main.tex")}/liste`)).status).toBe(404);
  });
  test("names are cleaned, not followed", () => {
    expect(partsOf("../../etc/passwd")).toEqual(["etc", "passwd"]);
    expect(partsOf("Alt\\Neu\\a.txt")).toEqual(["Alt", "Neu", "a.txt"]);
    expect(partsOf("__MACOSX/a")).toBeNull();
    expect(partsOf("a/._b")).toBeNull();
    expect(partsOf("a/".repeat(63) + "b")).toHaveLength(64);
    expect(partsOf("a/".repeat(30_000) + "b")).toBeNull();
  });
});

describe("the viewer's bridge", () => {
  test("the row is the folder; text is known by its bytes, a zip is not in it, nothing is writable", async () => {
    const i = entry(await list(), "Makefile"), r = await j(await get(`${id}/r/${i}/row`));
    expect(r).toMatchObject({ ro: true, canWiden: false, folder: "Abgabe.zip" });
    expect(r.items.map((x: any) => [x.name, x.k])).toEqual([["blob.xyz", "other"], ["boese.txt", "text"], ["main.tex", "text"], ["Makefile", "text"]]);
    expect(r.items[r.start].i).toBe(i);
    expect(r.items.every((x: any) => x.w === false)).toBe(true);
  });
  test("bytes in pieces, a download with its name, a player's range", async () => {
    const i = entry(await list("r", "Bericht"), "text 10.txt");
    expect(await (await get(`${id}/r/${i}/f/${i}?o=1&l=2`)).text()).toBe("eh");
    const d = await get(`${id}/r/${i}/f/${i}/laden`);
    expect(d.headers.get("content-disposition")).toContain('filename="text 10.txt"');
    expect(await d.text()).toBe("zehn");
    const m = await srv.fetch(`/api/archiv/${id}/r/${i}/f/${i}/media`, { cookie, headers: { range: "bytes=0-1" } });
    expect([m.status, await m.text()]).toEqual([206, "ze"]);
  });
  test("a write is refused; the download is offered instead", async () => {
    const i = entry(await list(), "main.tex"), post = async (p: string) => j(await srv.fetch(`/api/archiv/${id}/r/${i}/${p}`, { method: "POST", cookie, body: "x" }));
    expect((await post(`w/${i}?size=1&mtime=1`)).ok).toBe(false);
    expect((await post(`act/trash?i=${i}`)).ok).toBe(false);
    expect(await post(`act/edit?i=${i}`)).toEqual({ ok: true, url: `/api/archiv/${id}/r/${i}/f/${i}/laden` });
  });
  test("only for a signed-in browser, and gone with the file", async () => {
    expect((await srv.fetch(`/api/archiv/${id}/r/liste`)).status).toBe(401);
    const page = await srv.fetch(`/bearbeiten/archiv/${id}/r/0?back=${encodeURIComponent("/datei/1?pfad=a")}`, { cookie, redirect: "manual" });
    const to = new URL(page.headers.get("location")!, srv.origin);
    expect(to.pathname).toBe(`/bearbeiten/archiv/${id}/r/0`);
    expect([to.searchParams.get("base"), to.searchParams.get("back")]).toEqual([`/api/archiv/${id}/r/0`, "/datei/1?pfad=a"]);
    const d = await upload(zipWrite([{ name: "a.txt", data: "a" }]), "weg.zip");
    expect((await get(`${d.id}/r/liste`)).status).toBe(200);
    await srv.fetch(`/api/docs/${d.id}`, { method: "DELETE", cookie });
    expect((await get(`${d.id}/r/liste`)).status).toBe(404);
  });
  test.if(haveVips)("a picture and a PDF inside", async () => {
    const png = join(srv.dir, "bild.png");
    await Bun.spawn(["vips", "black", png, "300", "200", "--bands", "3"]).exited;
    const pdf = enc.encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n");
    const d = await upload(zipWrite([{ name: "bild.png", data: new Uint8Array(await Bun.file(png).arrayBuffer()) }, { name: "seite.pdf", data: pdf }]), "bilder.zip");
    const l = await list("r", "", d.id), b = entry(l, "bild.png"), s = entry(l, "seite.pdf");
    for (const p of [`f/${b}/image?w=800`, `f/${b}/thumb?w=100`]) {
      const r = await get(`${d.id}/r/${b}/${p}`);
      expect([r.status, r.headers.get("content-type")]).toEqual([200, "image/webp"]);
    }
    const sizes = await j(await get(`${d.id}/r/${s}/f/${s}/pdf`));
    expect(sizes.pages).toEqual([[200, 100]]);
    expect((await get(`${d.id}/r/${s}/f/${s}/pdf/0?w=400`)).headers.get("content-type")).toBe("image/webp");
  });
});

describe("what does not fit", () => {
  test("a password: listed, not opened", async () => {
    const d = await upload(patch(zipWrite([{ name: "geheim.txt", data: "x" }]), 8, (dv, p) => dv.setUint16(p, dv.getUint16(p, true) | 1, true)), "zu.zip");
    const l = await list("r", "", d.id);
    expect(l.files[0]).toMatchObject({ name: "geheim.txt", locked: true });
    expect((await get(`${d.id}/r/0/f/0`)).status).toBe(422);
    expect((await get(`${d.id}/r/0/f/0/laden`)).status).toBe(422);
  });
  test("a file longer than its directory says is not written", async () => {
    const d = await upload(patch(zipWrite([{ name: "bombe.txt", data: "a".repeat(5000) }]), 24, (dv, p) => dv.setUint32(p, 10, true)), "bombe.zip");
    expect((await get(`${d.id}/r/0/f/0`)).status).toBe(422);
    const left = readdirSync(join(srv.dir, "data/ar"), { recursive: true }).filter(f => String(f).endsWith(".part"));
    expect(left).toEqual([]);
  });
  test("called .zip but none, or cut short: it says so", async () => {
    expect((await upload(enc.encode("nur Text"), "falsch.zip")).kind).toBe("other");
    const d = await upload(zipWrite([{ name: "a.txt", data: "a" }]).slice(0, 40), "halb.zip");
    expect((await get(`${d.id}/r/liste`)).status).toBe(422);
  });
  test("names of an old packer are code page 437", async () => {
    const z = zipWrite([{ name: "Gr__e.txt", data: "x" }]), at = [...Buffer.from(z).toString("latin1").matchAll(/Gr__e/g)].map(m => m.index);
    for (const p of at) { z[p + 2] = 0x81; z[p + 3] = 0xe1; }
    expect([...(await openZip(bytesOf(z)))!.entries.keys()]).toEqual(["Grüße.txt"]);
  });
  test("the cache empties itself", () => {
    const root = join(srv.dir, "data/ar"), files = () => readdirSync(root, { recursive: true }).filter(f => String(f).includes("/")).length;
    expect(files()).toBeGreaterThan(0);
    evict(0, Date.now(), root); // over its size, but all of it was just used
    expect(files()).toBeGreaterThan(0);
    evict(0, Date.now() + 11 * 60_000, root);
    expect(files()).toBe(0);
  });
});

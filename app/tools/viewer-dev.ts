// The bridge protocol (docs/viewer.md) over HTTP, for a browser: bun tools/viewer-dev.ts [--port N] <files...>
// One file: its folder is the row (Finder's order, hidden files left out). Several: those. Images are served as
// they are, thumbnails of everything else come from Quick Look (qlmanage) when there is one; PDFs have no renderer
// here, so /pdf is a 404 and the viewer shows its error.
import { readdirSync, statSync, mkdtempSync, existsSync, readFileSync, writeFileSync, renameSync, copyFileSync, accessSync, constants } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildViewer } from "./viewer";

const args = process.argv.slice(2);
let port = 4323;
const paths: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") port = Number(args[++i]);
  else paths.push(resolve(args[i]));
}

const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
const IMAGE = /\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i;
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml" };

function listing(): { files: string[]; start: number; folder: string | null } {
  if (paths.length === 1 && statSync(paths[0]).isFile()) {
    const dir = dirname(paths[0]);
    const files = readdirSync(dir).filter(n => !n.startsWith(".") && statSync(join(dir, n)).isFile()).sort(collator.compare).map(n => join(dir, n));
    return { files, start: Math.max(0, files.indexOf(paths[0])), folder: basename(dir) };
  }
  if (paths.length === 1 && statSync(paths[0]).isDirectory()) {
    const files = readdirSync(paths[0]).filter(n => !n.startsWith(".") && statSync(join(paths[0], n)).isFile()).sort(collator.compare).map(n => join(paths[0], n));
    return { files, start: 0, folder: basename(paths[0]) };
  }
  return { files: paths, start: 0, folder: null };
}
let L = listing();
// a set of files opened together gains what is written next to them (a copy, a duplicate)
function addToSet(file: string) { if (paths.length > 1 || !statSync(paths[0]).isFile()) { if (!paths.includes(file)) paths.push(file); } }
function swapInSet(from: string, to: string) { const k = paths.indexOf(from); if (k >= 0) paths[k] = to; }
/** "a.xlsx" -> "a 2.xlsx" while the name exists. */
function freeName(dir: string, name: string): string {
  const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  let n = name;
  for (let k = 2; existsSync(join(dir, n)); k++) n = `${stem} ${k}${ext}`;
  return n;
}
const writable = (f: string) => { try { accessSync(f, constants.W_OK); accessSync(dirname(f), constants.W_OK); return true; } catch { return false; } };
function indexOf(file: string) { L = listing(); return L.files.indexOf(file); }
/** Write next to the file, then rename over it: a failed write never leaves half a file. */
function atomicWrite(file: string, bytes: Uint8Array) {
  const tmpf = join(dirname(file), `.${basename(file)}.monet-${process.pid}`);
  writeFileSync(tmpf, bytes);
  renameSync(tmpf, file);
}
const tmp = mkdtempSync(join(tmpdir(), "monet-viewer-"));
const noStore = { "cache-control": "no-store" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...noStore } });

Bun.serve({
  port, hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url), p = u.pathname;
    if (p === "/" || p === "/viewer.html") {
      if (p === "/" ) return Response.redirect("/viewer.html?platform=dev", 302);
      return new Response(await buildViewer(), { headers: { "content-type": "text/html; charset=utf-8", ...noStore } });
    }
    if (p === "/row") {
      L = listing();
      return json({ items: L.files.map((f, i) => { const s = statSync(f); return { i, name: basename(f), size: s.size, mtime: Math.round(s.mtimeMs), w: writable(f) }; }), start: L.start, folder: L.folder, canWiden: false });
    }
    let m = /^\/f\/(\d+)(?:\/(image|thumb|pdf|media)(?:\/(\d+))?)?$/.exec(p);
    if (m) {
      const file = L.files[Number(m[1])];
      if (!file || !existsSync(file)) return new Response("no such file", { status: 404 });
      const what = m[2];
      if (!what) {
        const f = Bun.file(file), o = Number(u.searchParams.get("o") ?? 0), l = u.searchParams.get("l");
        const body = l === null ? f : f.slice(o, Math.min(f.size, o + Math.min(Number(l), 16 << 20)));
        return new Response(body, { headers: { "content-type": "application/octet-stream", ...noStore } });
      }
      const ext = file.split(".").pop()!.toLowerCase();
      if (what === "media") {
        const f = Bun.file(file), r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
        if (!r) return new Response(f, { headers: { "accept-ranges": "bytes", ...noStore } });
        const a = Number(r[1]), b = Math.min(f.size - 1, r[2] ? Number(r[2]) : f.size - 1);
        if (a > b) return new Response(null, { status: 416, headers: { "content-range": `bytes */${f.size}` } });
        return new Response(f.slice(a, b + 1), { status: 206, headers: { "content-type": f.type, "content-range": `bytes ${a}-${b}/${f.size}`, "accept-ranges": "bytes", ...noStore } });
      }
      if (what === "image" || what === "thumb") {
        if (IMAGE.test(file)) return new Response(Bun.file(file), { headers: { "content-type": TYPES[ext] ?? "image/jpeg" } });
        if (what === "thumb" && !/\.(eml|emlx|msg|oft)$/i.test(file)) { // Quick Look never answers for a mail here
          const w = Math.min(512, Number(u.searchParams.get("w") ?? 128) || 128);
          const out = join(tmp, `${m[1]}-${w}`);
          const png = join(out, basename(file) + ".png");
          if (!existsSync(png)) Bun.spawnSync(["mkdir", "-p", out]), Bun.spawnSync(["qlmanage", "-t", "-s", String(w), "-o", out, file], { stdout: "ignore", stderr: "ignore", timeout: 2000 });
          if (existsSync(png)) return new Response(readFileSync(png), { headers: { "content-type": "image/png" } });
        }
        return new Response("no", { status: 404 });
      }
      // dev only: sips renders page 1 of a PDF, so a PDF here has one page
      if (what === "pdf" && ext === "pdf") {
        const out = join(tmp, `pdf-${m[1]}`);
        Bun.spawnSync(["mkdir", "-p", out]);
        if (m[3] === undefined) {
          const g = Bun.spawnSync(["sips", "-g", "pixelWidth", "-g", "pixelHeight", file]).stdout.toString();
          const w = Number(/pixelWidth: (\d+)/.exec(g)?.[1]), hh = Number(/pixelHeight: (\d+)/.exec(g)?.[1]);
          return w && hh ? json({ pages: [[w, hh]] }) : new Response("no", { status: 404 });
        }
        if (m[3] !== "0") return new Response("no", { status: 404 });
        const w = Math.min(4096, Number(u.searchParams.get("w") ?? 800) || 800), png = join(out, `${w}.png`);
        if (!existsSync(png)) Bun.spawnSync(["sips", "-s", "format", "png", "-Z", String(w), file, "--out", png], { stdout: "ignore", stderr: "ignore" });
        if (existsSync(png)) return new Response(readFileSync(png), { headers: { "content-type": "image/png", ...noStore } });
      }
      return new Response("no pdf renderer in the dev server", { status: 404 });
    }
    m = /^\/w\/(\d+)$/.exec(p);
    if (m && req.method === "POST") {
      const file = L.files[Number(m[1])];
      if (!file || !existsSync(file)) return json({ ok: false, message: "Die Datei gibt es nicht mehr." });
      const st = statSync(file), body = new Uint8Array(await req.arrayBuffer());
      const copy = u.searchParams.get("copy");
      if (!copy && (String(st.size) !== u.searchParams.get("size") || String(Math.round(st.mtimeMs)) !== u.searchParams.get("mtime")))
        return json({ ok: false, conflict: true, message: "Die Datei wurde inzwischen geändert." });
      if (u.searchParams.get("open")) return json({ ok: true, name: copy }); // the apps open a window; there is none here
      let target = file;
      if (copy) { target = join(dirname(file), freeName(dirname(file), basename(copy))); addToSet(target); }
      atomicWrite(target, body);
      const s2 = statSync(target);
      return json({ ok: true, i: indexOf(target), name: basename(target), size: s2.size, mtime: Math.round(s2.mtimeMs) });
    }
    m = /^\/act\/(\w+)$/.exec(p);
    if (m && ["rename", "duplicate", "trash", "imagesave"].includes(m[1])) {
      const file = L.files[Number(u.searchParams.get("i"))];
      if (!file || !existsSync(file)) return json({ ok: false, message: "Die Datei gibt es nicht mehr." });
      const dir = dirname(file);
      if (m[1] === "rename") {
        const name = (u.searchParams.get("name") ?? "").trim();
        if (!name || name.includes("/")) return json({ ok: false, message: "Dieser Name geht nicht." });
        const to = join(dir, name);
        if (existsSync(to)) return json({ ok: false, message: "Diesen Namen gibt es hier schon." });
        renameSync(file, to); swapInSet(file, to);
        if (paths.length === 1 && paths[0] === file) paths[0] = to;
        return json({ ok: true, i: indexOf(to) });
      }
      if (m[1] === "duplicate") {
        const n = basename(file), dot = n.lastIndexOf(".");
        const to = join(dir, freeName(dir, dot > 0 ? `${n.slice(0, dot)} Kopie${n.slice(dot)}` : `${n} Kopie`));
        copyFileSync(file, to); addToSet(to);
        return json({ ok: true, i: indexOf(to) });
      }
      if (m[1] === "trash") {
        const bin = join(process.env.HOME ?? tmp, ".Trash");
        renameSync(file, join(existsSync(bin) ? bin : tmp, freeName(existsSync(bin) ? bin : tmp, basename(file))));
        const k = paths.indexOf(file); if (k >= 0 && paths.length > 1) paths.splice(k, 1);
        L = listing();
        return json({ ok: true });
      }
      // imagesave, dev only: sips turns and shrinks; crop and straighten are the apps' (they answer the same call)
      const rot = Number(u.searchParams.get("rot") ?? 0), max = Number(u.searchParams.get("max") ?? 0), copy = u.searchParams.get("copy") === "1";
      const n = basename(file), dot = n.lastIndexOf(".");
      const to = copy ? join(dir, freeName(dir, `${n.slice(0, dot)} Kopie${n.slice(dot)}`)) : file;
      const tmpf = join(dir, `.${n}.monet-${process.pid}${n.slice(dot)}`);
      const a = ["sips"]; if (rot) a.push("-r", String(rot)); if (max) a.push("-Z", String(max)); a.push(file, "--out", tmpf);
      const r = Bun.spawnSync(a, { stdout: "ignore", stderr: "ignore" });
      if (r.exitCode !== 0) return json({ ok: false, message: "Das ließ sich nicht schreiben." });
      renameSync(tmpf, to); if (copy) addToSet(to);
      return json({ ok: true, i: indexOf(to) });
    }
    if (m) {
      console.log("act", m[1], Object.fromEntries(u.searchParams));
      return json(m[1] === "upload" ? { ok: false, message: "Nur in der App." } : { ok: true });
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`viewer-dev: http://127.0.0.1:${port}/viewer.html?platform=dev  (${L.files.length} files)`);

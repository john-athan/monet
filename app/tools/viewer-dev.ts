// The bridge protocol (docs/viewer.md) over HTTP, for a browser: bun tools/viewer-dev.ts [--port N] <files...>
// One file: its folder is the row (Finder's order, hidden files left out). Several: those. Images are served as
// they are, thumbnails of everything else come from Quick Look (qlmanage) when there is one; PDFs have no renderer
// here, so /pdf is a 404 and the viewer shows its error.
import { readdirSync, statSync, mkdtempSync, existsSync, readFileSync } from "node:fs";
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
      return json({ items: L.files.map((f, i) => { const s = statSync(f); return { i, name: basename(f), size: s.size, mtime: Math.round(s.mtimeMs) }; }), start: L.start, folder: L.folder, canWiden: false });
    }
    let m = /^\/f\/(\d+)(?:\/(image|thumb|pdf)(?:\/(\d+))?)?$/.exec(p);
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
      if (what === "image" || what === "thumb") {
        if (IMAGE.test(file)) return new Response(Bun.file(file), { headers: { "content-type": TYPES[ext] ?? "image/jpeg" } });
        if (what === "thumb") {
          const w = Math.min(512, Number(u.searchParams.get("w") ?? 128) || 128);
          const out = join(tmp, `${m[1]}-${w}`);
          const png = join(out, basename(file) + ".png");
          if (!existsSync(png)) Bun.spawnSync(["mkdir", "-p", out]), Bun.spawnSync(["qlmanage", "-t", "-s", String(w), "-o", out, file], { stdout: "ignore", stderr: "ignore" });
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
    m = /^\/act\/(\w+)$/.exec(p);
    if (m) {
      console.log("act", m[1], Object.fromEntries(u.searchParams));
      return json(m[1] === "upload" ? { ok: false, message: "Nur in der App." } : { ok: true });
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`viewer-dev: http://127.0.0.1:${port}/viewer.html?platform=dev  (${L.files.length} files)`);

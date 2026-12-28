#!/usr/bin/env bun
// One-time import of a Google Drive folder (the "My Drive" of Drive for desktop):
//   bun tools/import-drive.ts "<…/My Drive>" --origin https://monet.kaleve.dev --session <browser session> [--dry-run] [--log out.tsv]
// Only what Monet can show is sent: photos, videos and the formats of docs/files.md, zips included, no `other` files (certificates,
// key stores). Google's own .gdoc/.gsheet are links, not files, and stay out.
// - Below Pictures/<name>/: photos and videos, each into the album <name>, no folder (the photo feed ignores folders).
// - Everything else goes into the Ablage under its Drive path, like a dropped folder (Uni/MA/thesis.pdf -> Uni/MA).
// - A photo or video the library holds as a smaller copy (the Takeout's recompressed one, same name, same picture) is
//   replaced: the server's supersede moves albums, favourite, place and a better date to the original and puts the
//   copy into the trash, from where it is purged after 30 days.
// --token <device token> (or MONET_TOKEN, from `monet connect mac`) does for --keep-existing: a device adds, it never replaces.
// --plan <file.json>: review the local export offline. --keep-existing skips replacement when uploading.
// --skip <file>: paths below the Drive root, one per line, that stay where they are (originals whose smaller copy the
// library keeps on purpose: sending them would put the same photo in twice).
// Safe to run again: files the server has are not sent, a copy that was replaced is in the trash and is not matched again.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { sep } from "node:path";
import { extOf, formatOfName } from "../server/docsniff";
import { collectImport, importOptions } from "./import-plan";
import { known, MEDIA, missing, pool, post, sendFile } from "./upload-lib";

const opts = importOptions("drive");
const { root, server, skipList, dry, log, parallel, keepExisting } = opts;
const skip = new Set(skipList ? readFileSync(skipList, "utf8").split("\n").map(l => l.trim()).filter(Boolean) : []);
const hidden = (part: string) => part.startsWith(".") || part.startsWith("~$") || part === "__MACOSX";
const gb = (b: number) => (b / 1e9).toFixed(1);
const { plans, unique } = await collectImport(opts, (path, rel) => {
  const parts = rel.split(sep);
  if (parts.some(hidden)) return "hidden";
  if (skip.has(rel)) return "excluded";
  if (/\.(gdoc|gsheet|gslides|gform|gdraw|gmap|gsite|gshortcut|gtable|glink)$/i.test(path)) return "export";
  const media = MEDIA.test(path), dir = parts.slice(0, -1);
  if (dir[0] === "Pictures") {
    if (!media) return "not-media";
    return { album: dir[1] ?? null, folder: null };
  }
  if (!media && !formatOfName(path)) return "unsupported";
  return { album: null, folder: dir.length ? dir.join("/") : null };
});
type Plan = typeof plans[number];
console.log(`${plans.length} files Monet can show, ${gb(plans.reduce((a, p) => a + p.size, 0))} GB in ${root}`);

const need = await missing(server, [...unique.keys()]);
const toSend = [...unique.values()].filter(p => need.has(p.sha));
const byExt = new Map<string, number>();
for (const p of toSend) byExt.set(extOf(p.path) ?? "?", (byExt.get(extOf(p.path) ?? "?") ?? 0) + 1);
console.log(`the server lacks ${toSend.length} of them, ${gb(toSend.reduce((a, p) => a + p.size, 0))} GB: ${[...byExt].sort((a, b) => b[1] - a[1]).map(([e, n]) => `${n} ${e}`).join(", ")}`);
if (dry) process.exit(0);

if (log) writeFileSync(log, "result\titem\treplaced\tpath\n", { flag: "wx", mode: 0o600 });
const note = (result: string, id: number | string, replaced: number | string, p: Plan) => { if (log) appendFileSync(log, `${result}\t${id}\t${replaced}\t${p.rel}\n`); };
const sent = new Map<string, Promise<number | null>>(); // send every hash only once
const inAlbum = new Set(plans.filter(p => p.album).map(p => p.sha));
let fresh = 0, replaced = 0, knownN = 0, failed = 0, finished = 0;
await pool(plans, parallel, async p => {
  const sha = p.sha;
  try {
    let first = false;
    let id = sent.get(sha);
    if (!id) {
      first = true;
      id = (async () => {
        if (!need.has(sha)) {
          if (!inAlbum.has(sha)) return null; // nothing to add to a file the server has
          const item = await known(server, p.path, sha);
          return item ? item.id as number : null;
        }
        const r = await sendFile(server, p.path, sha, "web", p.folder ? { folder: p.folder } : {});
        return r.item ? r.item.id as number : null;
      })();
      sent.set(sha, id);
    }
    const itemId = await id;
    if (!first || !need.has(sha)) { knownN++; note("known", itemId ?? "", "", p); }
    else if (itemId == null) { fresh++; note("new-file", "", "", p); }
    else {
      const r = keepExisting ? {} : await post(server, `/api/items/${itemId}/supersede`, {});
      if (r.replaced) { replaced++; note("replaced", itemId, r.replaced, p); } else { fresh++; note("new", itemId, "", p); }
    }
    if (itemId != null && p.album) await post(server, `/api/items/${itemId}/sidecar`, { albums: [p.album] });
  } catch (e) { failed++; note("failed", "", "", p); console.error(`FAIL ${p.rel}: ${(e as Error).message}`); }
  if (++finished % 100 === 0 || finished === plans.length) console.log(`${finished}/${plans.length}: ${fresh} new, ${replaced} replaced a smaller copy, ${knownN} known, ${failed} failed`);
});
console.log(`done: ${fresh} new, ${replaced} replaced a smaller copy, ${knownN} known, ${failed} failed`);
process.exit(failed ? 1 : 0);

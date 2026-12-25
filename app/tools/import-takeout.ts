#!/usr/bin/env bun
// Imports an unpacked Google Takeout: uploads every photo and video, then posts the sidecar JSON (photoTakenTime,
// geoData) to /api/items/:id/sidecar, and puts items into albums named after their folder.
//   bun tools/import-takeout.ts <Takeout dir> --origin https://monet.kaleve.dev --token <device token>
//   bun tools/import-takeout.ts <Takeout dir> --origin https://monet.kaleve.dev --session <browser session>
// A device may only add sidecars to what it sent itself; with --session the photos an earlier import (the browser's
// folder import, say) already brought in get their dates, places and albums too.
// "Photos from 2019" folders are Google's own year buckets, not albums; "Bin" is Google's trash and stays out.
// Safe to run again: files the server has are not sent again (their sidecar is still posted, which the server applies
// only where the file itself had no date or place).
// --plan <file.json> runs offline. --dry-run asks only which hashes are missing.
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { collectImport, importOptions } from "./import-plan";
import { known, MEDIA, missing, pool, post, sendFile } from "./upload-lib";

const opts = importOptions("takeout");
const { root, server, parallel, dry } = opts;

const YEAR_BUCKET = /^(Photos from|Fotos von) \d{4}$/;
const TRASH = /^(Bin|Trash|Papierkorb)$/;
type Side = { takenAt?: number; lat?: number; lon?: number };

/** title -> parsed sidecar, for one directory. Takeout truncates long file names, so the `title` field is the reliable key. */
const sidecars = new Map<string, Map<string, Side>>();
function sidecarsOf(dir: string): Map<string, Side> {
  let m = sidecars.get(dir);
  if (m) return m;
  m = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const f = entry.name;
    if (!entry.isFile() || !f.endsWith(".json") || f.startsWith("._")) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (typeof j.title !== "string") continue;
      const s: Side = {};
      const t = Number(j.photoTakenTime?.timestamp) * 1000;
      if (t > 631152000_000 && t < Date.now() + 86400_000) s.takenAt = t;
      for (const g of [j.geoData, j.geoDataExif]) {
        if (!Number.isFinite(g?.latitude) || !Number.isFinite(g?.longitude)) continue;
        if (!(g.latitude || g.longitude) || Math.abs(g.latitude) > 90 || Math.abs(g.longitude) > 180) continue;
        s.lat = g.latitude; s.lon = g.longitude;
        break;
      }
      m.set(j.title, s);
    } catch { /* not a sidecar */ }
  }
  sidecars.set(dir, m);
  return m;
}
function sidecarFor(path: string): Side | undefined {
  const m = sidecarsOf(dirname(path)), name = basename(path);
  // an edited copy ("IMG_1-edited.jpg", "IMG_1-bearbeitet.jpg") shares the original's sidecar
  return m.get(name) ?? m.get(name.replace(/-(edited|bearbeitet)(?=\.[^.]+$)/i, ""));
}

const gb = (b: number) => (b / 1e9).toFixed(1);
const t0 = Date.now();

const { plans: files, unique } = await collectImport(opts, (path, rel) => {
  if (rel.split(sep).some(d => TRASH.test(d))) return "trash";
  if (!MEDIA.test(path)) return /\.json$/i.test(path) ? "metadata" : "unsupported";
  const folder = basename(dirname(path));
  const bucket = YEAR_BUCKET.test(folder) || dirname(path) === root || /^(Google Photos|Google Fotos)$/.test(folder);
  return { album: bucket ? null : folder, folder: null };
}, sidecarFor);
console.log(`${files.length} media files, ${gb(files.reduce((a, p) => a + p.size, 0))} GB in ${root} (trash left out)`);
const need = await missing(server, [...unique.keys()]);
const needBytes = [...unique.values()].reduce((a, p) => a + (need.has(p.sha) ? p.size : 0), 0);
console.log(`hashed in ${Math.round((Date.now() - t0) / 1000)} s; the server lacks ${need.size} files, ${gb(needBytes)} GB`);
if (dry) process.exit(0);

const done = new Map<string, Promise<number>>(); // sha -> item id, so a duplicate inside the export is sent once
let uploaded = 0, knownCount = 0, failed = 0, sidecarsPosted = 0, sentBytes = 0, finished = 0;
const t1 = Date.now();
await pool(files, parallel, async ({ path: p, sha, album, size }) => {
  try {
    let id = done.get(sha);
    if (!id) {
      id = (async () => {
        if (!need.has(sha)) { const item = await known(server, p, sha); if (item) { knownCount++; return item.id as number; } }
        const r = await sendFile(server, p, sha, "takeout");
        if (r.duplicate) knownCount++; else { uploaded++; sentBytes += size; }
        return r.item.id as number;
      })();
      done.set(sha, id);
    } else knownCount++;
    const itemId = await id;
    const albums = album ? [album] : [];
    await post(server, `/api/items/${itemId}/sidecar`, { ...sidecarFor(p), albums });
    sidecarsPosted++;
  } catch (e) { failed++; console.error(`FAIL ${p}: ${(e as Error).message}`); }
  if (++finished % 100 === 0 || finished === files.length) {
    const s = (Date.now() - t1) / 1000, rate = sentBytes / Math.max(1, s);
    const left = rate > 0 ? Math.round((needBytes - sentBytes) / rate / 60) : 0;
    console.log(`${finished}/${files.length}: ${uploaded} new (${gb(sentBytes)}/${gb(needBytes)} GB, ${(rate * 8 / 1e6).toFixed(0)} Mbit/s, ~${left} min left), ${knownCount} known, ${failed} failed`);
  }
});
console.log(`done: ${uploaded} uploaded, ${knownCount} already known, ${sidecarsPosted} sidecars posted, ${failed} failed, ${Math.round((Date.now() - t0) / 60000)} min`);
process.exit(failed ? 1 : 0);

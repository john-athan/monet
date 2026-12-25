#!/usr/bin/env bun
// Check a review against a raw *offline* restore. The upload API can remember
// trashed files. Only live, readable originals with the expected hash qualify here.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { ReplicaEntry } from "../shared/replicas";
import { assert, validHash, readRestore, matches, under } from "./restore-files";
import { metadataChecks } from "./import-plan";

type Expected = {
  path: string; sha256: string; bytes: number; folder: string | null; album: string | null;
  hasDate?: boolean; hasLocation?: boolean; dateCheck?: string; locationCheck?: string;
};

async function verify() {
  const { values: v } = parseArgs({options:{plan:{type:"string"},from:{type:"string"},point:{type:"string"}}});
  assert(v.plan && v.from && v.point,"Pass --plan REVIEW.json --from RESTORED_DIRECTORY --point SHA256");
  const plan = JSON.parse(readFileSync(v.plan,"utf8"));
  assert([1,2].includes(plan.version) && ["drive","takeout"].includes(plan.source) && Array.isArray(plan.files) && Array.isArray(plan.skipped),
    "Unsupported review file");
  assert(plan.files.length, "No eligible files in the review. Check skipped paths.");
  if (plan.version === 1 && plan.source === "takeout")
    console.error("Older review. Only date and location presence can be checked. Re-run --plan on the unchanged export for value checks.");
  const { source, index } = readRestore(v.from,v.point);
  assert(index.selection === "library", "Choose a complete Monet library");
  const originals = new Map<string,ReplicaEntry>();
  const folders = new Map<number,string>();
  for (const e of index.entries) {
    if (e.kind === "folder") {
      const parent = e.meta!.parent_id as number | null;
      assert(!parent || folders.has(parent),"Missing parent folder");
      folders.set(Number(e.meta!.id),(parent ? folders.get(parent)+"/" : "")+String(e.meta!.name));
    }
    if (e.kind === "item" || e.kind === "doc") originals.set(e.sha256!,e);
  }
  const albums = new Map<string,Set<number>>();
  for (const a of index.albums ?? []) {
    if (!albums.has(a.name)) albums.set(a.name,new Set());
    for (const id of a.items) albums.get(a.name)!.add(id);
  }

  const checked = new Map<string,boolean>();
  const issues: { path:string; reason:string }[] = [];
  const skipped: Record<string,number> = Object.create(null);
  for (const s of plan.skipped) skipped[s.reason]=(skipped[s.reason] ?? 0)+1;
  let matched = 0, bytes = 0;
  const unique = new Set<string>();
  for (const f of plan.files as Expected[]) {
    assert(typeof f.path === "string" && validHash(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes > 0,"Invalid review entry");
    if (plan.source === "takeout" && plan.version === 2) {
      assert(typeof f.hasDate === "boolean" && (f.hasDate ? validHash(f.dateCheck) : f.dateCheck === undefined) &&
        typeof f.hasLocation === "boolean" && (f.hasLocation ? validHash(f.locationCheck) : f.locationCheck === undefined),
        "Incomplete photo metadata checks");
    }
    if (!unique.has(f.sha256)) { unique.add(f.sha256); bytes += f.bytes; }
    const e = originals.get(f.sha256);
    const issue = (reason:string) => issues.push({path:f.path,reason});
    if (!e) { issue("missing"); continue; }
    if (!checked.has(f.sha256)) {
      const file = under(source,e.path);
      checked.set(f.sha256,await matches(file,e.bytes,f.sha256));
    }
    if (!checked.get(f.sha256) || e.bytes !== f.bytes) { issue("damaged"); continue; }
    const before = issues.length, m = e.meta!;
    if (plan.source === "takeout" && e.kind !== "item") issue("not-media");
    if (f.album && (e.kind !== "item" || !albums.get(f.album)?.has(Number(m.id)))) issue("album");
    if (f.folder && folders.get(Number(m.folder_id)) !== f.folder) issue("folder");
    if (f.hasDate || f.hasLocation) {
      const actual = metadataChecks(f.sha256,{takenAt:m.taken_at as number,lat:m.lat as number,lon:m.lon as number});
      if (f.hasDate && (!actual.hasDate || !["exif","sidecar","name"].includes(String(m.taken_src)) ||
        (plan.version === 2 && f.dateCheck !== actual.dateCheck))) issue("date");
      if (f.hasLocation && (!actual.hasLocation || (plan.version === 2 && f.locationCheck !== actual.locationCheck))) issue("location");
    }
    if (issues.length === before) matched++;
  }
  assert(unique.size === plan.uniqueFiles && bytes === plan.uniqueBytes, "Inconsistent review totals");
  console.log(JSON.stringify({source:plan.source,paths:plan.files.length,unique:unique.size,matched,skipped,issues},null,2));
  if (issues.length) process.exitCode = 1;
}

try { await verify(); } catch (e) { console.error((e as Error).message); process.exitCode = 2; }

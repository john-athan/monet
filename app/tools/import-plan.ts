// Shared by the two importers so the local review, server comparison and upload agree on candidates.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { LIBRARY_FILE_MAX } from "../shared/bytes";
import { pool, sha256File, walk } from "./upload-lib";

type Source = "drive" | "takeout";
type Placement = { folder: string | null; album: string | null };
type Exclusion = "hidden" | "trash" | "link" | "special" | "empty-folder" | "unsupported" | "export" | "not-media" | "excluded" | "empty" | "too-large" | "metadata";
type Candidate = Placement & { path: string; rel: string; size: number; sha: string };
type Hints = { takenAt?: number; lat?: number; lon?: number };

// Keep raw coordinates and timestamps out of a review. The file is still sensitive.
export function metadataChecks(sha: string, hints: Hints = {}) {
  const hash = (value:string) => new Bun.CryptoHasher("sha256").update(sha+":"+value).digest("hex");
  const {takenAt,lat,lon} = hints;
  const dateCheck = takenAt != null && Number.isFinite(takenAt) ? hash("t"+Math.floor(takenAt/1000)) : undefined;
  const locationCheck = lat != null && lon != null && Number.isFinite(lat) && Number.isFinite(lon)
    ? hash("p"+Math.round(lat*1e6)+","+Math.round(lon*1e6)) : undefined;
  return {hasDate:!!dateCheck,hasLocation:!!locationCheck,dateCheck,locationCheck};
}

function usage(source: Source): never {
  const options = source === "drive" ? "[--skip list.txt] [--keep-existing [--token <device token>]] [--log out.tsv]" : "[--token <device token>]";
  console.error(`usage: bun tools/import-${source}.ts <directory> [--plan review.json | --reviewed review.json] [--dry-run] [--origin <url>] [--session <browser session>] [--parallel 3] ${options}`);
  process.exit(2);
}

/** Refuse typos instead of treating a misspelt --dry-run or --plan as an upload. */
export function importOptions(source: Source) {
  const [dir, ...args] = process.argv.slice(2);
  if (!dir || dir.startsWith("--")) usage(source);
  const flags = new Set(source === "drive" ? ["--dry-run", "--keep-existing"] : ["--dry-run"]);
  const valued = new Set(["--origin", "--session", "--plan", "--reviewed", "--parallel", "--token", ...(source === "drive" ? ["--skip", "--log"] : [])]);
  const options = new Map<string, string>();
  while (args.length) {
    const key = args.shift()!;
    if (options.has(key)) usage(source);
    if (flags.has(key)) options.set(key, "yes");
    else if (valued.has(key) && args[0] && !args[0].startsWith("--")) options.set(key, args.shift()!);
    else usage(source);
  }
  const parallel = Number(options.get("--parallel") ?? 3);
  const dry = options.has("--dry-run"), plan = options.get("--plan"), reviewed = options.get("--reviewed");
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 64 || (plan && (dry || reviewed))) usage(source);
  const root = realpathSync(dir);
  if (!statSync(root).isDirectory()) usage(source);

  function output(file?: string) {
    if (!file) return;
    const dest = join(realpathSync(dirname(resolve(file))), basename(file));
    const rel = relative(root, dest);
    if (existsSync(dest) || !rel.startsWith(".." + sep)) {
      console.error("Choose a new file outside the source directory.");
      process.exit(2);
    }
    return dest;
  }
  const report = output(plan), log = output(options.get("--log"));
  let origin = (options.get("--origin") ?? process.env.MONET_ORIGIN ?? "").replace(/\/$/, "");
  const session = options.get("--session") ?? (options.has("--token") ? undefined : process.env.MONET_SESSION);
  // a device may add files but not replace a photo: for a Drive its token goes with --keep-existing only
  const token = source === "takeout" || options.has("--keep-existing") ? options.get("--token") ?? process.env.MONET_TOKEN : undefined;
  if (!report && (!origin || !(session || token))) usage(source);
  if (options.has("--token") && options.has("--session")) usage(source);
  if (!report) {
    const url = URL.parse(origin);
    if (!url || !/^https?:\/\/[^/?#\\@\s]+$/i.test(origin) ||
        (url.protocol !== "https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))) {
      console.error("Choose an HTTPS server origin without a path, credentials or parameters.");
      process.exit(2);
    }
    origin = url.origin;
  }

  return { source, root, report, reviewed, log, parallel, dry, server: { origin, session, token },
    skipList: options.get("--skip"), keepExisting: options.has("--keep-existing") };
}

export async function collectImport(
  { source, root, report, reviewed }: ReturnType<typeof importOptions>,
  pick: (path: string, rel: string) => Placement | Exclusion,
  hints?: (path: string) => Hints | undefined,
) {
  const skipped: { path: string; reason: Exclusion }[] = [];
  const skip = (path: string, reason: Exclusion) => {
    if (report || reviewed) skipped.push({ path: relative(root, path) || ".", reason });
  };
  const plans: Candidate[] = [];
  for (const path of walk(root, skip)) {
    const rel = relative(root, path), placement = pick(path, rel);
    if (typeof placement === "string") { skip(path, placement); continue; }
    const size = statSync(path).size;
    if (size === 0 || size > LIBRARY_FILE_MAX) {
      if (!report) throw new Error(`${rel} cannot enter the library (${size} bytes). Review --plan, use a private replica or exclude it.`);
      skip(path, size === 0 ? "empty" : "too-large");
      continue;
    }
    plans.push({ path, rel, size, sha: "", ...placement });
  }
  let count = 0;
  await pool(plans, 4, async p => {
    p.sha = await sha256File(p.path);
    if (++count % 500 === 0) console.log(`hashed ${count}/${plans.length}`);
  });

  // Preserve the walk order even when smaller duplicates finish hashing first.
  const unique = new Map<string, Candidate>();
  for (const p of plans) if (!unique.has(p.sha)) unique.set(p.sha, p);
  if (report || reviewed) {
    const files = plans.map(p => {
      const first = unique.get(p.sha)!;
      return { path: p.rel, bytes: p.size, sha256: p.sha, folder: p.folder, album: p.album,
        duplicateOf: first === p ? undefined : first.rel, ...(hints && metadataChecks(p.sha,hints(p.path))) };
    });
    const uniqueFiles = unique.size, uniqueBytes = [...unique.values()].reduce((a,p) => a + p.size, 0);
    const review = { version: 2, source, uniqueFiles, uniqueBytes, files, skipped };
    const json = JSON.stringify(review, null, 2) + "\n";
    if (reviewed && readFileSync(reviewed,"utf8") !== json)
      throw new Error("The inputs changed since review. Check a fresh --plan before contacting the server.");
    if (!report) return { plans, unique };
    writeFileSync(report, json, { flag: "wx", mode: 0o600 });
    console.log(`Local review only. ${files.length} paths, ${uniqueFiles} unique files (${uniqueBytes} bytes), ${skipped.length} skipped. No server contacted.`);
    process.exit(0);
  }
  return { plans, unique };
}

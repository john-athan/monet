import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { db } from "./db";
import { ORIGINALS } from "./ingest";
import { DISK_RESERVE } from "./upload";
import { HttpError, now } from "./util";
import type { ReplicaIndex, ReplicaPoint } from "../shared/replicas";

export const hash = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
export const validHash = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const lost = () => new HttpError(409, "Ein Original fehlt oder ist beschädigt. Die vorige Sicherung bleibt erhalten.");

export function spaceOf(owner: number): string {
  const name = (db.query("SELECT name FROM replica_space WHERE owner_id = ?").get(owner) as { name: string } | null)?.name;
  if (name) return name;
  const fresh = crypto.randomUUID();
  db.query("INSERT INTO replica_space(owner_id,name) VALUES (?,?)").run(owner, fresh);
  return fresh;
}
export function location(space: string, pool: string, sha: string) {
  if (!validHash(sha)) throw new HttpError(400, "Ungültige Prüfsumme.");
  return join(ORIGINALS, ".replicas", space, pool, sha.slice(0, 2), sha);
}

export function store(path: string, bytes: Uint8Array) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const stat = statfsSync(dirname(path));
  if (stat.bavail * stat.bsize - bytes.length < DISK_RESERVE) throw new HttpError(507, "Zu wenig Platz für die Sicherung.");
  const part = path + "." + crypto.randomUUID() + ".part";
  try {
    writeFileSync(part, bytes, { flag: "wx", mode: 0o600 });
    renameSync(part, path);
  } finally { rmSync(part, { force: true }); }
}

// Immutable originals live on the same volume. A hard link keeps one alive when a later
// edit or the normal version-pruning job unlinks it. It is still only one physical copy.
export type Original = { sha256: string; orig_path: string; bytes: number };
export function pin(space: string, f: Original, directories: Set<string>) {
  const path = location(space, "library", f.sha256);
  const found = lstatSync(path,{throwIfNoEntry:false});
  if (found) {
    if (!found.isFile() || found.size !== f.bytes) throw lost();
    return;
  }
  const src = join(ORIGINALS, f.orig_path);
  const file = lstatSync(src,{throwIfNoEntry:false});
  if (!file?.isFile() || file.size !== f.bytes) throw lost();
  const dir = dirname(path);
  if (!directories.has(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    directories.add(dir);
  }
  linkSync(src, path);
}

export const pointColumns = "digest,selection,label,created_at AS created,bytes,files";
export function save(owner: number, index: ReplicaIndex, pool: string): ReplicaPoint {
  const bytes = Buffer.from(JSON.stringify(index));
  const digest = hash(bytes), path = location(index.space, "indices", digest);
  const old = db.query(`SELECT ${pointColumns} FROM replica_point WHERE owner_id = ? AND digest = ?`).get(owner, digest) as ReplicaPoint | null;
  if (old && existsSync(path) && statSync(path).size === bytes.length && bytes.equals(readFileSync(path))) return old;
  const point: ReplicaPoint = { digest, selection: index.selection, label: index.label, created: now(), bytes: 0, files: 0 };
  store(path, bytes);
  if (old) return old;
  const objects = new Set<string>();
  for (const e of index.entries) {
    if (!e.sha256) continue;
    point.files++;
    if (e.blocks) for (const b of e.blocks) {
      if (!objects.has(b.sha256)) point.bytes += b.bytes;
      objects.add(b.sha256);
    } else {
      if (!objects.has(e.sha256)) point.bytes += e.bytes;
      objects.add(e.sha256);
    }
  }
  db.query("INSERT INTO replica_point(digest,owner_id,selection,label,created_at,bytes,files,pool) VALUES (?,?,?,?,?,?,?,?)")
    .run(digest, owner, point.selection, point.label, point.created, point.bytes, point.files, pool);
  const ref = db.query("INSERT INTO replica_object(digest,sha) VALUES (?,?)");
  const block = pool !== "library" && db.query("INSERT OR IGNORE INTO private_block(owner_id,pool,sha) VALUES (?,?,?)");
  for (const sha of objects) {
    ref.run(digest, sha);
    if (block) block.run(owner, pool, sha);
  }
  return point;
}

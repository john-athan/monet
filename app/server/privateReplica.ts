// Files selected on a Mac or phone stay in a private content store outside the library.
// A sender can check for its own blocks but cannot download anything with that permission.
import { existsSync, statSync } from "node:fs";
import type { Principal } from "./auth";
import { db } from "./db";
import { HttpError } from "./util";
import { hash, location, lost, pointColumns, save, spaceOf, store, validHash } from "./replicaStore";
import type { ReplicaBlock, ReplicaEntry, ReplicaPoint } from "../shared/replicas";
import { privatePaths } from "./restoreNames";

const limit = 8 * 1024 * 1024;
const invalid = () => new HttpError(400, "Ungültige Sicherung.");
const pool = (p: Principal) => "source-" + p.deviceId;

function publisher(p: Principal) {
  if (!p.viaBearer || !p.deviceId || !db.query(`SELECT 1 FROM replica_grant g JOIN auth_device d ON d.id = g.device_id
      WHERE g.device_id = ? AND d.account_id = ? AND d.revoked_at IS NULL AND g.selection = 'publish'`).get(p.deviceId, p.owner))
    throw new HttpError(403, "Erlaube diesem Gerät zuerst private Sicherungen.");
  return spaceOf(p.owner);
}

export async function uploadBlock(p: Principal, sha: string, req: Request) {
  const space = publisher(p), n = Number(req.headers.get("content-length"));
  if (!Number.isSafeInteger(n) || n < 1 || n > limit) throw invalid();
  const data = new Uint8Array(await req.arrayBuffer());
  if (data.length !== n || hash(data) !== sha) throw new HttpError(422, "Die Prüfsumme stimmt nicht.");
  publisher(p);
  store(location(space, pool(p), sha), data);
  return { ok: true };
}

export async function needBlocks(p: Principal, hashes: unknown) {
  const space = publisher(p);
  if (!Array.isArray(hashes) || hashes.length > 32 || !hashes.every(validHash)) throw invalid();
  const missing: string[] = [];
  for (const sha of new Set(hashes)) {
    const path = location(space, pool(p), sha);
    if (!existsSync(path) || statSync(path).size > limit || hash(new Uint8Array(await Bun.file(path).arrayBuffer())) !== sha)
      missing.push(sha);
  }
  publisher(p);
  return { missing };
}

export function latest(owner: number, selection: string): ReplicaPoint {
  const row = db.query(`SELECT ${pointColumns} FROM replica_point WHERE digest =
    (SELECT digest FROM replica_head WHERE owner_id = ? AND selection = ?)`).get(owner, selection) as ReplicaPoint | null;
  if (!row) throw new HttpError(404, "Sicherung nicht gefunden.");
  return row;
}

const safe = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s !== "." && s !== ".."
  && !/[\/\\\0]/.test(s) && Buffer.byteLength(s) <= 255;
const active = new Set<string>();

export async function publish(p: Principal, b: {selection: string; label: string; entries: ReplicaEntry[]}) {
  const space = publisher(p), key = b.selection;
  if (typeof key !== "string" || !/^private:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key) ||
      !safe(b.label) || !Array.isArray(b.entries) || !b.entries.length || b.entries.length > 100000) throw invalid();
  const lock = space + ":" + key;
  if (active.has(lock)) throw new HttpError(409, "Die Sicherung läuft bereits.");
  active.add(lock);
  try {
    const prev = db.query(`SELECT pool,files FROM replica_point WHERE digest =
      (SELECT digest FROM replica_head WHERE owner_id = ? AND selection = ?)`).get(p.owner, key) as {pool: string; files: number} | null;
    if (prev && prev.pool !== pool(p)) throw new HttpError(403, "Das ist die Sicherung eines anderen Geräts.");
    if (prev && b.entries.filter(e => e?.kind === "file").length * 2 < prev.files)
      throw new HttpError(409, "Viele Dateien fehlen. Prüfe den Ordner und lege bei Bedarf eine neue Sicherung an.");
    const entries: ReplicaEntry[] = [], paths = new Map<string,string>();
    for (const e of b.entries) {
      if (!e || !Array.isArray(e.path) || !e.path.length || e.path.length > 256 || !e.path.every(safe)
        || !Number.isSafeInteger(e.mtime) || !Number.isSafeInteger(e.bytes) || e.bytes < 0) throw invalid();
      const name = e.path.join("/");
      if (paths.has(name)) throw invalid();
      paths.set(name,e.kind);
      const base = { key: name, path:e.path, bytes:e.bytes, mtime:e.mtime };
      if (e.kind === "folder") {
        if (e.bytes !== 0 || e.blocks || e.sha256) throw invalid();
        entries.push({ ...base, kind:"folder" });
        continue;
      }
      if (e.kind !== "file" || !validHash(e.sha256) || !Array.isArray(e.blocks)) throw invalid();
      let left = e.bytes;
      const blocks: ReplicaBlock[] = [];
      const h = new Bun.CryptoHasher("sha256");
      for (const block of e.blocks) {
        if (!validHash(block?.sha256) || !Number.isSafeInteger(block.bytes) || block.bytes <= 0 ||
            block.bytes > limit || block.bytes > left) throw invalid();
        const path = location(space, pool(p), block.sha256);
        if (!existsSync(path) || statSync(path).size !== block.bytes) throw lost();
        const data = new Uint8Array(await Bun.file(path).arrayBuffer());
        if (hash(data) !== block.sha256) throw lost();
        h.update(data);
        blocks.push({sha256:block.sha256,bytes:block.bytes});
        left -= block.bytes;
      }
      if (left || h.digest("hex") !== e.sha256) throw lost();
      entries.push({ ...base, kind:"file", sha256:e.sha256, blocks });
    }
    for (const e of entries) if (e.path.length > 1 && paths.get(e.path.slice(0,-1).join("/")) !== "folder") throw invalid();
    entries.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    privatePaths(entries);
    publisher(p);
    return db.transaction(() => {
      const point = save(p.owner, { version:1, space, selection:key, label:b.label, entries }, pool(p));
      db.query("INSERT OR REPLACE INTO replica_head(owner_id,selection,digest) VALUES (?,?,?)").run(p.owner,key,point.digest);
      return point;
    })();
  } finally { active.delete(lock); }
}

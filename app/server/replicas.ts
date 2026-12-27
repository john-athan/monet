// A pairing alone never implies permission to download private files.
import { limited, type Principal } from "./auth";
import { verifyPhotos } from "./replicaAudit";
import { db } from "./db";
import { libraryIndex } from "./replicaLibrary";
import { latest } from "./privateReplica";
import { hash, location, pin, pointColumns, save, spaceOf, validHash, type Original } from "./replicaStore";
import type { ReplicaPoint, ReplicaEstimate, ReplicaCoverage } from "../shared/replicas";
import { HttpError, now } from "./util";

const denied = () => new HttpError(403, "Dieses Gerät darf das nicht.");
const missing = () => new HttpError(404, "Gerät oder Auswahl nicht gefunden.");

export function destination(p: Principal): number {
  if (p.kind !== "device" || !p.deviceId || !p.viaBearer || !p.scopes.has("upload")) throw denied();
  return p.deviceId;
}

export function plans(p: Principal) {
  const device = destination(p);
  const keys = (db.query("SELECT selection FROM replica_grant WHERE device_id = ? ORDER BY selection")
    .all(device) as { selection: string }[]).map(r => r.selection);
  return { device, selections: keys.filter(k => k !== "publish"), publish: keys.includes("publish") };
}

export function allowed(p: Principal, key: string) {
  if (!db.query(`SELECT 1 FROM replica_grant g JOIN auth_device d ON d.id = g.device_id
      WHERE g.device_id = ? AND g.selection = ? AND d.account_id = ? AND d.revoked_at IS NULL`)
    .get(destination(p), key, p.owner)) throw denied();
}

export function grants(owner: number) {
  const rows = db.query(`SELECT g.device_id AS device, g.selection, g.verified_at AS verifiedAt, g.digest, g.pending, g.failed_at AS failedAt,
      p.files, p.bytes, p.created_at AS created, h.digest AS head, fixed.created_at AS fixedAt
    FROM replica_grant g JOIN auth_device d ON d.id = g.device_id
    LEFT JOIN replica_point p ON p.digest = g.digest
    LEFT JOIN replica_point fixed ON fixed.digest = substr(g.selection,7) AND fixed.owner_id=d.account_id AND g.selection LIKE 'saved:%'
    LEFT JOIN replica_head h ON h.selection = g.selection AND h.owner_id = d.account_id
    WHERE d.account_id = ? AND d.revoked_at IS NULL ORDER BY g.device_id, g.selection`).all(owner) as {selection:string}[];
  return rows.map(row => ({ ...row, label: grantLabel(owner, row.selection) }));
}

const choices = new Map([
  ["doc", "title || '.' || format"], ["item", "coalesce(orig_name, day || '.' || ext)"],
  ["folder", "name"], ["album", "name"],
]);
function grantLabel(owner: number, selection: string) {
  if (selection === "publish") return "Private Dateien senden";
  if (selection === "library") return "Ganze Mediathek";
  if (selection.startsWith("private:")) return latest(owner, selection).label;
  if (selection.startsWith("saved:")) return fixedPoint(owner,selection).label;
  const [kind, id] = selection.split(":");
  if (!choices.has(kind)) return selection;
  return (db.query(`SELECT ${choices.get(kind)} AS label FROM ${kind} WHERE owner_id = ? AND id = ?`)
    .get(owner, Number(id)) as {label:string} | null)?.label ?? selection;
}

export function options(owner: number, kind: string, search: string) {
  const q = search.slice(0, 100).trim().toLowerCase();
  if (kind === "private") return db.query(`SELECT p.selection,p.label,p.files,p.bytes FROM replica_head h
    JOIN replica_point p ON p.digest = h.digest WHERE h.owner_id = ? AND instr(lower(p.label),?) ORDER BY p.label LIMIT 100`).all(owner,q);
  if (!choices.has(kind)) throw missing();
  const live = ["doc","item"].includes(kind) ? " AND deleted_at IS NULL" : "";
  const title = choices.get(kind);
  return db.query(`SELECT '${kind}:' || id AS selection, ${title} AS label FROM ${kind}
    WHERE owner_id = ?${live} AND instr(lower(${title}),?) ORDER BY id DESC LIMIT 100`).all(owner,q);
}

// A history grant is a single digest, distinct from a grant to follow the live
// source. Never widen a current library grant to include removed household data.
export function history(owner:number, selection:string, offset:number) {
  if (!selection.startsWith("private:") || !Number.isSafeInteger(offset) || offset<0) throw missing();
  return db.query(`SELECT ${pointColumns} FROM replica_point WHERE owner_id=? AND selection=? AND pool!='library'
    ORDER BY created_at DESC, rowid DESC LIMIT 100 OFFSET ?`).all(owner,selection,offset) as ReplicaPoint[];
}

function fixedPoint(owner:number, key:string) {
  const digest=key.slice(6);
  if (!validHash(digest)) throw missing();
  const point=db.query(`SELECT ${pointColumns} FROM replica_point WHERE owner_id=? AND digest=?
    AND selection LIKE 'private:%' AND pool!='library'`).get(owner,digest) as ReplicaPoint|null;
  if (!point) throw missing();
  return point;
}

function exists(owner: number, selection: string) {
  if (selection === "library" || selection === "publish") return true;
  if (selection.startsWith("private:")) return !!db.query("SELECT 1 FROM replica_point WHERE owner_id = ? AND selection = ?").get(owner, selection);
  if (selection.startsWith("saved:")) return !!fixedPoint(owner,selection);
  const match = /^(doc|item|folder|album):([1-9]\d*)$/.exec(selection);
  if (!match) return false;
  const live = ["doc", "item"].includes(match[1]) ? " AND deleted_at IS NULL" : "";
  return !!db.query(`SELECT 1 FROM ${match[1]} WHERE owner_id = ? AND id = ?${live}`).get(owner, Number(match[2]));
}

export function grant(owner: number, b: { device?: number; selection?: string; enabled?: boolean }) {
  const { device, selection, enabled } = b;
  if (!device || !Number.isSafeInteger(device) || typeof selection !== "string" || selection.length > 100 || typeof enabled !== "boolean")
    throw new HttpError(400, "Ungültige Freigabe.");
  if (!db.query("SELECT 1 FROM auth_device WHERE id = ? AND account_id = ? AND kind IN ('mac','android') AND revoked_at IS NULL").get(device, owner))
    throw missing();
  if (enabled) {
    if (!exists(owner, selection)) throw missing();
    db.query("INSERT OR IGNORE INTO replica_grant(device_id,selection,granted_at) VALUES (?,?,?)").run(device, selection, now());
  } else db.query("DELETE FROM replica_grant WHERE device_id = ? AND selection = ?").run(device, selection);
  return { ok: true };
}

// Serialize library captures per owner so concurrent devices do not pin the same files at once.
// Never hold a SQLite transaction while yielding to other requests.
const captures = new Map<number,Promise<void>>();
export async function prepare(p: Principal, key: unknown) {
  if (typeof key !== "string" || key === "publish") throw denied();
  allowed(p, key);
  function offer(point: ReplicaPoint, selection: string) {
    db.query("UPDATE replica_grant SET failed_at = CASE WHEN pending = ? THEN failed_at END, pending = ? WHERE device_id = ? AND selection = ?")
      .run(point.digest,point.digest,destination(p),selection);
    return point;
  }
  if (key.startsWith("saved:")) return offer(fixedPoint(p.owner,key),key);
  if (key.startsWith("private:")) return offer(latest(p.owner,key),key);
  const previous = captures.get(p.owner);
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  captures.set(p.owner,done);
  try {
    if (previous) { await previous; allowed(p,key); }
    const space = spaceOf(p.owner);
    const files: Original[] = [];
    const index = db.transaction(()=>libraryIndex(p.owner,space,key,({sha256,bytes,orig_path}) => {
      files.push({sha256,bytes,orig_path});
    }))();
    const directories = new Set<string>();
    let start = performance.now();
    for (let i=0; i<files.length; i++) {
      pin(space,files[i],directories);
      if (i%256===255 || performance.now()-start>16) {
        await Bun.sleep(1);
        allowed(p,key);
        start = performance.now();
      }
    }
    return db.transaction(()=>{
      allowed(p,key);
      return offer(save(p.owner,index,"library"),key);
    })();
  } finally {
    release();
    if (captures.get(p.owner)===done) captures.delete(p.owner);
  }
}

// An exact index receipt includes the metadata. Different selections on the same
// device can also cover the original contents, even if the index is still absent.
function coverageOf(owner:number, digest:string, cutoff:number): ReplicaCoverage {
  const devices = db.query(`SELECT d.id AS device, EXISTS(
    SELECT 1 FROM replica_grant g WHERE g.device_id=d.id AND g.digest=? AND g.verified_at>=?
    ) AS current FROM auth_device d WHERE d.account_id=? AND d.revoked_at IS NULL
      AND d.kind IN ('mac','android') ORDER BY d.id`).all(digest,cutoff,owner) as {device:number;current:number}[];
  return {without:0,one:0,several:0,sample:[],devices:devices.map(d=>({device:d.device,files:0,current:!!d.current}))};
}

// A preview never pins files or grants access. Count unique objects only once and
// subtract only confirmed, recent bytes for the same destination.
export function preview(owner: number, device: number, selection: string): ReplicaEstimate {
  if (!Number.isSafeInteger(device) || !db.query("SELECT 1 FROM auth_device WHERE id=? AND account_id=? AND kind IN ('mac','android') AND revoked_at IS NULL").get(device,owner)
      || selection === "publish" || !exists(owner,selection)) throw missing();
  const cutoff = now() - 30 * 86400_000;
  const all = db.query("SELECT selection FROM replica_grant WHERE device_id=?").all(device) as {selection:string}[];
  if (selection.startsWith("private:") || selection.startsWith("saved:")) {
    const point = selection.startsWith("saved:") ? fixedPoint(owner,selection) : latest(owner,selection);
    // Private grants confirm whole trees. A set of shared blocks alone is insufficient.
    const coverage = coverageOf(owner,point.digest,cutoff);
    const complete = coverage.devices.filter(d=>d.current);
    for (const d of complete) d.files = point.files;
    coverage[complete.length === 0 ? "without" : complete.length === 1 ? "one" : "several"] = point.files;
    const current = complete.some(d=>d.device === device);
    return { label:point.label, bytes:point.bytes, files:point.files, current, extra:current ? 0 : point.bytes, coverage,
      rules:all.filter(g => g.selection === selection).map(g=>g.selection) };
  }
  const space = (db.query("SELECT name FROM replica_space WHERE owner_id=?").get(owner) as {name:string}|null)?.name ?? "";
  const index = libraryIndex(owner,space,selection,()=>{});
  const coverage = coverageOf(owner,hash(JSON.stringify(index)),cutoff);
  const receipts = new Map<string,Set<number>>();
  for (const e of index.entries) if (e.sha256) receipts.set(e.sha256,new Set());
  readReceipts(owner,cutoff,receipts);
  const objects = new Set<string>();
  let bytes=0, extra=0, files=0;
  for (const e of index.entries) if (e.sha256) {
    files++;
    const known = receipts.get(e.sha256)!;
    for (const d of coverage.devices) if (known.has(d.device)) d.files++;
    if (!known.size) {
      coverage.without++;
      if (coverage.sample.length < 3) coverage.sample.push(e.path.join("/"));
    } else if (known.size === 1) coverage.one++;
    else coverage.several++;
    if (objects.has(e.sha256)) continue;
    objects.add(e.sha256);
    bytes += e.bytes;
    if (!known.has(device)) extra += e.bytes;
  }
  const covering = new Set(["library",selection]);
  const [kind,raw] = selection.split(":");
  if (kind === "item" || kind === "doc" || kind === "folder") {
    const column = kind === "folder" ? "parent_id" : "folder_id";
    const rows = db.query(`WITH RECURSIVE chain(id) AS (
      SELECT ${column} FROM ${kind} WHERE owner_id=? AND id=? UNION SELECT f.parent_id FROM folder f JOIN chain c ON f.id=c.id WHERE f.owner_id=?
    ) SELECT id FROM chain WHERE id IS NOT NULL`).all(owner,Number(raw),owner) as {id:number}[];
    for (const r of rows) covering.add("folder:"+r.id);
    if (kind === "item") for (const a of index.albums ?? []) covering.add("album:"+a.id);
  }
  const rules = all.map(g=>g.selection).filter(s=>covering.has(s));
  return { label:grantLabel(owner,selection), bytes, files, extra, rules, coverage, current:coverage.devices.some(d=>d.device===device && d.current) };
}

function readReceipts(owner:number,cutoff:number,receipts:Map<string,Set<number>>, macOnly=false) {
  // Small selection lookups should not have to read an entire verified photo archive.
  const small = receipts.size > 0 && receipts.size <= 100 ? [...receipts.keys()] : [];
  const kind = macOnly ? " AND d.kind='mac'" : "";
  const clause = (column:string) => small.length ? ` AND ${column} IN (${small.map(()=>"?").join(",")})` : "";
  const rows = db.query(`SELECT o.sha, g.device_id AS device FROM replica_grant g
    JOIN auth_device d ON d.id=g.device_id JOIN replica_point p ON p.digest=g.digest JOIN replica_object o ON o.digest=g.digest
    WHERE d.account_id=? AND d.revoked_at IS NULL AND g.verified_at>=? AND p.owner_id=d.account_id AND p.pool='library'${kind}${clause("o.sha")}
    UNION ALL SELECT c.sha256,c.device_id FROM archive_check c JOIN auth_device d ON d.id=c.device_id
      JOIN item i ON i.id=c.item_id AND i.sha256=c.sha256 AND i.owner_id=d.account_id
      WHERE d.account_id=? AND d.revoked_at IS NULL AND c.verified_at>=? AND i.deleted_at IS NULL${kind}${clause("c.sha256")}`)
    .iterate(owner,cutoff,...small,owner,cutoff,...small) as Iterable<{sha:string;device:number}>;
  if (receipts.size) for (const row of rows) receipts.get(row.sha)?.add(row.device);
}

export function replicaPath(p: Principal, digest: string, object?: string) {
  const row = db.query(`SELECT point.pool, space.name FROM replica_point point
    JOIN replica_space space ON space.owner_id = point.owner_id
    JOIN replica_grant g ON g.device_id = ? AND (g.selection = point.selection
      OR (point.pool!='library' AND g.selection='saved:'||point.digest)) AND (g.pending = point.digest OR g.digest = point.digest)
    WHERE point.owner_id = ? AND point.digest = ?`).get(destination(p), p.owner, digest) as { pool: string; name: string } | null;
  if (!row) throw denied();
  if (object && !db.query("SELECT 1 FROM replica_object WHERE digest = ? AND sha = ?").get(digest, object)) throw missing();
  return location(row.name, object ? row.pool : "indices", object ?? digest);
}

export function verified(p: Principal, b: { selection: string; digest: string; ok?: boolean }) {
  if (typeof b.selection !== "string" || !validHash(b.digest)) throw denied();
  allowed(p, b.selection);
  if (typeof b.ok !== "boolean") throw new HttpError(400,"Prüfergebnis fehlt.");
  const device = destination(p);
  // Rechecking a damaged copy withdraws its own receipt. A failure to fetch a
  // different revision must not erase the date of the previous verification.
  const result = b.ok
    ? db.query(`UPDATE replica_grant SET digest=pending, verified_at=?, failed_at=NULL
        WHERE device_id=? AND selection=? AND pending=?`).run(now(),device,b.selection,b.digest)
    : db.query(`UPDATE replica_grant SET verified_at=CASE WHEN digest=? THEN NULL ELSE verified_at END,
        failed_at=CASE WHEN pending=? THEN ? ELSE failed_at END
        WHERE device_id=? AND selection=? AND (pending=? OR digest=?)`)
      .run(b.digest,b.digest,now(),device,b.selection,b.digest,b.digest);
  if (!result.changes) throw new HttpError(409, "Die Sicherung hat sich geändert.");
  return { ok: true };
}

// The upload check includes trash on purpose. Before Android offers to remove
// a local original, read the live bytes instead and report other devices separately.
const checking = new Set<number>();
export async function recoverable(p:Principal, input:unknown, signal:AbortSignal) {
  const device = destination(p);
  const authorized = () => db.query("SELECT 1 FROM auth_device WHERE id=? AND account_id=? AND kind='android' AND revoked_at IS NULL")
    .get(device,p.owner);
  if (!authorized()) throw denied();
  if (!Array.isArray(input) || !input.length || input.length>64 || !input.every(validHash))
    throw new HttpError(400,"Ungültige Prüfsummen.");
  if (checking.has(p.owner) || limited("recoverable:"+p.owner,120))
    throw new HttpError(429,"Bitte warte kurz und versuche es noch einmal.");
  checking.add(p.owner);
  try {
    const verified = await verifyPhotos(p.owner,[...new Set(input)],signal);
    if (!authorized()) throw denied();
    const receipts = new Map(verified.map(sha=>[sha,new Set<number>()]));
    // An earlier Android pairing may be this very phone. For the default
    // deletion selection only a different platform counts as independent.
    readReceipts(p.owner,now()-30*86400_000,receipts,true);
    const secondary = verified.filter(sha=>receipts.get(sha)!.size>0);
    return {verified,secondary};
  } finally { checking.delete(p.owner); }
}

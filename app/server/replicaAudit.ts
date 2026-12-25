// Check live originals and retained versions by reading them. A hard link alone
// cannot establish integrity. Do bounded work without holding a SQLite transaction.
import { createReadStream, lstatSync } from "node:fs";
import { join } from "node:path";
import { db } from "./db";
import { ORIGINALS } from "./ingest";
import { HttpError, now } from "./util";
import { LIBRARY_FILE_MAX } from "../shared/bytes";

const inventory = `WITH live(owner,ref,path,sha,bytes) AS (
  SELECT owner_id,'item:'||id,orig_path,sha256,bytes FROM item WHERE deleted_at IS NULL
  UNION ALL SELECT owner_id,'doc:'||id,orig_path,sha256,bytes FROM doc WHERE deleted_at IS NULL
  UNION ALL SELECT d.owner_id,'version:'||v.id,v.orig_path,v.sha256,v.bytes FROM doc_version v
    JOIN doc d ON d.id=v.doc_id WHERE d.deleted_at IS NULL
  UNION ALL SELECT o.owner_id,'private:'||substr(o.sha,1,16),'.replicas/'||s.name||'/'||o.pool||'/'||substr(o.sha,1,2)||'/'||o.sha,o.sha,NULL
    FROM private_block o JOIN replica_space s ON s.owner_id=o.owner_id
  UNION ALL SELECT h.owner_id,'index:'||substr(h.digest,1,16),'.replicas/'||s.name||'/indices/'||substr(h.digest,1,2)||'/'||h.digest,h.digest,NULL
    FROM replica_point h JOIN replica_space s ON s.owner_id=h.owner_id WHERE h.pool!='library'
), checks AS (SELECT l.*,c.ok,c.checked_at FROM live l LEFT JOIN original_check c
  ON c.owner_id=l.owner AND c.path=l.path AND c.sha=l.sha)`;
const cycle = 30 * 86400_000;
type Original = {owner:number; path:string; sha:string; bytes:number|null};

export function auditHealth(owner: number) {
  const counts = db.query(inventory+` SELECT count(*) AS total,
    count(*) FILTER (WHERE ok=1 AND checked_at>=?) AS verified, count(*) FILTER (WHERE ok=0) AS missing,
    max(checked_at) AS last FROM checks WHERE owner=?`).get(now()-cycle,owner) as object;
  const issues = db.query(inventory+" SELECT ref FROM checks WHERE owner=? AND ok=0 ORDER BY ref LIMIT 10").all(owner) as {ref:string}[];
  return { ...counts, issues:issues.map(r=>r.ref) };
}

// A cached receipt alone is never permission to delete another original. Keep
// a cheap way to notice replacements or writes while other files are checked.
async function examine(r:Original, signal?:AbortSignal) {
  const path = join(ORIGINALS,r.path);
  let bytes = 0, current = () => false;
  try {
    const info = lstatSync(path,{bigint:true});
    if (info.isFile() && (r.bytes == null || info.size === BigInt(r.bytes))) {
      const h = new Bun.CryptoHasher("sha256");
      for await (const chunk of createReadStream(path)) {
        signal?.throwIfAborted();
        h.update(chunk);
        bytes += chunk.length;
      }
      if (h.digest("hex") === r.sha && BigInt(bytes) === info.size) current = () => {
        try {
          const s=lstatSync(path,{bigint:true});
          return s.isFile() && s.dev===info.dev && s.ino===info.ino && s.size===info.size && s.ctimeNs===info.ctimeNs;
        } catch { return false; }
      };
    }
  } catch { /* Missing and unreadable files both require attention. */ }
  signal?.throwIfAborted();
  db.query("INSERT OR REPLACE INTO original_check(owner_id,path,sha,checked_at,ok) VALUES (?,?,?,?,?)")
    .run(r.owner,r.path,r.sha,now(),Number(current()));
  return {bytes,current};
}

export async function verifyPhotos(owner:number, hashes:string[], signal:AbortSignal) {
  const query = db.query(`SELECT owner_id AS owner,orig_path AS path,sha256 AS sha,bytes FROM item
    WHERE owner_id=? AND sha256 IN (${hashes.map(()=>"?").join(",")}) AND deleted_at IS NULL`);
  const rows = () => query.all(owner,...hashes) as Original[];
  const originals = rows();
  // A single large video can exceed the batch budget. Stream it alone.
  const limit = hashes.length === 1 ? LIBRARY_FILE_MAX : 128 * 1024 ** 2;
  if (originals.reduce((sum,r) => sum + (r.bytes ?? 0),0) > limit)
    throw new HttpError(413,"Wähle weniger Dateien für die Prüfung.");
  const checks = new Map<string,() => boolean>();
  for (const r of originals) {
    signal.throwIfAborted();
    const {current} = await examine(r,signal);
    checks.set(r.sha,current);
  }
  const live = new Map(rows().map(r => [r.sha,r]));
  const verified = new Set(originals.filter(r=>{
    const item=live.get(r.sha);
    return item?.path===r.path && item.bytes===r.bytes && checks.get(r.sha)?.();
  }).map(r=>r.sha));
  return hashes.filter(h=>verified.has(h));
}

let active = false;
export async function auditBatch() {
  if (active) return;
  active = true;
  try {
    const rows = db.query(inventory+` SELECT DISTINCT owner,path,sha,bytes FROM checks
      WHERE checked_at IS NULL OR checked_at<? OR (ok=0 AND checked_at<?)
      ORDER BY checked_at LIMIT 400`).all(now()-cycle,now()-3600_000) as Original[];
    let budget = 128 * 1024 * 1024;
    for (const r of rows) {
      budget -= (await examine(r)).bytes;
      if (budget <= 0) break;
    }
  } finally { active = false; }
}

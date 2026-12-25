// /api/status and /api/export/list: counts for the Geräte page and the Mac's second copy.
import { db } from "./db";
import { counts } from "./docs";
import { docVecStats } from "./docvec";
import { SPEECH_MAX_MS } from "./together";
import { HttpError, now } from "./util";
import type { ExportRow, Status, Theme } from "../shared/types";

export function status(owner: number): Status {
  const c = (sql: string) => (db.query(sql).get(owner) as { n: number }).n;
  const live = "owner_id = ? AND deleted_at IS NULL";
  const total = c(`SELECT count(*) AS n FROM item WHERE ${live}`);
  const photos = c(`SELECT count(*) AS n FROM item WHERE ${live} AND kind = 'photo'`);
  const done = (col: string) => c(`SELECT count(*) AS n FROM item WHERE ${live} AND ${col} = 1`);
  return {
    items: total - c(`SELECT count(*) AS n FROM item WHERE ${live} AND kind = 'video'`),
    videos: c(`SELECT count(*) AS n FROM item WHERE ${live} AND kind = 'video'`),
    bytes: c(`SELECT coalesce(sum(bytes), 0) AS n FROM item WHERE ${live}`),
    stages: {
      thumbs: { done: done("thumbs_ok"), total },
      clip: { done: done("clip_ok"), total },
      faces: { done: done("faces_ok"), total },
      // OCR makes no sense for a video frame: only photos are asked for it
      ocr: { done: c(`SELECT count(*) AS n FROM item WHERE ${live} AND kind = 'photo' AND ocr_ok = 1`), total: photos },
      labels: { done: done("labels_ok"), total },
    },
    // files and speech (docs/together.md): vectors of files from the darkroom, transcripts from the Mac
    files: docVecStats(owner),
    speech: db.query(`SELECT coalesce(sum(speech_ok != 0), 0) AS done, count(*) AS total FROM (
      SELECT speech_ok FROM item WHERE ${live} AND kind = 'video' AND thumbs_ok = 1 AND coalesce(duration_ms, 0) <= ?
      UNION ALL SELECT speech_ok FROM doc WHERE ${live} AND kind = 'audio' AND state = 'ok' AND (album IS NULL OR recorded = 1) AND coalesce(duration_ms, 0) <= ?)`).get(owner, SPEECH_MAX_MS, owner, SPEECH_MAX_MS) as { done: number; total: number },
    devices: c("SELECT count(*) AS n FROM auth_device WHERE account_id = ? AND revoked_at IS NULL"),
    secondCopy: (db.query("SELECT count(second_copy_at) AS n, max(second_copy_at) AS last FROM item WHERE owner_id = ?").get(owner) as { n: number; last: number | null }),
    verifiedCopy: macChecks(owner),
    lastUpload: (db.query("SELECT max(uploaded_at) AS m FROM item WHERE owner_id = ?").get(owner) as { m: number | null }).m,
    docs: counts(owner),
    theme: ((db.query("SELECT theme FROM owner WHERE id = ?").get(owner) as { theme: Theme } | null)?.theme) ?? "monet",
  };
}

/** A mark that is another one after every upload, finished preview, deletion or new file. An open page asks for it every
 *  few seconds, so it is one pass over the photos and one over the files, not the dozen of status(). */
export function pulse(owner: number): { mark: string } {
  const i = db.query("SELECT count(*) AS n, coalesce(sum(thumbs_ok), 0) AS shown, coalesce(max(uploaded_at), 0) AS last FROM item WHERE owner_id = ? AND deleted_at IS NULL").get(owner) as { n: number; shown: number; last: number };
  const d = counts(owner);
  return { mark: [i.n, i.shown, i.last, d.n, d.pending].join("-") };
}

/** Originals for the Mac's second copy, in id order. `after` is the last id the Mac has seen. Deleted items are
 *  included: the copy is a backup, and a soft delete is not the end of an original. */
export function exportList(owner: number, after: number, limit = 500): ExportRow[] {
  return (db.query("SELECT id, sha256, ext, bytes, taken_at FROM item WHERE owner_id = ? AND id > ? ORDER BY id LIMIT ?").all(owner, after, Math.min(2000, limit)) as any[])
    .map(r => ({ id: r.id, sha256: r.sha256, ext: r.ext, bytes: r.bytes, takenAt: r.taken_at }));
}
export function ackExport(owner: number, ids: number[]) {
  db.transaction(() => { for (const id of ids.slice(0, 5000)) db.query("UPDATE item SET second_copy_at = ? WHERE id = ? AND owner_id = ? AND second_copy_at IS NULL").run(now(), id, owner); })();
}

// Old clients only sent ids, including on Android. Keep those claims separate from recent byte checks.
const freshAfter = () => now() - 30 * 86400_000;
function macChecks(owner: number, item?: number) {
  const at = freshAfter();
  const match = item == null ? "" : " AND i.id=?";
  const args = item == null ? [owner,at] : [owner,at,item];
  // The original year/month archive and the newer selections may hold the
  // same bytes. Never double-count an item or call a phone receipt a Mac copy.
  return db.query(`SELECT count(DISTINCT id) AS n,max(verified_at) AS last FROM (
    SELECT i.id,c.verified_at FROM archive_check c
      JOIN auth_device d ON d.id=c.device_id AND d.kind='mac' AND d.revoked_at IS NULL
      JOIN item i ON i.id=c.item_id AND i.sha256=c.sha256 AND i.owner_id=d.account_id
      WHERE d.account_id=? AND c.verified_at>=? AND i.deleted_at IS NULL${match}
    UNION ALL SELECT i.id,g.verified_at FROM replica_grant g
      JOIN auth_device d ON d.id=g.device_id AND d.kind='mac' AND d.revoked_at IS NULL
      JOIN replica_point p ON p.digest=g.digest AND p.owner_id=d.account_id AND p.pool='library'
      JOIN replica_object o ON o.digest=g.digest
      JOIN item i ON i.sha256=o.sha AND i.owner_id=d.account_id
      WHERE d.account_id=? AND g.verified_at>=? AND i.deleted_at IS NULL${match}
  )`).get(...args,...args) as {n:number; last:number|null};
}

export const verifiedAt = (owner:number, item:number) => macChecks(owner,item).last;

export function archiveChecks(owner: number, device: number, rows: unknown) {
  if (!Array.isArray(rows) || rows.length > 2000) throw new HttpError(400, "Ungültige Prüfung.");
  const mark = db.query(`INSERT OR REPLACE INTO archive_check(item_id,device_id,sha256,verified_at)
    SELECT id, ?, sha256, ? FROM item WHERE owner_id = ? AND id = ? AND sha256 = ?`);
  const forget = db.query("DELETE FROM archive_check WHERE device_id = ? AND item_id = ? AND sha256 = ?");
  const at = now();
  db.transaction(() => {
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.sha256)
          || typeof row.ok !== "boolean") throw new HttpError(400, "Ungültige Prüfung.");
      if (row.ok) mark.run(device, at, owner, row.id, row.sha256);
      else forget.run(device, row.id, row.sha256);
    }
  })();
}

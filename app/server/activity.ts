// What someone did in Monet on one day: photos and files that came, went or changed, what they opened, how long.
// GET /api/activity answers it to the person themselves and to a program they gave a token of the kind `activity`
// (docs/activity.md). Triggers write the log, so a new route cannot forget to: whatever changes a row is recorded.
// What Monet does by itself (reading a title out of a file) has no `via` and is not counted as something a person did.
import { db } from "./db";
import { berlinWallToUtc, HttpError, localDay, now } from "./util";
import type { Principal } from "./auth";

const HOUR = 3600_000, DAY = 24 * HOUR, TRASH_DAYS = 30, KEEP = 400 * DAY;
/** From how many on a deletion is worth a warning of its own. */
export const MANY = 20;

/* ---------- writing ---------- */
const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const log = (row: "OLD" | "NEW", what: string, kind: string, ref: string, label: string, owner = `${row}.owner_id`) =>
  `INSERT INTO activity (owner_id, at, what, kind, ref, label) SELECT ${owner}, ${NOW}, '${what}', ${kind}, ${ref}, ${label}
     WHERE EXISTS (SELECT 1 FROM owner WHERE id = ${owner})`; // a person's rows also go when the person does
const TRIGGERS: Record<string, string> = {};
for (const [t, label] of [["item", "day"], ["doc", "title"]] as const) {
  const old = log("OLD", "", "OLD.kind", "OLD.id", `OLD.${label}`), as = (what: string, row = old) => row.replace("''", `'${what}'`);
  const cur = log("NEW", "", "NEW.kind", "NEW.id", `NEW.${label}`);
  TRIGGERS[`log_${t}_trash`] = `AFTER UPDATE OF deleted_at ON ${t} WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN ${as("deleted")}; END`;
  TRIGGERS[`log_${t}_restore`] = `AFTER UPDATE OF deleted_at ON ${t} WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL BEGIN ${as("restored")}; END`;
  // gone for good: the hash stays, so that a phone that still has the file does not bring it back (server/upload.ts)
  TRIGGERS[`log_${t}_erase`] = `AFTER DELETE ON ${t} WHEN OLD.deleted_at IS NOT NULL BEGIN ${as("erased for good")};
    INSERT OR REPLACE INTO gone (owner_id, sha256, at) SELECT OLD.owner_id, OLD.sha256, ${NOW} WHERE EXISTS (SELECT 1 FROM owner WHERE id = OLD.owner_id); END`;
  TRIGGERS[`log_${t}_back`] = `AFTER INSERT ON ${t} BEGIN DELETE FROM gone WHERE owner_id = NEW.owner_id AND sha256 = NEW.sha256; END`;
  // an upload into a folder files the new row a moment after it is made: that is no move
  TRIGGERS[`log_${t}_move`] = `AFTER UPDATE OF folder_id ON ${t} WHEN OLD.folder_id IS NOT NEW.folder_id AND NEW.uploaded_at < ${NOW} - 60000 BEGIN ${as("moved", cur)}; END`;
}
TRIGGERS.log_item_favourite = `AFTER UPDATE OF favorite ON item WHEN OLD.favorite = 0 AND NEW.favorite = 1 BEGIN ${log("NEW", "marked as favourite", "NEW.kind", "NEW.id", "NEW.day")}; END`;
// a note saves itself while it is written: one line an hour is enough
TRIGGERS.log_doc_change = `AFTER UPDATE OF sha256 ON doc WHEN OLD.sha256 != NEW.sha256 BEGIN ${log("NEW", "changed", "NEW.kind", "NEW.id", "NEW.title")}
  AND NOT EXISTS (SELECT 1 FROM activity WHERE owner_id = NEW.owner_id AND at > ${NOW} - ${HOUR} AND what = 'changed' AND kind = NEW.kind AND ref = NEW.id AND via IS NOT NULL); END`;
TRIGGERS.log_doc_rename = `AFTER UPDATE OF title ON doc WHEN OLD.title != NEW.title AND NEW.kind != 'note' BEGIN ${log("NEW", "renamed", "NEW.kind", "NEW.id", "NEW.title")}; END`;
for (const t of ["album", "folder"]) {
  TRIGGERS[`log_${t}_new`] = `AFTER INSERT ON ${t} BEGIN ${log("NEW", "created", `'${t}'`, "NEW.id", "NEW.name")}; END`;
  TRIGGERS[`log_${t}_rename`] = `AFTER UPDATE OF name ON ${t} WHEN OLD.name != NEW.name BEGIN ${log("NEW", "renamed", `'${t}'`, "NEW.id", "NEW.name")}; END`;
  TRIGGERS[`log_${t}_delete`] = `AFTER DELETE ON ${t} BEGIN ${log("OLD", "deleted", `'${t}'`, "OLD.id", "OLD.name")}; END`;
}
// the rows an album or a photo takes with it when it goes are no decision about the album
TRIGGERS.log_album_add = `AFTER INSERT ON album_item BEGIN INSERT INTO activity (owner_id, at, what, kind, ref, label)
  SELECT owner_id, ${NOW}, 'put into albums', 'item', NEW.item_id, name FROM album WHERE id = NEW.album_id; END`;
TRIGGERS.log_album_take = `AFTER DELETE ON album_item WHEN EXISTS (SELECT 1 FROM item WHERE id = OLD.item_id) BEGIN INSERT INTO activity (owner_id, at, what, kind, ref, label)
  SELECT owner_id, ${NOW}, 'taken out of albums', 'item', OLD.item_id, name FROM album WHERE id = OLD.album_id; END`;
TRIGGERS.log_person_name = `AFTER UPDATE OF name ON person WHEN NEW.name IS NOT NULL AND OLD.name IS NOT NEW.name BEGIN ${log("NEW", "named", "'person'", "NEW.id", "NEW.name")}; END`;

/** Written anew at every start, so a table that a migration builds again gets its triggers back. */
export function installLog() {
  db.transaction(() => { for (const [name, sql] of Object.entries(TRIGGERS)) { db.exec(`DROP TRIGGER IF EXISTS ${name}`); db.exec(`CREATE TRIGGER ${name} ${sql}`); } })();
}
export const pruneLog = () => { db.query("DELETE FROM activity WHERE at < ?").run(now() - KEEP); };

const lastId = () => (db.query("SELECT max(id) AS n FROM activity").get() as { n: number | null }).n ?? 0;
/** Runs a request of a person and writes down where it came from: the window of a paired device, or a browser. */
export async function logged<T>(p: Principal, run: () => T | Promise<T>): Promise<T> {
  const before = lastId();
  try { return await run(); } finally {
    if (lastId() > before) {
      const d = p.deviceId == null ? null : db.query("SELECT name FROM auth_device WHERE id = ?").get(p.deviceId) as { name: string } | null;
      db.query("UPDATE activity SET via = ? WHERE id > ? AND owner_id = ? AND via IS NULL").run(d?.name ?? "browser", before, p.owner);
    }
  }
}
/** What changes no row the triggers see. One line a day for the same thing. */
export function record(owner: number, what: string, kind: string, ref: number, label: string | null) {
  const { from } = span(localDay(now(), null));
  db.query(`INSERT INTO activity (owner_id, at, what, kind, ref, label, via) SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'browser'
    WHERE NOT EXISTS (SELECT 1 FROM activity WHERE owner_id = ?1 AND at >= ?7 AND what = ?3 AND kind = ?4 AND ref = ?5)`).run(owner, now(), what, kind, ref, label, from);
}
export function opened(owner: number, t: "item" | "doc", id: number) {
  const r = db.query(`SELECT kind, ${t === "item" ? "day" : "title"} AS label FROM ${t} WHERE id = ?`).get(id) as { kind: string; label: string } | null;
  if (r) record(owner, "opened", r.kind, id, r.label);
}
/** Time a page was in front of someone, reported about once a minute (client/lib/usage.ts). */
export function addTime(owner: number, ms: unknown) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) throw new HttpError(400, "Ungültige Zeit.");
  db.query("INSERT INTO usage (owner_id, day, ms) VALUES (?, ?, ?) ON CONFLICT (owner_id, day) DO UPDATE SET ms = min(ms + excluded.ms, 86400000)")
    .run(owner, localDay(now(), null), Math.round(Math.min(ms, 5 * 60_000)));
}

/* ---------- reading ---------- */
export type ActivityLine = { text: string; n: number; items: string[] };
export type Activity = { app: "monet"; day: string; minutes: number | null; lines: ActivityLine[]; alerts: string[] };

function span(day: string): { from: number; to: number } {
  const [y, m, d] = day.split("-").map(Number);
  return { from: berlinWallToUtc(y, m, d), to: berlinWallToUtc(y, m, d + 1) };
}
const NAMES: [string, string, string][] = [["photo", "photo", "photos"], ["video", "video", "videos"], ["recording", "recording", "recordings"], ["note", "note", "notes"], ["doc", "document", "documents"], ["sheet", "spreadsheet", "spreadsheets"],
  ["slides", "presentation", "presentations"], ["book", "book", "books"], ["audio", "audio file", "audio files"], ["other", "other file", "other files"], ["item", "photo or video", "photos and videos"], ["album", "album", "albums"], ["folder", "folder", "folders"], ["person", "person", "people"], ["face", "face", "faces"]];
const ACTIONS = ["added", "deleted", "restored", "erased for good", "changed", "renamed", "moved", "created", "put into albums", "taken out of albums", "marked as favourite", "named", "merged", "corrected", "opened"];
/** Counted whoever did it. The rest counts only when a person did. */
const ALWAYS = ["added", "deleted", "restored", "erased for good"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const cut = (s: string) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > 90 ? t.slice(0, 89) + "…" : t; };
const dateOf = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(Date.parse(day));

type Row = { what: string; kind: string; ref: number; label: string | null };
/** Photos have no names worth reading: they are told by the days they were taken on, and album moves by the album. */
function items(kind: string, rows: Row[]): string[] {
  if (kind !== "photo" && kind !== "video" && kind !== "item") return [...new Set(rows.map(r => cut(r.label ?? "")).filter(Boolean))].slice(0, 5);
  const by = new Map<string, number>();
  for (const r of rows) if (r.label) by.set(r.label, (by.get(r.label) ?? 0) + 1);
  return [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1)).slice(0, 5).map(([l, n]) => kind === "item" ? cut(`${n} × ${l}`) : `${n} from ${dateOf(l)}`);
}

export function activity(owner: number, asked: string | null): Activity {
  const day = asked ?? localDay(span(localDay(now(), null)).from - HOUR, null); // yesterday
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new HttpError(400, "Der Tag fehlt (JJJJ-MM-TT).");
  const { from, to } = span(day);
  const rows = db.query(`SELECT 'added' AS what, kind, id AS ref, day AS label FROM item WHERE owner_id = ?1 AND uploaded_at >= ?2 AND uploaded_at < ?3
    UNION ALL SELECT 'added', CASE WHEN recorded = 1 THEN 'recording' ELSE kind END, id, title FROM doc WHERE owner_id = ?1 AND uploaded_at >= ?2 AND uploaded_at < ?3
    UNION ALL SELECT what, kind, ref, label FROM (SELECT what, kind, ref, label FROM activity WHERE owner_id = ?1 AND at >= ?2 AND at < ?3 AND (via IS NOT NULL OR what IN (${ALWAYS.map(a => `'${a}'`).join(",")})) ORDER BY id)`).all(owner, from, to) as Row[];
  const groups = new Map<string, Map<string, Row>>();
  for (const r of rows) {
    const g = `${r.what}|${r.kind}`, album = r.kind === "item" ? r.label : "";
    (groups.get(g) ?? groups.set(g, new Map()).get(g)!).set(`${r.ref}|${album}`, r); // the same thing twice is one
  }
  const lines: ActivityLine[] = [];
  for (const what of ACTIONS) for (const [kind, , many] of NAMES) {
    const g = groups.get(`${what}|${kind}`);
    if (g) lines.push({ text: `${cap(many)} ${what}`, n: g.size, items: items(kind, [...g.values()]) });
  }
  const used = db.query("SELECT ms FROM usage WHERE owner_id = ? AND day = ?").get(owner, day) as { ms: number } | null;
  return { app: "monet", day, minutes: used ? Math.max(1, Math.round(used.ms / 60_000)) : null, lines, alerts: alerts(owner, from, to) };
}

/** Deletions large enough to be a mistake: on the day itself, and again in the last three days before nothing brings them back. */
function alerts(owner: number, from: number, to: number): string[] {
  const out: string[] = [];
  const many = db.query(`SELECT count(DISTINCT kind || ref) AS n, group_concat(DISTINCT via) AS via FROM activity a WHERE owner_id = ? AND at >= ? AND at < ? AND what = 'deleted' AND kind NOT IN ('album', 'folder')
    AND EXISTS (SELECT 1 FROM item WHERE id = a.ref AND a.kind IN ('photo', 'video') AND deleted_at IS NOT NULL UNION ALL SELECT 1 FROM doc WHERE id = a.ref AND a.kind NOT IN ('photo', 'video') AND deleted_at IS NOT NULL)`).get(owner, from, to) as { n: number; via: string | null };
  if (many.n >= MANY) out.push(`${many.n} photos and files were moved to the trash${many.via ? ` (from: ${many.via.split(",").join(", ")})` : ""}. They can be restored for ${TRASH_DAYS} days.`);
  const soon = db.query(`SELECT count(*) AS n, min(deleted_at) AS at FROM (SELECT deleted_at FROM item WHERE owner_id = ?1 UNION ALL SELECT deleted_at FROM doc WHERE owner_id = ?1) WHERE deleted_at >= ?2 AND deleted_at < ?3`)
    .get(owner, to - TRASH_DAYS * DAY, to - (TRASH_DAYS - 3) * DAY) as { n: number; at: number | null };
  if (soon.n >= MANY) out.push(`${soon.n} photos and files in the trash will be erased for good from ${dateOf(localDay(soon.at! + TRASH_DAYS * DAY, null))} on. Restore them if they were deleted by mistake.`);
  return out;
}

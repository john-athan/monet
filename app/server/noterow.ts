// What the row of a note carries beside its Markdown (docs/notes.md): the text for the search, the peek for its card, the
// title when nobody gave one, and where it leads. Filled again with every content. Knows only the database.
import { monthPalette } from "./calc";
import { db } from "./db";
import { json } from "./util";
import { firstWords, hrefs, isOwn, parse, peekLines, photoId, plain } from "../shared/note";
import type { NotePeek } from "../shared/types";

export const UNTITLED = "Neue Notiz";
const TEXT_CAP = 512 * 1024;
const PEEK_PHOTOS = 6;

export function fillNote(id: number, md: string) {
  const blocks = parse(md), links = hrefs(blocks), { lines, done, total, more } = peekLines(blocks);
  const photos: NotePeek["photos"] = [], pool: string[] = [];
  for (const h of links) {
    const p = photoId(h);
    if (p == null || photos.length >= PEEK_PHOTOS) continue;
    const i = db.query("SELECT id, width, height, color, colors FROM item WHERE id = ? AND deleted_at IS NULL").get(p) as { id: number; width: number | null; height: number | null; color: string | null; colors: string | null } | null;
    if (!i) continue;
    photos.push({ id: i.id, w: i.width ?? 0, h: i.height ?? 0, color: i.color ?? "#808080" });
    const cs = json<unknown>(i.colors, null);
    pool.push(...(Array.isArray(cs) ? cs : [i.color]).filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)));
  }
  const peek: Omit<NotePeek, "titled"> = { lines, more, done, total, photos, colors: pool.length ? monthPalette(pool, 3) : [] };
  db.transaction(() => {
    db.query(`UPDATE doc SET note = ?, text = ?, peek = ?, state = 'ok', title = CASE WHEN titled = 0 THEN ? ELSE title END WHERE id = ?`)
      .run(md, plain(blocks).slice(0, TEXT_CAP), JSON.stringify(peek), firstWords(blocks) || UNTITLED, id);
    db.query("DELETE FROM note_ref WHERE doc_id = ?").run(id);
    for (const h of links) if (isOwn(h)) db.query("INSERT OR IGNORE INTO note_ref (doc_id, href) VALUES (?, ?)").run(id, h);
  })();
}
/** null: no title of its own, it takes the note's first words. */
export function setNoteTitle(id: number, title: string | null) {
  if (title) { db.query("UPDATE doc SET title = ?, titled = 1 WHERE id = ?").run(title, id); return; }
  const md = (db.query("SELECT note FROM doc WHERE id = ?").get(id) as { note: string | null } | null)?.note ?? "";
  db.query("UPDATE doc SET title = ?, titled = 0 WHERE id = ?").run(firstWords(parse(md)) || UNTITLED, id);
}

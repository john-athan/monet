// What a note leads to (docs/notes.md, "Links"): the paths in its Markdown looked up as they are called now, the names
// offered while writing, and the notes that lead to something, for that thing's own page.
import { db } from "./db";
import * as docs from "./docs";
import * as lib from "./library";
import { moments, span } from "./moments";
import { people } from "./people";
import type { DocSummary, ItemSummary, MomentSummary, NoteRef, SeriesOut } from "../shared/types";

const count = (n: number, one: string, many: string) => `${n.toLocaleString("de-DE")} ${n === 1 ? one : many}`;
const photo = (id: number | null | undefined): ItemSummary | undefined => {
  if (id == null) return undefined;
  const r = db.query(`SELECT ${lib.SUM_COLS} FROM item i WHERE i.id = ? AND i.deleted_at IS NULL`).get(id);
  return r ? lib.summary(r) : undefined;
};

/** Moments and series are computed from a whole library: kept for a minute, a note asks for them line by line. */
const kept = new Map<string, { at: number; v: unknown }>();
function minute<T>(key: string, make: () => T): T {
  const k = kept.get(key);
  if (k && performance.now() - k.at < 60_000) return k.v as T;
  const v = make(); kept.set(key, { at: performance.now(), v });
  return v;
}
const momentsOf = (o: number) => minute<MomentSummary[]>(`m${o}`, () => moments(o));
const seriesOf = (o: number) => minute<SeriesOut[]>(`s${o}`, () => lib.series(o));

const folderSub = (id: number) => {
  const n = (db.query("SELECT (SELECT count(*) FROM doc WHERE folder_id = ? AND deleted_at IS NULL) + (SELECT count(*) FROM item WHERE folder_id = ? AND deleted_at IS NULL) AS n").get(id, id) as { n: number }).n;
  return count(n, "Datei", "Dateien");
};
const momentRef = (m: MomentSummary): NoteRef => ({ href: `/moment/${m.key}`, kind: "moment", title: m.title, sub: m.subtitle, item: photo(m.cover[0]) });
const seriesRef = (s: SeriesOut): NoteRef => ({ href: `/serie/${s.key}`, kind: "serie", title: s.title, sub: s.subtitle, item: photo(s.items.at(-1)?.id) });
const albumRef = (a: { id: number; name: string; count: number; cover: number | null }): NoteRef => ({ href: `/alben/${a.id}`, kind: "album", title: a.name, sub: count(a.count, "Foto", "Fotos"),
  item: photo(a.cover) ?? photo((db.query("SELECT item_id AS id FROM album_item x JOIN item i ON i.id = x.item_id WHERE x.album_id = ? AND i.deleted_at IS NULL ORDER BY i.taken_at DESC LIMIT 1").get(a.id) as { id: number } | null)?.id) });
const docRef = (d: DocSummary): NoteRef => ({ href: `/${d.kind === "note" ? "notiz" : "datei"}/${d.id}`, kind: d.kind === "note" ? "notiz" : "datei", title: d.title, sub: "", doc: d });

/** One path as the household knows it now. `home`: whose library a moment, a series or a place is meant in, when the path
 *  does not say (the note's owner). */
function look(href: string, home: number): (NoteRef & { of: number }) | null {
  const bei = /^\/bei\/(\d+)(\/.*)$/.exec(href), of = bei ? Number(bei[1]) : home, path = bei ? bei[2] : href;
  const [, what, key = ""] = /^\/([a-z]+)[\/?](.*)$/.exec(path) ?? [], id = Number(key);
  switch (what) {
    case "foto": {
      const r = db.query("SELECT i.id, i.owner_id, i.kind, i.day, p.name FROM item i LEFT JOIN place p ON p.id = i.place_id WHERE i.id = ? AND i.deleted_at IS NULL").get(id) as { id: number; owner_id: number; kind: string; day: string | null; name: string | null } | null;
      return r && { href, of: r.owner_id, kind: "foto", title: `${r.kind === "video" ? "Video" : "Foto"}${r.day ? ` vom ${span(r.day, r.day)}` : ""}`, sub: r.name ?? "", item: photo(r.id) };
    }
    case "datei": case "notiz": {
      const r = db.query(`SELECT ${docs.COLS_DOC_SUMMARY} FROM doc d WHERE d.id = ? AND d.deleted_at IS NULL`).get(id) as any;
      return r && { ...docRef(docs.summary(r)), href, of: r.owner_id };
    }
    case "personen": {
      const r = db.query(`SELECT p.owner_id, p.name, (SELECT count(DISTINCT f.item_id) FROM face f JOIN item i ON i.id = f.item_id WHERE f.person_id = p.id AND i.deleted_at IS NULL) AS n,
        coalesce(p.cover_face_id, (SELECT f.id FROM face f WHERE f.person_id = p.id ORDER BY f.quality * f.w * f.h DESC LIMIT 1)) AS face FROM person p WHERE p.id = ?`).get(id) as { owner_id: number; name: string | null; n: number; face: number | null } | null;
      return r?.name ? { href, of: r.owner_id, kind: "person", title: r.name, sub: count(r.n, "Foto", "Fotos"), ...(r.face != null ? { face: r.face } : {}) } : null;
    }
    case "orte": {
      const p = db.query("SELECT name FROM place WHERE id = ?").get(id) as { name: string } | null;
      if (!p) return null;
      const r = db.query(`SELECT count(*) AS n, (SELECT j.id FROM item j WHERE j.place_id = ? AND j.owner_id = ? AND ${lib.SHOWN.replaceAll("i.", "j.")} ORDER BY j.taken_at DESC LIMIT 1) AS item
        FROM item i WHERE i.place_id = ? AND i.owner_id = ? AND ${lib.SHOWN}`).get(id, of, id, of) as { n: number; item: number | null };
      return { href, of, kind: "ort", title: p.name, sub: count(r.n, "Foto", "Fotos"), item: photo(r.item) };
    }
    case "alben": {
      const o = (db.query("SELECT owner_id FROM album WHERE id = ?").get(id) as { owner_id: number } | null)?.owner_id, a = o && lib.albums(o).find(x => x.id === id);
      return a ? { ...albumRef(a), href, of: o } : null;
    }
    case "ablage": {
      const f = db.query("SELECT owner_id, name FROM folder WHERE id = ?").get(id) as { owner_id: number; name: string } | null;
      return f && { href, of: f.owner_id, kind: "ordner", title: f.name, sub: folderSub(id) };
    }
    case "moment": {
      const all = momentsOf(of), m = all.find(x => x.key === key) ?? all.find(x => x.start <= key && key <= x.end);
      return m ? { ...momentRef(m), href, of } : null;
    }
    case "serie": { const s = seriesOf(of).find(x => x.key === key); return s ? { ...seriesRef(s), href, of } : null; }
    case "suche": { let q = key.replace(/^q=/, ""); try { q = decodeURIComponent(q.replace(/\+/g, " ")); } catch { /* as it is */ } return { href, of, kind: "suche", title: q, sub: "Suche" }; }
  }
  return null;
}
const KINDS: Record<string, NoteRef["kind"]> = { foto: "foto", datei: "datei", notiz: "notiz", personen: "person", orte: "ort", alben: "album", ablage: "ordner", moment: "moment", serie: "serie", suche: "suche" };
/** All paths of a note for whoever reads it. What is no longer there comes back as `gone`. */
export function resolve(hrefs: string[], home: number, viewer: number): NoteRef[] {
  return hrefs.slice(0, 1000).map(href => {
    const r = look(href, home);
    if (!r) return { href, kind: KINDS[/^(?:\/bei\/\d+)?\/([a-z]+)/.exec(href)?.[1] ?? ""] ?? "datei", title: "", sub: "", gone: true as const };
    const { of, ...ref } = r;
    return of === viewer ? ref : { ...ref, owner: of };
  });
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").toLowerCase();
/** How well a name fits what is typed: 3 begins with it, 2 a word of it does, 1 it is in there, 0 not. */
function fits(name: string, q: string): number {
  const n = fold(name);
  return n.startsWith(q) ? 3 : n.includes(q) ? (new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(n) ? 2 : 1) : 0;
}
const PER_KIND = 5, MAX = 16;
/** Everything in a library that has a name and fits `q`, the best first; without `q` what was touched last. */
export function suggest(owner: number, raw: string, except = 0): NoteRef[] {
  const q = fold(raw.trim().slice(0, 100));
  const files = (sql: string, ...args: any[]) => (db.query(`SELECT ${docs.COLS_DOC_SUMMARY} FROM doc d WHERE d.owner_id = ? AND d.deleted_at IS NULL AND ${docs.DOC_TOP} AND d.id != ? ${sql}`).all(owner, except, ...args) as any[]).map(r => docRef(docs.summary(r)));
  if (!q) return [...files("AND d.kind = 'note' ORDER BY d.modified_at DESC LIMIT 4"), ...files("AND d.kind != 'note' ORDER BY d.uploaded_at DESC LIMIT 4"),
    ...lib.albums(owner).slice(0, 3).map(albumRef), ...momentsOf(owner).slice(0, 3).map(momentRef)];
  const found: { r: () => NoteRef; s: number }[] = [];
  const add = <T>(list: T[], name: (x: T) => string, ref: (x: T) => NoteRef, weight: number) => {
    found.push(...list.map(x => ({ x, s: fits(name(x), q) })).filter(x => x.s).sort((a, b) => b.s - a.s).slice(0, PER_KIND).map(({ x, s }) => ({ r: () => ref(x), s: s + weight })));
  };
  add(people(owner).named, p => p.name, p => ({ href: `/personen/${p.id}`, kind: "person", title: p.name, sub: count(p.count, "Foto", "Fotos"), ...(p.face != null ? { face: p.face } : {}) }), 0.9);
  add(lib.albums(owner), a => a.name, albumRef, 0.7);
  add(momentsOf(owner), m => `${m.title} ${m.subtitle}`, momentRef, 0.6);
  add(db.query(`SELECT p.id, p.name, count(*) AS n FROM item i JOIN place p ON p.id = i.place_id WHERE i.owner_id = ? AND ${lib.SHOWN} GROUP BY p.id ORDER BY n DESC`).all(owner) as { id: number; name: string; n: number }[],
    p => p.name, p => look(`/orte/${p.id}`, owner)!, 0.5);
  add(seriesOf(owner), s => s.title, seriesRef, 0.3);
  add(db.query("SELECT id, name FROM folder WHERE owner_id = ?").all(owner) as { id: number; name: string }[], f => f.name, f => ({ href: `/ablage/${f.id}`, kind: "ordner", title: f.name, sub: folderSub(f.id) }), 0.4);
  // files by title, the newest first among equals; SQLite cannot fold umlauts, so the titles are compared here
  add(db.query(`SELECT d.id, d.title, d.kind FROM doc d WHERE d.owner_id = ? AND d.deleted_at IS NULL AND ${docs.DOC_TOP} AND d.id != ? ORDER BY d.modified_at DESC`).all(owner, except) as { id: number; title: string; kind: string }[],
    d => d.title, d => look(`/${d.kind === "note" ? "notiz" : "datei"}/${d.id}`, owner)!, 0.8);
  return found.sort((a, b) => b.s - a.s).slice(0, MAX).map(f => { const { of: _, ...r } = f.r() as NoteRef & { of?: number }; return r; });
}

/** The notes of the household that lead to a photo, a file, an album ..., the last changed first. */
export function notesTo(href: string, viewer: number): DocSummary[] {
  return (db.query(`SELECT ${docs.COLS_DOC_SUMMARY} FROM note_ref n JOIN doc d ON d.id = n.doc_id WHERE n.href = ? AND d.deleted_at IS NULL ORDER BY d.modified_at DESC LIMIT 50`).all(href) as any[]).map(r => docs.summary(r, viewer));
}

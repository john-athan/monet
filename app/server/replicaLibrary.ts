// Read one consistent view. The caller pins these immutable originals before publishing the point.
import { db } from "./db";
import { HttpError } from "./util";
import { portableName, RestoreNames } from "./restoreNames";
import type { ReplicaIndex, ReplicaEntry } from "../shared/replicas";

type Folder = { id: number; name: string; parent_id: number | null; created_at: number };
type FileRow = { id: number; folder_id: number | null; bytes: number; sha256: string; orig_path: string; orig_name: string | null; [key: string]: any };
const gone = () => new HttpError(404, "Die Auswahl gibt es nicht mehr.");
// Keep the full original spelling in meta. Restored library paths must also fit
// providers with a 255-byte limit, including a possible collision suffix.
function clean(s:string) {
  const name = portableName(s.normalize("NFC"));
  if (Buffer.byteLength(name) <= 232) return name;
  const ext = name.match(/\.[a-z0-9_+-]{1,24}$/i)?.[0] ?? "";
  let bytes = ext.length, prefix = "";
  for (const c of name) {
    bytes += Buffer.byteLength(c);
    if (bytes > 232) break;
    prefix += c;
  }
  return (prefix.replace(/[. ]+$/,"") || "Datei") + ext;
}

export function libraryIndex(owner: number, space: string, selection: string, pin: (file: FileRow) => void): ReplicaIndex {
  const [type, raw] = selection.split(":"), id = Number(raw);
  if (!["library", "item", "doc", "folder", "album"].includes(type)) throw gone();
  const whole = type === "library";
  const entries: ReplicaEntry[] = [], paths = new Map<number, string[]>(), names = new RestoreNames();
  const path = (parent: string[], original: string) => [...parent,names.choose(parent.join("/"),clean(original))];
  const folders = whole || type === "folder"
    ? db.query("SELECT id,name,parent_id,created_at FROM folder WHERE owner_id = ? ORDER BY id").all(owner) as Folder[] : [];
  const byParent = new Map<number | null, Folder[]>();
  for (const f of folders) {
    if (!byParent.has(f.parent_id)) byParent.set(f.parent_id, []);
    byParent.get(f.parent_id)!.push(f);
  }
  function visit(f: Folder, parent: string[]) {
    if (paths.has(f.id) || parent.length >= 128) throw new HttpError(409, "Ungültige Ordnerstruktur.");
    const p = path(parent, f.name);
    paths.set(f.id, p);
    entries.push({ key: "folder:" + f.id, kind: "folder", path: p, mtime: f.created_at, bytes: 0,
      meta: { id: f.id, name: f.name, parent_id: parent.length ? f.parent_id : null } });
    for (const child of byParent.get(f.id) ?? []) visit(child, p);
  }
  if (whole) {
    for (const f of byParent.get(null) ?? []) visit(f, []);
    if (paths.size !== folders.length) throw new HttpError(409, "Ungültige Ordnerstruktur.");
  }
  if (type === "folder") {
    const f = folders.find(v => v.id === id);
    if (!f) throw gone();
    visit(f, []);
  }
  // Selecting a single photo or file should not materialise the entire library.
  const filter = whole ? "" : type === "folder" ? " AND folder_id IN (SELECT value FROM json_each(?))"
    : type === "album" ? " AND id IN (SELECT item_id FROM album_item WHERE album_id=?)" : " AND id=?";
  const args = whole ? [owner] : [owner,type === "folder" ? JSON.stringify([...paths.keys()]) : id];
  const itemIds = new Set<number>(), docIds = new Set<number>();
  const add = (kind: "item" | "doc" | "version", f: FileRow, parent: string[], name: string, mtime: number) => {
    const { orig_path, bytes, sha256, ...meta } = f;
    if (meta.folder_id && !paths.has(meta.folder_id)) meta.folder_id = null;
    pin(f);
    entries.push({ key: kind + ":" + f.id, kind, path: path(parent, name), mtime, bytes, sha256, meta });
  };
  const root = (f: FileRow) => f.folder_id ? paths.get(f.folder_id) ?? [] : [];
  if (type !== "doc") for (const f of db.query(`SELECT id,folder_id,kind,mime,ext,bytes,sha256,orig_path,orig_name,
      width,height,taken_at,tz_min,taken_src,day,lat,lon,camera,exposure,fnumber,iso,focal,duration_ms,uploaded_at,favorite
      FROM item WHERE owner_id = ? AND deleted_at IS NULL${filter} ORDER BY id`).iterate(...args) as Iterable<FileRow>) {
    add("item", f, root(f), f.orig_name ?? `Foto ${f.id}.${f.ext}`, f.taken_at);
    itemIds.add(f.id);
  }
  if (type !== "item" && type !== "album") for (const f of db.query(`SELECT id,folder_id,kind,format,mime,bytes,sha256,
      orig_path,orig_name,title,modified_at,uploaded_at,recorded,titled,taken_at,taken_src,day,is_text
      FROM doc WHERE owner_id = ? AND deleted_at IS NULL${filter} ORDER BY id`).iterate(...args) as Iterable<FileRow>) {
    add("doc", f, root(f), f.title + "." + f.format, f.modified_at);
    docIds.add(f.id);
  }
  let versions: string[] | undefined;
  if (docIds.size) for (const f of db.query(`SELECT v.id,v.doc_id,v.sha256,v.bytes,v.format,v.mime,v.orig_path,v.saved_at,v.kept_at
    FROM doc_version v JOIN doc d ON d.id = v.doc_id WHERE d.owner_id = ?${type === "doc" ? " AND v.doc_id=?" : ""}
    ORDER BY v.id`).iterate(owner,...(type === "doc" ? [id] : [])) as Iterable<FileRow>) {
    if (!docIds.has(f.doc_id)) continue;
    versions ??= path([], "Versionen");
    add("version", f, [...versions, String(f.doc_id)], `${f.saved_at}-${f.id}.${f.format}`, f.saved_at);
  }
  const albums: NonNullable<ReplicaIndex["albums"]> = [];
  if (whole || type === "album" || itemIds.size) {
    const members = db.query("SELECT item_id FROM album_item WHERE album_id = ? ORDER BY added_at,item_id");
    for (const a of db.query("SELECT id,name,cover_item_id,created_at FROM album WHERE owner_id = ? ORDER BY id").all(owner) as any[]) {
      if (type === "album" && a.id !== id) continue;
      const items = (members.all(a.id) as {item_id: number}[]).map(r => r.item_id).filter(i => itemIds.has(i));
      if (whole || type === "album" || items.length)
        albums.push({ id: a.id, name: a.name, cover: items.includes(a.cover_item_id) ? a.cover_item_id : null, created: a.created_at, items });
    }
  }
  if ((!whole && !entries.length && !albums.length) || (type === "album" && !albums.length)) throw gone();
  return { version: 1, space, selection, label: whole ? "Mediathek" : type === "album" ? albums[0].name : entries[0].path[0], entries, albums };
}

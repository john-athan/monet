// Recordings that are not in the library yet, in this browser's own database (docs/recordings.md, "Nothing is lost"). A
// recording is written there every second while it runs, and stays until the server has it: a closed tab, a crash
// or a train without a connection costs two seconds at most.
export interface Kept {
  id: string;
  /** whose it is: another person signing in on this browser neither sees nor sends it */
  owner: number;
  start: number; ms: number; mime: string; peaks: number[];
  /** thrown away; the undo still holds it for a moment */
  dropped?: boolean;
}
let opened: Promise<IDBDatabase> | null = null;
const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const open = () => opened ??= new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open("monet-aufnahmen", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("rec", { keyPath: "id" });
    r.result.createObjectStore("part", { autoIncrement: true }).createIndex("rec", "rec");
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { opened = null; no(r.error); };
});
async function write(run: (t: IDBTransaction) => void) {
  const t = (await open()).transaction(["rec", "part"], "readwrite");
  run(t);
  await new Promise<void>((ok, no) => { t.oncomplete = () => ok(); t.onabort = t.onerror = () => no(t.error); });
}
/** Saves what is known of a recording, with the next piece of its sound. */
export const keep = (rec: Kept, piece?: Blob) => write(t => {
  t.objectStore("rec").put(rec);
  if (piece?.size) t.objectStore("part").add({ rec: rec.id, piece });
});
export const forget = (id: string) => write(t => {
  t.objectStore("rec").delete(id);
  const c = t.objectStore("part").index("rec").openKeyCursor(IDBKeyRange.only(id));
  c.onsuccess = () => { if (c.result) { t.objectStore("part").delete(c.result.primaryKey); c.result.continue(); } };
});
export const kept = async (): Promise<Kept[]> => (await ask((await open()).transaction("rec").objectStore("rec").getAll())).sort((a: Kept, b: Kept) => b.start - a.start);
/** The sound of a recording, its pieces in the order they were made. */
export async function soundOf(rec: Kept): Promise<Blob> {
  const parts = await ask((await open()).transaction("part").objectStore("part").index("rec").getAll(rec.id)) as { piece: Blob }[];
  return new Blob(parts.map(p => p.piece), { type: rec.mime });
}

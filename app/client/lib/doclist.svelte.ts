// A list of files, paged and searched, kept between visits so going back lands where you were: the wall of notes, the
// recordings. `params` is the query that names them ("kind=note").
import type { DocList, DocSummary } from "../../shared/types";
import { api } from "./api";

export function makeDocList(params: string) {
  const list = $state({ docs: [] as DocSummary[], next: null as string | null, loaded: false, error: "", q: "" });
  let seq = 0, paging = -1;
  const page = (q: string, cursor: string | null) => api<DocList>(`/api/docs?${params}&limit=60${q ? `&q=${encodeURIComponent(q)}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
  function reset() { seq++; Object.assign(list, { docs: [], next: null, loaded: false, error: "", q: "" }); }
  async function load(q = list.q) {
    const my = ++seq;
    // Record the request immediately. Clearing the field while a search is pending starts a fresh request.
    if (q !== list.q) Object.assign(list, { docs: [], next: null, loaded: false, q });
    list.error = "";
    try {
      const r = await page(q, null);
      if (my !== seq) return;
      if (list.docs.length > r.docs.length && r.next) {
        const have = new Set(r.docs.map(d => d.id));
        list.docs = [...r.docs, ...list.docs.filter(d => !have.has(d.id)).slice(0, list.docs.length - r.docs.length)];
      } else {
        list.docs = r.docs; list.next = r.next;
      }
    } catch (e: any) { if (my === seq) list.error = e.message; }
    finally { if (my === seq) list.loaded = true; }
  }
  async function more() {
    if (paging === seq || !list.next) return;
    const my = paging = seq;
    try {
      const r = await page(list.q, list.next);
      if (my !== seq) return;
      const have = new Set(list.docs.map(d => d.id));
      list.docs = [...list.docs, ...r.docs.filter(d => !have.has(d.id))]; list.next = r.next;
    } catch (e: any) { if (my === seq) list.error = e.message; }
    finally { if (paging === my) paging = -1; }
  }
  return { list, reset, load, more };
}

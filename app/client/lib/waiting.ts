// Photos the phone has and the server does not, sorted into the timeline (docs/phone.md). Pure, tested in
// tests/client-waiting.test.ts; the messages come in through lib/phone.svelte.ts.
import type { ItemSummary, TimelineDay } from "../../shared/types";

/** A photo in the timeline that exists only on this phone: it has a picture of its own instead of a page. */
export type Waiting = ItemSummary & { local: string };
export const isWaiting = (i: ItemSummary): i is Waiting => "local" in i;

export type Why = "wifi" | "power" | "running" | "";
export const WHY: Record<Why, string> = {
  wifi: "Noch nicht gesichert, wartet auf WLAN", power: "Noch nicht gesichert, wartet auf Strom",
  running: "Wird gerade gesichert", "": "Noch nicht gesichert",
};

/** The browser signs the app's messages with our host under a scheme no web page can have. */
export const fromApp = (origin: string, host: string) => origin === `android-app://${host}`;

/** What the app says: the ids that wait and why, or one of their pictures. Anything else is null. */
export type Told = { ids: number[]; why: Why } | { photo: Waiting };
export function read(data: unknown): Told | null {
  if (typeof data !== "string" || !data.startsWith("{")) return null;
  let m: any; try { m = JSON.parse(data); } catch { return null; }
  if (Array.isArray(m.ids)) return { ids: m.ids.map(Number).filter(Number.isFinite), why: Object.hasOwn(WHY, m.why) ? m.why : "" };
  const src = String(m.src ?? "");
  if (!Number.isFinite(m.id) || !Number.isFinite(m.at) || !(m.w > 0) || !(m.h > 0) || !/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(src)) return null;
  return { photo: { id: keyOf(m.id), kind: m.video ? "video" : "photo", w: m.w, h: m.h, color: "transparent", takenAt: m.at, favorite: false, local: src } };
}
/** The phone counts its photos from 1 as the server does: far below zero they never meet (files take the small negatives). */
export const keyOf = (id: number) => -1e12 - id;

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const words = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long" });
const wordsYear = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
/** The server's day titles (server/util.ts), for a day it does not know yet. */
function title(d: Date, now: Date): string {
  if (iso(d) === iso(now)) return "Heute";
  if (iso(d) === iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "Gestern";
  return (d.getFullYear() === now.getFullYear() ? words : wordsYear).format(d);
}

/** Puts the waiting photos where they belong. One whose real photo is already there is left out: both carry the same
 *  second, so the switch needs no word from the app, which Android may have ended meanwhile. `more`: older days are not
 *  loaded yet, and a photo from there waits until they are. */
export function merge<D extends TimelineDay>(days: D[], waiting: Waiting[], more: boolean, now = new Date()): D[] {
  if (!waiting.length) return days;
  const there = new Set<string>(), sec = (i: ItemSummary) => Math.floor(i.takenAt / 1000);
  for (const d of days) for (const i of d.items) there.add(i.kind + sec(i));
  const out = new Map<string, D>(days.map(d => [d.date, d])), oldest = days.at(-1)?.date;
  for (const w of waiting) {
    if (there.has(w.kind + sec(w)) || there.has(w.kind + (sec(w) - 1)) || there.has(w.kind + (sec(w) + 1))) continue;
    const at = new Date(w.takenAt), date = iso(at);
    if (more && oldest && date < oldest) continue;
    const day = out.get(date) ?? { date, title: title(at, now), place: null, sign: "", signNight: "", items: [], docs: [] } as unknown as D;
    const k = day.items.findIndex(i => i.takenAt < w.takenAt);
    out.set(date, { ...day, items: k < 0 ? [...day.items, w] : [...day.items.slice(0, k), w, ...day.items.slice(k)] });
  }
  return [...out.values()].sort((a, b) => a.date < b.date ? 1 : -1);
}

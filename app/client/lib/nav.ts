// The rooms of Giverny: each section has its colour. Dinge got the violet of the water lilies at dusk.
export const SECTIONS = [
  { key: "fotos", path: "/", label: "Mediathek", room: "--teich" },
  { key: "personen", path: "/personen", label: "Personen", room: "--esszimmer" },
  { key: "dinge", path: "/dinge", label: "Dinge", room: "--seerosen" },
  { key: "orte", path: "/orte", label: "Orte", room: "--garten" },
  { key: "alben", path: "/alben", label: "Alben", room: "--atelier" },
] as const;
/** The files beside the photos: the notes, one tree (Ablage) and five lists, each with its room and icon. */
export const FILES = [
  { key: "notizen", path: "/notizen", label: "Notizen", room: "--atelier", icon: "notiz" },
  { key: "ablage", path: "/ablage", label: "Ablage", room: "--water", icon: "ablage" },
  { key: "dokumente", path: "/dokumente", label: "Dokumente", room: "--esszimmer", icon: "dokumente" },
  { key: "tabellen", path: "/tabellen", label: "Tabellen", room: "--garten", icon: "tabellen" },
  { key: "praesentationen", path: "/praesentationen", label: "Präsentationen", room: "--seerosen", icon: "praesentationen" },
  { key: "buecher", path: "/buecher", label: "Bücher", room: "--atelier", icon: "buecher" },
  { key: "audio", path: "/audio", label: "Audio", room: "--teich", icon: "audio" },
] as const;
export type FileKey = (typeof FILES)[number]["key"];
export type SectionKey = (typeof SECTIONS)[number]["key"] | "ablage";
/** The phone's bar: a note is one tap away. Dinge has no tab there, it is the second tab of the page Personen. */
export const PHONE = [SECTIONS[0], SECTIONS[1], FILES[0], SECTIONS[3], SECTIONS[4], FILES[1]];
export function phoneTabOf(path: string): (typeof PHONE)[number]["key"] {
  const s = sectionOf(path);
  return s === "dinge" ? "personen" : s === "ablage" && /^\/notiz(en)?(\/|$)/.test(path) ? "notizen" : s;
}
/** The recordings, a tab of Audio with an address of its own. */
export const RECORDINGS = "/audio/aufnahmen";
/** Which of the file pages a path is (the Ablage owns its folders, Audio its recordings), null for anything else. */
export function fileOf(path: string): FileKey | null {
  return FILES.find(f => path === f.path || ((f.key === "ablage" || f.key === "audio") && path.startsWith(f.path + "/")))?.key ?? null;
}
export function sectionOf(path: string): SectionKey {
  if (path.startsWith("/personen")) return "personen";
  if (path.startsWith("/dinge")) return "dinge";
  if (path.startsWith("/orte")) return "orte";
  if (path.startsWith("/alben") || path.startsWith("/serie")) return "alben";
  if (/^\/(notizen|notiz|ablage|dokumente|tabellen|praesentationen|buecher|audio|datei)(\/|$)/.test(path)) return "ablage";
  return "fotos";
}

/** Keep the search and any other filters intact when expanding or folding a file stack. */
export function stackQuery(query: string, id: number | null): string {
  const params = new URLSearchParams(query);
  if (id == null) params.delete("stapel");
  else params.set("stapel", String(id));
  return params.toString();
}

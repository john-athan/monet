// The API shapes of Monet. The server returns exactly these; the client imports them as types only.
// Contract: docs/spec.md. Where this file adds to the spec, docs/backend.md says so.
import type { AccountDevice } from "./accounts";
import type { NoteLine } from "./note";

export type ItemKind = "photo" | "video";
export type TakenSrc = "exif" | "name" | "sidecar" | "mtime" | "upload";
export type Source = "web" | "android" | "mac" | "takeout" | "restore";

export interface ItemSummary {
  id: number; kind: ItemKind; w: number; h: number;
  /** '#rrggbb', the mean colour of the picture, for the placeholder while the thumbnail loads */
  color: string;
  /** ms since epoch, UTC */
  takenAt: number;
  durationMs?: number;
  /** present on the shown (rank 1) item of a burst */
  burst?: { count: number };
  favorite: boolean;
  /** set when the photo belongs to another person than the library being looked at (a search over the household) */
  owner?: number;
}

export interface ItemDetail extends Omit<ItemSummary, "burst" | "owner"> {
  /** whose photo this is; only they can change it */
  owner: number;
  sha256: string; mime: string; bytes: number; origName: string | null; source: Source; takenSrc: TakenSrc;
  tzMin: number | null; uploadedAt: number;
  exif: { camera: string | null; exposure: string | null; fnumber: number | null; iso: number | null; focal: number | null; lat: number | null; lon: number | null };
  place: { name: string; admin1: string | null; country: string } | null;
  faces: { id: number; x: number; y: number; w: number; h: number; personId: number | null; name: string | null }[];
  /** every live item of the burst this one belongs to, best first (empty when it is in none) */
  burst: { id: number }[];
  labels: { label: string; score: number }[];
  /** the notes this photo stands in (docs/notes.md) */
  notes: DocSummary[];
  ocr: string | null;
  /** what is said in a video, once the Mac has transcribed it (docs/together.md) */
  transcript: Transcript | null;
  backup: { original: true; secondCopyAt: number | null; verifiedAt?: number | null };
  deletedAt: number | null;
}

export interface TimelineDay {
  /** local calendar day, YYYY-MM-DD */
  date: string;
  /** "Heute", "Gestern", "Sonntag, 16. November", "Samstag, 14. Februar 2015" */
  title: string;
  place: string | null;
  /** the day's accent colour, 4.5:1 on #EEF2EA */
  sign: string;
  /** the same hue for the night theme, 4.5:1 on #1C2049 */
  signNight: string;
  items: ItemSummary[];
  /** the files of the day by their own date (docs/together.md); one per stack, its top */
  docs: DocSummary[];
}
export interface Timeline { days: TimelineDay[]; next: string | null }
export interface Band { months: { ym: string; n: number; colors: string[] }[] }

export interface SeriesOut { key: string; title: string; subtitle: string; items: { id: number; year: number }[] }

export interface PeopleOut {
  named: { id: number; name: string; count: number; face: number | null }[];
  unnamed: { id: number; count: number; faces: number[]; last: { date: string; place: string | null } }[];
  suggestions: { named: number; unnamed: number; count: number }[];
}

export type ChipKind = "person" | "date" | "place" | "content" | "text";
/** value: person -> person id; place -> place id; content/text -> the words;
 *  date -> 'y:2019' | 'm:8' | 's:sommer|winter|fruehling|herbst' | 'r:12-20..12-26' (several date chips are ANDed) */
export interface Chip { kind: ChipKind; label: string; value: string }
export interface ParseOut { chips: Chip[]; rest: string }
/** everyone: search the whole household, not only the library being looked at */
export interface SearchIn { chips: Chip[]; vec?: string; sort?: "best" | "date"; limit?: number; offset?: number; everyone?: boolean; /** also lay the page out as timeline days, newest first */ days?: boolean }
export interface SearchOut { total: number; items: ItemSummary[]; relaxed: { label: string; count: number; drop?: string } | null; /** files whose title or text match the words (docs/files.md) */ docs: DocSummary[];
  /** with `days`: this page's photos and the files of the same stretch, as timeline days */ days?: TimelineDay[];
  /** with `days`, on the first page: the band over all hits */ band?: Band["months"] }

/** What the image model recognised: one label, how many shown photos carry it, and the photo that carries it most clearly. */
export interface ThingOut { label: string; count: number; item: number | null; /** files that carry the label (docs/together.md) */ docs: number; /** the file that carries it most clearly, when no photo does */ doc?: number }
export interface PlaceOut { id: number; name: string; country: string; count: number; item: number; lat: number; lon: number; colors: string[] }
/** Geotagged shown photos as parallel arrays. */
export interface MapOut { ids: number[]; lat: number[]; lon: number[]; color: string[] }
export interface AlbumOut { id: number; name: string; count: number; cover: number | null }
export interface AlbumDetail extends AlbumOut { items: ItemSummary[]; /** the notes that lead to it */ notes: DocSummary[] }

export interface PendingItem { id: number; kind: ItemKind; needs: ("clip" | "faces" | "ocr")[] }
export interface IndexFace { x: number; y: number; w: number; h: number; landmarks: number[]; score: number; quality: number; vec: string }
export interface IndexIn { model: string; clip?: string; faces?: IndexFace[]; ocr?: string }

export interface Status {
  items: number; videos: number; bytes: number;
  stages: Record<"thumbs" | "clip" | "faces" | "ocr" | "labels", { done: number; total: number }>;
  /** files with vectors for the search, and videos and recordings with a transcript (docs/together.md) */
  files: { done: number; total: number };
  speech: { done: number; total: number };
  devices: number; lastUpload: number | null;
  /** the style of this library (owner.theme): the Android and Mac apps wear it from shared/styles.ts */
  theme: Theme;
  /** originals the Mac confirmed as copied (POST /api/export/ack): how many, and when the last one was */
  secondCopy: { n: number; last: number | null };
  verifiedCopy?: { n: number; last: number | null };
  /** files in the library, and how many of them are still being rendered */
  docs: { n: number; pending: number };
}
export interface ExportRow { id: number; sha256: string; ext: string; bytes: number; takenAt: number }

/** a photo or video answers with item, a document with doc (docs/files.md) */
export type UploadDone = { item: ItemSummary; duplicate: boolean } | { doc: DocSummary; duplicate: boolean };
/** Accounts, passkeys, sessions and links are the accounts module's shapes (shared/accounts.ts); a device adds what Monet counts. */
export type DeviceOut = AccountDevice & { kind: "android" | "mac"; uploads: number; lastUpload: number | null };

/** The look of a library. Monet is the default; every person picks their own, and whoever looks at their photos sees it. */
export type Theme = "monet" | "ernst" | "magritte";
/** The four lights of the day the app is painted in; client/lib/light.ts picks one from the clock. */
export type Light = "morgen" | "mittag" | "abend" | "nacht";
/** joined: has a passkey (false while the invite is open) */
export interface Member { id: number; name: string; theme: Theme; count: number; cover: number | null; joined: boolean }
export interface HouseholdOut { me: number; members: Member[] }

/* ---------- files: documents, sheets, slides and the folders that hold everything (docs/files.md) ---------- */
/** doc: text documents and most PDFs; sheet: spreadsheets and CSV; slides: presentations and landscape PDFs;
 *  book: EPUB; audio: music and recordings; note: a note written here (docs/notes.md); other: any other file, kept and offered for download (or read as text) */
export type DocKind = "doc" | "sheet" | "slides" | "book" | "audio" | "note" | "other";
/** pending: the original is stored, the pages are still being made; failed: only the original can be downloaded */
export type DocState = "pending" | "ok" | "failed";
export interface DocSummary {
  id: number; kind: DocKind;
  /** the file name without its extension; can be renamed */
  title: string;
  /** lower case extension of the original: 'docx', 'pdf', 'csv', 'key' ... */
  format: string;
  bytes: number;
  /** pages or slides (null until rendered, and for sheets) */
  pages: number | null;
  /** size of the first page or the cover, any unit; only the ratio counts (0 until rendered) */
  w: number; h: number;
  /** ms UTC: the file's own modification time as the client sent it, else the upload time */
  modifiedAt: number;
  /** ms UTC: when the file was made, from its metadata, name or text (docs/together.md, "Dates"); modifiedAt until known */
  takenAt: number;
  /** present on the top file of a stack of near-identical files */
  stack?: { count: number };
  state: DocState;
  folderId: number | null;
  /** set when the file belongs to another person than the library being looked at */
  owner?: number;
  /** book: the author; audio: the artist (from the file's own tags) */
  by?: string;
  /** audio only, from the tags */
  album?: string; track?: number; durationMs?: number;
  /** other only: the file reads as text, the viewer shows it as such */
  text?: boolean;
  /** note only: what its card shows */
  note?: NotePeek;
  /** set on a recording made in Monet (docs/recordings.md); always kind 'audio' */
  rec?: RecPeek;
}
/** What the card of a recording shows beside its title. */
export interface RecPeek {
  /** false: nobody gave it a title, `title` is its first words (or its time, while there are none) */
  titled: boolean;
  /** its loudness over time, 0 to 99; empty until it is rendered */
  peaks: number[];
  /** the first words after the title */
  words: string;
  /** 'wait': the Mac has not listened yet; 'none': nobody speaks, or it cannot be understood */
  heard: "wait" | "ok" | "none";
}
/** PATCH /api/docs/:id. title null: a recording takes its first words again. recorded: into or out of the recordings. */
export interface DocPatch { title?: string | null; recorded?: boolean }
/* ---------- notes (docs/notes.md) ---------- */
export interface NotePeek {
  /** false: nobody gave it a title, `title` is its first words */
  titled: boolean;
  /** its first lines; more: how many follow */
  lines: NoteLine[]; more: number;
  /** ticked boxes and all of them */
  done: number; total: number;
  /** its first photos, with the proportions and the colour to hold their place */
  photos: { id: number; w: number; h: number; color: string }[];
  /** three colours of its photos, like a month of the band; empty without photos */
  colors: string[];
}
export type RefKind = "foto" | "datei" | "notiz" | "person" | "ort" | "album" | "moment" | "serie" | "ordner" | "suche";
/** Something in Monet a note leads to, as it is called now. */
export interface NoteRef {
  href: string; kind: RefKind; title: string; sub: string;
  /** whose it is, when it is another person's than the reader's */
  owner?: number;
  /** it was deleted, or never was there */
  gone?: true;
  /** foto: the photo; album, moment, serie, ort: the picture that stands for it */
  item?: ItemSummary;
  /** person: the face */
  face?: number;
  /** datei, notiz */
  doc?: DocSummary;
}
export interface NoteOut { doc: DocDetail; md: string; refs: NoteRef[]; /** the notes that lead to this one */ from: DocSummary[] }
/** PUT /api/notes/:id. mtime: `doc.modifiedAt` of the content this one goes on from; a newer one on the server is a 409 with
 *  `conflict`, unless `force`, which keeps it as a version. title null: the first words. Either may be left out. */
export interface NoteSave { mtime: number; md?: string; title?: string | null; force?: boolean }
export interface NoteSaved { mtime: number; title: string; versions: number }
/** an EPUB: the reading order and the table of contents; href is a path inside the book, served at /media/doc/:id/book/<href> */
export interface BookOut { spine: { href: string; title: string | null }[]; toc: { title: string; href: string; depth: number }[] }
/** One folder inside a zip (docs/files.md, "Archives"). `chain` names a zip within the zip. */
export interface ArchiveOut {
  path: string; crumbs: { chain: string; name: string }[];
  /** the whole archive: its files and their size */
  total: number; totalBytes: number;
  folders: { name: string; files: number; bytes: number }[];
  files: { i: number; name: string; bytes: number; at: number; zip?: boolean; /** behind a password, or packed in a way Monet does not read */ locked?: boolean }[];
  /** files of this folder that are not listed */
  more: number;
}
export interface DocDetail extends Omit<DocSummary, "owner"> {
  owner: number; sha256: string; mime: string; origName: string | null; uploadedAt: number;
  /** why rendering failed, in German, when state is 'failed' */
  error: string | null;
  /** the folders from the top down to the one holding the file (empty: at the top of the Ablage) */
  path: { id: number; name: string }[];
  /** sheets only: name, number of rows and columns of every sheet, in order */
  sheets: { name: string; rows: number; cols: number; truncated: boolean }[];
  deletedAt: number | null;
  /** audio: what is said, once transcribed */
  transcript: Transcript | null;
  labels: string[];
  /** the named people and the places of the library this file mentions */
  links: { kind: "person" | "place"; id: number; name: string }[];
  /** the browser's editor can change it (docx, xlsx, csv, text, Markdown, PDF): /bearbeiten/<id> */
  editable: boolean;
  /** how many earlier contents it keeps (docs/files.md, "Versions") */
  versions: number;
  /** the notes that lead to it (docs/notes.md) */
  notes: DocSummary[];
}
/** One content a file had or has (docs/files.md, "Versions"). id 0 is the current one. */
export interface DocVersion { id: number; savedAt: number; bytes: number; source: string | null; current: boolean }
export interface DocVersions { versions: DocVersion[] }
/** POST /api/docs/new: an empty file of `format` in a folder of your own (null: the top of the Ablage) */
export interface NewDocIn { format: "docx" | "xlsx" | "pptx" | "md" | "csv" | "txt"; folderId: number | null }
export interface DocList { docs: DocSummary[]; next: string | null }
/** a window of one sheet: rows[from .. from + rows.length), each row padded to the sheet's cols */
export interface SheetRows { from: number; rows: string[][] }
export interface FolderSummary { id: number; name: string; /** files and photos directly inside, plus subfolders */ count: number; /** up to 4 covers to paint the folder with */ peek: ({ doc: number } | { item: number })[] }
export interface FolderOut {
  /** null: the top of the Ablage */
  id: number | null; name: string;
  path: { id: number; name: string }[];
  folders: FolderSummary[];
  docs: DocSummary[];
  items: ItemSummary[];
}
export interface MoveIn { into: number | null; docs?: number[]; items?: number[]; folders?: number[] }

/* ---------- everything together (docs/together.md) ---------- */
/** what is said in a recording or a video: segments with start and end in ms */
export interface Transcript { lang: string | null; segments: { s: number; e: number; t: string }[] }
/** a stretch of days away from home, or a big day at home, with the files that belong to it */
export interface MomentSummary { key: string; title: string; subtitle: string; start: string; end: string; count: number; docs: number; cover: number[] }
/** Where a text stands in a file: a page and the boxes of its words (fractions of the page), or a sheet's cell.
 *  none: the file has no text positions (yet) */
export type FindHit = { page: number; boxes: [number, number, number, number][] } | { sheet: number; row: number; col: number };
export interface FindOut { hits: FindHit[]; more: boolean; none?: boolean }
export interface MomentOut extends MomentSummary { items: ItemSummary[]; files: DocSummary[] }

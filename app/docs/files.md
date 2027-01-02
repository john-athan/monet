# Files: documents, sheets, slides and the Ablage

Monet keeps more than photos: documents, spreadsheets and presentations in the common formats, for viewing and
organising, nothing is edited in the browser. Everything lives in one tree of folders, the **Ablage** (German Google
Drive calls its root "Meine Ablage"). Photos keep their feed exactly as it is; files get three views of their own
(Dokumente, Tabellen, Präsentationen) and a viewer. The shapes are in `shared/types.ts` (section "files"), the schema
is the last migration in `server/db.ts`. Everything in `docs/spec.md` (owner scoping, household reading, soft delete,
same-origin, no new packages, no long dashes, German du-form) applies unchanged.

## Formats

| Kind | Formats (extension of the original) | How it is shown |
|---|---|---|
| `doc` | pdf (portrait), docx, doc, odt, rtf, pages, txt, md, tex, eml, emlx, msg, oft | pages as images, top to bottom; txt, md and tex also as their own text, a mail as a mail (docs/viewer.md, "Mails") |
| `sheet` | xlsx, xlsm, xls, ods, numbers, csv, tsv | a grid of cell values, one tab per sheet |
| `slides` | pptx, ppt, odp, key, pdf whose first page is landscape | one slide large, all slides as a strip |
| `book` | epub | the book's own pages, chapter by chapter, with its table of contents |
| `audio` | mp3, m4a, m4b, aac, ogg, oga, opus, flac, wav | a player; the track keeps playing while you browse |
| `note` | made in Monet, Markdown | its own page to write on: docs/notes.md |
| `other` | everything else that is not a photo or a video | text files (no NUL, valid UTF-8) as text, the rest as a download |

A PDF is `slides` when its first page is wider than tall, else `doc`.

**Sniffing** (`server/docsniff.ts`, pure, imports no database): the bytes decide the family, the name only picks
within it. Photos and videos are sniffed first and keep their pipeline. Whatever is neither a photo, a video nor
one of the formats above is stored as `other` (no 415 any more), with `is_text` set when the first 64 KiB hold no
NUL and decode as UTF-8; its format is the lower case extension of the name (`bin` without one).

- EPUB: zip with an entry `mimetype` whose stored content is `application/epub+zip` (also accepted: a zip with
  `META-INF/container.xml` and a name ending in .epub).
- Audio: `ID3`, or an MPEG frame sync (0xFFE. in the first two bytes) with an .mp3 name; `fLaC`; `OggS` (ogg, oga,
  opus by name, default ogg); `RIFF....WAVE`; `ftyp` with brand `M4A `, `M4B ` or `M4P ` (checked before the video
  rule, which takes every other ftyp).

- Mails: an OLE file named .msg or .oft; eml and emlx when they begin with mail headers.
- `%PDF-` -> pdf. `{\rtf` -> rtf.
- `PK\x03\x04` (zip): read the central directory at the end of the file. `word/` -> docx, `xl/` -> xlsx/xlsm (by
  name, default xlsx), `ppt/` -> pptx, an entry `mimetype` whose stored content starts with
  `application/vnd.oasis.opendocument.text|spreadsheet|presentation` -> odt/ods/odp, `Index/Document.iwa` or
  `index.xml` -> key/pages/numbers by the name's extension (refused without one of those three). Any other zip: refused.
- `D0 CF 11 E0 A1 B1 1A E1` (OLE): doc, xls or ppt by the name's extension; other names refused.
- Text: no NUL byte in the first 64 KiB and the name ends in txt, md, markdown, tex, csv or tsv. Decoded as UTF-8
  (BOM stripped); if that is not valid UTF-8, as windows-1252.

At the first chunk only the head is known: `putChunk` accepts a doc candidate (`%PDF`, `{\rtf`, `PK`, OLE, or
text by name with no NUL in the head) and decides finally in `finish`, where the whole file is there.

## Storage

- Original: `$MONET_ORIGINALS/docs/<yyyy>/<mm>/<sha256>.<format>` (month of the upload). Never modified.
- Derived, under `$MONET_DATA/d/<sha[0:2]>/<sha>`:
  - `<sha>.pdf`: the PDF every non-PDF document and presentation is converted to (a PDF original is used as it is)
  - `<sha>-c.webp`: the cover, 480 px wide (sheets: a grid of the first cells drawn as SVG and rendered by libvips)
  - `<sha>-p<n>.webp`: page n (1-based) 1600 px wide, `<sha>-t<n>.webp` 320 px wide; made when first asked for
  - `<sha>-s<i>.json`: sheet i (0-based) as JSON `string[][]`, every row padded to the sheet's column count
  - `<sha>-e<p>-<w>.webp`: page p (0-based) of a PDF for the browser's editor, w rounded up to 200 (at most 2400)
- Delete is a soft delete (`deleted_at`), purged after 30 days with its derived files and its versions, like items.
- One owner may hold the same bytes in several files (a duplicate, two empty notes): `(owner_id, sha256)` is indexed,
  not unique. An upload still finds the file it already has by that pair. An original or a derived file goes only when
  no file and no version points at it any more.

## Versions

A file's row is its current content. Saving a new content (the editor, a restore) keeps the one before as a row of
`doc_version(doc_id, sha256, format, mime, bytes, orig_path, saved_at, source)`: its original stays where it was,
`saved_at` is when it became the current one. The row then points at the new original, `modified_at` is the save, and
the file is rendered again like a new upload (text, pages, vectors and words of the old content are dropped; a render
that was running for the old content does not write its result, server/docs.ts checks the hash).

| Rule | Why |
|---|---|
| A save names the size and `modified_at` it started from; a file changed since is a 409 `conflict` | two tabs or devices never overwrite each other unseen |
| The new bytes must sniff as the file's own format | an editor never turns a sheet into something else |
| The same bytes again make no version | ⌘S on an unchanged file is not history |
| A restore keeps the current content as a version first | nothing is lost by going back |
| All versions of the last 30 days stay; older ones only the last of each month (every 6 hours, `pruneVersions`) | the laptop's disk is shared and no disk will be bought |

## New files

"Neu" makes an empty file (`viewer/edit/blank.ts`, shared by the server and the viewer): docx (one empty paragraph,
styles for title, headings and quote), xlsx (one sheet "Tabelle1"), pptx (one empty 16:9 slide with title and text),
md, csv and txt (one line break: an empty file is no file to the sniffing). The name is "Neues Dokument", "Neue
Tabelle", "Neue Präsentation", "Neue Notiz", "Neuer Text", then " 2", " 3" for the first one the folder does not have.
A docx, xlsx or pptx carries the moment it was made in docProps/core.xml.

Where: the Ablage ("Neu": Dokument, Tabelle, Präsentation, Notiz, into the folder on screen), and the lists Dokumente,
Tabellen and Präsentationen ("Neu": their kind, at the top of the Ablage), only in your own library. A new file opens
in the editor, a note on its own page (docs/notes.md); a presentation opens on its page, since Monet shows slides but does not edit them.

## Editing in the browser

`/bearbeiten/<id>` is the viewer of docs/viewer.md, the same viewer.html the apps carry (build.ts writes it to
`dist/viewer.html`), served with its own policy: `script-src` is the hash of its one inline script. Without
`platform=web` the server redirects to `?platform=web&base=/api/edit/<id>&style=<your style>&back=<path>`; `back`
(a path of this site, else `/datei/<id>`) is where closing goes. The page speaks the bridge protocol under `base`:

| Request | Answer |
|---|---|
| `GET /api/edit/<id>/row` | the files of `<id>`'s folder the editor opens (docx, xlsx, xlsm, csv, tsv, text, Markdown, PDF), Finder's order, at most 200 (the opened one and the newest others). `i` is the file's id. `w` true for your own files. `folder`: the folder's name, "Ablage" at the top. |
| `GET /api/edit/<id>/f/<i>?o=&l=` | the current original's bytes |
| `GET /api/edit/<id>/f/<i>/thumb` | the cover, 404 before the render |
| `GET /api/edit/<id>/f/<i>/pdf`, `/pdf/<p>?w=` | page sizes in points (pdfinfo), page images from the original (not from the render, which may still be running) |
| `POST /api/edit/<id>/w/<i>?size=&mtime=[&copy=<name>]` | a save (Versions), or with `copy` a new file next to it (your own top level when it is someone else's); the copy's bytes must be what its extension says |
| `POST /api/edit/<id>/act/<name>?i=` | `rename` (the extension stays the format), `duplicate`, `trash` (soft delete), `edit` (answers the download url); `ready`, `shown` ok; the rest `{ok:false}` |

Actions are POST on the web (the server refuses state changes by GET and from another origin). A refusal is
`{ok:false, message[, conflict]}` with status 200, as the bridge expects. Saves are limited by the server's request
size (40 MiB).

## Archives

A zip that is none of the formats above stays `kind = 'other'`, `format = 'zip'`. Its page lists what is inside, one
folder at a time (client/components/ArchiveView.svelte; the place is in the address: `?in=` the zip within the zip,
`?pfad=` the folder). A file opens in the viewer page, `/bearbeiten/archiv/<id>/<chain>/<i>`, with the read-only
bridge of server/archive.ts under `/api/archiv/<id>/<chain>/<i>`. `<chain>` is `r`, or `r-12-5` for a zip in a zip (up to
5 deep); `<i>` is the entry's number in the directory.

| Rule | Why |
|---|---|
| Nothing is unpacked ahead; a file is inflated when it is opened, into `$MONET_DATA/ar/`, under a name made of the archive's hash and the entry's number | an archive can hold a million files, and a name like `../../x` never becomes a path |
| The cache keeps 4 GB (`MONET_ARCHIVE_CACHE`) and nothing for more than 7 days unseen | the disk is shared; everything in it can be made again |
| An entry that inflates to more than its directory says is dropped, as is one the disk has no room for | a zip bomb |
| Over 2 GB: listed, only downloaded. Behind a password: listed only | the first would fill the cache, the second cannot be read |
| A name more than 64 folders deep is left out | each level keeps its whole path: thousands of them would take the memory |
| `__MACOSX`, `._*`, `.DS_Store`, `Thumbs.db` are left out | packers put them there, people did not |
| Names are UTF-8, else code page 437 | what old Windows packers wrote |
| The row names the kind of each file (`k`): by its name, else text when its first bytes are; office files the viewer has no reader for come as a PDF by LibreOffice | "Makefile" and "main.tex" are read, a pptx is shown |
| Nothing can be changed: the row says `ro`, a write is answered `{ok:false}` | a changed file would mean writing the archive again |

## Rendering (server/docs.ts)

The upload answers as soon as the original is stored and the row is in (`state = 'pending'`). Rendering runs
afterwards in its own queue, one file at a time and never at the same time as a photo ingest is waiting
(it uses `ingest.enqueue`), so the photo pipeline keeps its pace. The startup sweep renders rows still `pending`.

1. Documents, slides and text (everything but pdf and the sheets): `soffice --headless --norestore
   -env:UserInstallation=file://$MONET_DATA/lo --convert-to pdf --outdir <work dir> <sha>.<format>`, timeout 180 s.
   Sheets are not converted to PDF. A mail (up to 100 MB) is handed over as its head and its words, never as its HTML,
   which would make soffice fetch the pictures it names; `by` is the sender, the date is the day it was sent. Mails
   stored as `other` before Monet read them become `doc` in the startup sweep.
2. Sheets (xlsx, xlsm, xls, ods, numbers) are read by Monet itself (`server/office/`), in a process of its own
   (`monet sheets-read <format> <file> <dir>`, timeout 180 s) that writes one CSV per sheet. Every cell is the text it
   shows: the results of formulas as xlsx, ods and Numbers files store them, written as LibreOffice wrote them
   into CSV (`server/office/shown.ts`): the number as stored, without the cell's currency sign or grouping; percentages,
   dates and times recognised from the format; in the language of the server (`LC_ALL`, `LC_CTYPE`, `LANG`: German with
   `de_`, else English). What Monet
   does not compute or read goes to soffice instead (`--convert-to csv`): a formula saved without its result (xlsx, ods), an xls with any formula (the stored result can be a wrong
   one), an iWork
   '09 Numbers file, anything the reader fails on. A Numbers sheet with several tables is
   one tab per table ("Sheet, Table"). No charts. csv and tsv are parsed
   in Bun directly (delimiter: tab for tsv, else the most frequent of `,` `;` tab in the first line). At most 100 000
   rows and 200 columns per sheet are kept (`truncated` says when more were there); trailing empty rows and columns
   are dropped.

   Bounds: a zip of at most 20 000 entries and 1 GiB inflated, every part is checked against the size its directory claims; an xls of
   at most 64 MB; at most 256 MB of decoded Numbers data.
3. `pages` from `vipsheader -f n-pages`, `width`/`height` of page 1 from `vipsheader` (sheets: w 4, h 3).
4. Cover with `vipsthumbnail '<pdf>[page=0]' -s 480x` (sheets: the SVG grid).
5. Text for search: `pdftotext -l 200 -enc UTF-8 <pdf> -` (sheets: the cells joined by spaces; text files: their
   text), at most 512 KiB, into `doc.text` and `doc_fts(title, text, labels, extra)` (labels and transcript:
   `docs/together.md`).
   After a render the file gets its date, links, stack and a new turn in the darkroom (`docs/together.md`).
6. `state = 'ok'`. Any step failing: `state = 'failed'`, `error` a German sentence ("Diese Datei konnte nicht
   aufbereitet werden."), the original stays downloadable. The kind of a PDF is fixed after step 3.

Sheets are stored as NDJSON, one row per line, `<sha>-s<i>.ndjson`, with `<sha>-s<i>.idx`: the byte offset of
every 256th row as little-endian float64. A window is read from disk by seeking, never by parsing the whole sheet,
so caps are 1 000 000 rows and 200 columns per sheet. Sheets made before this (`-s<i>.json`) are rendered again at
start.

soffice is `$MONET_SOFFICE` (default `soffice`). On the server that is a LibreOffice 26.8 unpacked for Monet alone
under `/opt/monet-libreoffice` (deploy/setup.sh, pinned by sha256), the only LibreOffice Monet asks for: the
distribution's 24.2 is behind on current iWork and Office files, and a desktop LibreOffice on the machine stays as it
is. When it cannot open a Pages or Keynote file, Monet shows the preview picture saved inside it as its one page and
takes the words from the file itself; without a picture the file is `failed`.

**Books** (EPUB): `META-INF/container.xml` names the OPF; its spine is the reading order, the table of contents
comes from the EPUB 3 nav document or else the NCX. Stored as JSON in `doc.book`. `pages` = spine length; `by` =
dc:creator; cover = the manifest item with `properties="cover-image"` or `<meta name="cover">`, 480 px wide (none:
no cover, the client draws the title). Text for search: the spine's documents with tags stripped, 512 KiB at most.
`GET /media/doc/:id/book/<path>` serves one entry of the zip, read and inflated on request (`Bun.inflateSync` for
deflate), with the type by extension. HTML and XHTML entries go out with
`content-security-policy: default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`
and a small style injected before `</head>` (readable width, `color-scheme: light dark`, images max-width 100 %).
The client shows them in an `<iframe sandbox="allow-same-origin">`: no script ever runs, same origin so the session
cookie and the images load. A path that is not an entry, or that climbs out with `..`, is a 404.

**Audio**: `ffprobe` gives duration and tags (title, artist, album, track); the title tag replaces the file name when
present. Embedded cover art (`ffmpeg -an -c:v copy`, then vipsthumbnail) becomes the cover. Text for search: the
tags. `GET /media/doc/:id/play` serves the original inline with its audio type and Range. Recordings made in Monet:
`docs/recordings.md`.

**Other**: nothing is rendered; `state` is `ok` at once. Text files get their text for search (512 KiB) and
`/media/doc/:id/text`.

Pages `p<n>`/`t<n>` are rendered on request (`vipsthumbnail '<pdf>[page=n-1]' -s 1600x`), one at a time per file,
then cached. A request for a page that does not exist is a 404.

## Folders

`folder(id, owner_id, parent_id, name)`; names are unique among siblings (a clash on create, rename or move is 409
"Hier gibt es schon einen Ordner mit diesem Namen."). Names: trimmed, 1 to 120 characters, no `/`. A folder can be
deleted only when it is empty (409 otherwise). Moving a folder into itself or a descendant is 400. Photos
(`item.folder_id`) and files (`doc.folder_id`) live in at most one folder each; `null` is the top of the Ablage.
Photos are in the Ablage only when they were put into a folder (by an upload of a folder or by moving them):
the photo feed and everything else about photos ignore folders.

Uploading a folder keeps its structure: the client sends the file's directory relative to what was dropped
(`webkitRelativePath` without the file name) as `folder=`, and the folder it was dropped on as `in=` (absent: the top).
The server creates missing folders on the way. A file that is already in the library (same sha256) keeps its row; it
is moved into that folder only if it had none.

## HTTP API (session; reads take X-Monet-Of like the rest, writes are the owner's)

```
PUT  /api/upload/:sha256?...&folder=Uni/Seminar&in=12   documents go through the same upload; the last chunk answers
     {doc: DocSummary, duplicate} instead of {item, duplicate}. /api/upload/check counts documents too.
GET  /api/docs?kind=doc|sheet|slides&q=&cursor=&limit=  -> DocList   newest modifiedAt first; q: FTS over title and text
GET  /api/docs/:id                -> DocDetail
PATCH /api/docs/:id DocPatch      ; DELETE /api/docs/:id ; POST /api/docs/:id/restore
GET  /api/docs/:id/sheet/:i?from=&n=   -> SheetRows (n at most 1000)
GET  /media/doc/:id/c             cover webp      (404 while pending; the client shows the format's sign)
GET  /media/doc/:id/p/:n  /t/:n   page webp, 1600 / 320 px wide
GET  /media/doc/:id/o             the original, Content-Disposition: attachment with the original name
GET  /media/doc/:id/text          txt, md, tex, csv, tsv and `other` files with is_text: the decoded text, text/plain; charset=utf-8
GET  /api/docs/:id/book           -> BookOut (books)
GET  /media/doc/:id/book/<path>   one entry of an EPUB (see Books)
GET  /media/doc/:id/play          audio inline, with Range
GET  /api/folders/:id             -> FolderOut  (0: the top of the Ablage)
POST /api/folders {name, parentId: number|null} -> FolderSummary
PATCH /api/folders/:id {name?}    ; DELETE /api/folders/:id
POST /api/move MoveIn             moves photos, files and folders of your own library into a folder (null: the top)
POST /api/search                  SearchOut gains `docs: DocSummary[]` (at most 12, FTS over title and text of the
                                  content and text chips); empty when the search has no words
GET  /api/status                  gains `docs: {n, pending}`
GET  /api/docs/:id/versions       -> DocVersions  the current content first (id 0), then the earlier ones, newest first
POST /api/docs/:id/versions/:v/restore            -> {id, name, size, mtime}; the owner's
GET  /media/doc/:id/v/:v          a version's original, as a download named "<title> (<day>).<format>"
POST /api/docs/new NewDocIn       -> DocSummary   an empty file in a folder of your own (New files)
GET  /api/archiv/:id/:chain/liste?pfad=   one folder of a zip (Archives); /api/archiv/:id/:chain/:i/... its files' bridge
GET  /bearbeiten/archiv/:id/:chain/:i     a file of a zip in the viewer
GET  /bearbeiten/:id              the editor page (Editing in the browser); /api/edit/:id/... its bridge
```
DocDetail gains `editable` (the editor opens it) and `versions` (how many earlier contents it keeps).

## Client

- Routes: `/ablage` and `/ablage/<id>`, `/dokumente`, `/tabellen`, `/praesentationen`, `/buecher`, `/audio`, `/audio/aufnahmen`,
  `/datei/<id>`, `/notizen` and `/notiz/<id>` (docs/notes.md), all inside
  `/bei/<id>/...` as usual. Section key `ablage` for all of them.
- Desktop sidebar: under the photo sections a heading "Dateien" with Notizen, Ablage, Dokumente, Tabellen, Präsentationen,
  Bücher, Audio. `other` files have no list of their own: they live in the Ablage and turn up in search.
  Phone: one more tab "Ablage"; its pages start with a row of four pills (Ordner, Dokumente, Tabellen,
  Präsentationen).
- Lists (Dokumente, Tabellen, Präsentationen): covers in a grid grouped by month of `modifiedAt` ("November 2026"),
  a search field filtering by `q`. The Ablage: path as breadcrumb, folders first, then files, then photos as tiles.
  Select to move or delete; "Neu" (Dokument, Tabelle, Präsentation, Notiz; see New files); "Neuer Ordner"; rename
  a folder in place.
- Viewer `/datei/<id>`: doc pages stacked (lazy, the box sized from w/h before the image arrives); slides one large
  with a strip of `t` thumbnails, arrow keys and swipe; sheets a grid with column letters and row numbers, sheet
  tabs, rows fetched in windows as you scroll; txt and md as text (md: headings, lists, emphasis, code, links shown
  as text: escape first, never `{@html}` on file content). Header: title, Bearbeiten (when `editable`; a link to
  `/bearbeiten/<id>?back=<this page>`), Herunterladen, In Ordner verschieben, Löschen, details (format, size, date,
  folder, and "Versionen": date and time, size, Herunterladen, and Wiederherstellen for the owner). Pending: "Wird aufbereitet" and a poll every 3 s.
- Books: covers on a shelf (Bücher, grouped by author); the reader shows one spine document at a time in the
  sandboxed iframe, a table of contents to jump, previous and next chapter, the place kept in the URL hash.
- Audio: two tabs, all of it on the timeline and the recordings (docs/recordings.md). Playing a file puts it in a player bar at the bottom of the app that stays while you move between pages and plays the rest of the
  album after it. `/datei/<id>` for audio: cover, tags and the same player; a recording shows its text instead.
- Other: the viewer says "Diese Datei kann Monet nicht anzeigen." with Herunterladen; text files as plain text.
- Import accepts every file that is not hidden (`.` names, `__MACOSX`, `~$` lock files); a dropped folder keeps its
  structure.

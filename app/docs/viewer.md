# The viewer: local files, opened without uploading

Monet opens files from the Mac and from Android itself: double click (or "Öffnen mit"), share, or several at once.
Nothing is uploaded to open a file. Uploading is one explicit action ("In die Ablage"). The point is speed: a viewer
does far less than Excel or Word, so it must open faster than they do, and it is a nicer way to move through a set
of files.

## Parts

```
app/viewer/            the viewer: TypeScript, no Svelte, one self-contained viewer.html
  types.ts             the contract between the readers and the UI (this file's section "Readers")
  read/                pure readers: zip, xlsx, csv, docx, text, mail (eml, msg, cfb, rtf), detect, kind (no DOM, tested with bun test)
  ui/                  Lichttisch, sheet grid (canvas), reading view, image, pdf, text, mail, html, keys, bridge
app/tools/viewer.ts    bundles app/viewer into one viewer.html (JS and CSS inlined, style tokens from shared/styles.ts)
                       and writes it to mac/Resources/viewer.html and android/app/src/main/assets/viewer.html;
                       tests/viewer-build.test.ts fails while a copy is stale (the pattern of tools/styles.ts)
app/tools/viewer-dev.ts  the bridge protocol over HTTP for a browser: bun tools/viewer-dev.ts <files...>
mac/Sources/Viewer/    window, WKURLSchemeHandler for monet-file://, PDFKit, ImageIO, Quick Look, open handler
android/.../viewer/    ViewerActivity, android.webkit.WebView, shouldInterceptRequest, PdfRenderer, ImageDecoder
```

## The bridge protocol

The viewer page and the files share one origin, so the page fetches relative paths:

| Platform | Origin | Served by |
|---|---|---|
| Mac | `monet-file://viewer` | `WKURLSchemeHandler` in the viewer window's WKWebView |
| Android | `https://monet.viewer` | `WebViewClient.shouldInterceptRequest`; nothing reaches the network |
| dev, tests | `http://127.0.0.1:<port>` | `app/tools/viewer-dev.ts` |
| web | the site, under `base` | the server's `/api/edit/<id>/...` (docs/files.md, "Editing in the browser"), `/api/archiv/...` for a file in a zip ("Archives") |

`?base=<path>` puts every request below under that path (the web app has its own routes at the root); the apps and the
dev server give none. `i` names a file: an index of the row on the Mac, Android and dev, the file's id on the web. The
page therefore finds an answered `i` in the row (`at()` in main.ts), never uses it as a position.

Every response carries `Cache-Control: no-store` except page images, which may be cached by the WebView.

| Request | Answer |
|---|---|
| `GET /viewer.html?style=<monet\|ernst\|magritte>&platform=<mac\|android\|dev>` | the page |
| `GET /row` | `{items:[{i, name, size, mtime}], start, folder, canWiden}`: the files to move through, in order. `start` is the index to show first. `folder` is the folder's name when the row is a folder, else null. `canWiden` is true on Android while the row is a single file whose folder could be granted. `mtime` in ms. An item may name its `k` (the kind to show it as, when the bridge knows better than the name), and the row may be `ro` (nothing in it can be changed: a file in an archive, docs/files.md). |
| `GET /f/<i>` | the file's bytes. `?o=<offset>&l=<length>` returns that slice (length capped at 16 MiB, cut at the end of the file). `application/octet-stream`. |
| `GET /f/<i>/image?w=<px>` | the image decoded by the system, longest side at most `w`, EXIF orientation applied, as JPEG (PNG when it has alpha). 404 when the system cannot decode it. Mac: ImageIO (HEIC, RAW). Android: ImageDecoder. |
| `GET /f/<i>/thumb?w=<px>` | a thumbnail, longest side at most `w`, or 404. Mac: QLThumbnailGenerator (every type). Android: images, the first PDF page and a frame of a video. |
| `GET /f/<i>/media` | the whole file with its own MIME type, for the `<video>` and `<audio>` element (Android and dev). A `Range` header gets a 206 with `Content-Range`. On Android the body of a 206 is the whole file all the same: WebView skips to the start of the range in the stream itself, and a body that already starts there breaks seeking and even the first frame. |
| `GET /f/<i>/pdf` | `{pages:[[w,h], ...]}` in PDF points, 404 when not a PDF |
| `GET /f/<i>/pdf/<p>?w=<px>` | page `p` (0-based) as JPEG (quality 90), `w` pixels wide, on white; PNG of a full screen page is too slow to encode |
| `GET /act/<name>?i=<i>[&...]` | an action, answered `{ok:true, ...}` or `{ok:false, message}` (German, shown as it is). On the web a POST, and `close` goes to `?back=` without asking the server. |

Actions:

| Name | Mac | Android |
|---|---|---|
| `ready` | the page has drawn its first file (the CLI's `--snapshot` waits for it) | same, used by tests |
| `shown` | the page now shows file `i` (each navigation): the window title follows it | same, for the task label |
| `original` | the system Quick Look panel for file `i` (Space) | `{ok:false}` |
| `close` | closes the window | finishes the activity |
| `upload` | uploads file `i` into the owner's library (photos become photos, the rest goes to the Ablage), answers `{ok, url}` and opens `url` in the library window (`monet view`: in the browser) | same, opens `url` in the web app (TWA) |
| `preview` | `&top=&bottom=` in CSS px: shows file `i` in a QLPreviewView laid over the page between those insets; `i=-1` hides it | `{ok:false}` |
| `edit` | opens file `i` in the first other app that can open it (Excel, Word, Preview) | hands file `i` to another app (chooser) |
| `reveal` | shows file `i` in the Finder | `{ok:false}` |
| `widen` | `{ok:false}` | asks once for the folder (ACTION_OPEN_DOCUMENT_TREE, starting at the file), answers `{ok:true, pending:true}`; when granted the row becomes the folder and native calls `monetViewer.reload()` |

On the Mac the page sits under a transparent title bar: with `platform=mac` the top bar leaves 78 px on its left for the window buttons and is the drag region (`-webkit-app-region` does nothing in WKWebView, so the native side makes the top 44 px draggable). ⌘C is the standard copy command: the page answers the `copy` event, not a keydown.

Native to page: `window.monetViewer.reload()` (fetch `/row` again), `window.monetViewer.key(name)` (a key the
native side caught, such as `ArrowRight` while a Quick Look view has focus). The page sets
`window.monetViewer.timings` (ms since navigation: `row`, `first` = first file drawn) for checks.

## What is shown how

| Kind | Extensions | Shown by |
|---|---|---|
| image | jpg jpeg png gif webp avif heic heif tif tiff bmp dng cr2 cr3 nef arw raf orf rw2 | `/image?w=` at screen size times devicePixelRatio; a pinch (touch or trackpad), Ctrl/⌘ + wheel or + - 0 zoom at the point, a click or double tap goes fit and 1:1, drag or two-finger scroll moves; past the screen copy `/image?w=8192` loads once |
| pdf | pdf | page images from `/pdf/<p>`, loaded as they come near the screen, sized from `/pdf` first |
| sheet | xlsx xlsm | read/xlsx.ts into the canvas grid |
| csv | csv tsv | read/csv.ts (server/docsniff.ts CsvReader) into the same grid |
| docx | docx | read/docx.ts into the reading view |
| mail | eml emlx msg oft | read/mail.ts into head, attachments and body ("Mails") |
| html | html htm | the page itself in the safe frame ("HTML from elsewhere"); "Quelltext" (or Enter) turns to its text, where it is edited |
| text | txt md markdown log json xml yaml yml toml ini conf sh py ts js swift kt go rs c h css sql | text; markdown through client/lib/markdown.ts; sql, json, xml and html as text get a little colour (ui/color.ts, line by line) |
| video, audio | mp4 m4v mov webm mkv 3gp; mp3 m4a aac wav ogg oga opus flac | Android and dev: the engine's own player (ui/playerview.ts), playing at once, paused when another app comes to the front; a codec the phone lacks gives the card of "other". Mac: Quick Look |
| other | everything else (doc, xls, ppt, pptx, key, pages, numbers, odt, ods, odp, rtf, zip ...) | Mac: Quick Look laid over the page (`preview`). Android: a card with "In Monet hochladen und ansehen" and "Mit anderer App öffnen" |

Speed rules, the reason the viewer exists:

- The first screen is drawn before the file is read to its end. xlsx, csv, docx and text stream and report
  progress; the grid and the reading view draw what has arrived.
- Only what is visible is drawn: the grid is one canvas, the reading view puts `content-visibility: auto` on blocks
  of 50, page and image elements load near the screen.
- A zip is read from its directory at the end; only the entries needed are inflated (`DecompressionStream`
  "deflate-raw"). Formulas show the value Excel stored, nothing is computed.
- The two neighbours in the row are prepared in the background, so an arrow key shows them at once.

Targets, checked by tests and by the CLI: first screen under 100 ms for a file of any size from a warm window;
a sheet of 1M cells scrolls without stalls; memory does not grow with what is not on screen.

## Mails

`read/mail.ts` opens a mail by its bytes, not its name, and gives one `Mail` for every format; the web app's file page
and the server's search text use the same readers.

- eml, emlx: MIME with nested multiparts, encoded words, RFC 2231 names, format=flowed. An emlx is the same between a
  byte count and a property list.
- msg, oft: a compound file (`read/cfb.ts`) of MAPI properties. Outlook often keeps the body only as compressed RTF
  with the HTML inside it, which `read/rtf.ts` takes out again.
- Attachments are buttons: a click opens one in a viewer of its own, from a temporary file ("Auswahl" says how long it
  lives and where a save goes). The arrow beside it saves it next to the mail (Mac) or asks for a place (Android). On the
  web there is only the download.
  A file that came out of a quarantined mail is quarantined too. A mail inside the mail folds open below it.
- Not read: mbox (many mails in one file), winmail.dat, encrypted mails. Their files show as what is left of them.

### HTML from elsewhere

`ui/frame.ts` draws the HTML of mails and HTML files. Whoever wrote it gets no say in anything else:

| Rule | Why |
|---|---|
| `<iframe sandbox="allow-same-origin">`, never `allow-scripts` | the page may measure and search the body, the body can run nothing |
| its own policy `default-src 'none'; img-src blob: data:` | nothing is loaded, so no picture tells the sender that the mail was opened; a line says how many were left out |
| scripts, forms' targets, `on...` attributes, frames, `<link>`, `<base>` are taken out before | the second wall, if the first has a hole |
| links show their address as a tooltip and go nowhere | the viewer opens nothing on the net |

## Auswahl: text selected in another program

Select text anywhere, right-click, "In Monet anzeigen": the text opens as what it is. HTML is rendered, a table becomes
a sheet, Markdown is set, SQL, XML and JSON are coloured, mail source becomes a mail, everything else is text.

- Mac: a service (`NSServices` in Info.plist, `MenuBarApp.showSelection`), under "Dienste" in the context menu. Some
  programs, many Electron ones among them, draw a context menu of their own without it; there it is in the menu bar
  under the program's name, "Dienste". `pbpaste | monet view -` does the same from a shell.
- Android: `ACTION_PROCESS_TEXT`, an entry in the toolbar over a selection, and text shared to Monet (`EXTRA_TEXT`).

Native writes the text to `Auswahl.txt` in a temporary folder of its own and opens the page with `auswahl=1`. The page
decides what it is (`read/detect.ts`, one implementation for both), lays out JSON, XML and SQL that came as one line,
and gives the file its extension through `/act/rename`, so everything after that treats it as any file. When in doubt
it stays text: a wrong guess hides what was selected. The row says `w: false` for it, so a save becomes a copy: in
Downloads on the Mac, where the user says on Android. The temporary files go after a day, with the next selection.

## The Lichttisch

The row is what the viewer moves through: the folder of a single opened file (Finder's order,
`localizedStandardCompare`, hidden files left out), or the files opened together.

| Key | Does |
|---|---|
| ← → | previous, next file (in a sheet with a selected cell: move the cell; Esc clears the selection) |
| ↑ ↓, PgUp PgDn, Space-free scroll | inside the file |
| G | the Lichttisch: every file of the row as a tile; arrows move, Enter opens, G or Esc back |
| ⌘F / Ctrl+F | find in the file (sheet: cells, reading view and text: words, pdf: nothing) |
| ⌘C | copy the selected cells as tab separated text |
| Space | Mac: the Original (Quick Look) of the current file |
| U | In die Ablage (asks once per file) |
| E | Bearbeiten (the other app) |
| Esc | closes the find bar, the selection, the Lichttisch, then the window |

Touch: swipe left and right on an image or a PDF; on every kind the edge buttons ‹ › and the strip.
The strip of thumbnails sits at the bottom when the row has more than one file. No animations, no transitions.

A tool in a bar is a symbol (`iconBtn` in ui/icon.ts, drawings in shared/icons.ts, shared with the web app): its name is
the `title` and the `aria-label`. Answers to a question, menu entries and values (4:3, 2048 px) are words.

Strings (German, du-form): "In die Ablage", "Original", "Bearbeiten", "Im Finder zeigen", "Lichttisch",
"Ganzen Ordner zeigen", "Mit anderer App öffnen", "In Monet hochladen und ansehen",
"Das zeigt Monet nicht selbst.", "Diese Datei lässt sich nicht lesen.", "Liegt jetzt in deiner Ablage.",
"Dieser Mac ist nicht mit Monet verbunden.", "<n> von <m>".

## Registration

- Mac: `Info.plist` lists every kind above in `CFBundleDocumentTypes` with `LSHandlerRank` `Alternate`, so Monet is
  in "Öffnen mit" and never takes a type by itself. `monet defaults` shows who opens each group,
  `monet defaults set <images|pdf|sheets|docs|mail|text|all>` makes Monet the default (the previous app is remembered),
  `monet defaults reset [group]` gives each type back. `monet view [--snapshot out.png] [--size WxH] [--keys k1,k2]
  <files...|->` opens a viewer without starting the backup engine; with `--snapshot` it draws offscreen, waits for
  `ready`, presses the keys, writes the PNG, prints `monetViewer.timings` and exits.
- Android: `ViewerActivity` takes `ACTION_VIEW`, `ACTION_SEND` and `ACTION_SEND_MULTIPLE` for the kinds above.
  Files Android has no type for (.yaml, .toml, .msg, .dng) come as `application/octet-stream`: those are taken by the
  ending of the address (`pathSuffix`). A provider that hides the name behind a number (MediaStore) cannot be matched
  that way, and Monet is not offered there, rather than offered for every unknown file.
  A folder granted once (`takePersistableUriPermission`) stays granted; a file opened later from that folder gets
  its folder as the row without asking again.

## Editing

Every file the viewer draws can also be changed, in the viewer, with one code path: the change happens in the page's
TypeScript (`viewer/edit/`), so the Mac and Android share it and `bun test` covers it. The native side reads and
writes bytes, renders, and does the two things a browser cannot: encode HEIC and RAW, and file actions (rename,
duplicate, trash).

### The shared part (`viewer/edit/`)

| Piece | File | What |
|---|---|---|
| Edit log | `edit/log.ts` | `EditLog`: every change is an `Op {label, do(), undo(), merge?(next)}`. Undo (⌘Z), redo (⇧⌘Z, ⌘Y), `dirty`, `markSaved()`, `onChange`. Typing coalesces through `merge`. |
| Editor | `edit/editor.ts` | what a view hands the shell: `{log, save(mode)}`. `saveBytes()` is the save of every byte format: `serialize()` then `writeFile`. |
| Write back | `ui/bridge.ts` `writeFile` | one call: the new bytes replace the file (`replace`) or become a sibling (`copy`, with a name). Refused with `conflict` when the file changed on disk since it was opened (size or mtime differ from the row). |
| Zip patch | `edit/zipwrite.ts` | `patchZip(src, zip, changes)`: a new zip in which changed entries are deflated again and every other entry is copied as stored bytes, never inflated. xlsx and docx save through it. |
| Field | `edit/field.ts` | the one text input laid over a canvas or a page (cells, PDF text boxes and form fields): Enter, Tab, Esc, German numbers and dates are the caller's. |
| Find and replace | `ui/find.ts` | the find bar takes an optional `replace {one(with), all(with)}`; a view that can replace passes it and the bar shows "Ersetzen" and "Alle ersetzen". |
| Clipboard | `View.paste(text)`, `View.cut()` | the shell answers the `paste` and `cut` events like `copy`: tab separated text in and out. |
| Typing | `View.typed(ch)` | a printable key without a modifier goes to the view first (a sheet starts editing the cell); only when the view declines is it a command (G, U, E). |

With `platform=web` the bar has no "In die Ablage", "Original" or "Im Finder zeigen" (U does nothing), and "In anderer
App öffnen" is "Herunterladen" (`edit` answers the original's url).

"Neu" in the bar's "…" menu asks "Dokument", "Tabelle" or "Notiz" and writes an empty file of that format
(`edit/blank.ts`) through `writeFile` as a copy next to the current file, named "Neues Dokument.docx" (" 2" while the
row has the name), then opens it. One call on every platform: the Mac and the dev server write it into the folder,
Android asks for a place when the folder is granted read only, the web makes it a file of the folder.

The shell (`main.ts`) owns saving: ⌘S saves (`replace`), ⇧⌘S saves a copy next to the file ("<name> Kopie.<ext>",
then " 2", " 3"), "Sichern" shows in the bar and a dot after the file name while the log is dirty. Leaving a dirty
file (arrow, strip, Lichttisch, close) asks in the bar: "Änderungen sichern?" with "Sichern", "Verwerfen",
"Abbrechen". Nothing is ever written without ⌘S or "Sichern". A conflict says "Die Datei wurde inzwischen
geändert." and offers "Als Kopie sichern".

### Bridge additions

| Request | Answer |
|---|---|
| `/row` items | gain `w`: true when the file can be written back. False on Android for a file granted read only, and everywhere for a selected text; its save goes to `copy`, which there asks for a place (`ACTION_CREATE_DOCUMENT`). |
| `POST /w/<i>?size=<bytes>&mtime=<ms>[&copy=<name>]`, body = the new file | `{ok:true, i, name, size, mtime}`: written atomically (temporary file in the same folder, then renamed over the original; the original's permissions kept). With `copy` the file is new, next to the original, never overwriting (an existing name gets " 2"). The row is read again; `i` is the written file's index in it. `{ok:false, conflict:true, message}` when `size`/`mtime` no longer match the file. Mac and dev: a fetch with the body (checked with a real WKWebView up to 40 MB as `Uint8Array` or `ArrayBuffer`; WKWebView delivers no body for a `Blob`, so `bridge.ts` must send bytes). Android has no request bodies in `shouldInterceptRequest`, so the same call goes through `window.monetAndroid`: `writeBegin(i, size, mtime, copy) -> token`, `writeChunk(token, base64)` (1 MiB pieces), `writeCommit(token) -> the same JSON`. `bridge.ts` hides which. |
| the same with `&copy=<name>&open=1` | `{ok, name}`: the bytes become a temporary file and open in a viewer of their own; the row stays as it is. Android: `writeOpen(token)` in place of `writeCommit`. |
| `/act/rename?i=&name=` | `{ok, i}` (the row read again; refused when the name exists) |
| `/act/duplicate?i=` | `{ok, i}`: "<name> Kopie.<ext>" next to it |
| `/act/trash?i=` | `{ok}`: into the system Trash (Mac), `DocumentsContract.deleteDocument` (Android, asks nothing: the bar asked) |
| `/act/imagesave?i=&rot=&crop=&angle=&max=&copy=` | `{ok, i}`: the native side decodes, turns by `rot` (0, 90, 180, 270, clockwise, after the EXIF orientation), straightens by `angle` (degrees, -45 to 45, clockwise, the corners cropped away so no empty edge shows), crops to `crop` (`x,y,w,h` as fractions of the turned and straightened picture), shrinks so the longest side is at most `max` (0: as it is), and writes the same format with its metadata, orientation set to 1. A format the platform cannot encode (RAW everywhere, HEIC and WebP on Android) is written as a copy "<name>.jpg" (".png" with alpha). `copy=1` always writes a copy. |
| `monetViewer.closing()` | native asks before it closes the window (red button, ⌘W, Android back): true closes now; false means the page asks and then calls `/act/close?force=1` itself. |
| `monetViewer.key(name)` | also `"undo"`, `"redo"`, `"save"`, `"savecopy"`: the Mac's menu items "Widerrufen", "Wiederholen", "Sichern", "Kopie sichern" send them, since a menu key equivalent never reaches the page. "Ausschneiden", "Kopieren", "Einsetzen" stay the standard selectors, which fire the page's events. |

### Per format

| Format | Changes | Written by |
|---|---|---|
| xlsx, xlsm | cell values (text, numbers and dates typed the German way, formulas starting with `=` kept as formulas and shown as their text until Excel computes them), clear, fill down (⌘D) and right (⌘R), paste a block, insert and delete rows and columns (cells, merges, frozen panes, formula references, defined names and the dimension shift along), add, rename, delete and move sheets, column widths by dragging the header edge. Find and replace. | `edit/xlsx.ts`: the changed sheets' XML rewritten (only `sheetData`, `mergeCells`, `dimension`, `cols` touched, the rest kept as it was), new strings inline (`t="inlineStr"`), `workbook.xml` gets `<calcPr fullCalcOnLoad="1"/>` so Excel computes every formula on opening. Through `patchZip`. |
| csv, tsv | the same grid changes without sheets, formulas and widths | `edit/csv.ts`: the original delimiter, quoting, encoding (UTF-8 with or without BOM, windows-1252) and line ending |
| docx | typing in paragraphs and table cells, bold (⌘B), italic (⌘I), underline (⌘U), paragraph kind (title, heading 1 to 3, body, quote) and bulleted or numbered list on and off from the bar, new paragraph (Enter), joining (Backspace at the start), delete an image, accept and reject tracked changes. Find and replace. | `edit/docx.ts`: only the changed `<w:p>` (and `<w:tbl>`) elements of `word/document.xml` are written again; each keeps its `w:pPr`, and a run keeps the `w:rPr` it had (bold, italic, underline added or removed). Lists use the numbering the document already has, or add one abstract numbering for bullets and one for numbers. Through `patchZip`. |
| pdf | highlight (drag a box), note, freehand, text box, signature (drawn once, kept in `localStorage`, placed as a picture), form fields filled, pages turned, deleted, moved and extracted (to a new file), several PDFs merged into a new file from the Lichttisch ("Zusammenfügen" with two or more PDFs chosen). No redaction: a black box hides nothing in a PDF. | `edit/pdf/`: a parser for objects, xref tables and xref streams, object streams; changes are an incremental update appended to the file (the original bytes stay as they are); extract and merge write a new file with the reachable objects renumbered. An encrypted PDF stays read only ("Diese PDF ist verschlüsselt."). The page images still come from the native renderer: until the file is saved the page shows the changes drawn over it by the page. |
| images | turn left and right, crop, straighten, make smaller | a JPEG that is only turned changes its EXIF orientation in `edit/exif.ts` (nothing recompressed) and saves through `writeFile`; everything else is `/act/imagesave`. |
| text, markdown, code | typing (files up to 5 MB; a larger file says "Zu groß zum Bearbeiten."), find and replace | `edit/text.ts`: the encoding, BOM and line ending of the original |
| all | rename, duplicate, move to the Trash: the bar's "…" menu and in the Lichttisch | native, through `/act/` |

View only, with "In anderer App öffnen" (E): xls, doc, ppt, pptx, Pages, Numbers, Keynote, ODF, everything else.

Strings: "Neu", "Neu:", "Dokument", "Tabelle", "Notiz", "<name> ist angelegt.", "Herunterladen", "Sichern", "Kopie sichern", "Änderungen sichern?", "Verwerfen", "Abbrechen", "Gesichert.",
"Die Datei wurde inzwischen geändert.", "Als Kopie sichern", "Ersetzen", "Alle ersetzen", "Umbenennen",
"Duplizieren", "In den Papierkorb", "Zusammenfügen", "Zu groß zum Bearbeiten.", "Diese PDF ist verschlüsselt.",
"In anderer App öffnen".

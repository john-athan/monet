# The viewer: local files, opened without uploading

Monet opens files from the Mac and from Android itself: double click (or "Öffnen mit"), share, or several at once.
Nothing is uploaded to open a file. Uploading is one explicit action ("In die Ablage"). The point is speed: a viewer
does far less than Excel or Word, so it must open faster than they do, and it is a nicer way to move through a set
of files.

## Parts

```
app/viewer/            the viewer: TypeScript, no Svelte, one self-contained viewer.html
  types.ts             the contract between the readers and the UI (this file's section "Readers")
  read/                pure readers: zip, xlsx, csv, docx, text, kind (no DOM, tested with bun test)
  ui/                  Lichttisch, sheet grid (canvas), reading view, image, pdf, text, keys, bridge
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

Every response carries `Cache-Control: no-store` except page images, which may be cached by the WebView.

| Request | Answer |
|---|---|
| `GET /viewer.html?style=<monet\|ernst\|magritte>&platform=<mac\|android\|dev>` | the page |
| `GET /row` | `{items:[{i, name, size, mtime}], start, folder, canWiden}`: the files to move through, in order. `start` is the index to show first. `folder` is the folder's name when the row is a folder, else null. `canWiden` is true on Android while the row is a single file whose folder could be granted. `mtime` in ms. |
| `GET /f/<i>` | the file's bytes. `?o=<offset>&l=<length>` returns that slice (length capped at 16 MiB, cut at the end of the file). `application/octet-stream`. |
| `GET /f/<i>/image?w=<px>` | the image decoded by the system, longest side at most `w`, EXIF orientation applied, as JPEG (PNG when it has alpha). 404 when the system cannot decode it. Mac: ImageIO (HEIC, RAW). Android: ImageDecoder. |
| `GET /f/<i>/thumb?w=<px>` | a thumbnail, longest side at most `w`, or 404. Mac: QLThumbnailGenerator (every type). Android: images and the first PDF page. |
| `GET /f/<i>/pdf` | `{pages:[[w,h], ...]}` in PDF points, 404 when not a PDF |
| `GET /f/<i>/pdf/<p>?w=<px>` | page `p` (0-based) as JPEG (quality 90), `w` pixels wide, on white; PNG of a full screen page is too slow to encode |
| `GET /act/<name>?i=<i>[&...]` | an action, answered `{ok:true, ...}` or `{ok:false, message}` (German, shown as it is) |

Actions:

| Name | Mac | Android |
|---|---|---|
| `ready` | the page has drawn its first file (the CLI's `--snapshot` waits for it) | same, used by tests |
| `shown` | the page now shows file `i` (each navigation): the window title follows it | same, for the task label |
| `original` | the system Quick Look panel for file `i` (Space) | `{ok:false}` |
| `close` | closes the window | finishes the activity |
| `upload` | uploads file `i` into the owner's library (photos become photos, the rest goes to the Ablage), answers `{ok, url}` and opens `url` in the browser | same, opens `url` in the web app (TWA) |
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
| image | jpg jpeg png gif webp avif heic heif tif tiff bmp dng cr2 cr3 nef arw raf orf rw2 | `/image?w=` at screen size times devicePixelRatio; a click zooms to the full size |
| pdf | pdf | page images from `/pdf/<p>`, loaded as they come near the screen, sized from `/pdf` first |
| sheet | xlsx xlsm | read/xlsx.ts into the canvas grid |
| csv | csv tsv | read/csv.ts (server/docsniff.ts CsvReader) into the same grid |
| docx | docx | read/docx.ts into the reading view |
| text | txt md markdown log json xml yaml yml toml ini conf sh py ts js swift kt go rs c h css html sql | text; markdown through client/lib/markdown.ts |
| other | everything else (doc, xls, ppt, pptx, key, pages, numbers, odt, ods, odp, video, audio, zip ...) | Mac: Quick Look laid over the page (`preview`). Android: a card with "In Monet hochladen und ansehen" and "Mit anderer App öffnen" |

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

Strings (German, du-form): "In die Ablage", "Original", "Bearbeiten", "Im Finder zeigen", "Lichttisch",
"Ganzen Ordner zeigen", "Mit anderer App öffnen", "In Monet hochladen und ansehen",
"Das zeigt Monet nicht selbst.", "Diese Datei lässt sich nicht lesen.", "Liegt jetzt in deiner Ablage.",
"Dieser Mac ist nicht mit Monet verbunden.", "<n> von <m>".

## Registration

- Mac: `Info.plist` lists every kind above in `CFBundleDocumentTypes` with `LSHandlerRank` `Alternate`, so Monet is
  in "Öffnen mit" and never takes a type by itself. `monet defaults` shows who opens each group,
  `monet defaults set <images|pdf|sheets|docs|text|all>` makes Monet the default (the previous app is remembered),
  `monet defaults reset [group]` gives each type back. `monet view [--snapshot out.png] [--size WxH] [--keys k1,k2]
  <files...>` opens a viewer without starting the backup engine; with `--snapshot` it draws offscreen, waits for
  `ready`, presses the keys, writes the PNG, prints `monetViewer.timings` and exits.
- Android: `ViewerActivity` takes `ACTION_VIEW`, `ACTION_SEND` and `ACTION_SEND_MULTIPLE` for the kinds above.
  A folder granted once (`takePersistableUriPermission`) stays granted; a file opened later from that folder gets
  its folder as the row without asking again.

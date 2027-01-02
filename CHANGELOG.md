# Changelog

The version is the Mac app's (`mac/Info.plist`), which Homebrew builds. The server deploys from main with
`app/deploy/deploy.sh` and the Android app has its own `versionName`.

## [Unreleased]

## [0.10.0] - 2027-01-02

### Added
- Zip archives in the Ablage open like folders: walk through them, zips inside included, and open every file in the viewer it has elsewhere (pictures, PDFs, tables, texts, presentations, videos, sound). Nothing has to be unpacked, and any single file can be downloaded.
- Notizen has its own tab in the phone's bar. Dinge moved beside Personen there. On Android (0.11) a long press on the icon starts a new note.
- Choose which folders your phone backs up right in the library, at the top of Geräte und Sicherung, together with "Nur über WLAN" and "Nur beim Laden". Needs Android 0.10; with an older app a button leads to its own screen.

### Changed
- The page with everything is called Mediathek instead of Fotos, since it shows files and notes as well.
- Private folders have a section of their own. On the phone one tap allows them and opens the folder dialog; that took three separate settings before.
- "Sicherungen auf deinen Geräten" is now "Zusätzliche Kopien" and says what it is for: keeping an album, a folder or the whole library a second time on a Mac or phone.
- The import tool for Google Drive (`tools/import-drive.ts`) takes zips along, and with `--keep-existing` a device token is enough.

### Fixed
- A Takeout sidecar whose albums are not a list of names is refused as a whole. Before, it could change the date and place and then fail, or make one album per letter.
- Mac: the hidden window that analyses photos no longer shows up over other programs, fullscreen films included. macOS can move it onto the screen, for example when the displays change; it is transparent now.
- Mac: a click on Monet in the Dock or in Spotlight opens the library again while Monet runs in the menu bar. It did nothing, because the hidden window that analyses photos counted as an open one.

## [0.9.0] - 2026-12-26

### Added
- A feed that tells a program of yours what you did in Monet on a day: what was added, changed, opened and deleted, and for how long you used it. You make its token on the server with `monet-connect activity`; it reads nothing else. It warns when many photos were deleted at once, and again before they are erased.

### Changed
- Monet reads spreadsheets itself (xlsx, xls, ods, Numbers). Numbers formulas show the results Numbers saved instead of errors.
- The Android app no longer uses any library beside the Kotlin standard library. It looks and backs up as before; the backup runs as jobs of the system itself.

### Fixed
- Android 0.9: the app no longer closes on every start while "Nur beim Laden" is switched on, as 0.8 did.
- Android 0.8: once a day the app asks Monet again whether everything it backed up is still there, and sends what is missing. Until now a photo counted as backed up forever, even when the server no longer had it.
- A photo you deleted in Monet stays deleted after its 30 days in the trash, even while your phone still holds it.

## [0.8.0] - 2026-12-25

### Added
- Choose which Macs and Android phones should keep a copy of the library, a file, an album or a folder. Check the last confirmed copy on each device.
- Keep personal files and folders outside the household library. Back up changes as separate versions and restore a file, a folder or a complete copy without the server.
- Review a Google Photos or Drive export offline and compare the plan with a restored library. An empty Monet server can be rebuilt from a complete library export.
- Android 0.7 adds a storage budget, an offline recovery shortcut and a check for verified copies before freeing camera storage. New installations leave screenshots off.

### Fixed
- The Mac checks originals on disk again, including missing files, same-size corruption and changed archive disks. A new pairing clears the previous upload selections.
- The library window of the Mac app can record audio. macOS asks once for the microphone, and closing the window during a recording asks first. Where a window or a browser has no microphone, the page now says so instead of showing no button.

## [0.7.0] - 2026-12-25

### Added
- Android 0.6: photos that are not backed up yet stand in the library too, in their place and with a cloud. A tap says what they wait for. They turn into the real photo once it is backed up.
- Record audio in Monet. The audio page has two tabs, Alles and Aufnahmen, and a record button in both. A recording goes on while you use other pages, survives a closed tab or a lost connection, and takes its title from its first sentence once your Mac has written down what was said. Open it to read it as a text, tap a sentence to hear it, and find it by any word in it. An imported voice memo joins them with "Zu Aufnahmen".
- The Mac app shows your library in a window of its own. Open Monet from the Dock, Spotlight or the menu bar panel, approve it once with your passkey in the browser, and it stays signed in. You no longer need a second Monet installed from the browser. Removing the Mac under Geräte signs the window out.
- Android 0.5: "Öffnen mit" offers Monet for videos, sound, web pages, XML, YAML, SQL, source code and Excel files with macros. Videos and sound play right in the viewer, and a folder shows a frame of each video.
- "Öffnen mit" on the Mac offers Monet for web pages, current Keynote files and RTF.

### Changed
- An open library shows photos from your phone by itself, a few seconds after they are backed up. You no longer reload the page, and coming back to Monet checks at once.
- A file put into the Ablage from the Mac viewer opens in the library window instead of the browser.
- Android 0.4: screenshots are backed up by default, like the camera. A folder you have switched yourself keeps your choice.

### Fixed
- On the phone the time row of the audio player no longer touches the lower edge of its bar.
- Android 0.4: new photos are backed up shortly after they are taken, also when Android had closed Monet in the background. Until now the app cancelled its own backup on being woken, and photos waited until you opened it.

## [0.6.1] - 2026-12-24

### Fixed
- Selected PDF and photo tools stay visible while you hover or move through the toolbar with the keyboard. The photo editor also tells screen readers which tool, crop ratio and size are selected.
- When saving a document, the viewer now passes the exact byte range to the browser even when it comes from shared memory.

## [0.6.0] - 2026-12-24

### Added
- Notes in the web app: text, checklists, photos, web links, and references to photos, files, people, places, albums,
  moments and other notes. They save themselves, keep earlier versions, and a photo or an album shows the notes it is in.

### Changed
- Monet, Ernst and Magritte each have a new painting, typography and four palettes that follow the light. The Mac menu bar panel and Android backup screen use the same artwork as the web library.
- The gallery puts the painted timeline above the photos on a computer and along the edge on a phone. Choose the light directly, browse search suggestions and switch libraries from the new navigation.
- The document viewer has a clearer outline, a filmstrip and more room to read, edit and search on small screens.
- The read-only assistant is now Babelfisch. After upgrading the server, pair it again in Geräte und Sicherung.

### Fixed
- Going back to the gallery restores the scroll position and keyboard focus. Reconnecting after an outage reopens the requested page.
- Imports keep their destination when you switch libraries, stop on sign-out and wait for confirmation before counting a file as uploaded.
- Search keeps its filters when you open a stack. Folder previews skip files without covers, and searching in a document keeps the cursor in the search field.

## [0.5.0] - 2026-12-23

### Changed
- The buttons in the bars are symbols instead of words, in the viewer, the web app and the menu bar panel; the name is
  the tooltip. Questions ("Änderungen sichern?"), menus and forms keep their words.

## [0.4.2] - 2026-12-22

### Fixed
- Excel files in the viewer: hidden rows and columns no longer paint their text over their neighbours, wrapped text in
  a low row is not cut off at the bottom, and frozen columns have the same text size as the rest.

## [0.4.1] - 2026-12-22

### Changed
- A click on a mail's attachment opens it in Monet, in a window of its own. The arrow beside it saves it.

### Fixed
- A copy, an attachment or a new name with a space in it no longer gets a "+" in its place.
- A cropped or turned picture that was opened from a temporary file is saved in Downloads instead of beside that file.

## [0.4.0] - 2026-12-22

### Added
- Mails open in the viewer and in the Ablage: Outlook's .msg and .oft, .eml and Apple Mail's .emlx, with sender,
  recipients, attachments to save and mails inside mails. Pictures from the net are not loaded. In the Ablage their
  words are found by the search and they carry the day they were sent.
- "In Monet anzeigen" for text selected in any program (Mac: right-click, Dienste; Android: the selection toolbar, or
  share the text). Monet works out what it is: HTML is rendered, tables, Markdown, SQL, XML, JSON and mail source are
  shown as such. `pbpaste | monet view -` does the same in a shell.
- HTML files are rendered in the viewer, with their source one button away. SQL, JSON, XML and HTML source is coloured.

## [0.3.4] - 2026-12-20

### Fixed
- A Markdown file in the viewer scrolls again.
- Tables in Markdown and Word files no longer break words apart to squeeze a column; a table that is too wide scrolls
  sideways.

## [0.3.3] - 2026-12-17

### Added
- Zoom in the viewer's images: a pinch on the trackpad or the screen, Ctrl or ⌘ with the wheel, and + - 0 zoom where
  the pointer is; a two-finger scroll or a drag moves the zoomed picture. A click (a double tap on touch) still goes
  between fitted and 1:1.

## [0.3.2] - 2026-12-05

### Added
- "Neu" on Dokumente, Tabellen and Präsentationen, and "Präsentation" in the Ablage's "Neu": an empty presentation
  (one 16:9 slide) to download into Keynote or PowerPoint.

### Changed
- The Mac app knows no server of its own any more: the pairing screen asks for the address. A paired Mac keeps the one
  it has.

## [0.3.1] - 2026-12-05

### Added
- Editing in the Ablage, in the browser: "Bearbeiten" on a Word, Excel, CSV, text, Markdown or PDF file opens the
  viewer's editor on the server's copy. Every save keeps the content before as a version; the file's details list
  them with Herunterladen and Wiederherstellen. A save from a stale tab is refused and offered as a copy.
- "Neu" in the Ablage and in the viewer's "…" menu: an empty document, table or note, opened at once.
- Versions are kept for 30 days, after that the last one of each month.

### Changed
- A library may now hold the same file twice (a duplicate, two empty notes). The database drops the rule against it
  once, on the first start.

## [0.3.0] - 2026-12-03

### Added
- Editing in the viewer, saved with ⌘S into the file itself: Excel and CSV (cells, formulas, rows, columns, sheets),
  Word (text, bold, italic, underline, headings, lists, tracked changes), PDF (highlights, notes, drawing, text,
  signature, forms, pages turned, deleted, moved, extracted, PDFs merged), images (turn, crop, straighten, shrink),
  text and Markdown. Undo and redo, find and replace, rename, duplicate and trash from the viewer. Only what changed
  is written: the rest of a file stays as it was.

### Fixed
- ⌘Q in a viewer window did nothing. It now closes every viewer window (asking about unsaved changes), and a Monet
  started only to show files quits with them; the backup agent in the menu bar keeps running.

### Fixed
- `monet defaults set|reset` says beforehand how many times macOS will ask (once per file type), the menu asks
  first, and a type any copy of Monet already opens is not asked about again.

## [0.2.3] - 2026-12-03

### Changed
- Mac: monet defaults sets each concrete type, not only the umbrella

## [0.2.2] - 2026-12-03

### Changed
- A file opened with Monet no longer starts the backup engine. The engine, and with it the Keychain (which asks once
  after every upgrade of a self-signed app), waits until the menu bar icon or an upload needs it; closing the last
  window of such a launch quits Monet again.

### Fixed
- `monet defaults set` takes every concrete type the viewer draws (public.jpeg, public.heic, xlsm, Python ...), not
  only the umbrella types: Preview kept JPEG and PNG when only public.image changed. HTML stays the browser's.
- The app has its icon: the water-lily bridge of the web app, in the Dock, the Finder and "Öffnen mit".

## [0.2.1] - 2026-12-03

### Fixed
- The Homebrew formula builds: the pairing window no longer uses SwiftUI's @State, a macro whose plugin only Xcode has
  since the macOS 27 SDK, so 0.2.0 failed with the Command Line Tools alone.

## [0.2.0] - 2026-12-03

The first tagged release. Its Homebrew formula did not build; 0.2.1 does.

### Added
- The viewer: files on the Mac and on Android open in Monet straight from the disk, nothing uploaded. Excel, CSV,
  Word, text, Markdown, PDF and images are drawn by Monet itself; everything else opens in Quick Look on the Mac.
  Only the first screen is read before it is drawn: a sheet of 2.4 million cells is on screen in about 0.1 s.
- The Lichttisch: arrow keys walk through the folder, G shows every file of it at once, U puts one into Monet.
- `monet view <files>` opens a viewer from the command line; `monet defaults set|reset` makes Monet the default
  app for a group of file types and gives each type back.
- Android: Monet takes "Öffnen mit" and "Teilen" for the same kinds, and a folder granted once stays granted.

### Fixed
- An upload of a document from the Mac ended as "stuck", because its answer was read as a photo's.

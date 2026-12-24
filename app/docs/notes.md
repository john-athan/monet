# Notes

A note is a file of the Ablage (`doc.kind = 'note'`, docs/files.md): folders, search, the timeline, versions, the bin
and household reading are the files' own. What is its own: it is written in Monet, it saves itself, and it links to
everything else in the library. No new package, no request to the outside.

## Content

Markdown, stored as the file's original and in `doc.note`. `shared/note.ts` turns it into blocks and back
(`parse(write(blocks))` is the same blocks); server and client use the same code.

| Block | Markdown |
|---|---|
| paragraph, heading (two sizes), quote, dividing stroke | plain, `#`, `##`, `>`, `---` |
| list, numbered list, checklist, up to 4 levels deep | `-`, `1.`, `- [ ]` and `- [x]`, 4 spaces per level |
| photos in one row | `![](/foto/12) ![](/foto/13)` alone in a paragraph |
| card: a thing of Monet or a web page | one link alone in a paragraph |

In a line: bold, italic, struck through, code, links. A link to a path of Monet (`/foto`, `/datei`, `/notiz`,
`/personen`, `/orte`, `/alben`, `/ablage`, `/moment`, `/serie`, `/suche`) is a **reference**: the client shows the
thing's own name and picture as they are now, not the words that were saved. Only http, https, mailto and tel lead
outside; every other address is text.

| Rule | Why |
|---|---|
| A web card shows the words and the host, nothing is fetched | the server stands in a home network: fetching an address somebody typed would reach the router, and every site would learn what is noted |
| A picture is always a photo of the library; a dropped or pasted file is uploaded first | one copy, one place to delete it, and the photo shows the notes it is in |
| Without a title of its own the first line is the title (`titled = 0`) | nobody names a shopping list |

## Data

`doc.note` the Markdown, `doc.peek` what a card shows (first 12 lines, counts, photos; `NotePeek`), `doc.text` the
words for search, `note_ref(doc_id, href)` every address in it. All written together by `fillNote`
(`server/noterow.ts`), so they never disagree. "In Notizen" on a photo, a file, an album or a note reads `note_ref`.
A reference to a person or a place also makes the note one of their mentions; one to a moment puts it among its files.
Notes that were made as Markdown files with "Neu" before are turned into notes by the migration; other `.md` files stay files.

## Saving

- The page sends 0.9 s after the last change, at the latest every 5 s, one request at a time. `PUT /api/notes/:id`
  names the content it goes on from (`mtime`). Another content on the server: 409, and the page asks "Neuere laden" or
  "Meine behalten" (`force`); what loses is an earlier version, never gone.
- What is not sent yet stays in `localStorage` (`monet-notiz-<id>`) and goes out when the network or the page is back.
- An earlier version is kept when it stood for 10 minutes or when much would be lost, not for every save.
- Vectors and dates follow 5 s after the last save (`settleNote`, `MONET_NOTE_SETTLE_MS`).
- A new note that is left empty is removed.

## HTTP API

```
POST /api/notes {folderId?, md?, title?}        -> DocSummary
GET  /api/notes/:id                             -> NoteOut {doc, md, refs, from}; from: the notes that lead here
PUT  /api/notes/:id {mtime, md?, title?, force?} -> NoteSaved {mtime, title, versions}; 409 when it has changed
POST /api/notes/:id/tick {n, text, done}        -> DocSummary; box n, only while it still says text
GET  /api/refs?q=&except=                       -> {refs}; what a note can point to, by name
POST /api/refs {hrefs}                          -> {refs}; names and pictures of addresses, `gone` when deleted
```
Items, files and albums carry `notes`. `/api/docs?kind=note` lists them, the last changed first.

## Client

- `/notizen`: papers in columns, boxes ticked right there. `/notiz/<id>`: the sheet. In another person's library it is
  the same sheet without tools.
- `lib/note-edit.ts`: every edit as a pure step on the blocks (tests/client-note-edit.test.ts).
  `lib/note-dom.ts`: blocks to elements and back. `lib/note-editor.ts`: a contenteditable around them. The browser may
  type inside one line, everything else (Enter, joining, paste, marks, lists, undo) is a step, so what is on screen is
  always what is saved. Words being composed by an IME are left alone until they are done.
- Typed at the start of a line: `[]` checklist, `-` list, `1.` numbers, `#` and `##` headings, `>` quote, `---` stroke.
  `@` proposes names. ⌘B, ⌘I, ⌘K, ⌘Z, Tab and Shift Tab in lists.
- A ticked box is each style's sun: a dab of light, Ernst's ring, Magritte's apple (`components/NoteLook.svelte`).

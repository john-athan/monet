<div align="center">

<img src="app/client/icons/icon-512.png" width="96" alt="Monet">

# Monet

**A household's photographs, kept the way a painter keeps a garden.**

</div>

Monet painted the same haystacks some twenty-five times, because the light kept changing and the haystacks didn't. A family
photo library is the same thing: the same lake every summer, the same tree every Christmas, the same faces getting
older. Monet (the app) is built around that. It runs on a server you own, holds every original untouched, and
paints the rest.

<img src="assets/screenshot.jpg" alt="A summer at Chiemsee in a fictional Monet library, with a colour timeline above the photos" width="960">

## Series, not albums

Any place you photographed in the same season in three different years becomes a series on its own:
*Herrsching im Winter*, one picture per year, side by side. Nobody makes these by hand. They are just there one day,
the way Monet's Rouen cathedrals are.

Across the top of the desktop gallery, or down the edge on a phone, a strip of brushstrokes lets you jump to
any month. Each month takes three colours from its photographs. You can pick out a summer at the sea and a
November indoors before you scroll to them.

## Three painters, four lights

Everyone in the household picks a painter. You see the same painting, type and colours when you visit their
library. Monet dabs light on a pond. Ernst hangs a ring of sun in a forest. Magritte floats an apple above a
night sea. The [artwork](app/docs/artwork.md) carries through to the map, the timeline and the backup apps.

Each painter has a palette for morning, noon, evening and night. Let the light follow the clock and the
device's dark mode, or choose a light yourself.

<img src="assets/lights.svg" alt="The three styles Monet, Ernst and Magritte, each in the light of morning, noon, evening and night" width="960">

## The darkroom is your browser

Finding "Im Schnee, ohne Oma" needs a model that understands pictures and faces. Monet does not send your photos
to anyone for that, and the server is a small machine that has better things to do. So while the app is open, the
*Dunkelkammer* runs in your own browser: SigLIP 2 learns what is in each picture, YuNet and SFace find and recognise
faces, and only the numbers go back to the server. Search understands German, people's names, seasons, years and
places, and if the strictest part of your query finds nothing, it tells you what it found without it.

Shots taken within two seconds of each other fold into one, and the sharpest is on top.

## Notes

A sheet of paper beside the photos: text, checklists, web links, photos in a row, and references to people, places,
albums, files and moments that always show what they point to. Type `@` and a name. Notes save themselves, keep their
earlier versions, and a photo tells you which notes it is in.

## Phones and Macs

The apps for Android and the Mac carry new photos home by themselves and open the library in a window of their own. The
Mac can also archive the original photos. [Backups and recovery](app/docs/replicas.md) covers choosing devices, keeping
private folders separate, and restoring files with the server offline. [Moving photos and files from Google](app/docs/migration.md)
shows how to review a local export, retain available dates and places, and verify a restore against the export.

## Open anything, upload nothing

Monet is also a viewer for the files on the Mac and the phone. Double-click a spreadsheet, a Word file, a PDF, a
mail (Outlook's .msg as well as .eml) or a photo and it opens in a Monet window straight from the disk, nothing uploaded. It reads only what the first screen
needs, so a sheet of two million cells is on screen in about a tenth of a second, and the arrow keys walk through the
rest of the folder. Press G for the Lichttisch, every file of the folder at once. One key puts a file into Monet when
you want to keep it there. A zip kept in Monet opens like a folder. On the Mac, `monet defaults set sheets` makes it the default app for a kind of file, and
`monet defaults reset` gives each type back.

It works on text too: select some in any program, right-click, and "In Monet anzeigen" shows it as what it is, HTML
rendered, a table as a sheet, SQL, XML and JSON laid out and coloured. Mails and HTML run no scripts and load nothing
from the net.

It also edits them, in place and with ⌘S: cells, rows and sheets in Excel and CSV, text, headings and lists in Word,
highlights, notes, a signature, forms and pages in a PDF, turning and cropping a photo, plain text and Markdown. Only
what changed is written back, so a one-cell change to a large workbook leaves the rest of the file as it was.

## Run your own

Monet is for people who trust each other, on a server one of them runs. There are no passwords and no mail:
everyone signs in with a passkey, and new people arrive by a link that works once.

The server calls libvips, ffmpeg and poppler (`pdftotext`, `pdfinfo`), so those must be installed. Documents and slides are rendered by LibreOffice (`MONET_SOFFICE`, default `soffice`).
The server refuses an upload chunk with a 507 while that would leave less than 10 GiB free on its data disk, so a large upload cannot fill a disk that other services share (`MONET_DISK_RESERVE`, in bytes, changes the limit).

```sh
cd app && bun install && bun run build.ts
bun tools/fetch-models.ts   # the pictures, faces and text models, into app/models
MONET_ORIGIN=https://photos.example MONET_SETUP_TOKEN=<long random string> bun server/main.ts
```

1. Put it behind HTTPS (passkeys need it), listening on 127.0.0.1: a Cloudflare Tunnel, or Caddy with
   `reverse_proxy 127.0.0.1:4320`. Set `MONET_ORIGIN` to the public address once, before the first passkey exists:
   passkeys are bound to its host name.
   The proxy must set `X-Forwarded-For` and overwrite what the client sent.
2. `MONET_SETUP_TOKEN` is a long random string you choose; without it nobody can make the first account. Opening `https://<host>/setup#<token>` makes the first account,
   an admin.
3. Invite from *Haushalt*, or `monet invite <name>` on the server (from a checkout: `bun server/main.ts invite <name>`). Send the link over a messenger.
4. A lost phone: an admin taps *Neuer Passkey* next to the person. A locked-out last admin runs
   `monet reset-passkeys <name>` on the server (`bun server/main.ts reset-passkeys <name>` from a checkout).

The contract every part builds against is [`docs/spec.md`](docs/spec.md); accounts are in
[`app/docs/accounts.md`](app/docs/accounts.md), the in-browser models in [`app/docs/ml.md`](app/docs/ml.md),
and the feed that tells a program of yours what you did on a day in [`app/docs/activity.md`](app/docs/activity.md).
The only dependency is Svelte. Everything else is Bun, SQLite, libvips, ffmpeg and the browser.

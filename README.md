<div align="center">

<img src="app/client/icons/icon-512.png" width="96" alt="Monet">

# Monet

**A household's photographs, kept the way a painter keeps a garden.**

</div>

Monet painted the same haystacks some twenty-five times, because the light kept changing and the haystacks didn't. A family
photo library is the same thing: the same lake every summer, the same tree every Christmas, the same faces getting
older. Monet (the app) is built around that. It runs on a server you own, holds every original untouched, and
paints the rest.

<img src="assets/screenshot.jpg" alt="Monet on the desktop: the timeline of a demo library with invented photos" width="720">

## Series, not albums

Any place you photographed in the same season in three different years becomes a series on its own:
*Herrsching im Winter*, one picture per year, side by side. Nobody makes these by hand. They are just there one day,
the way Monet's Rouen cathedrals are.

The timeline has a brushstroke band down its edge: every month is painted in the three colours its photos actually
contain, so a summer at the sea and a November indoors look different before you scroll to them.

## Three painters, four lights

Everyone in the household picks a painter, and the whole app takes on how that painter worked, down to the
underlines and the map. Monet dabs. Ernst rubs pencil over wood and hangs a ring sun in a forest. Magritte cuts a
day sky out of a night sea. And each of them follows the clock: morning, noon, evening and night are four palettes,
so the app at 22:00 is not the app at 10:00 with the brightness turned down.

<img src="assets/lights.svg" alt="The three styles Monet, Ernst and Magritte, each in the light of morning, noon, evening and night" width="860">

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

The Android app and the Mac menu bar agent do one thing: carry new photos home. The Mac also keeps a second copy of
every original, and the server knows which ones it has. A Google Takeout export imports with its dates and places
intact.

## Open anything, upload nothing

Monet is also a viewer for the files on the Mac and the phone. Double-click a spreadsheet, a Word file, a PDF, a
mail (Outlook's .msg as well as .eml) or a photo and it opens in a Monet window straight from the disk, nothing uploaded. It reads only what the first screen
needs, so a sheet of two million cells is on screen in about a tenth of a second, and the arrow keys walk through the
rest of the folder. Press G for the Lichttisch, every file of the folder at once. One key puts a file into Monet when
you want to keep it there. On the Mac, `monet defaults set sheets` makes it the default app for a kind of file, and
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

The server calls `vipsthumbnail` and `ffmpeg`, so libvips and ffmpeg must be installed.
The server refuses an upload chunk with a 507 while that would leave less than 10 GiB free on its data disk, so a large upload cannot fill a disk that other services share (`MONET_DISK_RESERVE`, in bytes, changes the limit).

```sh
cd app && bun install && bun run build.ts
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
[`app/docs/accounts.md`](app/docs/accounts.md), the in-browser models in [`app/docs/ml.md`](app/docs/ml.md).
The only dependency is Svelte. Everything else is Bun, SQLite, libvips, ffmpeg and the browser.

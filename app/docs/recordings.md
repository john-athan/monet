# Recordings

Audio somebody spoke into Monet. A recording is a file like any other (`docs/files.md`, kind `audio`): it lies in the
Ablage, on its day on the timeline, in the search, in the backup. What makes it a recording is `doc.recorded = 1`.

## Where it shows

`/audio` has two tabs that are pages: **Alles** (`/audio`, the timeline of all audio) and **Aufnahmen**
(`/audio/aufnahmen`, only recordings, newest first, with a search of their own). The navigation leads to the tab that was
open last on this device (`homeOf` in `client/lib/files.svelte.ts`). An imported voice memo gets there with "Zu Aufnahmen"
in its viewer, and out again in its details. A track with an album tag is music and is not offered it.

## Title

`doc.titled = 0`: nobody gave it a title. It is "Aufnahme, 14:30 Uhr" until the Mac has listened, then its first sentence,
cut to 60 characters (`spokenTitle`). A title somebody types stays; emptying the field (`PATCH {title: null}`) brings the
first sentence back. An imported file keeps the title it had. The cards show the words after the title, or "Text folgt".

## Server (`server/recording.ts`)

- `PUT /api/upload/:sha?recorded=1` with `mtime` = when it began. An MP4 or a WebM is taken as sound, which the general
  rules would take for a video. What is neither is filed as the file it is.
- A browser writes a stream: a fragmented MP4 or a WebM, without a length and without an index. The original is never
  changed; the render makes `<sha>-play.m4a` beside it (AAC is only repacked, Opus becomes AAC) with the index in front.
  `GET /media/doc/:id/play` serves that copy when there is one, to the player and to the Mac that transcribes it.
- The line: loudness in 96 parts, 0 to 99, in `doc.peek`. The samples are summed as ffmpeg writes them, never held.
- `GET /api/docs?kind=audio&recorded=1&q=` lists them. `DocSummary.rec` is `{titled, peaks, words, heard}`; `heard` is
  `wait` until the Mac has listened and `none` when there is nothing to understand (or it is over three hours).
- `PATCH /api/docs/:id {title?: string | null, recorded?: boolean}`.
- `permissions-policy` allows the microphone to the page itself, to nothing it embeds.

## Recording in the browser (`client/lib/recorder.svelte.ts`)

One recorder for the whole app. It goes on while you move between pages; its bar takes the place of the player
(`Dock.svelte` is the bar of both), and nothing plays meanwhile. What you record goes into your own library, also from a
visit in another one, where the button is not shown.

**Nothing is lost.** Every second the next piece goes into the browser's own database (`client/lib/recstore.ts`), with
the person it belongs to. It is deleted when the server has confirmed the file. A closed tab or a crash costs about two
seconds: Chrome hands over an MP4 one piece late (measured). What was left behind is sent on the next start, when the
connection comes back, and every 30 seconds; only for the person who recorded it. A lock per recording keeps a second tab
from sending what is still being spoken. Discarding can be undone for eight seconds. Signing out ends a recording and
keeps it.

**In the Mac app's window** the page has a microphone only because `mac/Info.plist` carries `NSMicrophoneUsageDescription`:
without it WebKit takes `navigator.mediaDevices` away. The window grants the microphone to the library's own page and never
the camera (`LibraryWindow.swift`); macOS asks the person once. A web view does not ask before it leaves a page, so the
window does it itself while something is recorded. Where there is no microphone the page says so, and an older window
offers "Im Browser aufnehmen": a plain http link, which the window hands to the browser because it is another origin.

## How it looks

The record button is the sun of the style: Monet's dab of light, Ernst's ring, Magritte's apple (`Sun.svelte`), and it
breathes with the voice. The line is painted in strokes (`Wave.svelte`): leaning by hand in Monet, cut in Ernst, ruled in
Magritte. The viewer (`RecordingView.svelte`) shows the transcript as a text in paragraphs, which end where the speaker
pauses; a click on a sentence plays from there.

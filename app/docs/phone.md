# The phone and the open page

The library on the phone is the web page in the browser's engine (Trusted Web Activity), so on its own it knows only
what the server has. The Android app around it tells it the rest: which photos of the backed up folders are not on the
server yet. They stand in their place in the timeline with a cloud, and turn into the real photo once it is there.

The page is also where the phone's backup is set up. **Von diesem Telefon sichern** at the top of *Geräte und Sicherung*
shows the photo folders and the two conditions, and moves their switches in the app. There is one place for them: the app's
own screen shows the switches only until a page has spoken to it (`Settings.pageHasSwitches`, reset with every opening), so
they stay reachable with an older server, in a browser without the channel and without a connection. That screen keeps what
a page cannot do: pairing, permissions, Android's file dialog for private folders, freeing space, restoring.

**The line.** The app asks the browser for a message channel to its page (`android OpenPage.kt`). The browser agrees
because `/.well-known/assetlinks.json` names the app with `delegate_permission/common.use_as_origin`; it hands the page a
`MessagePort` in one `message` event whose origin is `android-app://monet.kaleve.dev` (`client/lib/phone.svelte.ts`). A reload gets a new port, and
the app then tells everything again. Checked with Brave 1.101 on a Flip6.

**From the app to the page**, one JSON text each:

| Message | Meaning |
|---|---|
| `{phone}` | what the phone backs up: `device` (its number in `/api/devices`, 0 while unknown), `access` to the photos (`all`, `some`, `none`), `folders` with their counts and switches, `wifi`, `power`, `copies` (private folders and extra copies are on), `private` sources by name, the last `report`. `null` without a pairing. Sent on every change |
| `{ids, why}` | every photo that waits, the newest 60. `why`: `wifi`, `power`, `running` or empty. Sent on every change |
| `{id, at, video, w, h, src}` | one of them: capture time in ms, size and a preview of at most 360 px as a data URL. Sent once |

**From the page to the app** (app 0.10 and later):

| Message | Meaning |
|---|---|
| `{hello: 1}` | this page carries the switches |
| `{set: {what, id, on}}` | `folder` with its id, `wifi`, `power` or `copies` switched to `on`; `forget` ends a private source |

The app answers each one with `{phone}` as it is then. The page shows a switch moved at once and puts it back when no
answer comes within 6 seconds. The app obeys only the page of the server it is paired with, and only folders it knows
itself. Such a message can start uploads to that server; it cannot choose a private folder. That takes Android's own dialog
and the review in the app, which `monet://sicherung/ordner` and `/datei` open. Before that the page allows this phone to
send private files (`publish`, [replicas.md](replicas.md)), so one tap covers both.

**The switch to the real photo.** Both carry the same capture second, so the page drops a waiting one as soon as the
timeline has a photo of that second (`client/lib/waiting.ts`). It does not depend on the app, which Android may have ended.
A photo that leaves the list without a real one (deleted on the phone) goes after 12 seconds.

While the page is open the browser holds on to the app's process. Its ContentObserver therefore sees a new photo at once,
and Android does not end the process (`am kill` is refused). Should it end all the same, the page keeps what it was told,
and the next opening starts over. The browser binds the service by the library's own class name: a subclass under another
name in the manifest gets no channel.

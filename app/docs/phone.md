# Photos that wait on the phone

The library on the phone is the web page in the browser's engine (Trusted Web Activity), so on its own it knows only
what the server has. The Android app around it tells it the rest: which photos of the backed up folders are not on the
server yet. They stand in their place in the timeline with a cloud, and turn into the real photo once it is there.

**The line.** The app asks the browser for a message channel to its page (`android OpenPage.kt`). The browser agrees
because `/.well-known/assetlinks.json` names the app with `delegate_permission/common.use_as_origin`; it hands the page a
`MessagePort` in one `message` event whose origin is `android-app://monet.kaleve.dev` (`client/lib/phone.svelte.ts`). A reload gets a new port, and
the app then tells everything again. Checked with Brave 1.101 on a Flip6.

**The messages**, from the app to the page only, one JSON text each:

| Message | Meaning |
|---|---|
| `{ids, why}` | every photo that waits, the newest 60. `why`: `wifi`, `power`, `running` or empty. Sent on every change |
| `{id, at, video, w, h, src}` | one of them: capture time in ms, size and a preview of at most 360 px as a data URL. Sent once |

**The switch to the real photo.** Both carry the same capture second, so the page drops a waiting one as soon as the
timeline has a photo of that second (`client/lib/waiting.ts`). It does not depend on the app, which Android may have ended.
A photo that leaves the list without a real one (deleted on the phone) goes after 12 seconds.

While the page is open the browser holds on to the app's process. Its ContentObserver therefore sees a new photo at once,
and Android does not end the process (`am kill` is refused). Should it end all the same, the page keeps what it was told,
and the next opening starts over. The browser binds the service by the library's own class name: a subclass under another
name in the manifest gets no channel.

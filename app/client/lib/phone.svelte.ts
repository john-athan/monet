// The Android app around this page tells it which photos still wait for their backup (docs/phone.md). In a browser
// nobody ever speaks here and the list stays empty.
import { keyOf, read, type Waiting, type Why } from "./waiting";
import { checkPulse } from "./stores.svelte";

export const phone = $state({ items: [] as Waiting[], why: "" as Why });
let ids = new Set<number>();

/** A photo leaves the app's list the moment its upload is done, a little before its real picture can be here. Its
 *  preview stays that long; merge() hides it as soon as the real one shows. */
const LINGER = 12_000;

function hear(data: unknown) {
  const m = read(data);
  if (!m) return;
  if ("photo" in m) {
    phone.items = [...phone.items.filter(i => i.id !== m.photo.id), m.photo];
    return;
  }
  phone.why = m.why;
  const next = new Set(m.ids.map(keyOf)), gone = phone.items.filter(i => !next.has(i.id)).map(i => i.id);
  ids = next;
  if (!gone.length) return;
  void checkPulse();
  setTimeout(() => { phone.items = phone.items.filter(i => ids.has(i.id) || !gone.includes(i.id)); }, LINGER);
}

/** The browser hands over the app's end of the line in one message from our own origin; the rest comes through it. */
export function listenToApp() {
  addEventListener("message", e => {
    const port = e.ports?.[0];
    if (!port || e.origin !== location.origin) return;
    port.onmessage = x => hear(x.data);
    hear(e.data);
  });
}

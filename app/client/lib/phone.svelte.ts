// The Android app around this page tells it which photos still wait for their backup and what the phone backs up, and
// takes changes to those switches (docs/phone.md). In a browser nobody ever speaks here and all of it stays empty.
import { fromApp, keyOf, moved, read, type PhoneApp, type PhoneSet, type Waiting, type Why } from "./waiting";
import { checkPulse } from "./stores.svelte";
import { toast } from "./state.svelte";

/** `app` is null in a browser, with an app before 0.10 and while the phone is not paired. */
export const phone = $state({ items: [] as Waiting[], waiting: 0, why: "" as Why, app: null as PhoneApp | null });
let ids = new Set<number>();
let port: MessagePort | null = null;

export const onAndroid = /Android/.test(navigator.userAgent);
/** The app's own screen: what a page cannot do. Without the app Chrome stays on this page instead of going to the store. */
export const appLink = (path: "" | "/ordner" | "/datei" = "") =>
  `intent://sicherung${path}#Intent;scheme=monet;package=dev.kaleve.monet;S.browser_fallback_url=${encodeURIComponent(location.href)};end`;

/** A photo leaves the app's list the moment its upload is done, a little before its real picture can be here. Its
 *  preview stays that long; merge() hides it as soon as the real one shows. */
const LINGER = 12_000;
/** The app answers a switch within a moment. After this long it is gone, and the switch goes back. */
const ANSWER = 6_000;
let timer: ReturnType<typeof setTimeout> | undefined, before: PhoneApp | null = null;

export function change(set: PhoneSet) {
  if (!port || !phone.app) return;
  before ??= $state.snapshot(phone.app);
  phone.app = moved(phone.app, set);
  port.postMessage(JSON.stringify({ set }));
  clearTimeout(timer);
  timer = setTimeout(() => {
    phone.app = before; before = null;
    toast("Das Telefon hat die Änderung nicht bestätigt. Schließe Monet und öffne es neu.");
  }, ANSWER);
}

function hear(data: unknown) {
  const m = read(data);
  if (!m) return;
  if ("app" in m) { clearTimeout(timer); before = null; phone.app = m.app; return; }
  if ("photo" in m) {
    phone.items = [...phone.items.filter(i => i.id !== m.photo.id), m.photo];
    return;
  }
  phone.why = m.why; phone.waiting = m.ids.length;
  const next = new Set(m.ids.map(keyOf)), gone = phone.items.filter(i => !next.has(i.id)).map(i => i.id);
  ids = next;
  if (!gone.length) return;
  void checkPulse();
  setTimeout(() => { phone.items = phone.items.filter(i => ids.has(i.id) || !gone.includes(i.id)); }, LINGER);
}

/** The browser hands over the app's end of the line in one message; the rest comes through it. */
export function listenToApp() {
  addEventListener("message", e => {
    const p = e.ports?.[0];
    if (!p || !fromApp(e.origin, location.host)) return;
    port = p;
    p.onmessage = x => hear(x.data);
    p.postMessage('{"hello":1}');  // the app learns that this page carries its switches
    hear(e.data);
  });
}

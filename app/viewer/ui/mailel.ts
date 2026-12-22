// A mail as DOM: who, to whom, when, what is attached, and the body. Used by the viewer and by the Ablage's page, so it
// brings its own few rules along (CSS) and knows no bridge.
//
// The HTML of a mail comes from strangers: ui/frame.ts draws it (no scripts, nothing loaded, so no pixel tells the sender
// that the mail was opened).
import type { Addr, Mail, MailAtt } from "../types";
import { mailWhen } from "../read/mail";
import { h } from "./dom";
import { framedSelection, harmless, keepKeys, remoteHint, safeFrame } from "./frame";

const CSS = `
.mail{max-width:860px;margin:0 auto;padding:28px 20px 80px;font-size:15px;line-height:1.5}
.mail .mail{padding:14px 0 4px;margin:0}
.mail h1,.mail h2{font-family:var(--font-display);font-weight:400;font-size:27px;line-height:1.2;margin:0 0 14px;overflow-wrap:anywhere}
.mail .mail h2{font-size:20px}
.mail dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 14px;margin:0;font-size:14px}
.mail dt{color:var(--muted)}.mail dd{margin:0;overflow-wrap:anywhere}
.mail .ma{color:var(--muted)}
.mail .atts{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0;padding:0;list-style:none}
.mail .atts li{display:flex;max-width:100%}
.mail .atts button+button{flex:none;align-items:center;margin-left:-1px;padding:7px 10px;color:var(--muted);border-radius:0 10px 10px 0}
.mail .atts button:not(:only-child):first-child{border-radius:10px 0 0 10px}
.mail .atts button{display:flex;align-items:baseline;gap:8px;max-width:100%;padding:7px 12px;border:1px solid var(--rule);border-radius:10px;background:var(--surface);color:var(--ink);font:inherit;font-size:13.5px;text-align:left;cursor:pointer}
.mail .atts button:hover{background:var(--surface-2)}
:is(:root[data-theme=ernst],:root[data-theme=magritte]) .mail :is(.atts button,.paper){border-radius:0}
.mail .an{overflow-wrap:anywhere}.mail .as{color:var(--muted);white-space:nowrap}
.mail .mb{margin-top:20px;padding-top:20px;border-top:1px solid var(--rule)}
.mail .plain{white-space:pre-wrap;overflow-wrap:anywhere}.mail .plain .q{color:var(--muted)}
.mail .paper{display:block;box-sizing:border-box;width:100%;height:120px;border:1px solid var(--rule);border-radius:8px;background:#fff}
.mail .hint{margin:0 0 10px;font-size:13px;color:var(--muted)}
.mail details{margin-top:16px;padding:10px 14px;border:1px solid var(--rule);border-radius:10px}
.mail summary{cursor:pointer;overflow-wrap:anywhere}
@media (max-width:640px){.mail{padding:18px 14px 80px}.mail h1{font-size:22px}}
`;
export function fileSize(n: number): string {
  return n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : `${(n / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
}
/** A name an attachment can be saved under: no path, no control or direction characters, never hidden. */
export function safeName(name: string): string {
  const n = name.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\\/:]/g, "-").replace(/^[.\s]+/, "").trim();
  if (n.length <= 150) return n || "Anhang";
  const dot = n.lastIndexOf("."), ext = dot > 0 && n.length - dot <= 12 ? n.slice(dot) : "";
  return n.slice(0, 150 - ext.length) + ext;
}

const cidKey = (s: string) => { let t = s.trim(); try { t = decodeURIComponent(t); } catch { /* as it is */ } return t.replace(/^<|>$/g, "").toLowerCase(); };
const PICTURE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/, PIC_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", avif: "image/avif" };
const pictureType = (a: MailAtt) => (PICTURE.test(a.mime) ? a.mime : PIC_EXT[a.name.split(".").pop()!.toLowerCase()] ?? "");

/** The body for its frame, and which attachments it shows as pictures. */
function bodyOf(m: Mail, url: (b: Blob) => string) {
  const shown = new Set<MailAtt>(), urls = new Map<MailAtt, string>();
  const r = harmless(m.html!, src => {
    const key = cidKey(src.replace(/^cid:/i, ""));
    const att = m.attachments.find(a => a.cid && cidKey(a.cid) === key) ?? m.attachments.find(a => a.name.toLowerCase() === key), type = att && pictureType(att);
    if (!att?.bytes || !type) return null;
    if (!urls.has(att)) urls.set(att, url(new Blob([att.bytes() as BlobPart], { type })));
    shown.add(att);
    return urls.get(att)!;
  });
  return { ...r, shown };
}

function people(list: Addr[]): Node[] {
  return list.flatMap((a, i): Node[] => [
    ...(i ? [document.createTextNode(", ")] : []),
    ...(a.name ? [document.createTextNode(a.name), ...(a.mail ? [h("span", { class: "ma" }, ` <${a.mail}>`)] : [])] : [document.createTextNode(a.mail)]),
  ]);
}

export interface MailEl {
  el: HTMLElement;
  /** What a find walks: the head and the plain text, then each body in its frame. */
  roots(): HTMLElement[];
  /** Resolves when the bodies on the page are drawn. */
  ready: Promise<void>;
  /** The text selected in a body: its frame has a selection of its own. */
  selection(): string | null;
  destroy(): void;
}

/** `open` gets an attachment that was pressed, `save` one whose arrow was (without `open`, pressing it saves it too); `home` takes the focus back when a click put it into a frame. */
export function mailEl(mail: Mail, o: { save(name: string, bytes: Uint8Array): void; open?(name: string, bytes: Uint8Array): void; home?: () => HTMLElement | null }): MailEl {
  const urls: string[] = [], frames: HTMLIFrameElement[] = [], waits: Promise<void>[] = [], stops: (() => void)[] = [];
  const url = (b: Blob) => { const u = URL.createObjectURL(b); urls.push(u); return u; };

  function plain(t: string): HTMLElement {
    const el = h("div", { class: "plain" });
    for (const l of t.replace(/\r\n?/g, "\n").trim().split(/(?<=\n)/)) el.append(l.startsWith(">") ? h("span", { class: "q" }, l) : l);
    return el;
  }

  function build(m: Mail, top: boolean): HTMLElement {
    const body = m.html ? bodyOf(m, url) : null;
    const line = (k: string, v: Node[]) => (v.length ? [h("dt", null, k), h("dd", null, ...v)] : []);
    const list = m.attachments.filter(a => !a.mail && a.bytes && !body?.shown.has(a) && !(a.hidden && body));
    const el = h("article", { class: "mail" });
    if (m.subject || m.from || m.to.length) el.append(h(top ? "h1" : "h2", null, m.subject || "(Kein Betreff)"), h("dl", null,
      ...line("Von", people(m.from ? [m.from] : [])), ...line("An", people(m.to)), ...line("Kopie", people(m.cc)), ...line("Blindkopie", people(m.bcc)),
      ...line("Datum", m.date ? [document.createTextNode(mailWhen(m.date))] : [])));
    if (list.length) el.append(h("ul", { class: "atts", "aria-label": "Anhänge" }, ...list.map(a => h("li", null,
      h("button", { type: "button", title: o.open ? "Anhang öffnen" : "Anhang sichern", onclick: () => (o.open ?? o.save)(safeName(a.name), a.bytes!()) }, h("span", { class: "an" }, a.name), h("span", { class: "as" }, fileSize(a.size))),
      o.open ? h("button", { type: "button", title: "Anhang sichern", "aria-label": `${a.name} sichern`, onclick: () => o.save(safeName(a.name), a.bytes!()) }, "↓") : null))));
    const b = h("div", { class: "mb" });
    if (body) {
      if (body.remote) b.append(h("p", { class: "hint" }, remoteHint(body.remote)));
      const f = safeFrame(body.doc, m.subject || "Nachricht");
      frames.push(f.el); waits.push(f.ready); stops.push(f.stop);
      b.append(f.el);
    } else b.append(m.text?.trim() ? plain(m.text) : h("p", { class: "hint" }, "Diese Nachricht hat keinen Text."));
    el.append(b);
    for (const a of m.attachments) if (a.mail) {
      const inner = a.mail, box = h("details", null, h("summary", null, `Angehängte Nachricht: ${inner.subject || a.name}`));
      box.addEventListener("toggle", () => { if (box.open && box.childElementCount === 1) box.append(build(inner, false)); });
      el.append(box);
    }
    return el;
  }

  const root = h("div", null, h("style", null, CSS), build(mail, true));
  if (o.home) stops.push(keepKeys(() => frames, o.home));
  return {
    el: root,
    roots: () => [...root.querySelectorAll<HTMLElement>(".mail>h1,.mail>h2,.mail>dl,.mail .an,.mail .plain,iframe.paper")].map(e => (e instanceof HTMLIFrameElement ? e.contentDocument?.body : e)).filter((e): e is HTMLElement => !!e),
    ready: Promise.all(waits).then(() => {}),
    selection: () => framedSelection(frames),
    destroy() { stops.forEach(f => f()); urls.forEach(u => URL.revokeObjectURL(u)); },
  };
}

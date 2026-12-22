// HTML from somewhere else, drawn so that it can do nothing: active parts taken out, in an <iframe sandbox> without
// scripts, under a policy that loads nothing from anywhere. Links are shown, never followed. For mails and HTML files.
import { h } from "./dom";

const FRAME_CSS = `html{height:auto!important;display:flow-root;background:#fff;color:#1d1d1f;color-scheme:light;font:15px/1.5 -apple-system,system-ui,"Segoe UI",Roboto,sans-serif}body{height:auto!important;min-height:0!important;margin:16px!important;overflow-wrap:break-word}img{max-width:100%}a,.monet-a{color:#0b57d0;text-decoration:underline}::highlight(find){background:#f7c59f}::highlight(find-cur){background:#ee7a2f;color:#22252b}`;
const POLICY = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'";

export const remoteHint = (n: number) => (n === 1 ? "Ein Bild aus dem Netz wird nicht geladen." : `${n} Bilder aus dem Netz werden nicht geladen.`);

/** `picture` answers the blob url behind an img's src, or null when it is not at hand. */
export function harmless(html: string, picture: (src: string) => string | null): { doc: string; remote: number } {
  const d = new DOMParser().parseFromString(html, "text/html");
  let remote = 0;
  d.querySelectorAll("script,iframe,frame,frameset,object,embed,applet,base,meta,link,template,noscript,audio,video,source,portal,title").forEach(e => e.remove());
  // a form cannot be sent from the frame; its fields would only look as if
  d.querySelectorAll("input,button,select,textarea").forEach(e => e.setAttribute("disabled", ""));
  for (const e of d.querySelectorAll("*")) {
    for (const a of [...e.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on") || n === "srcset" || n === "action" || n === "formaction" || n === "ping" || n === "autofocus" || n === "background") e.removeAttribute(a.name);
      else if (n === "href" || n === "xlink:href") {
        e.removeAttribute(a.name);
        if (e.localName === "a" || e.localName === "area") { e.classList.add("monet-a"); e.setAttribute("title", a.value.trim()); }
      }
    }
    if (e.localName !== "img" && e.localName !== "image") continue;
    const src = (e.getAttribute("src") ?? "").trim();
    if (/^data:image\//i.test(src)) continue;
    const at = src ? picture(src) : null;
    if (at) { e.setAttribute("src", at); continue; }
    // a picture of one pixel is there to count readers, nobody misses it
    if (/^(?:https?:)?\/\//i.test(src) && !(Number(e.getAttribute("width") ?? 9) <= 2 || Number(e.getAttribute("height") ?? 9) <= 2)) remote++;
    e.removeAttribute("src");
    if (!e.getAttribute("alt")) (e as HTMLElement).style.display = "none";
  }
  const styles = [...d.head.querySelectorAll("style")].map(s => s.outerHTML).join("");
  return { doc: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">${styles}<style>${FRAME_CSS}</style></head>${d.body.outerHTML}</html>`, remote };
}

/** As high as what is in it, so the page around it scrolls. */
function fit(f: HTMLIFrameElement) {
  const d = f.contentDocument, root = d?.documentElement;
  if (!root || !d.body || !f.clientWidth) return;
  // a newsletter with a fixed width is made to fit a narrow screen, down to a size that can still be read; wider ones scroll
  root.style.setProperty("zoom", "1");
  const high = root.getBoundingClientRect().height, over = root.scrollWidth / f.clientWidth, z = over > 1.01 ? Math.max(0.6, 1 / over) : 1;
  if (z < 1) root.style.setProperty("zoom", String(z));
  // (engines differ in whether a zoomed box is measured in its own pixels, so the height is worked out from the unzoomed one)
  const height = `${Math.ceil(high * z) + 2 + (over * z > 1.01 ? 16 : 0)}px`;
  if (f.style.height !== height) f.style.height = height;
}

/** The frame for a document of harmless(). `ready` resolves when it and its pictures are drawn. */
export function safeFrame(doc: string, title: string, height = 120): { el: HTMLIFrameElement; ready: Promise<void>; stop(): void } {
  // allow-same-origin without allow-scripts: this page may measure and search the body, the body can do nothing
  const f = h("iframe", { class: "paper", sandbox: "allow-same-origin", title, scrolling: "auto", referrerpolicy: "no-referrer" });
  f.style.height = `${height}px`;
  const ready = new Promise<void>(done => {
    const late = setTimeout(done, 3000);
    f.addEventListener("load", () => {
      fit(f);
      // the pictures are in memory, but they are decoded after the load
      void Promise.allSettled([...(f.contentDocument?.images ?? [])].filter(i => i.src).map(i => i.decode())).then(() => { fit(f); clearTimeout(late); done(); });
    });
  });
  let w = 0;
  const seen = new ResizeObserver(() => { if (f.clientWidth !== w) { w = f.clientWidth; fit(f); } });
  seen.observe(f);
  f.srcdoc = doc;
  return { el: f, ready, stop: () => seen.disconnect() };
}

/** A click into a frame moves the keys there, where nothing listens: they come back to `home`, the selection stays. */
export function keepKeys(frames: () => HTMLIFrameElement[], home: () => HTMLElement | null): () => void {
  const back = () => setTimeout(() => { if (frames().includes(document.activeElement as HTMLIFrameElement)) home()?.focus({ preventScroll: true }); }, 0);
  addEventListener("blur", back);
  return () => removeEventListener("blur", back);
}
/** What is selected inside the frames: each has a selection of its own. */
export function framedSelection(frames: HTMLIFrameElement[]): string | null {
  if (getSelection()?.toString()) return null;
  for (const f of frames) { const t = f.contentWindow?.getSelection()?.toString(); if (t) return t; }
  return null;
}

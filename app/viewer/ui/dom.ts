// A tiny element builder; the viewer has no framework.
type Kid = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, any> | null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}
export const raf = (f: () => void) => requestAnimationFrame(f);
export function debounce<A extends any[]>(f: (...a: A) => void, ms: number) {
  let t: any;
  return (...a: A) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); };
}
export const MSG_UNREADABLE = "Diese Datei lässt sich nicht lesen.";
export function errorBox(msg = MSG_UNREADABLE): HTMLElement {
  return h("div", { class: "msg", role: "alert" }, h("p", null, msg));
}

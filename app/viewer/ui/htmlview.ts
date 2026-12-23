// An HTML file: rendered, and its text one button (or Enter) away, where it is edited like any text.
import type { TextDoc } from "../types";
import { h, errorBox } from "./dom";
import { iconBtn } from "./icon";
import { DomFinder, findBar } from "./find";
import { framedSelection, harmless, keepKeys, remoteHint, safeFrame } from "./frame";
import { textView } from "./textview";
import type { Entry } from "./entries";
import type { Ctx, View } from "./view";

function rendered(e: Entry): View {
  const scroller = h("div", { class: "htmlview", tabindex: 0 }), root = h("div", null, scroller), frames: HTMLIFrameElement[] = [];
  let destroyed = false, stop = () => {};
  const finder = new DomFinder(() => frames.map(f => f.contentDocument?.body).filter((b): b is HTMLElement => !!b));
  const bar = findBar(q => finder.run(q), d => finder.step(d), () => { finder.clear(); scroller.focus({ preventScroll: true }); });
  scroller.style.cssText = "position:absolute;inset:0";
  root.append(bar.el);
  // the whole text is needed before it can be drawn
  const whole = new Promise<void>(r => { const look = () => { if (e.done || e.err) { e.subs.delete(look); r(); } }; e.subs.add(look); look(); });
  const ready = whole.then(async () => {
    if (destroyed) return;
    if (e.err) { root.replaceChildren(errorBox()); return; }
    const { doc, remote } = harmless((e.data as TextDoc).lines.join("\n"), () => null);
    if (remote) scroller.append(h("p", { class: "hint" }, remoteHint(remote)));
    const f = safeFrame(doc, e.item.name, scroller.clientHeight || 600), keys = keepKeys(() => frames, () => scroller);
    frames.push(f.el); stop = () => { f.stop(); keys(); };
    scroller.append(f.el);
    await f.ready;
  });
  return {
    el: root, ready,
    focus: () => scroller.focus({ preventScroll: true }),
    copyText: () => framedSelection(frames),
    key(cmd) {
      if (cmd === "find") { bar.open(); return true; }
      if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
      return false;
    },
    destroy() { destroyed = true; finder.clear(); stop(); },
  };
}

export function htmlView(e: Entry, ctx: Ctx): View {
  const kept = ctx.keep as { source?: boolean } | undefined;
  let source = !!kept?.source, cur: View = source ? textView(e, ctx) : rendered(e);
  const root = h("div", { class: "mdedit" });
  const lay = () => root.replaceChildren(cur.el, source ? iconBtn("dokumente", "Gerendert", () => swap(), "modes") : iconBtn("quelltext", "Quelltext", () => swap(), "modes"));
  function swap(then?: (v: View) => void) {
    // what was typed is in the text view only: it is saved or thrown away before the file is rendered again
    if (source && cur.editor?.log.dirty) { ctx.status("Erst sichern, dann rendern.", true); return; }
    cur.destroy();
    source = !source;
    cur = source ? textView(e, { ...ctx, keep: undefined }) : rendered(e);
    lay(); ctx.changed();
    void cur.ready.then(() => { cur.focus?.(); if (then) setTimeout(() => then(cur), 0); });
  }
  lay();
  return {
    el: root, ready: cur.ready,
    get editor() { return cur.editor; },
    focus: () => cur.focus?.(),
    copyText: () => cur.copyText?.() ?? null,
    key(cmd, shift) {
      if (!source && (cmd === "enter" || cmd === "f2")) { swap(v => v.key?.("f2", false)); return true; }
      return cur.key?.(cmd, shift) ?? false;
    },
    typed: ch => (source ? cur.typed?.(ch) ?? false : false),
    keep: () => ({ ...(cur.keep?.() as object ?? {}), source }),
    destroy() { cur.destroy(); },
  };
}

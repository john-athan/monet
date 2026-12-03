// Markdown is read rendered and edited as its text: the first key, Enter or a double click turns the rendered view
// into the text view in edit mode. After a save the file is shown rendered again, unless it was being edited.
import { h } from "./dom";
import type { Entry } from "./entries";
import { markdownView } from "./reading";
import { textView } from "./textview";
import type { Ctx, View } from "./view";

export function markdownEditView(e: Entry, ctx: Ctx): View {
  const kept = ctx.keep as { md?: boolean } | undefined;
  let cur: View = kept && kept.md === false ? textView(e, ctx) : markdownView(e);
  const isText = () => cur !== rendered;
  const rendered = cur;
  const root = h("div", { class: "mdedit" }, cur.el);
  function toText(then: (t: View) => void) {
    if (isText()) { then(cur); return; }
    const t = textView(e, { ...ctx, keep: undefined });
    rendered.destroy();
    cur = t;
    root.replaceChildren(t.el);
    void t.ready.then(() => setTimeout(() => then(t), 0)); // the editor arms once the line format is read
  }
  const v: View = {
    el: root,
    ready: cur.ready,
    get editor() { return cur.editor; },
    focus: () => cur.focus?.(),
    copyText: () => cur.copyText?.() ?? null,
    key(cmd, shift) {
      if (!isText() && (cmd === "enter" || cmd === "f2")) { toText(t => t.key?.("f2", false)); return true; }
      return cur.key?.(cmd, shift) ?? false;
    },
    typed(ch) {
      if (isText()) return cur.typed?.(ch) ?? false;
      toText(t => t.typed?.(ch));
      return true;
    },
    keep: () => ({ ...(cur.keep?.() as object ?? {}), md: !isText() }),
    destroy() { cur.destroy(); },
  };
  root.addEventListener("dblclick", () => { if (!isText()) toText(t => t.key?.("f2", false)); });
  return v;
}

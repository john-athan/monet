// The viewer's side of a mail: the scroller, the find bar, and attachments opened in a window of their own or saved next to the file.
import type { Mail } from "../types";
import { h, errorBox } from "./dom";
import { DomFinder, findBar } from "./find";
import { mailEl, type MailEl } from "./mailel";
import { openBytes, writeFile } from "./bridge";
import type { Entry } from "./entries";
import type { Ctx, View } from "./view";

export function mailView(e: Entry, ctx: Ctx): View {
  const scroller = h("div", { class: "mailview", tabindex: 0 }), root = h("div", { class: "mailwrap" }, scroller);
  let m: MailEl | null = null, destroyed = false, saving = false;
  const finder = new DomFinder(() => m?.roots() ?? []);
  const bar = findBar(q => finder.run(q), d => finder.step(d), () => { finder.clear(); scroller.focus({ preventScroll: true }); });
  root.append(bar.el);
  async function save(name: string, bytes: Uint8Array) {
    if (saving) return;
    saving = true;
    ctx.status("…");
    try {
      const r = await writeFile(ctx.item, bytes, { copy: name });
      if (destroyed) return;
      if (!r.ok) ctx.status(r.message ?? "Das ließ sich nicht schreiben.", true);
      else if (r.pending) ctx.status(""); // Android asks where it goes
      else { ctx.rowChanged?.(); ctx.status(`Gesichert als ${r.name ?? name}.`, true); }
    } finally { saving = false; }
  }
  async function open(name: string, bytes: Uint8Array) {
    if (saving) return;
    saving = true;
    try {
      const r = await openBytes(ctx.item, bytes, name);
      if (!r.ok && !destroyed) ctx.status(r.message ?? "Der Anhang lässt sich nicht öffnen.", true);
    } finally { saving = false; }
  }
  const ready = e.ready.then(async () => {
    if (destroyed) return;
    if (e.err || !e.data) { root.replaceChildren(errorBox()); return; }
    m = mailEl(e.data as Mail, { open: (n, b) => { void open(n, b); }, save: (n, b) => { void save(n, b); }, home: () => scroller });
    scroller.append(m.el);
    await m.ready;
  });
  return {
    el: root, ready,
    focus: () => scroller.focus({ preventScroll: true }),
    copyText: () => m?.selection() ?? null,
    key(cmd) {
      if (cmd === "find") { bar.open(); return true; }
      if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
      return false;
    },
    destroy() { destroyed = true; finder.clear(); m?.destroy(); },
  };
}

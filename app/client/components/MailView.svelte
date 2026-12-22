<script lang="ts">
  // A mail, read in the browser from the original by the viewer's own reader (docs/viewer.md, "Mails"). An attachment is
  // downloaded when it is pressed; the body stands in a frame without scripts that loads nothing from the net.
  import type { DocDetail } from "../../shared/types";
  import { readMail } from "../../viewer/read/mail";
  import { mailEl, type MailEl } from "../../viewer/ui/mailel";
  import { DomFinder } from "../../viewer/ui/find";
  import Loading from "./Loading.svelte";
  let { detail, q = "", at = 0, onfound }: { detail: DocDetail; q?: string; at?: number; onfound?: (n: number) => void } = $props();
  let box: HTMLElement | undefined = $state(), m = $state.raw<MailEl | null>(null), error = $state("");
  const finder = new DomFinder(() => m?.roots() ?? []);

  function save(name: string, bytes: Uint8Array) {
    const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = u; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  }
  $effect(() => {
    const el = box, id = detail.id;
    if (!el) return;
    const ctl = new AbortController();
    let mine: MailEl | null = null;
    fetch(`/media/doc/${id}/o`, { credentials: "same-origin", signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); })
      .then(async b => {
        mine = mailEl(readMail(new Uint8Array(b)), { save, home: () => el });
        el.append(mine.el);
        await mine.ready;
        if (!ctl.signal.aborted) m = mine;
      })
      .catch(e => { if (e?.name !== "AbortError") error = "Diese Nachricht lässt sich nicht lesen."; });
    return () => { ctl.abort(); finder.clear(); mine?.destroy(); mine?.el.remove(); m = null; };
  });
  // the page's find bar: a new query searches, `at` moves through the hits
  $effect(() => { if (!m) return; finder.run(q); onfound?.(finder.ranges.length); });
  $effect(() => { const k = at; if (!m || !finder.ranges.length || k === finder.cur) return; finder.cur = k - 1; finder.step(1); });
  // a selection inside the frame is not the page's, so the page copies it
  $effect(() => {
    const copy = (e: ClipboardEvent) => { const t = m?.selection(); if (t && e.clipboardData && !(e.target as Element)?.closest?.("input, textarea")) { e.clipboardData.setData("text/plain", t); e.preventDefault(); } };
    addEventListener("copy", copy); return () => removeEventListener("copy", copy);
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="scroll" bind:this={box} tabindex="0" role="region" aria-label="Nachricht {detail.title}">
  {#if error}<p class="note" role="alert">{error}</p>{:else if !m}<Loading text="Die Nachricht kommt" />{/if}
</div>

<style>
  .scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
  .scroll:focus { outline: none; }
  .note { padding: 24px; color: var(--muted); text-align: center; }
</style>

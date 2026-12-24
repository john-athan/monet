<script lang="ts">
  // The small picture of something in Monet: a photo, a face, a file's cover, else its icon.
  import type { NoteRef } from "../../shared/types";
  import { coverUrl, KINDS } from "../lib/files.svelte";
  import Pic from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  let { ref: r, size = 44 }: { ref: NoteRef; size?: number } = $props();
  let broken = $state(false);
  const ICON: Record<NoteRef["kind"], string> = { foto: "bild", datei: "dokumente", notiz: "notiz", person: "personen", ort: "ort", album: "album", moment: "kalender", serie: "folge", ordner: "ordner", suche: "suche" };
</script>
<span class="t" class:round={r.kind === "person"} style="width:{size}px;height:{size}px" aria-hidden="true">
  {#if r.face != null}<img src="/media/face/{r.face}" alt="" width={size} height={size} />
  {:else if r.item}<Pic id={r.item.id} w={r.item.w} h={r.item.h} color={r.item.color} square sizes="{size}px" />
  {:else if r.doc && r.doc.kind !== "note" && r.doc.w > 0 && !broken}<img src={coverUrl(r.doc.id)} alt="" onerror={() => (broken = true)} />
  {:else}<Icon name={r.doc && r.doc.kind !== "note" ? KINDS[r.doc.kind].icon : ICON[r.kind]} size={Math.round(size * 0.46)} />{/if}
</span>
<style>
  .t { flex: none; display: grid; place-items: center; border-radius: 8px; overflow: hidden; background: var(--surface-2); color: var(--muted); }
  .round { border-radius: 50%; }
  img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
</style>

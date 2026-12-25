<script lang="ts">
  // A photo that is only on this phone so far, in the place it will have (lib/waiting.ts). It has no page yet: a tap says
  // what it waits for and leads to the app's backup screen.
  import { WHY, type Waiting } from "../lib/waiting";
  import { phone } from "../lib/phone.svelte";
  import { toast } from "../lib/state.svelte";
  import { shortDate } from "../lib/format";
  import Icon from "./Icon.svelte";
  let { item }: { item: Waiting } = $props();
  const tell = () => toast(`${WHY[phone.why]}.`, { ms: 6000, action: { label: "Sicherung", run: () => { location.href = "monet://sicherung"; } } });
</script>
<button type="button" class="waiting" class:running={phone.why === "running"} aria-label="{item.kind === 'video' ? 'Video' : 'Foto'}, {shortDate(item.takenAt)}, {WHY[phone.why]}" onclick={tell}>
  <img src={item.local} alt="" draggable="false" />
  {#if item.kind === "video"}<span aria-hidden="true" class="badge r"><Icon name="play" size={10} /></span>{/if}
  <span aria-hidden="true" class="badge l"><Icon name="cloud" size={14} sw={2} /></span>
</button>
<style>
  .waiting { position: relative; display: block; width: 100%; height: 100%; padding: 0; border: 0; border-radius: var(--photo); overflow: hidden; background: var(--surface-2); }
  img { width: 100%; height: 100%; object-fit: cover; display: block; opacity: .78; }
  .waiting::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--soft-edge); pointer-events: none; }
  .badge { position: absolute; bottom: 7px; display: grid; place-items: center; min-width: 26px; height: 22px; padding: 0 6px; border-radius: var(--control); background: rgb(12 18 24 / .68); color: white; }
  .badge.l { left: 7px; } .badge.r { right: 7px; }
  .running .badge.l { background: var(--water); color: var(--on-ink); }
</style>

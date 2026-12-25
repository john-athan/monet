<script lang="ts">
  // The bar of the global player (lib/player.svelte.ts): only there while something is queued.
  import { app, within } from "../lib/state.svelte";
  import { duration } from "../lib/format";
  import { player, current, toggle, next, prev, seek, close } from "../lib/player.svelte";
  import Icon from "./Icon.svelte";
  import Link from "./Link.svelte";
  import CoverArt from "./CoverArt.svelte";
  import Dock from "./Dock.svelte";
  let { bare = false }: { bare?: boolean } = $props();
  const d = $derived(current());
  const t = (s: number) => duration(s * 1000);
  const sub = $derived([d?.by, d?.album].filter(Boolean).join(" · "));
</script>
{#if d}
  <Dock label="Player" {bare}><div class="bar" class:wide={app.wide}>
    <Link href={within(`/datei/${d.id}`, d.owner ?? undefined)} raw class="cov" aria-label="{d.title} öffnen"><CoverArt doc={d} eager /></Link>
    <div class="who">
      <b>{d.title}</b>
      <span class="s">{player.error || sub || (d.rec ? "Aufnahme" : "Audio")}</span>
    </div>
    <div class="keys">
      <button type="button" class="key" aria-label="Zurück" title="Zurück" disabled={player.index <= 0 && player.pos < 1} onclick={prev}><Icon name="vorher" size={20} /></button>
      <button type="button" class="key main" aria-label={player.playing ? "Pause" : "Abspielen"} title={player.playing ? "Pause" : "Abspielen"} onclick={toggle}><Icon name={player.playing ? "pause" : "play"} size={22} /></button>
      <button type="button" class="key" aria-label="Weiter" title="Weiter" disabled={player.index >= player.queue.length - 1} onclick={next}><Icon name="weiter" size={20} /></button>
    </div>
    <div class="seek tnum">
      <span class="tm" aria-hidden="true">{t(player.pos)}</span>
      <input type="range" min="0" max={Math.max(1, Math.round(player.dur))} step="1" value={Math.min(player.pos, player.dur || player.pos)} aria-label="Position" aria-valuetext="{t(player.pos)} von {t(player.dur)}" disabled={!player.dur} oninput={e => seek(Number(e.currentTarget.value))} />
      <span class="tm" aria-hidden="true">{t(player.dur)}</span>
    </div>
    <button type="button" class="key quiet x" aria-label="Player schließen" title="Player schließen" onclick={close}><Icon name="x" size={18} sw={2} /></button>
  </div></Dock>
{/if}
<style>
  .bar { height: 100%; display: grid; grid-template-columns: 52px minmax(0, 1fr) auto 36px; grid-template-areas: "c w k x" "s s s s"; align-items: center; gap: 2px 10px; }
  .bar :global(.cov) { grid-area: c; display: block; width: 52px; height: 52px; border-radius: 8px; overflow: hidden; box-shadow: inset 0 0 0 1px var(--rule); }
  .who { grid-area: w; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
  .who b { font-size: 14px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .s { font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .keys { grid-area: k; display: flex; align-items: center; }
  .x { grid-area: x; }
  .seek { grid-area: s; display: flex; align-items: center; gap: 8px; min-width: 0; }
  .tm { flex: none; min-width: 36px; font-size: 11.5px; color: var(--muted); }
  .tm:first-child { text-align: right; }
  input { flex: 1; min-width: 0; height: 24px; margin: 0; accent-color: var(--water); }
  .wide { grid-template-columns: 48px minmax(120px, 1fr) auto minmax(180px, 1.2fr) 36px; grid-template-areas: "c w k s x"; gap: 12px; }
  .wide :global(.cov) { width: 48px; height: 48px; }
</style>

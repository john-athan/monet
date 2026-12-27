<script lang="ts">
  // One line with a switch, the whole line is the target. Lines stand in a .list.
  let { title, sub = "", on, disabled = false, change }: { title: string; sub?: string; on: boolean; disabled?: boolean; change: (on: boolean) => void } = $props();
</script>

<button type="button" role="switch" aria-checked={on} class="line" {disabled} onclick={() => change(!on)}>
  <span class="tx"><b>{title}</b>{#if sub}<span class="d">{sub}</span>{/if}</span>
  <span class="track" class:on aria-hidden="true"><span></span></span>
</button>

<style>
  .line { width: 100%; min-height: 60px; padding: 11px 18px; display: flex; align-items: center; gap: 14px; border: 0; background: none; text-align: left; }
  :global(* + .line) { border-top: 1px solid var(--rule) !important; }
  .line:disabled { opacity: .55; }
  .tx { flex: 1; min-width: 0; display: grid; gap: 2px; overflow-wrap: anywhere; }
  b { font-weight: 600; font-size: 15px; }
  .d { color: var(--muted); font-size: 13.5px; line-height: 1.4; }
  .track { flex: none; width: 46px; height: 28px; padding: 3px; border-radius: var(--pill); background: color-mix(in srgb, var(--ink) 24%, var(--surface)); transition: background-color .18s; }
  .track > span { display: block; width: 22px; height: 22px; border-radius: var(--pill); background: var(--surface); box-shadow: 0 1px 2px var(--hairline); transition: transform .2s var(--ease); }
  .track.on { background: var(--water); }
  .track.on > span { transform: translateX(18px); }
</style>

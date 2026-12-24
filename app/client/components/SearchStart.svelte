<script lang="ts">
  import { onMount } from "svelte";
  import type { PlaceOut, ThingOut } from "../../shared/types";
  import { people } from "../lib/stores.svelte";
  import { api } from "../lib/api";
  import Icon from "./Icon.svelte";
  import Pic from "./Pic.svelte";
  import Link from "./Link.svelte";

  let { pick }: { pick: (term: string) => void } = $props();
  const named = $derived(people.p?.named.slice(0, 9) ?? []);
  let places = $state<PlaceOut[]>([]), things = $state<ThingOut[]>([]);
  // Suggestions use the library on screen. No image model is needed until a search is submitted.
  onMount(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    api<PlaceOut[]>("/api/places", { signal }).then(r => places = r.slice(0, 6)).catch(() => {});
    api<ThingOut[]>("/api/things", { signal }).then(r => things = r.slice(0, 10)).catch(() => {});
    return () => controller.abort();
  });
</script>

<div class="start">
  {#if named.length}
    <section>
      <h2><Link href="/personen">Personen <Icon name="chevron" size={17} /></Link></h2>
      <div class="faces">
        {#each named as n (n.id)}
          <button type="button" class="person" onclick={() => pick(n.name)} title={n.name}>
            {#if n.face}<img src="/media/face/{n.face}" alt="" width="76" height="76" />{:else}<span class="initial">{n.name.slice(0, 1)}</span>{/if}
            <span class="label">{n.name}</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}
  {#if places.length}
    <section>
      <h2><Link href="/orte">Orte <Icon name="chevron" size={17} /></Link></h2>
      <div class="places">
        {#each places as p (p.id)}
          <button type="button" class="place" title={p.name} onclick={() => pick(p.name)}>
            {#if p.item}<Pic id={p.item} w={4} h={3} sizes="210px" />{/if}
            <span class="shade"><span class="label">{p.name}</span></span>
          </button>
        {/each}
      </div>
    </section>
  {/if}
  {#if things.length}
    <section>
      <h2><Link href="/dinge">Dinge <Icon name="chevron" size={17} /></Link></h2>
      <div class="choices">
        {#each things as t (t.label)}
          <button type="button" class="secondary" onclick={() => pick(t.label)}>
            {#if t.item}<span class="thumb"><Pic id={t.item} w={1} h={1} square sizes="28px" /></span>{/if}{t.label}
          </button>
        {/each}
      </div>
    </section>
  {/if}
  <section>
    <h2>Jahreszeiten</h2>
    <div class="choices">
      {#each [["Frühling","garten"],["Sommer","esszimmer"],["Herbst","atelier"],["Winter","water"]] as [season, paint]}
        <button type="button" class="secondary" onclick={() => pick(season)}>
          <span class="dab stroke" style="background:var(--{paint})"></span>{season}
        </button>
      {/each}
    </div>
  </section>
</div>

<style>
  .start { display: flex; flex-direction: column; gap: 27px; padding: 5px 16px 15px; }
  h2 { font-size: clamp(23px, 2vw, 29px); }
  h2 :global(a) { display: inline-flex; gap: 8px; align-items: center; }
  h2 :global(svg) { color: var(--muted); }
  h2 :global(a:hover) { color: var(--water); }
  .faces,.places { display: flex; gap: 14px; padding: 6px; margin: 8px -6px -6px; overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--hairline) transparent; }
  button { padding: 0; border: 0; background: none; }
  .label { display: block; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .person { display: flex; flex-direction: column; align-items: center; flex: 0 0 92px; gap: 8px; min-width: 0; font-size: 14px; font-weight: 560; }
  img,.initial { width: 76px; height: 76px; object-fit: cover; border-radius: 50%; background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--hairline); transition: box-shadow .22s; }
  .initial { display: grid; place-items: center; font: 30px var(--font-display); }
  .person:hover :is(img,.initial) { box-shadow: 0 0 0 3px var(--esszimmer); }
  .place { position: relative; flex: 1 0 138px; max-width: 226px; aspect-ratio: 1.38; border-radius: var(--control); overflow: hidden; background: var(--water); }
  .place :global(img),.shade { position: absolute; inset: 0; transition: transform .48s var(--ease); }
  .place:hover :global(img) { transform: scale(1.055); }
  .shade { display: flex; align-items: end; padding: 10px 12px; background: linear-gradient(transparent 25%, #08121ac9); color: white; text-shadow: 0 1px 5px #0005; font: var(--slant) 400 clamp(18px, 1.5vw, 23px)/1.16 var(--font-display); letter-spacing: var(--tracking); }
  .choices { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
  .secondary { background: var(--surface); padding: 0 14px; font-weight: 510; }
  .secondary:has(.thumb) { padding-left: 7px; }
  .thumb { width: 28px; height: 28px; overflow: hidden; border-radius: var(--pill); }
  .stroke { position: static; width: 17px; height: 7px; transform: rotate(-9deg); }
  @media (min-width: 900px) { .start { padding: 10px 0 20px; gap: 32px; } }
  @media (max-width: 899px) {
    .faces,.places { gap: 10px; scrollbar-width: none; margin-inline: -16px; padding-inline: 16px; }
    img,.initial { width: 62px; height: 62px; }
    .person { flex-basis: 74px; }
    .place { flex-basis: 142px; }
    .choices { flex-wrap: nowrap; overflow-x: auto; margin: 8px -16px -6px; padding: 6px 16px; scrollbar-width: none; }
  }
</style>

<script lang="ts">
  import { viewing, member, genitive, house, within, app } from "../lib/state.svelte";
  import { count } from "../lib/format";
  import Disclosure from "./Disclosure.svelte";
  import Icon from "./Icon.svelte";
  import Link from "./Link.svelte";
  import Painting from "./Painting.svelte";
  const guest = $derived(viewing() == null ? null : member(viewing()));
  const title = $derived(guest ? genitive(guest.name) + " Mediathek" : "Meine Mediathek");
  const joined = $derived(house.members.filter(m => m.id === house.me || m.joined || m.count > 0));
</script>
<Disclosure label={title + ", Bibliothek wechseln"} illustrated>
  {#snippet trigger()}
    <span class="picture">
      <Painting />
      <span class="title"><span>{#if guest}{title}{:else}<span class="mine">Meine&nbsp;</span>Mediathek{/if}</span><span class="chev"><Icon name="chevron" size={16} sw={2.2} /></span></span>
    </span>
  {/snippet}
  {#each joined as m (m.id)}
    <Link href={within("/", m.id)} raw class="option" aria-current={(viewing() ?? house.me) === m.id ? "true" : undefined}>
      <span class="mini"><Painting theme={m.theme}/></span>
      <span class="name">{m.id === house.me ? "Meine Mediathek" : genitive(m.name) + " Mediathek"}<small class="tnum">{count(m.count, "Foto", "Fotos")}</small></span>
      {#if (viewing() ?? house.me) === m.id}<Icon name="check" size={17} />{/if}
    </Link>
  {/each}
  <Link href="/haushalt" class="option"><Icon name="stil" size={19} />Haushalt und Stil</Link>
  {#if !app.wide}<Link href="/geraete" class="option"><Icon name="cloud" size={19} />Geräte und Sicherung</Link>{/if}
</Disclosure>

<style>
  .picture, .mini { display: block; position: relative; overflow: hidden; border-radius: var(--control); background: var(--surface-3); box-shadow: var(--lift); }
  .picture { height: clamp(92px, 13vh, 132px); }
  .picture :global(img) { transition: transform .55s var(--ease); }
  .picture:hover :global(img) { transform: scale(1.055); }
  .title { position: absolute; inset: 0; padding: 0 12px 11px 14px; display: flex; justify-content: space-between; align-items: end; gap: 10px; font-size: 15px; font-weight: 600; color: white; text-shadow: 0 1px 5px #0007; background: linear-gradient(transparent 25%, rgb(10 22 26 / .25) 53%, rgb(10 22 26 / .85)); }
  .title > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chev { transform: rotate(90deg); height: 22px; display: grid; place-items: center; }
  .mini { width: 40px; height: 40px; flex: none; }
  .name { flex: 1; min-width: 0; }
  small { display: block; color: var(--muted); font-weight: 400; }
  @media (max-width: 899px), (max-height: 530px) {
    .picture { height: 44px; display: flex; align-items: center; gap: 8px; box-shadow: none; background: transparent; }
    .picture :global(img) { flex: none; width: 42px; height: 42px; border-radius: var(--control); }
    .title { position: static; min-width: 0; align-items: center; padding: 0; background: none; text-shadow: none; color: var(--ink); font: var(--slant) clamp(20px, 6.7vw, 28px)/1.2 var(--font-display); letter-spacing: var(--tracking); gap: 5px; }
  }
  @media (max-width: 460px) { .mine { display: none; } }
  @media (max-width: 354px), (min-width: 900px) and (max-height: 530px) {
    .picture,.title { gap: 3px; }
    .picture :global(img) { width: 33px; height: 33px; margin-right: 3px; }
    .title { font-size: 18px; }
  }
</style>

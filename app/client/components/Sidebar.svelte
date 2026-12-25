<script lang="ts">
  import { SECTIONS, FILES, sectionOf, fileOf } from "../lib/nav";
  import { local } from "../lib/state.svelte";
  import { homeOf } from "../lib/files.svelte";
  import Library from "./Library.svelte";
  import UploadCard from "./UploadCard.svelte";
  import Wordmark from "./Wordmark.svelte";
  import Pic from "./Pic.svelte";
  import { lists, status } from "../lib/stores.svelte";
  import { darkroomStatus } from "../lib/ml-api";
  import { count, ago } from "../lib/format";
  import Link from "./Link.svelte";
  import Icon from "./Icon.svelte";
  const cur = $derived(local() === "/suche" ? null : local().startsWith("/moment") ? "momente" : sectionOf(local()));
  const curFile = $derived(fileOf(local()));
  let nav: HTMLElement;
  $effect(() => {
    const path = local();
    if (!lists.loaded || path === "/suche") return;
    // Keep an active shortcut in view on direct visits and when returning from the reader.
    const link = nav.querySelector(".sub[aria-current]") ?? nav.querySelector(".nav[aria-current]");
    if (!link) return;
    const item = link.getBoundingClientRect(), box = nav.getBoundingClientRect();
    if (item.top < box.top + 16) nav.scrollTop += item.top - box.top - 16;
    else if (item.bottom > box.bottom - 24) nav.scrollTop += item.bottom - box.bottom + 24;
  });
  const dr = $derived($darkroomStatus);
  const pending = $derived(status.s ? Math.max(0, status.s.stages.thumbs.total - status.s.stages.thumbs.done) : 0);
  const heading = $derived(!status.s ? "Geräte und Sicherung" : !status.s.lastUpload ? "Noch nichts gesichert" :
    dr.state !== "idle" ? "Bildanalyse" : pending ? "Vorschauen" : "Letzte Sicherung");
  const line = $derived(
    dr.state === "working" ? "Analyse läuft" :
    dr.state === "loading" ? "Modelle werden geladen" :
    dr.state === "paused" ? "Analyse pausiert" :
    dr.state === "error" ? "Fehler bei der Analyse" :
    pending ? count(pending, "Vorschau fehlt", "Vorschauen fehlen") : ago(status.s?.lastUpload ?? null));
</script>
<div class="rail">
  <Link href="/" class="logo"><Wordmark /></Link>
  <div class="library"><Library /></div>
  <nav bind:this={nav} aria-label="Bereiche">
    {#snippet entry(path: string, label: string, icon: string, room: string, current: boolean)}
      <Link href={path} class="nav" style="--room:var({room})" aria-current={current ? "page" : undefined}>
        <Icon name={icon} size={20} />
        <span class="lab">{label}</span>
        {#if current}<span class="dab stroke" aria-hidden="true"></span>{/if}
      </Link>
    {/snippet}
    <h2>Bibliothek</h2>
    {#each SECTIONS as s}
      {@render entry(s.path, s.label, s.key, s.room, s.key === cur)}
    {/each}
    {#if lists.moments.length || cur === "momente"}
      {@render entry("/momente", "Momente", "kalender", "--teich", cur === "momente")}
    {/if}
    <h2>Dateien</h2>
    {#each FILES as f}
      {@render entry(homeOf(f), f.label, f.icon, f.room, f.key === curFile)}
    {/each}
    {#snippet cover(path: string, title: string, image?: number | null)}
      <Link href={path} class="sub" aria-current={local() === path ? "page" : undefined}>
        <span class="thumb">{#if image}<Pic id={image} w={1} h={1} square sizes="26px" />{:else}<Icon name="alben" size={16} />{/if}</span>
        <span>{title}</span>
      </Link>
    {/snippet}
    {#if lists.moments.length}
      <h2><Link href="/momente">Momente</Link></h2>
      {#each lists.moments.slice(0, 5) as m (m.key)}
        {@render cover("/moment/" + m.key, m.title + " · " + m.start.slice(0, 4), m.cover[0])}
      {/each}
    {/if}
    {#if lists.series.length}
      <h2><Link href="/alben">Serien</Link></h2>
      {#each lists.series.slice(0, 6) as s}
        {@render cover("/serie/" + s.key, s.title, s.items[0]?.id)}
      {/each}
    {/if}
    {#if lists.albums.length}
      <h2><Link href="/alben">Alben</Link></h2>
      {#each lists.albums.slice(0, 6) as a}
        {@render cover("/alben/" + a.id, a.name, a.cover)}
      {/each}
    {/if}
  </nav>
  <UploadCard docked />
  <Link href="/geraete" class="backup" title={status.s?.lastUpload ? line : "Geräte und Sicherung"}>
    <span class="symbol"><Icon name="cloud" size={23} /></span>
    <span class="details">
      <b>{heading}</b>
      <span>{status.s?.lastUpload ? line : "Geräte verbinden"}</span>
    </span>
    <Icon name="chevron" size={16} />
  </Link>
</div>

<style>
  .rail { height: 100%; display: flex; flex-direction: column; --pad: clamp(14px, 1.3vw, 23px); }
  .rail :global(.logo) { flex: none; display: flex; align-items: center; padding: 0 calc(var(--pad) + 7px); height: 80px; font-size: 37px; }
  .library { position: relative; z-index: 1; margin: 0 var(--pad) 8px; }
  nav { padding: 0 calc(var(--pad) - 4px) 26px; scroll-padding-block: 16px 24px;
    mask-image: linear-gradient(transparent, black 12px, black calc(100% - 22px), transparent);
    overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: transparent transparent; flex: 1; }
  nav:is(:focus-within,:hover) { scrollbar-color: var(--hairline) transparent; }
  nav :global(:is(.nav,.sub)) { display: flex; align-items: center; gap: 12px; min-height: clamp(36px, 4.4vh, 42px); padding: 6px 12px; margin: 2px 0; border-radius: var(--control); color: var(--ink); font-size: 14.5px; font-weight: 500; }
  nav :global(.nav svg) { color: var(--muted); flex: none; }
  nav :global(:is(.nav,.sub):hover) { background: var(--soft-edge); }
  nav :global(.nav[aria-current]) { background: color-mix(in srgb,var(--room) 16%,var(--surface)); font-weight: 650; }
  nav :global(.nav[aria-current] svg) { color: color-mix(in srgb,var(--room) 65%,var(--ink)); }
  .lab { flex: 1; }
  .stroke { position: static; width: 19px; height: 6px; background: var(--room); transform: rotate(-9deg); }
  h2 { font: 650 11px/1.3 var(--font-body); text-transform: uppercase; letter-spacing: .12em; color: var(--muted); padding: 21px 12px 6px; }
  h2:first-child { padding-top: 15px; }
  h2 :global(a:hover) { text-decoration: underline; text-underline-offset: 3px; }
  nav :global(.sub) { font-size: 13.5px; font-weight: 450; padding-left: 9px; gap: 10px; }
  nav :global(.sub[aria-current]) { background: var(--surface); }
  .thumb { display: grid; place-items: center; width: 26px; height: 26px; flex: none; overflow: hidden; border-radius: var(--photo); background: var(--surface-3); }
  .thumb + span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rail :global(.backup) { display: flex; align-items: center; gap: 10px; padding: 16px var(--pad); border-top: 1px solid var(--hairline); color: var(--muted); }
  .rail :global(.backup:hover) { background: var(--soft-edge); }
  .symbol { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--control); color: var(--water); background: var(--surface); box-shadow: var(--lift); }
  .details { flex: 1; min-width: 0; font-size: 12px; line-height: 1.4; }
  .details b { display: block; font-size: 13px; font-weight: 620; color: var(--ink); }
  .details span { display: block; }
  .details span::first-letter { text-transform: uppercase; }
  @media (max-height: 780px) {
    nav :global(.nav) { min-height: 35px; margin: 0; padding-block: 4px; }
    h2 { padding-top: 13px; }
    .rail :global(.logo) { height: 64px; font-size: 33px; }
    .rail :global(.backup) { padding-block: 10px; }
  }
  @media (max-height: 530px) { .rail :global(.logo) { height: 48px; font-size: 27px; } }
</style>

<script lang="ts">
  // Mediathek: the whole library as days, photos, videos, files and notes together.
  import { tick, onMount } from "svelte";
  import { app, sel, selectEnd, view, viewing, member, genitive } from "../lib/state.svelte";
  import { tl, loadMore, band, loadBand, status, lists, refreshTimeline, jumper } from "../lib/stores.svelte";
  import { gone } from "../lib/actions.svelte";
  import { ids } from "../lib/layout";
  import { clock, ago, word } from "../lib/format";
  import Timeline from "../components/Timeline.svelte";
  import Band from "../components/Band.svelte";
  import Link from "../components/Link.svelte";
  import Icon from "../components/Icon.svelte";
  import Pic from "../components/Pic.svelte";
  import Library from "../components/Library.svelte";
  import SeriesCard from "../components/SeriesCard.svelte";
  import Empty from "../components/Empty.svelte";
  import ImportSheet from "../components/ImportSheet.svelte";
  import Loading from "../components/Loading.svelte";
  import { arrive, visibleIds } from "../lib/motion";
  import { merge } from "../lib/waiting";
  import { phone } from "../lib/phone.svelte";
  import { stacks, openStack, closeStack, followStacks, withStack } from "../lib/stacks.svelte";

  // files stand on their days too (docs/together.md); a fanned-out stack shows all its files in place of the pile
  const days = $derived(tl.days.map(d => ({ ...d, items: d.items.filter(i => !gone.has(i.id)), docs: withStack(d.docs ?? []) })).filter(d => d.items.length || d.docs.length));
  // on the phone, the photos that still wait for their backup stand among them; only in one's own library
  const shown = $derived(tl.loaded && viewing() == null ? merge(days, phone.items, !!tl.next) : days);
  $effect(followStacks);
  $effect(() => { view.ids = ids(days); });
  let t: Timeline | undefined = $state();

  onMount(() => {
    if (!tl.loaded) loadMore(16).then(ok => { if (ok && band.jump === jumpTo) loadMore(24); });
    else if (tl.stale) refreshTimeline();
    if (!band.loaded || band.key) loadBand();
    band.jump = jumpTo;
    // during and after an upload the new photos paint themselves in, the ones already there stay as they are
    const fresh = () => {
      const seen = new Set(visibleIds());
      refreshTimeline().then(async ok => { if (ok) { await tick(); arrive(id => !seen.has(id)); } });
      loadBand();
    };
    addEventListener("monet-uploaded", fresh);
    return () => { if (band.jump === jumpTo) band.jump = null; removeEventListener("monet-uploaded", fresh); };
  });

  const jumpTo = jumper({ days: () => shown, more: () => loadMore(60), next: () => !!tl.next && !tl.error, loading: () => tl.loading, scroll: i => t?.scrollToDay(i) });
  const onpos = (date: string) => { band.current = date.slice(0, 7); };

  // after two screens down a button leads back to the newest photos
  let far = $state(false);
  $effect(() => {
    const check = () => { far = scrollY > innerHeight * 2; };
    check(); addEventListener("scroll", check, { passive: true });
    return () => removeEventListener("scroll", check);
  });
  const toTop = () => scrollTo({ top: 0, behavior: "auto" });

  const sunk = $derived(status.s);
  const pending = $derived(sunk ? Math.max(0, sunk.stages.thumbs.total - sunk.stages.thumbs.done) : 0);
  const line = $derived.by(() => {
    if (!sunk) return "Geräte und Sicherung";
    const same = sunk.lastUpload && new Date(sunk.lastUpload).toDateString() === new Date().toDateString();
    const base = sunk.lastUpload ? (same ? `Zuletzt gesichert um ${clock(sunk.lastUpload)}` : `Zuletzt gesichert ${ago(sunk.lastUpload)}`) : "Noch nichts gesichert";
    return pending ? `${base}, ${word(pending)} ${pending === 1 ? "Foto folgt" : "Fotos folgen"}` : base;
  });
  const serie = $derived(lists.series[0]);
  const guest = $derived(viewing() != null ? member(viewing()) : undefined);
  let importing = $state(false);
  const showBand = $derived(!app.wide && band.loaded && band.months.length > 1 && days.length > 0);
</script>

<h1 class="sr">{guest ? genitive(guest.name) + " Mediathek" : "Meine Mediathek"}</h1>
{#if !app.wide}
  <header>
    <div class="row">
      <div class="library"><Library /></div>
      <Link href="/suche" class="tool" aria-label="Suchen"><Icon name="suche" size={23} /></Link>
      {#if days.length}
        <button type="button" class="tool" aria-label={sel.on ? "Fertig" : "Auswählen"} aria-pressed={sel.on} onclick={() => sel.on ? selectEnd() : sel.on = true}><Icon name={sel.on ? "check" : "auswahl"} size={22} /></button>
      {/if}
      <button type="button" class="primary" aria-label="Importieren" onclick={() => importing = true}><Icon name="plus" size={22} sw={2} /></button>
    </div>
    {#if !guest}<Link href="/geraete" class="status"><Icon name="cloud" size={16} />{line}<Icon name="chevron" size={13} /></Link>{/if}
  </header>
  {#if serie?.items.length || lists.moments.length}
    <div class="shelf" role="list" aria-label="Serien und Momente">
      {#if serie?.items.length}<div role="listitem" class="feature"><SeriesCard series={serie} /></div>{/if}
      {#each lists.moments.slice(0, 8) as m (m.key)}
        <div role="listitem">
          <Link href="/moment/{m.key}" class="memory">
            {#if m.cover[0]}<Pic id={m.cover[0]} w={4} h={3} sizes="210px" />{/if}
            <span class="caption"><span>{m.title}</span><small>{m.subtitle}</small></span>
          </Link>
        </div>
      {/each}
      {#if lists.moments.length}
        <div role="listitem"><Link href="/momente" class="all"><Icon name="kalender" size={24} />Alle Momente</Link></div>
      {/if}
    </div>
  {/if}
{/if}
{#if tl.loaded && !shown.length && !tl.error}
  <Empty title="Noch keine Fotos hier" text={app.wide ? "Ziehe Fotos, Videos oder ganze Ordner in dieses Fenster, um deine Bibliothek zu füllen." : "Wähle die ersten Fotos und Videos von diesem Gerät aus."}>
    <button type="button" class="primary" onclick={() => importing = true}><Icon name="cloud" size={20} />Importieren</button>
  </Empty>
{/if}
<div class:phone={!app.wide} class:space={showBand}>
  <Timeline bind:this={t} days={shown} wide={app.wide} {onpos} onend={() => { if (!tl.error) loadMore(); }} open={stacks.open} onstack={openStack} onfold={closeStack} />
</div>
{#if tl.error}
  <div class="error" role="alert">{tl.error}<button type="button" class="secondary" onclick={() => loadMore()}>Erneut versuchen</button></div>
{:else if !tl.loaded}
  <Loading text="Die Fotos kommen" />
{/if}
{#if showBand}<Band vertical />{/if}
{#if far && !sel.on}
  <button type="button" class="top tool" class:mobile={!app.wide} aria-label="Nach oben, zu den neuesten Fotos" title="Nach oben" onclick={toTop}><Icon name="hoch" size={22} sw={2} /></button>
{/if}
<ImportSheet bind:open={importing} />

<style>
  header { padding: 16px 14px 0; }
  .row { display: flex; align-items: center; }
  .library { min-width: 0; flex: 1; position: relative; z-index: 16; margin-right: 4px; }
  .row .primary { width: 40px; min-height: 40px; padding: 0; margin-left: 4px; }
  .row .tool[aria-pressed=true] { color: var(--water); background: var(--tint); }
  header :global(.status) { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; font-size: 12.5px; color: var(--muted); }
  header :global(.status svg:first-child) { color: var(--water); }
  .shelf { display: flex; gap: 10px; padding: 6px 26px 8px 14px; scroll-padding-inline: 14px; scroll-snap-type: x proximity; overflow-x: auto; scrollbar-width: none; }
  .shelf > div { flex: none; scroll-snap-align: start; min-height: 138px; }
  @media (max-height: 740px) { .shelf { margin-right: 25px; padding-right: 5px; } }
  .feature { width: clamp(240px, 75vw, 324px); }
  .shelf :global(.memory),.shelf :global(.all) { display: flex; position: relative; height: 100%; overflow: hidden; border-radius: var(--radius); box-shadow: var(--lift); }
  .shelf :global(.memory) { width: clamp(175px, 49vw, 225px); background: var(--water); }
  .shelf :global(.memory img) { position: absolute; inset: 0; }
  .caption { z-index: 1; width: 100%; display: flex; justify-content: flex-end; flex-direction: column; padding: 15px 13px 10px; color: white; background: linear-gradient(transparent, #07101426 29%, #091419db); font: var(--slant) 21px/1.1 var(--font-display); letter-spacing: var(--tracking); }
  .caption span { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  small { font: 500 12px/1.3 var(--font-body); letter-spacing: 0; margin-top: 5px; }
  .shelf :global(.all) { flex-direction: column; justify-content: center; align-items: center; padding: 12px; font-size: 14px; font-weight: 600; gap: 8px; background: var(--surface-2); box-shadow: none; }
  .phone { padding: 0 10px; }
  .phone.space { padding-right: 25px; }
  .error { display: flex; align-items: center; justify-content: center; gap: 12px; padding: 24px 12px; flex-wrap: wrap; }
  .top { position: fixed; z-index: 16; right: 28px; bottom: calc(28px + var(--player-h, 0px)); background: var(--glass); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); box-shadow: inset 0 0 0 1px var(--rule), var(--shadow); color: var(--ink); }
  .top.mobile { bottom: calc(var(--tabs-h) + 12px + var(--player-h, 0px)); }
</style>

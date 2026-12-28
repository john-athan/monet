<script lang="ts">
  // Suche: the text becomes chips (each removable), the picture words are embedded in the browser, results come back.
  import { onMount, untrack } from "svelte";
  import type { Chip, ItemSummary, SearchOut } from "../../shared/types";
  import { app, backOr, go, setQuery, view, viewing, member, house, genitive, foreign, selectEnd } from "../lib/state.svelte";
  import { people, loadPeople, band, setBand, jumper } from "../lib/stores.svelte";
  import { gone } from "../lib/actions.svelte";
  import { embed, parseText, searchChips } from "../lib/search.svelte";
  import { justify, WIDE } from "../lib/layout";
  import { count } from "../lib/format";
  import Tile from "../components/Tile.svelte";
  import Icon from "../components/Icon.svelte";
  import PageHead from "../components/PageHead.svelte";
  import SearchStart from "../components/SearchStart.svelte";
  import Loading from "../components/Loading.svelte";
  import DocCard from "../components/DocCard.svelte";
  import Timeline from "../components/Timeline.svelte";
  import Band from "../components/Band.svelte";
  import type { TimelineDay } from "../../shared/types";
  import { stacks, openStack, closeStack, followStacks, withStack } from "../lib/stacks.svelte";

  const q = $derived(new URLSearchParams(app.query).get("q") ?? "");
  let chips = $state<Chip[]>([]), out = $state<SearchOut | null>(null), sort = $state<"best" | "date">(history.state?.searchSort === "best" ? "best" : "date");
  let busy = $state(false), error = $state(""), note = $state<"" | "loading" | "failed">("");
  // the whole household or only the library on screen; remembered on this device
  const readAll = () => { try { return localStorage.getItem("monet-suche-alle") === "1"; } catch { return false; } };
  let everyone = $state(readAll());
  const guest = $derived(viewing() != null ? member(viewing()) : undefined);
  const shared = $derived(house.members.filter(m => m.joined || m.count > 0).length > 1);
  const searchAll = $derived(everyone && shared);
  function setEveryone(v: boolean) {
    if (everyone === v) return;
    selectEnd();
    everyone = v; try { v ? localStorage.setItem("monet-suche-alle", "1") : localStorage.removeItem("monet-suche-alle"); } catch {}
  }
  let seq = 0, pageVersion = 0;
  // by date the hits stand on their days like the timeline, photos and files together, with the band to jump
  let days = $state<TimelineDay[]>([]), more = $state(false), paging = false, pageError = $state("");
  const PAGE = 300;
  const asDays = $derived(sort === "date" && !!out?.days);
  const shownDays = $derived(days.map(d => ({ ...d, items: d.items.filter(i => !gone.has(i.id)), docs: withStack(d.docs ?? []) })).filter(d => d.items.length || d.docs.length));
  const items = $derived(asDays ? shownDays.flatMap(d => d.items) : (out?.items ?? []).filter(i => !gone.has(i.id)));
  $effect(() => {
    view.ids = items.map(i => i.id);
    view.owners = items.some(i => i.owner) ? new Map(items.map(i => [i.id, i.owner ?? viewing()])) : null;
    for (const item of items) if (item.owner && item.owner !== house.me) foreign.add(item.id);
  });
  $effect(followStacks);
  let t: Timeline | undefined = $state();
  /** the next page of hits by date; a day that runs over the page edge grows */
  async function loadMore(): Promise<boolean> {
    if (!more || paging || busy || !out) return false;
    paging = true; pageError = "";
    const version = pageVersion, my = seq, offset = days.reduce((n, d) => n + d.items.length, 0);
    try {
      const r = await searchChips(chips, "date", PAGE, everyone && shared, lastVec, offset, true);
      if (my !== seq || version !== pageVersion) return false;
      const next = [...days];
      for (const d of r.days ?? []) { const last = next.at(-1); if (last && last.date === d.date) next[next.length - 1] = { ...last, items: [...last.items, ...d.items], docs: [...last.docs, ...d.docs] }; else next.push(d); }
      days = next; more = r.items.length > 0 && offset + r.items.length < r.total;
      return true;
    } catch (e: any) {
      if (my === seq && version === pageVersion) pageError = e.message;
      return false;
    } finally { if (version === pageVersion) paging = false; }
  }
  const jumpTo = jumper({ days: () => shownDays, more: loadMore, next: () => more && !pageError, loading: () => paging, scroll: i => t?.scrollToDay(i) });
  const onpos = (date: string) => { band.current = date.slice(0, 7); };
  $effect(() => {
    if (busy || !asDays || !shownDays.length) return;
    band.jump = jumpTo;
    return () => { if (band.jump === jumpTo) band.jump = null; };
  });
  /** a fresh answer: its days and band take the place of the ones before */
  function take(r: SearchOut) {
    out = r; pageVersion++; paging = false; pageError = "";
    if (!r.days) { more = false; days = []; return; }
    days = r.days; more = r.items.length > 0 && r.items.length < r.total;
    setBand(`suche:${seq}`, r.band ?? [], ["Treffer", "Treffer"]);
  }
  let lastVec: string | undefined;
  onMount(() => { loadPeople(); });

  async function run(text: string, given?: Chip[], all = searchAll) {
    const my = ++seq; error = ""; note = ""; pageError = ""; pageVersion++; paging = false;
    if (!text.trim() && !given?.length) { chips = []; out = null; days = []; busy = false; note = ""; return; }
    busy = true;
    try {
      const cs = given ?? (await parseText(text, all)).chips;
      if (my !== seq) return;
      chips = cs;
      // the picture words are embedded in the browser; a warm model answers within the grace, a cold one (565 MB) does not,
      // and then the names, places, dates and labels show at once and the picture search reorders them when it is ready
      const content = cs.find(c => c.kind === "content");
      const pv = content ? embed(content.value) : null;
      const vec = pv ? await Promise.race([pv.catch(() => undefined), new Promise<undefined>(r => setTimeout(r, 300))]) : undefined;
      if (my !== seq) return;
      lastVec = vec;
      const first = await searchChips(cs, sort, sort === "date" ? PAGE : 120, all, vec, 0, sort === "date");
      if (my !== seq) return;
      take(first);
      busy = false; note = pv && !vec ? "loading" : "";
      if (!pv || vec) return;
      let late: string;
      try { late = await pv; } catch { if (my === seq) note = "failed"; return; }
      if (my !== seq) return;
      lastVec = late;
      const r = await searchChips(cs, sort, sort === "date" ? PAGE : 120, all, late, 0, sort === "date");
      if (my === seq) { take(r); note = ""; }
    } catch (e: any) { if (my === seq) { error = e.message; busy = false; note = ""; out = null; } }
  }
  // Debounce edits, but show an existing search (including Back from a photo) straight away.
  let previous: string | undefined;
  $effect(() => {
    const text = q, scope = searchAll;
    const typing = previous !== undefined && text !== previous;
    previous = text;
    untrack(selectEnd);
    if (!text.trim()) { untrack(() => run("")); return; }
    busy = true;
    const timer = setTimeout(() => run(text, undefined, scope), typing ? 250 : 0);
    return () => { clearTimeout(timer); seq++; };
  });
  // what a file opens at: the typed words, else the person or place it was found by (the viewer jumps only to a real hit)
  const jump = $derived(chips.filter(c => c.kind === "content" || c.kind === "text").map(c => c.value).join(" ") || (chips.find(c => c.kind === "person" || c.kind === "place")?.label ?? ""));
  function setSort(s: "best" | "date") {
    if (sort === s || busy) return;
    history.replaceState({ ...history.state, searchSort: s }, "");
    sort = s; run(q, chips);
  }
  function remove(c: Chip) {
    const rest = chips.filter(x => x !== c);
    // the text becomes what is left, so the page and the chips tell the same story
    setQuery(rest.length ? "q=" + encodeURIComponent(rest.map(x => x.label).join(" ")) : "");
    chips = rest;
  }
  function relax() {
    const value = out?.relaxed?.drop;
    const person = chips.find(c => c.kind === "person" && (value == null || c.value === value));
    if (person) remove(person);
  }
  const face = (c: Chip) => c.kind === "person" ? people.p?.named.find(n => String(n.id) === c.value)?.face ?? null : null;
  const icon = (k: string) => k === "date" ? "kalender" : k === "place" ? "ort" : k === "content" ? "bild" : "suche";
  let ww = $state(0);
  const wideRows = $derived(app.wide && ww ? justify(items, ww, WIDE.target) : []);
  let phoneInput: HTMLInputElement | undefined = $state();
  const type = (v: string) => setQuery(v ? "q=" + encodeURIComponent(v) : "");
  function pick(term: string) {
    type(term); phoneInput?.blur(); scrollTo(0, 0);
  }
</script>

{#snippet whose()}
  {#if shared}
    <div role="group" aria-label="Wessen Fotos" class="sort whose">
      <button type="button" aria-pressed={!everyone} onclick={() => setEveryone(false)}>{guest ? `Nur ${genitive(guest.name)}` : "Nur meine"}</button>
      <button type="button" aria-pressed={everyone} onclick={() => setEveryone(true)}>Alle im Haushalt</button>
    </div>
  {/if}
{/snippet}

{#snippet chipRow()}
  {#if chips.length}
    <div role="list" class="chips" aria-label="So hat Monet die Suche verstanden">
      {#each chips as c}
        {@const f = face(c)}
        <span role="listitem" class="chip" class:soft={c.kind === "content"} class:pl={!f}>
          {#if f}<img class="av" src="/media/face/{f}" alt="" width="28" height="28" />{:else}<Icon name={icon(c.kind)} size={16} />{/if}<span class="term">{c.label}</span>
          <button type="button" class="x" aria-label={c.kind === "content" ? `Bildinhalt ${c.label} entfernen` : `Filter ${c.label} entfernen`} onclick={() => remove(c)}><Icon name="x" size={12} sw={2.6} /></button>
        </span>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet results()}
  {#if busy && !out}<Loading text="Monet sucht" />{/if}
  {#if error}<p class="msg" role="alert">{error} <button type="button" class="secondary" onclick={() => run(q)}>Erneut versuchen</button></p>{/if}
  {#if note === "loading"}<p class="msg quiet" role="status">Die Bildsuche lädt noch. Bis dahin zählen nur Namen, Orte, Daten und Text.</p>{/if}
  {#if note === "failed"}<p class="msg quiet" role="status">Die Bildsuche ist gerade nicht erreichbar. Namen, Orte, Daten und Text gelten trotzdem.</p>{/if}
  {#if out}
    {#if out.docs?.length && !asDays}
      <section class="files" aria-label="Dateien">
        <h2>Dateien</h2>
        <div class="strip">{#each out.docs as d (d.id)}<div class="dc"><DocCard doc={d} find={jump} /></div>{/each}</div>
      </section>
    {/if}
    <section aria-label="Treffer">
      <div class="top">
        <h2 class="tnum">{asDays ? count(out.total + (out.docs?.length ?? 0), "Treffer", "Treffer") : count(out.total, "Foto", "Fotos")}</h2>
        <div role="group" aria-label="Sortierung" class="sort">
          <button type="button" aria-pressed={sort === "best"} disabled={busy} onclick={() => setSort("best")}>Beste Treffer</button>
          <button type="button" aria-pressed={sort === "date"} disabled={busy} onclick={() => setSort("date")}>Nach Datum</button>
        </div>
      </div>
      {#if asDays}
        {#if !shownDays.length}<p class="msg">Dazu hat Monet nichts gefunden.</p>{/if}
        <div class:tlwrap={!app.wide} class:space={!app.wide && band.months.length > 1}><Timeline bind:this={t} days={shownDays} wide={app.wide} {onpos} onend={() => { if (!pageError) loadMore(); }} open={stacks.open} onstack={openStack} onfold={closeStack} /></div>
        {#if pageError}<p class="msg" role="alert">{pageError} <button type="button" class="secondary" onclick={loadMore}>Erneut versuchen</button></p>{/if}
        {#if !app.wide && band.loaded && band.months.length > 1}<Band vertical />{/if}
      {:else if !items.length}<p class="msg">{out.docs?.length ? "Dazu hat Monet keine Fotos gefunden." : "Dazu hat Monet nichts gefunden."}</p>
      {:else if app.wide}
        <div class="rows" style="--gap:{WIDE.gap}px">{#each wideRows as r}<div class="row" style="height:{r.h}px">{#each r.tiles as t}<div style="width:{t.w}px;height:{r.h}px"><Tile item={items[t.i]} sizes="{Math.round(t.w)}px" /></div>{/each}</div>{/each}</div>
      {:else}
        <div class="grid">
          {#each items as it, k (it.id)}<div class:hero={k === 0 && sort === "best" && items.length > 4}><Tile item={it} square sizes={k === 0 ? "66vw" : "34vw"} first={k < 6} /></div>{/each}
        </div>
      {/if}
    </section>
    {#if out.relaxed && chips.length > 1}
      <div class="more">
        <button type="button" onclick={relax}>
          <span class="two"><span style="background:{items[0]?.color ?? 'var(--surface-2)'}"></span><span style="background:{items[1]?.color ?? 'var(--water-soft)'}"></span></span>
          <span class="t"><b>{out.relaxed.label}</b><span class="tnum">{count(out.relaxed.count - out.total, "weiteres Foto", "weitere Fotos")}</span></span>
          <Icon name="chevron" size={18} sw={2} />
        </button>
      </div>
    {/if}
  {:else if !busy && !error && !q.trim()}
    {#if !app.wide}<p class="msg quiet">Kombiniere Namen, Orte und Zeiten, etwa „Oma im Schnee 2019“.</p>{/if}
    <SearchStart {pick} />
  {/if}
{/snippet}

{#if !app.wide || q.trim()}<h1 class="sr">{q.trim() ? `Suche nach „${q.trim()}“` : "Suche"}</h1>{/if}
{#if app.wide}
  <div class="w" bind:clientWidth={ww}>
    {#if !q.trim()}
      <PageHead title="Suche" room="--teich" sub="Kombiniere Namen, Orte und Zeiten, etwa „Oma im Schnee 2019“. Auch Text in Fotos und Dateien ist durchsuchbar.">
        {@render whose()}
      </PageHead>
    {:else}
      <div class="filters">{@render whose()}{@render chipRow()}</div>
    {/if}
    <div aria-busy={busy}>{@render results()}</div>
  </div>
{:else}
  <header>
    <div class="bar">
      <button type="button" class="back" aria-label="Zurück zur Mediathek" title="Zurück zur Mediathek" onclick={() => backOr("/")}><Icon name="back" size={22} sw={2} /></button>
      <div class="field">
        <Icon name="suche" size={19} sw={1.9} />
        <!-- the keyboard comes up only for an empty search: one that arrives with a query (a tile in Dinge, a place,
             a chip) is there to be looked at, and the keyboard would cover its results -->
        <!-- svelte-ignore a11y_autofocus -->
        <input bind:this={phoneInput} type="search" aria-label="Fotos und Dateien durchsuchen" placeholder="Personen, Orte, Dinge, Text" value={q} oninput={e => type(e.currentTarget.value)} autofocus={!q} />
        {#if q}<button type="button" class="clear" aria-label="Suche leeren" title="Suche leeren" onclick={() => { type(""); phoneInput?.focus(); }}><Icon name="x" size={14} sw={2.4} /></button>{/if}
      </div>
    </div>
    {#if shared || chips.length}<div class="pad">{@render whose()}{@render chipRow()}</div>{/if}
  </header>
  <div class="pt" aria-busy={busy}>{@render results()}</div>
{/if}

<style>
  header { padding: 18px 14px 0; display: flex; flex-direction: column; gap: 12px; }
  .bar { display: flex; align-items: center; gap: 6px; margin-left: -10px; }
  .back { width: 44px; height: 44px; border: 0; background: transparent; display: grid; place-items: center; }
  .field { flex: 1; min-width: 0; height: 48px; display: flex; align-items: center; gap: 10px; padding: 0 6px 0 16px; border-radius: 24px; background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--water); }
  .field :global(svg) { color: var(--muted); flex: none; }
  input { flex: 1; min-width: 0; border: 0; background: transparent; outline: none; font-size: 16px; }
  input::-webkit-search-cancel-button { display: none; }
  .clear { width: 36px; height: 36px; flex: none; border: 0; border-radius: 50%; background: var(--surface-2); display: grid; place-items: center; }
  .clear:hover, .x:hover { background: var(--surface-3); }
  .pad { display: flex; flex-direction: column; gap: 12px; }
  .pt { padding-top: 16px; }
  .filters { padding: 22px 0 16px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .term { max-width: min(60vw, 380px); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .chip :global(svg),.x { flex: none; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 4px 0 12px; border-radius: 18px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); font-size: 14px; font-weight: 520; }
  .chip.soft { background: var(--water-soft); box-shadow: none; }
  .chip:not(.pl) { padding-left: 4px; gap: 7px; }
  .av { width: 28px; height: 28px; border-radius: 50%; object-fit: cover; }
  .x { width: 28px; height: 28px; border: 0; border-radius: 50%; background: transparent; display: grid; place-items: center; color: var(--muted); position: relative; }
  .x::after { content: ""; position: absolute; inset: -8px; }
  .top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; justify-content: space-between; padding: 0 14px 8px; }
  .w .top { padding-inline: 0; }
  h2 { font-size: 26px; line-height: 1; }
  .sort { display: flex; padding: 3px; border-radius: 19px; background: var(--surface-2); }
  .sort button { min-height: 36px; overflow-wrap: anywhere; padding: 0 12px; border: 0; border-radius: 16px; background: transparent; color: var(--muted); font-size: 13px; font-weight: 650; }
  .sort button[aria-pressed=true] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgb(34 48 94 / .14); }
  .whose { width: max-content; max-width: 100%; }
  .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-auto-rows: auto; gap: 4px; padding-inline: 10px; }
  .grid > div { aspect-ratio: 1; min-width: 0; }
  .grid > .hero { grid-column: span 2; grid-row: span 2; }
  .rows { display: flex; flex-direction: column; gap: var(--gap); } .row { display: flex; gap: var(--gap); } .row > div { flex: none; }
  .tlwrap { padding-inline: 10px; }
  .tlwrap.space { padding-right: 25px; }
  .msg { padding: 14px; } .quiet { color: var(--muted); font-size: 13px; padding: 0 14px 10px; } .w .msg { padding-left: 0; }
  .files h2 { font-size: 22px; padding: 0 14px 8px; } .w .files h2 { padding-left: 0; }
  .strip { display: flex; gap: 12px; overflow-x: auto; padding: 0 14px 14px; align-items: flex-start; } .w .strip { padding-left: 0; }
  .dc { flex: none; width: 132px; }
  .more { padding: 10px 8px 0; }
  .more button { width: 100%; display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 10px; border: 0; border-radius: 14px; background: transparent; text-align: left; }
  .more button:hover { background: var(--surface-2); }
  .two { display: flex; } .two span { width: 40px; height: 40px; border-radius: 8px; box-shadow: 0 0 0 2px var(--ground); } .two span + span { margin-left: -14px; }
  .t { flex: 1; min-width: 0; display: flex; flex-direction: column; } .t b { font-weight: 650; } .t span { font-size: 13px; color: var(--muted); }
  .more :global(svg) { color: var(--muted); }
  @media (max-width: 485px) { .top h2 { font-size: 21px; } .sort button { padding: 0 9px; font-size: 12.5px; } .sort { max-width: 100%; } }
</style>

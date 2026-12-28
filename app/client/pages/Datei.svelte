<script lang="ts">
  // One file, for viewing only. It fills the screen like a photo does; the header carries the title and what you can do
  // with the file, the body is one of the viewers: pages, slides, sheet, book, audio, text, or a download panel.
  import { invalidateTimelines } from "../lib/stores.svelte";
  import { untrack } from "svelte";
  import type { DocDetail, DocKind, FindHit, FindOut } from "../../shared/types";
  import { KINDS, fileSign, deleteDoc, patchDoc, restoreDoc } from "../lib/files.svelte";
  import { RECORDINGS } from "../lib/nav";
  import { api } from "../lib/api";
  import { backOr, go, toast, house, app } from "../lib/state.svelte";
  import { bytes, duration, fullDate, num } from "../lib/format";
  import Icon from "../components/Icon.svelte";
  import Link from "../components/Link.svelte";
  import Loading from "../components/Loading.svelte";
  import DocPages from "../components/DocPages.svelte";
  import SlideView from "../components/SlideView.svelte";
  import SheetGrid from "../components/SheetGrid.svelte";
  import TextView from "../components/TextView.svelte";
  import BookReader from "../components/BookReader.svelte";
  import AudioView from "../components/AudioView.svelte";
  import RecordingView from "../components/RecordingView.svelte";
  import MailView from "../components/MailView.svelte";
  import ArchiveView from "../components/ArchiveView.svelte";
  import MoveSheet from "../components/MoveSheet.svelte";
  import NoteStrip from "../components/NoteStrip.svelte";
  import Versions from "../components/Versions.svelte";
  let { id }: { id: number } = $props();

  let d = $state<DocDetail | null>(null), error = $state("");
  let details = $state(false), moving = $state(false), asPages = $state(false);
  const mine = $derived(!!d && house.me > 0 && d.owner === house.me);
  const TEXT = ["txt", "md", "markdown", "tex"];
  const textual = $derived(!!d && d.kind === "doc" && TEXT.includes(d.format));
  const mail = $derived(!!d && d.kind === "doc" && ["eml", "emlx", "msg", "oft"].includes(d.format));
  const LIST = $derived(d ? (d.kind === "other" && d.folderId != null ? `/ablage/${d.folderId}` : d.rec ? RECORDINGS : KINDS[d.kind].path) : "/ablage");

  async function load(quiet = false) {
    const my = id;
    try {
      const r = await api<DocDetail>(`/api/docs/${my}`);
      if (my === id && r.kind === "note") { go(`/notiz/${my}`, true); return; } // an old link to a file that became a note
      if (my === id) { d = r; error = ""; }
    } catch (e: any) { if (my === id && !quiet) error = e.message; }
  }
  // only the id starts a load: what api() reads on the way (whose library is open) must not load the file again
  $effect(() => { id; untrack(() => { d = null; error = ""; details = false; load(); }); });
  // while the pages are being made, ask again every 3 s; a recording that waits for its text, now and then
  const pace = $derived(d?.state === "pending" || (d?.state === "ok" && d.rec && !d.rec.peaks.length) ? 3000 : d?.state === "ok" && d.rec?.heard === "wait" ? 20_000 : 0);
  $effect(() => {
    if (!pace) return;
    const t = setInterval(() => { if (!document.hidden) load(true); }, pace);
    return () => clearInterval(t);
  });
  $effect(() => {
    if (!d) return;
    const before = document.title; document.title = `${d.title}, Monet`;
    return () => { document.title = before; };
  });

  /* ---- find in the file (docs/together.md, "Text on the page"): pages, slides and sheets ask the server, the text view
     searches its own text. ?finde=<words> (a mention, a search hit) opens at the first hit, and only when there is one. */
  const findable = $derived(!!d && d.state === "ok" && (d.kind === "doc" || d.kind === "slides" || d.kind === "sheet" || (d.kind === "other" && !!d.text)));
  const inText = $derived(!!d && (((textual || mail) && !asPages) || d.kind === "other"));
  let finding = $state(false), fq = $state(""), hits = $state<FindHit[]>([]), at = $state(0), textHits = $state(0), searched = $state(""), more = $state(false);
  let fin: HTMLInputElement | undefined = $state();
  const total = $derived(inText ? textHits : hits.length);
  const focusHit = $derived(!inText && finding && hits.length ? hits[Math.min(at, hits.length - 1)] : null);
  const wanted = () => new URLSearchParams(app.query).get("finde")?.trim() ?? "";
  async function run(q: string) {
    if (!d) return;
    const my = d.id;
    searched = q; at = 0;
    if (inText) return; // the text view counts itself (onfound)
    if (!q) { hits = []; more = false; return; }
    try { const r = await api<FindOut>(`/api/docs/${my}/find?q=${encodeURIComponent(q)}`); if (my === d?.id && searched === q) { hits = r.hits; more = r.more; } }
    catch (e: any) { if (my === d?.id && searched === q) { hits = []; toast(e.message); } }
  }
  // typing waits a moment
  $effect(() => { const q = fq.trim(); if (!finding || q === searched) return; const t = setTimeout(() => run(q), 250); return () => clearTimeout(t); });
  // a mention: search once the file is there, open the bar only for a hit
  let opened = -1;
  $effect(() => {
    if (!d || !findable || opened === d.id) return;
    const q = wanted(); opened = d.id;
    if (!q) return;
    fq = q;
    if (inText) { searched = q; finding = true; return; } // the text view opens at its first hit; with none the bar says so
    void run(q).then(() => { if (hits.length) finding = true; });
  });
  function openFind() { details = false; finding = true; requestAnimationFrame(() => { fin?.focus(); fin?.select(); }); }
  function closeFind() { finding = false; fq = ""; searched = ""; hits = []; textHits = 0; more = false; }
  function toggleDetails() {
    if (finding) closeFind();
    details = !details;
  }
  $effect(() => {
    if (!details || moving) return;
    const dismiss = (e: Event) => {
      if (!(e.target as Element)?.closest?.("#datei-details, [aria-controls=datei-details], [aria-modal=true]")) details = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("focusin", dismiss); };
  });
  const step = (k: number) => { if (total) at = (at + k + total) % total; };
  // Cmd/Ctrl+F opens this find where the browser's own cannot see everything (pages not loaded yet, sheet rows not fetched)
  $effect(() => {
    if (!findable) return;
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") { e.preventDefault(); openFind(); } };
    addEventListener("keydown", k, true); return () => removeEventListener("keydown", k, true);
  });
  const findKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
    else if (e.key === "Enter") { e.preventDefault(); if (fq.trim() !== searched) run(fq.trim()); else step(e.shiftKey ? -1 : 1); }
  };

  /* ---- editing and versions (docs/files.md): the editor is its own page, it comes back here when it closes */
  const editUrl = $derived(`/bearbeiten/${id}?back=${encodeURIComponent(typeof location === "undefined" ? `/datei/${id}` : location.pathname)}`);

  // back: where you came from, else the list of its kind
  const back = () => backOr(LIST);

  let deleting = $state(false);
  async function remove() {
    if (!d || !mine || deleting) return;
    deleting = true;
    const my = id;
    try {
      await deleteDoc(my); invalidateTimelines();
      toast("Datei gelöscht", { ms: 8000, action: { label: "Rückgängig", run: () => { restoreDoc(my).then(() => { dispatchEvent(new CustomEvent("monet-uploaded")); toast("Die Datei ist wieder da."); }).catch(e => toast(e.message)); } } });
      back();
    } catch (e: any) { deleting = false; toast(e.message); }
  }

  // a voice memo that was imported belongs to the recordings too; its title and its place in the Ablage stay
  async function record(on: boolean) {
    const my = id;
    try {
      await patchDoc(my, { recorded: on }); invalidateTimelines(); details = false;
      if (my === id) await load(true);
      toast(on ? "Zu den Aufnahmen verschoben" : "Aus den Aufnahmen genommen", { ms: 6000, action: { label: "Rückgängig", run: () => void record(!on) } });
    } catch (e: any) { toast(e.message); }
  }

  // Escape closes the details first, then goes back. In the capture phase, so the app's own key does not go back twice.
  $effect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("[aria-modal='true']") || (e.target as Element)?.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault(); e.stopPropagation();
      if (finding) closeFind(); else if (details) details = false; else back();
    };
    addEventListener("keydown", k, true); return () => removeEventListener("keydown", k, true);
  });

  const KIND: Record<DocKind, string> = { doc: "Dokument", sheet: "Tabelle", slides: "Präsentation", book: "Buch", audio: "Audio", note: "Notiz", other: "Datei" };
  const amount = $derived.by(() => {
    if (!d) return "";
    if (d.kind === "sheet") return d.sheets.length ? `${num(d.sheets.length)} ${d.sheets.length === 1 ? "Blatt" : "Blätter"}` : "";
    if (d.kind === "audio" || d.kind === "other") return "";
    if (d.pages == null) return "";
    const one = d.kind === "slides" ? "Folie" : d.kind === "book" ? "Kapitel" : "Seite", many = d.kind === "slides" ? "Folien" : d.kind === "book" ? "Kapitel" : "Seiten";
    return `${num(d.pages)} ${d.pages === 1 ? one : many}`;
  });
</script>

{#snippet actions()}
  <a class="ib" href="/media/doc/{id}/o" download aria-label="Herunterladen" title="Herunterladen"><Icon name="herunterladen" size={20} />{#if !app.wide}Herunterladen{/if}</a>
  {#if mine}
    {#if d?.kind === "audio" && !d.rec && !d.album}<button type="button" class="ib" aria-label="Zu Aufnahmen" title="Zu Aufnahmen" onclick={() => record(true)}><Icon name="mikro" size={20} />{#if !app.wide}Zu Aufnahmen{/if}</button>{/if}
    <button type="button" class="ib" aria-label="In Ordner verschieben" title="In Ordner verschieben" onclick={() => (moving = true)}><Icon name="verschieben" size={20} />{#if !app.wide}Verschieben{/if}</button>
    <button type="button" class="ib" aria-label="Löschen" title="Löschen" disabled={deleting} onclick={remove}><Icon name="papierkorb" size={20} />{#if !app.wide}Löschen{/if}</button>
  {/if}
{/snippet}
<main class="datei" class:wide={app.wide}>
  <header>
    <button type="button" class="ib" aria-label="Zurück" title="Zurück" onclick={back}><Icon name="back" size={22} sw={2} /></button>
    <h1 title={d?.title}>{d?.rec ? "Aufnahme" : d?.title ?? ""}</h1>
    {#if d && app.wide}<span class="format">{fileSign(d.format)}</span>{/if}
    <div class="acts">
      {#if d && (textual || mail) && d.state === "ok"}
        {@const other = asPages ? (mail ? "Als E-Mail zeigen" : "Als Text zeigen") : "Als Seiten zeigen"}
        <button type="button" class="ib" aria-label={other} title={other} onclick={() => { asPages = !asPages; if (finding) run(fq.trim()); }}><Icon name={asPages ? (mail ? "mail" : "text") : "dokumente"} size={20} sw={1.9} /></button>
      {/if}
      {#if findable}
        <button type="button" class="ib" aria-label="In der Datei suchen" title="In der Datei suchen" aria-pressed={finding} onclick={() => (finding ? closeFind() : openFind())}><Icon name="suche" size={20} sw={1.9} /></button>
      {/if}
      {#if d?.editable && mine}
        <a class={app.wide ? "primary" : "ib"} href={editUrl} aria-label="Bearbeiten" title="Bearbeiten"><Icon name="stift" size={19} />{#if app.wide}Bearbeiten{/if}</a>
      {/if}
      {#if d}
        {#if app.wide}<span aria-hidden="true" class="rule"></span>{@render actions()}{/if}
        <button type="button" class="ib" aria-label="Details" title="Details" aria-expanded={details} aria-controls="datei-details" onclick={toggleDetails}><Icon name="mehr" size={20} /></button>
      {/if}
    </div>
  </header>

  {#if finding}
    <div class="find" role="search" aria-label="In der Datei suchen">
      <input bind:this={fin} type="search" bind:value={fq} onkeydown={findKey} placeholder="In der Datei suchen" aria-label="Suchbegriff" />
      <span class="cnt tnum" role="status">{!searched ? "" : total ? `${num(Math.min(at, total - 1) + 1)} von ${num(total)}${more ? "+" : ""}` : "Kein Treffer"}</span>
      <button type="button" class="ib sm" aria-label="Voriger Treffer" title="Voriger Treffer" disabled={!total} onclick={() => step(-1)}><Icon name="hoch" size={18} sw={2} /></button>
      <button type="button" class="ib sm down" aria-label="Nächster Treffer" title="Nächster Treffer" disabled={!total} onclick={() => step(1)}><Icon name="hoch" size={18} sw={2} /></button>
      <button type="button" class="ib sm" aria-label="Suche schließen" title="Suche schließen" onclick={closeFind}><Icon name="x" size={18} sw={2} /></button>
    </div>
  {/if}

  {#if d && details}
    <section id="datei-details" class="details" aria-label="Details zur Datei">
      {#if !app.wide}
        <h2>{d.title}</h2>
        <div class="commands">{@render actions()}</div>
      {/if}
      <dl class="tnum">
        <dt>Format</dt><dd>{fileSign(d.format)}, {mail ? "E-Mail" : KIND[d.kind]}</dd>
        {#if d.by}<dt>{mail ? "Von" : d.kind === "book" ? "Autor" : "Künstler"}</dt><dd>{d.by}</dd>{/if}
        {#if d.album}<dt>Album</dt><dd>{d.album}</dd>{/if}
        {#if d.durationMs}<dt>Dauer</dt><dd>{duration(d.durationMs)}</dd>{/if}
        <dt>Größe</dt><dd>{bytes(d.bytes)}</dd>
        {#if amount}<dt>{d.kind === "sheet" ? "Blätter" : d.kind === "slides" ? "Folien" : d.kind === "book" ? "Kapitel" : "Seiten"}</dt><dd>{amount}</dd>{/if}
        {#if d.takenAt !== d.modifiedAt}<dt>Erstellt</dt><dd>{fullDate(d.takenAt)}</dd>{/if}
        <dt>Geändert</dt><dd>{fullDate(d.modifiedAt)}</dd>
        {#if d.labels.length}<dt>Erkannt</dt><dd class="path">{#each d.labels as l, k}{k ? ", " : ""}<Link href="/suche?q={encodeURIComponent(l)}">{l}</Link>{/each}</dd>{/if}
        {#if d.links.length}<dt>Erwähnt</dt><dd class="path">{#each d.links as l, k}{k ? ", " : ""}<Link href={l.kind === "person" ? `/personen/${l.id}` : `/orte/${l.id}`}>{l.name}</Link>{/each}</dd>{/if}
        <dt>Ordner</dt>
        <dd class="path">
          <Link href="/ablage">Ablage</Link>{#each d.path as p (p.id)}<span aria-hidden="true"> / </span><Link href="/ablage/{p.id}">{p.name}</Link>{/each}
        </dd>
        {#if d.rec && mine}<dt>Aufnahme</dt><dd><button type="button" class="link" onclick={() => record(false)}>Aus den Aufnahmen nehmen</button></dd>{/if}
        {#if d.origName}<dt>Originalname</dt><dd>{d.origName}</dd>{/if}
        {#if mine}<dt>Kopien</dt><dd class="path"><Link href="/geraete?sichern=doc:{id}">Auf einem Gerät behalten</Link></dd>{/if}
      </dl>
      <Versions {id} count={d.versions} {mine} onrestored={() => { invalidateTimelines(); return load(true); }} />
      <NoteStrip notes={d.notes} />
    </section>
  {/if}

  <div class="body">
    {#if error}
      <div class="msg" role="alert"><p>{error}</p><button class="secondary" type="button" onclick={() => { error = ""; load(); }}>Erneut versuchen</button></div>
    {:else if !d}
      <Loading />
    {:else if d.state === "pending"}
      <div class="msg" role="status"><span class="dab" aria-hidden="true"></span><p class="big">Wird aufbereitet</p><p class="m">Das dauert einen Moment. Diese Seite aktualisiert sich selbst.</p></div>
    {:else if d.state === "failed"}
      <div class="msg" role="alert">
        <p class="big">Das hat nicht geklappt</p>
        <p class="m">{d.error ?? "Diese Datei konnte nicht aufbereitet werden."}</p>
        <a class="main" href="/media/doc/{id}/o" download><Icon name="herunterladen" size={20} sw={1.9} />Original herunterladen</a>
      </div>
    {:else if d.kind === "book"}
      {#key d.id}<BookReader detail={d} />{/key}
    {:else if d.rec}
      {#key d.id}<RecordingView detail={d} {mine} mark={wanted()} onchange={() => load(true)} />{/key}
    {:else if d.kind === "audio"}
      <AudioView detail={d} mark={wanted()} />
    {:else if d.format === "zip"}
      {#key d.id}<ArchiveView detail={d} />{/key}
    {:else if d.kind === "other"}
      {#if d.text}
        <TextView detail={d} plain q={finding ? searched : ""} {at} onfound={n => (textHits = n)} />
      {:else}
        <div class="msg" role="status">
          <p class="big">Diese Datei kann Monet nicht anzeigen.</p>
          <p class="m tnum">{fileSign(d.format)} · {bytes(d.bytes)}</p>
          <a class="main" href="/media/doc/{id}/o" download><Icon name="herunterladen" size={20} sw={1.9} />Herunterladen</a>
        </div>
      {/if}
    {:else if d.kind === "sheet"}
      <SheetGrid detail={d} marks={finding ? hits : []} focus={focusHit} />
    {:else if d.kind === "slides"}
      <SlideView detail={d} marks={finding ? hits : []} focus={focusHit} />
    {:else if mail && !asPages}
      {#key d.sha256}<MailView detail={d} q={finding ? searched : ""} {at} onfound={n => (textHits = n)} />{/key}
    {:else if textual && !asPages}
      <TextView detail={d} q={finding ? searched : ""} {at} onfound={n => (textHits = n)} />
    {:else}
      <DocPages detail={d} marks={finding ? hits : []} focus={focusHit} />
    {/if}
  </div>
</main>

{#if moving && d}
  <MoveSheet docs={[id]} onclose={() => (moving = false)} ondone={() => { moving = false; load(true); }} />
{/if}

<style>
  .datei { position: fixed; inset: 0; box-sizing: border-box; padding-bottom: var(--player-h, 0px); z-index: 25; display: flex; flex-direction: column; background: var(--ground); min-width: 0; }
  header { flex: none; display: flex; align-items: center; gap: 7px; height: calc(60px + env(safe-area-inset-top)); padding: env(safe-area-inset-top) max(10px, env(safe-area-inset-right)) 0 max(10px, env(safe-area-inset-left)); background: var(--surface); box-shadow: inset 0 -1px var(--hairline); }
  h1 { min-width: 0; font-size: 21px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wide h1 { font-size: 26px; }
  .format { font-size: 11px; font-weight: 680; letter-spacing: .06em; color: var(--muted); margin-left: 6px; padding: 3px 7px; background: var(--surface-2); border-radius: var(--photo); }
  .acts { flex: none; display: flex; align-items: center; gap: 2px; margin-left: auto; }
  .acts .primary { margin-inline: 8px; }
  .rule { width: 1px; height: 22px; background: var(--hairline); margin-inline: 6px; }
  .ib { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 44px; height: 44px; padding: 0; border: 0; border-radius: var(--pill); background: transparent; color: var(--ink); font-size: 14px; font-weight: 570; white-space: nowrap; }
  .ib:hover { background: var(--surface-2); }
  .ib[aria-expanded=true], .ib[aria-pressed=true] { color: var(--water); background: var(--tint); }
  .details { position: absolute; z-index: 5; top: calc(66px + env(safe-area-inset-top)); right: max(10px, env(safe-area-inset-right)); width: min(420px, 100% - 20px - env(safe-area-inset-left) - env(safe-area-inset-right)); max-height: calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 80px - var(--player-h, 0px)); overflow: auto; overscroll-behavior: contain; padding: 18px; border-radius: var(--radius); background: var(--surface); box-shadow: 0 0 0 1px var(--soft-edge), var(--shadow); }
  h2 { font-size: 24px; }
  .commands { display: flex; flex-wrap: wrap; margin-block: 10px 16px; padding-bottom: 12px; border-bottom: 1px solid var(--hairline); }
  .commands .ib { flex: 1 0 120px; justify-content: flex-start; }
  @media (max-width: 390px) { header { gap: 2px; padding-inline: 6px; } .acts { gap: 0; } }
  dl { display: grid; grid-template-columns: 96px minmax(0, 1fr); row-gap: 6px; column-gap: 10px; margin: 0; font-size: 13.5px; }
  dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
  .link { padding: 0; border: 0; background: none; color: var(--water); text-align: left; } .link:hover { text-decoration: underline; }
  .path :global(a) { color: var(--water); } .path :global(a:hover) { text-decoration: underline; }
  .find { position: absolute; z-index: 6; top: calc(66px + env(safe-area-inset-top)); right: 10px; display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 8px; border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow); max-width: calc(100% - 20px); }
  .find input { min-width: 0; width: min(260px, 44vw); height: 36px; padding: 0 12px; border: 0; border-radius: var(--control); background: var(--surface-2); font-size: 16px; }
  .find input:focus { outline: 2px solid var(--water); outline-offset: 0; }
  @media (max-width: 899px) { .find { position: static; flex: none; width: 100%; max-width: 100%; background: var(--surface); border-radius: 0; box-shadow: inset 0 -1px var(--hairline); padding: 6px 12px; } .find input { flex: 1; } }
  @media (max-width: 450px) { .find { flex-wrap: wrap; padding: 8px 12px 4px; } .find input { flex: 1 0 100%; } .find input { width: 100%; height: 42px; } .cnt { flex: 1; } .find .ib { width: 44px; height: 44px; } }
  .cnt { min-width: 74px; padding: 0 6px; font-size: 12.5px; color: var(--muted); text-align: center; white-space: nowrap; }
  .sm { min-width: 36px; height: 36px; }
  .sm:disabled { opacity: .4; }
  .down :global(svg) { transform: rotate(180deg); }
  .body { flex: 1; min-height: 0; display: flex; flex-direction: column; min-width: 0; }
  .msg { margin: auto; padding: 24px; max-width: 420px; display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
  .big { font-family: var(--font-display); font-size: 28px; line-height: 1.15; } .m { color: var(--muted); }
  .dab { position: relative; width: 36px; height: 12px; border-radius: 999px; background: var(--teich); opacity: .6; transform: rotate(-4deg); margin-bottom: 6px; }
  .main { margin-top: 10px; min-height: 46px; display: inline-flex; align-items: center; gap: 8px; padding: 0 20px; border-radius: 23px; background: var(--ink); color: var(--on-ink); font-weight: 650; }
</style>

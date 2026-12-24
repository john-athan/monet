<script lang="ts">
  // One note, to read and to write: a sheet of paper that fills the screen like a file does. It saves itself while one
  // writes; what could not be sent yet is kept on this device and sent later (docs/notes.md, "Saving").
  import { onMount, tick, untrack } from "svelte";
  import type { NoteOut, NoteSaved } from "../../shared/types";
  import { firstWords, parse, write, type Block } from "../../shared/note";
  import { api, ApiError, post } from "../lib/api";
  import { app, backOr, house, toast } from "../lib/state.svelte";
  import { invalidateTimelines } from "../lib/stores.svelte";
  import { deleteDoc, KINDS, restoreDoc } from "../lib/files.svelte";
  import { bytes, fullDate } from "../lib/format";
  import Icon from "../components/Icon.svelte";
  import Link from "../components/Link.svelte";
  import Loading from "../components/Loading.svelte";
  import MoveSheet from "../components/MoveSheet.svelte";
  import NoteEditor from "../components/NoteEditor.svelte";
  import NoteStrip from "../components/NoteStrip.svelte";
  import Versions from "../components/Versions.svelte";
  let { id }: { id: number } = $props();

  let n = $state.raw<NoteOut | null>(null), error = $state(""), blocks = $state.raw<Block[]>([]), title = $state(""), titled = $state(false);
  let ed: NoteEditor | undefined = $state(), head: HTMLTextAreaElement | undefined = $state(), key = $state(0);
  let details = $state(false), moving = $state(false), gone = false, versions = $state(0), modified = $state(0);
  // (functions, because the last save runs while the page is already going)
  const isMine = () => !!n && house.me > 0 && n.doc.owner === house.me, canEdit = () => isMine() && !n!.doc.deletedAt;
  const mine = $derived(isMine()), edit = $derived(canEdit());
  const colors = $derived(n?.doc.note?.colors.length ? n.doc.note.colors : [`var(${KINDS.note.room})`]);

  /* ---- saving: `base` is the content on the server this text goes on from */
  type Draft = { md: string; title: string | null; mtime: number };
  const DRAFT = untrack(() => `monet-notiz-${id}`); // App.svelte makes a new page for every note
  const keep = (d: Draft | null) => { try { d ? localStorage.setItem(DRAFT, JSON.stringify(d)) : localStorage.removeItem(DRAFT); } catch { /* full or forbidden: the server still has it */ } };
  const kept = (): Draft | null => { try { return JSON.parse(localStorage.getItem(DRAFT) ?? "null"); } catch { return null; } };
  let base = 0, sentMd = "", sentTitle: string | null = null, md = $state(""), timer: ReturnType<typeof setTimeout> | undefined, firstAt = 0, sending = false, tries = 0;
  let saveState = $state<"" | "saving" | "saved" | "offline">(""), conflict = $state(false), busy = $state("");
  const name = () => titled && title.trim() ? title.replace(/\s+/g, " ").trim() : null;
  const dirty = () => md !== sentMd || name() !== sentTitle;
  function changed(b: Block[]) { blocks = b; md = write(b); later(); }
  function later(wait = 900) {
    if (!dirty()) { if (!sending) { clearTimeout(timer); keep(null); } return; }
    keep({ md, title: name(), mtime: base });
    if (conflict) return;
    const t = Date.now(); firstAt ||= t;
    clearTimeout(timer); timer = setTimeout(() => void save(), Math.min(wait, Math.max(0, firstAt + 5000 - t)));
  }
  async function save(o: { force?: boolean; leaving?: boolean } = {}): Promise<void> {
    clearTimeout(timer); firstAt = 0;
    if (!canEdit() || gone || !dirty() || (conflict && !o.force)) return;
    if (sending && !o.leaving) { later(300); return; }
    const what = { md, title: name() }; sending = true; if (saveState !== "offline") saveState = "saving";
    const json = { mtime: base, ...(what.md !== sentMd ? { md: what.md } : {}), ...(what.title !== sentTitle ? { title: what.title } : {}), ...(o.force ? { force: true } : {}) };
    try {
      // a page that is being closed may still send 64 KB; longer ones wait in the draft
      const r = await api<NoteSaved>(`/api/notes/${id}`, { method: "PUT", json, keepalive: !!o.leaving && what.md.length < 20_000 });
      base = r.mtime; sentMd = what.md; sentTitle = what.title; versions = r.versions; modified = r.mtime; tries = 0; conflict = false; saveState = "saved";
      if (!titled) title = "";
      dispatchEvent(new CustomEvent("monet-uploaded"));
      if (!dirty()) keep(null);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 409) { conflict = true; saveState = ""; }
      else if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) { toast(e.message); saveState = "offline"; }
      else { saveState = "offline"; tries++; }
    } finally { sending = false; }
    if (dirty() && !conflict && !o.leaving) later(saveState === "offline" ? Math.min(30_000, 2000 * 2 ** Math.min(tries, 4)) : 900);
  }

  function take(r: NoteOut) {
    n = r; base = r.doc.modifiedAt; sentMd = r.md; md = r.md; titled = !!r.doc.note?.titled; title = titled ? r.doc.title : ""; sentTitle = name(); versions = r.doc.versions; modified = base; blocks = parse(r.md); conflict = false;
  }
  async function load() {
    const my = id;
    try {
      const r = await api<NoteOut>(`/api/notes/${my}`);
      if (my !== id) return;
      const d = kept();
      take(r);
      // written on this device and never sent: it goes on from there, or asks when the note has changed since
      if (d && (d.md !== r.md || d.title !== sentTitle) && mine) {
        if (d.mtime === base) { md = d.md; blocks = parse(d.md); titled = d.title != null; title = d.title ?? ""; later(0); }
        else { md = d.md; blocks = parse(d.md); titled = d.title != null; title = d.title ?? ""; base = d.mtime; conflict = true; }
      } else if (d) keep(null);
      key++;
      await tick(); fit();
      if (edit && !r.md.trim() && !d && matchMedia("(pointer: fine)").matches) head?.focus();
    } catch (e: any) { if (my === id) error = e.message; }
  }
  $effect(() => { id; untrack(load); });
  /** The content of the server takes the place of what is on screen. */
  async function newer() {
    try { const r = await api<NoteOut>(`/api/notes/${id}`); const typed = dirty() ? blocks : null; take(r); keep(null); saveState = ""; ed?.replace(blocks, r.refs); if (typed) toast("Die neuere Fassung ist geladen. „Rückgängig“ holt deine zurück."); await tick(); fit(); }
    catch (e: any) { toast(e.message); }
  }
  // back at the screen: another device may have written meanwhile
  async function look() {
    if (!n || document.hidden || sending || conflict || dirty()) return;
    const r = await api<NoteOut>(`/api/notes/${id}`).catch(() => null);
    if (r && r.doc.modifiedAt !== base && !dirty() && !sending) { take(r); ed?.replace(blocks, r.refs); await tick(); fit(); }
  }
  onMount(() => {
    const hide = () => { if (document.hidden) void save({ leaving: true }); else void look(); }, away = () => void save({ leaving: true }), online = () => { if (dirty()) void save(); };
    document.addEventListener("visibilitychange", hide); addEventListener("pagehide", away); addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", hide); removeEventListener("pagehide", away); removeEventListener("online", online); clearTimeout(timer);
      // a note nobody wrote anything into does not stay behind
      if (canEdit() && !gone && !md.trim() && !name() && !versions && !conflict) { gone = true; keep(null); void deleteDoc(id).then(() => dispatchEvent(new CustomEvent("monet-uploaded"))).catch(() => {}); }
      else void save({ leaving: true });
    };
  });

  /* ---- the title: its own words, or none, and then the note is called after its first line */
  const auto = $derived(firstWords(blocks) || "Neue Notiz");
  const hasText = $derived(!!md.trim());
  function fit() { if (head) { head.style.height = "0"; head.style.height = `${head.scrollHeight}px`; } }
  function named(v: string) { title = v.replace(/\n/g, " "); titled = !!title.trim(); fit(); later(); }
  $effect(() => { app.wide; n; title; edit; hasText; untrack(() => requestAnimationFrame(fit)); });
  $effect(() => { if (!n) return; const before = document.title; document.title = `${name() ?? auto}, Monet`; return () => { document.title = before; }; });

  /* ---- the phone's keyboard covers the page: the paper ends above it */
  let vh = $state(0);
  onMount(() => { const v = visualViewport; if (!v) return; const f = () => { vh = v.height < innerHeight - 80 ? v.height + v.offsetTop : 0; }; v.addEventListener("resize", f); v.addEventListener("scroll", f); return () => { v.removeEventListener("resize", f); v.removeEventListener("scroll", f); }; });

  const back = () => backOr("/notizen");
  $effect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("[aria-modal='true']")) return;
      const t = document.activeElement as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable]")) return; // the first Escape leaves the text (lib/keys.ts)
      e.preventDefault(); e.stopPropagation();
      if (details) details = false; else back();
    };
    addEventListener("keydown", k, true); return () => removeEventListener("keydown", k, true);
  });
  async function remove() {
    if (!mine) return;
    const my = id;
    try {
      await save(); gone = true; await deleteDoc(my); invalidateTimelines(); keep(null);
      toast("Notiz gelöscht", { ms: 8000, action: { label: "Rückgängig", run: () => { restoreDoc(my).then(() => { toast("Die Notiz ist wieder da."); dispatchEvent(new CustomEvent("monet-uploaded")); }).catch(e => toast(e.message)); } } });
      back();
    } catch (e: any) { gone = false; toast(e.message); }
  }
  const status = $derived(busy || (conflict ? "" : saveState === "saving" ? "Speichert" : saveState === "saved" ? "Gespeichert" : saveState === "offline" ? "Noch nicht gesendet, auf diesem Gerät gesichert" : ""));
</script>

<main class="notiz" style={vh ? `height:${vh}px;bottom:auto` : ""}>
  <header>
    <button type="button" class="ib" aria-label="Zurück" title="Zurück" onclick={back}><Icon name="back" size={22} sw={2} /></button>
    <span class="st" role="status" class:warn={saveState === "offline"}>{status}</span>
    {#if n}
      <div class="acts">
        {#if mine}
          <button type="button" class="ib" aria-label="In Ordner verschieben" title="In Ordner verschieben" onclick={() => (moving = true)}><Icon name="verschieben" size={20} sw={1.9} /></button>
          <button type="button" class="ib" aria-label="Löschen" title="Löschen" onclick={remove}><Icon name="papierkorb" size={20} sw={1.9} /></button>
        {/if}
        <button type="button" class="ib" aria-label="Details" title="Details" aria-expanded={details} aria-controls="notiz-details" onclick={() => (details = !details)}><Icon name="mehr" size={20} /></button>
      </div>
    {/if}
  </header>
  {#if conflict}
    <div class="conf" role="alert">
      <p>Diese Notiz wurde inzwischen auf einem anderen Gerät geändert.</p>
      <span><button type="button" onclick={newer}>Neuere laden</button><button type="button" class="pri" onclick={() => save({ force: true })}>Meine behalten</button></span>
    </div>
  {/if}
  {#if n && details}
    <section id="notiz-details" class="details" aria-label="Details zur Notiz">
      <dl class="tnum">
        <dt>Angelegt</dt><dd>{fullDate(n.doc.uploadedAt)}</dd>
        <dt>Geändert</dt><dd>{fullDate(modified)}</dd>
        <dt>Größe</dt><dd>{bytes(new Blob([md]).size)}</dd>
        {#if n.doc.links.length}<dt>Erwähnt</dt><dd class="path">{#each n.doc.links as l, k}{k ? ", " : ""}<Link href={l.kind === "person" ? `/personen/${l.id}` : `/orte/${l.id}`}>{l.name}</Link>{/each}</dd>{/if}
        <dt>Ordner</dt><dd class="path"><Link href="/ablage">Ablage</Link>{#each n.doc.path as p (p.id)}<span aria-hidden="true"> / </span><Link href="/ablage/{p.id}">{p.name}</Link>{/each}</dd>
        <dt>Datei</dt><dd class="path"><a href="/media/doc/{id}/o" download>Als Markdown herunterladen</a></dd>
      </dl>
      <Versions {id} count={versions} {mine} onrestored={newer} />
    </section>
  {/if}

  <div class="body" data-scroll>
    {#if error}<div class="msg" role="alert"><p>{error}</p></div>
    {:else if !n}<Loading />
    {:else}
      <article class="paper">
        {#if edit || !titled}<h1 class="sr">{n.doc.title || "Neue Notiz"}</h1>{/if}
        {#if edit || titled}
        <div class="ttl" class:optional={edit && !titled && hasText}>
          {#if titled || !hasText}
          <span aria-hidden="true" class="dab stroke" style="left:-4px;width:46%;height:11px;bottom:5px;background:{colors[0]};opacity:.65;transform:rotate(-1.2deg)"></span>
          <span aria-hidden="true" class="dab stroke" style="left:34%;width:38%;height:9px;bottom:1px;background:{colors[1] ?? colors[0]};opacity:.45;transform:rotate(1.4deg)"></span>
          {#if colors[2]}<span aria-hidden="true" class="dab stroke" style="left:63%;width:24%;height:8px;bottom:7px;background:{colors[2]};opacity:.45;transform:rotate(-2deg)"></span>{/if}
          {/if}
          {#if edit}<textarea bind:this={head} rows="1" maxlength="200" value={title} placeholder={hasText ? "Titel hinzufügen" : "Neue Notiz"} aria-label="Titel der Notiz" oninput={e => named(e.currentTarget.value)} onkeydown={e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); ed?.focus(); } }}></textarea>
          {:else}<h1>{n.doc.title}</h1>{/if}
        </div>
        {/if}
        {#key `${key} ${edit}`}<NoteEditor bind:this={ed} {id} {blocks} refs={n.refs} {edit} owner={n.doc.owner} onchange={changed} onbusy={t => (busy = t)} />{/key}
      </article>
      {#if n.from.length}<div class="from"><NoteStrip notes={n.from} title="Verweise auf diese Notiz" /></div>{/if}
    {/if}
  </div>
</main>
{#if moving}<MoveSheet docs={[id]} onclose={() => (moving = false)} ondone={async () => { moving = false; const r = await api<NoteOut>(`/api/notes/${id}`).catch(() => null); if (r && n) n = { ...n, doc: { ...n.doc, path: r.doc.path, folderId: r.doc.folderId } }; }} />{/if}

<style>
  .notiz { position: fixed; inset: 0; z-index: 25; padding-bottom: var(--player-h, 0px); display: flex; flex-direction: column; background: var(--ground); min-width: 0; }
  header { flex: none; display: flex; align-items: center; gap: 8px; min-height: 60px; padding: calc(6px + env(safe-area-inset-top)) 10px 6px; }
  .st { flex: 1; min-width: 0; font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .warn { color: var(--sun-ink); font-weight: 600; }
  .acts { flex: none; display: flex; gap: 6px; }
  .ib { flex: none; width: 44px; height: 44px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 22px; background: transparent; } .ib:hover { background: var(--surface-2); } .ib[aria-expanded=true] { background: var(--water-soft); }
  .conf { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 16px; padding: 10px 16px; background: var(--water-soft); font-size: 14.5px; } .conf span { display: flex; gap: 8px; }
  .conf button { min-height: 40px; padding: 0 16px; border: 0; border-radius: 20px; background: var(--surface); font-weight: 650; } .conf .pri { background: var(--ink); color: var(--on-ink); }
  .details { position: absolute; z-index: 8; top: calc(60px + env(safe-area-inset-top)); right: 10px; width: min(420px, calc(100% - 20px)); max-height: calc(100% - 80px); overflow: auto; padding: 14px 18px; border-radius: 18px; background: var(--surface); box-shadow: var(--shadow); }
  dl { display: grid; grid-template-columns: 96px minmax(0, 1fr); row-gap: 6px; column-gap: 10px; margin: 0; font-size: 13.5px; } dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
  .path :global(a) { color: var(--water); } .path :global(a:hover) { text-decoration: underline; }
  .body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; overscroll-behavior: contain; }
  .msg { margin: auto; padding: 24px; }
  /* the sheet of paper; on the phone it is the whole page */
  .paper { --px: 20px; flex: 1 0 auto; width: 100%; display: flex; flex-direction: column; padding: 22px var(--px) 0; background: var(--surface); border-radius: 22px 22px 0 0; box-shadow: 0 -1px 0 var(--rule); }
  .ttl { position: relative; margin-bottom: 18px; }
  textarea, .ttl h1 { position: relative; display: block; width: 100%; margin: 0; padding: 0 0 10px; border: 0; background: transparent; color: var(--ink); font-family: var(--font-display); font-weight: 400; font-size: 34px; line-height: 1.1; resize: none; overflow: hidden; outline: none; border-radius: 0 !important; font-style: var(--slant, normal); letter-spacing: var(--tracking, inherit); }
  :global(:root[data-theme=magritte]) :is(textarea, .ttl h1) { font-style: italic; }
  textarea::placeholder { color: var(--muted); opacity: .85; }
  .ttl.optional { margin: -4px 0 7px; }
  .ttl.optional textarea { font: 500 16px/1.5 var(--font-body); letter-spacing: normal; padding-block: 8px; }
  .ttl.optional textarea::placeholder { opacity: 1; }
  .ttl textarea:focus { box-shadow: 0 2px 0 var(--tint); }
  .from { padding: 8px 20px 30px; background: var(--surface); }
  @media (min-width: 900px) {
    .body { padding: 4px 24px 0; }
    .paper { --px: 64px; max-width: 828px; margin: 0 auto; padding-top: 52px; border-radius: 6px 6px 0 0; box-shadow: inset 0 0 0 1px var(--rule), var(--shadow); }
    textarea, .ttl h1 { font-size: 46px; line-height: 1.06; padding-bottom: 12px; } .ttl { margin-bottom: 26px; }
    .from { width: 100%; max-width: 828px; margin: 0 auto; padding: 12px 64px 40px; }
  }
</style>

<script lang="ts">
  // The page of a note and its tools: the text itself (lib/note-editor.ts), the row of tools at the bottom, the names that
  // come up after "@", what to do with a link, the grip that moves a line. Read only, it is the page alone.
  import { onMount, untrack } from "svelte";
  import type { ItemSummary, NoteRef } from "../../shared/types";
  import { isOwn, webParts, type Block, type BlockKind } from "../../shared/note";
  import { api, post } from "../lib/api";
  import { go, theme, toast, view, within } from "../lib/state.svelte";
  import { NoteEditor, type Caret } from "../lib/note-editor";
  import { blockEl, renumber, type Paint } from "../lib/note-dom";
  import { uploadSignal } from "../lib/upload.svelte";
  import { bring, refSign, refSub } from "../lib/notes.svelte";
  import { srcsetFor } from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  import NoteLook from "./NoteLook.svelte";
  import NotePicker from "./NotePicker.svelte";
  import RefThumb from "./RefThumb.svelte";
  let { id, blocks, refs, edit, owner, onchange, onbusy }: { id: number; blocks: Block[]; refs: NoteRef[]; edit: boolean; /** whose note it is: moments and places in it are theirs */ owner: number; onchange?: (b: Block[]) => void; /** files on their way into the note */ onbusy?: (text: string) => void } = $props();

  let root: HTMLElement | undefined = $state(), wrap: HTMLElement | undefined = $state(), ed: NoteEditor | null = null;
  const known = untrack(() => new Map(refs.map(r => [r.href, r])));
  const to = (href: string) => within(href, known.get(href)?.owner ?? owner);
  const paint: Paint = { ref: h => known.get(h), to, srcset: srcsetFor, sub: refSub, sign: refSign, get edit() { return edit; }, theme };
  let c = $state.raw<Caret>({ kind: null, marks: "", depth: 0, link: null, asking: null, undo: false, redo: false, block: null });
  let picker = $state(false), onlyPhotos = $state(false), chosen = $state("");

  function open(href: string, e: MouseEvent) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    if (!isOwn(href)) return; // a web card opens itself in a new tab
    e.preventDefault();
    if (known.get(href)?.gone) { toast("Das gibt es nicht mehr."); return; }
    // from a photo of the note one leafs through the note's photos
    if (href.startsWith("/foto/")) view.ids = [...root!.querySelectorAll<HTMLElement>("a.ph[data-href]")].map(a => Number(a.dataset.href!.slice(6)));
    go(to(href), false, undefined, true);
  }
  onMount(() => {
    if (!edit) {
      const els = blocks.map(b => blockEl(paint, b)); root!.replaceChildren(...els); renumber(els);
      const f = (e: MouseEvent) => { const a = (e.target as HTMLElement).closest<HTMLElement>("a[data-href]"); if (a) open(a.dataset.href!, e); };
      root!.addEventListener("click", f); return () => root?.removeEventListener("click", f);
    }
    ed = new NoteEditor(root!, blocks, { paint, origin: location.origin, onchange: b => onchange?.(b), oncaret: x => { c = x; }, onopen: open, onfiles: put, onpaths: learn, onlink: () => { chosen = ed!.selected(); onlyPhotos = false; picker = true; } });
    return () => { ed?.destroy(); ed = null; };
  });
  export const focus = () => ed?.focus();
  export const replace = (b: Block[], r: NoteRef[]) => { for (const x of r) known.set(x.href, x); ed?.replace(b); };
  export const empty = () => !!ed && ed.doc.length === 1 && ed.doc[0].k === "p" && !ed.doc[0].runs?.length;

  async function learn(hrefs: string[]) {
    const ask = [...new Set(hrefs)].filter(h => !known.has(h));
    if (ask.length) try { for (const r of (await post<{ refs: NoteRef[] }>("/api/refs", { hrefs: ask })).refs) known.set(r.href, r); } catch { return; }
    ed?.repaint(hrefs);
  }
  const photos = (items: ItemSummary[]) => { for (const i of items) if (!known.has(`/foto/${i.id}`)) known.set(`/foto/${i.id}`, { href: `/foto/${i.id}`, kind: "foto", title: i.kind === "video" ? "Video" : "Foto", sub: "", item: i }); ed?.photos(items.map(i => i.id)); };
  const ref = (r: NoteRef) => { known.set(r.href, r); ed?.put(r); };
  /** Files from the device go into the library first; then the note shows them like everything else. */
  async function put(files: File[]) {
    const paths: string[] = []; let bad = "";
    const signal = uploadSignal();
    for (const [k, f] of files.entries()) {
      const say = (p: number) => onbusy?.(files.length > 1 ? `Lädt ${k + 1} von ${files.length} hoch` : `Lädt hoch, ${Math.round(p * 100)} %`);
      say(0); try { paths.push(await bring(f, say, signal)); } catch (e: any) { bad = e.message; }
      if (signal.aborted) return;
    }
    onbusy?.("");
    if (bad) toast(bad);
    if (!paths.length) return;
    const pics = paths.filter(p => p.startsWith("/foto/")).map(p => Number(p.slice(6)));
    dispatchEvent(new CustomEvent("monet-uploaded"));
    if (pics.length) dispatchEvent(new Event("monet-photos-changed"));
    if (!ed) return;
    await learn(paths);
    if (!ed || signal.aborted) return;
    if (pics.length) ed.photos(pics);
    for (const p of paths) if (!p.startsWith("/foto/")) ed.put({ href: p, title: known.get(p)?.title ?? "" });
  }

  /* ---- files dropped on the note go into the note, not into the timeline (DropZone listens on the window) */
  let over = $state(false);
  const has = (e: DragEvent) => edit && !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  const drag = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); over = e.type !== "dragleave" || (!!e.relatedTarget && !!wrap?.contains(e.relatedTarget as Node)); };
  const drop = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); over = false; const f = [...e.dataTransfer!.files]; if (f.length) put(f); };

  /* ---- names after "@" */
  let names = $state<NoteRef[]>([]), on = $state(0), spot = $state<{ x: number; y: number; up: boolean } | null>(null);
  const q = $derived(c.asking?.q ?? null);
  $effect(() => {
    if (q === null) { names = []; spot = null; return; }
    const my = q, t = setTimeout(async () => {
      const r = await api<{ refs: NoteRef[] }>(`/api/refs?q=${encodeURIComponent(my)}&except=${id}`).catch(() => null);
      if (!r || q !== my) return;
      names = r.refs.slice(0, 7); on = 0;
      const box = ed?.caretRect(), h = visualViewport?.height ?? innerHeight;
      if (box) spot = { x: Math.max(10, Math.min(box.left - 14, innerWidth - 330)), up: box.bottom + 300 > h, y: box.bottom + 300 > h ? innerHeight - box.top + 8 : box.bottom + 8 };
    }, 110);
    return () => clearTimeout(t);
  });
  const choose = (r: NoteRef) => ref($state.snapshot(r) as NoteRef);
  // before the editor sees the key
  const keys = (e: KeyboardEvent) => {
    if (!names.length || e.isComposing) return;
    const n = names.length;
    if (e.key === "ArrowDown") on = (on + 1) % n; else if (e.key === "ArrowUp") on = (on + n - 1) % n;
    else if (e.key === "Enter" || e.key === "Tab") choose(names[on]); else if (e.key === "Escape") ed?.hush(); else return;
    e.preventDefault(); e.stopPropagation();
  };

  /* ---- the grip: a line is taken at its margin and put somewhere else */
  let grip = $state<{ b: number; y: number } | null>(null), gap = $state<number | null>(null), held = $state(false);
  const top = () => wrap!.getBoundingClientRect().top;
  function hover(e: PointerEvent) { if (held || e.pointerType !== "mouse" || !ed) return; const b = ed.blockAt(e.clientY), r = b != null ? ed.rect(b) : null; grip = b != null && r ? { b, y: r.top - top() + Math.min(r.height, 30) / 2 } : null; }
  // on a touch screen the line with the caret has it
  $effect(() => { const e = c.block; if (held || !matchMedia("(pointer: coarse)").matches) return; if (!e || !ed) { grip = null; return; } const r = e.getBoundingClientRect(), b = ed.blockAt(r.top + 4); grip = b == null ? null : { b, y: r.top - top() + Math.min(r.height, 30) / 2 }; });
  function take(e: PointerEvent) {
    if (!grip || !ed || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const from = grip.b, el = e.currentTarget as HTMLElement, sc = wrap!.closest<HTMLElement>("[data-scroll]")!; let y = e.clientY, into = -1, raf = 0;
    held = true; el.setPointerCapture(e.pointerId);
    const aim = () => { const g = ed!.gap(y); into = g.into; gap = g.y - top(); grip = { b: from, y: y - top() }; };
    const roll = () => { const r = sc.getBoundingClientRect(), d = y < r.top + 60 ? -1 : y > r.bottom - 60 ? 1 : 0; if (d) { sc.scrollTop += d * 9; aim(); } raf = requestAnimationFrame(roll); };
    const mv = (m: PointerEvent) => { y = m.clientY; aim(); };
    const end = (m: PointerEvent) => { cancelAnimationFrame(raf); el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", end); el.removeEventListener("pointercancel", end); held = false; gap = null; grip = null; if (m.type === "pointerup" && into >= 0) ed!.drag(from, into); };
    el.addEventListener("pointermove", mv); el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end); raf = requestAnimationFrame(roll);
  }

  const MAC = /Mac|iP(hone|ad)/.test(navigator.platform), key = (k: string) => MAC ? ` (⌘${k})` : ` (Strg+${k})`;
  const KINDS: [BlockKind, string, string][] = [["todo", "auswahl", "Checkliste"], ["ul", "liste", "Liste"], ["ol", "nummern", "Nummerierte Liste"]];
  // a tool never takes the focus: the caret and the phone's keyboard stay
  const hold = (e: PointerEvent) => e.preventDefault();
  const list = $derived(c.kind === "ul" || c.kind === "ol" || c.kind === "todo");
</script>

<NoteLook />
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="wrap" class:over bind:this={wrap} ondragenter={drag} ondragover={drag} ondragleave={drag} ondrop={drop} onpointermove={hover} onpointerleave={() => { if (!held) grip = null; }}>
  {#if edit}
    <div class="page" bind:this={root} contenteditable="true" role="textbox" tabindex="0" aria-multiline="true" aria-label="Text der Notiz" spellcheck="true" data-ph="Schreib etwas auf" onkeydowncapture={keys}></div>
    {#if grip}<button type="button" class="grip" class:held tabindex="-1" aria-hidden="true" style="top:{grip.y}px" onpointerdown={take}><i></i><i></i><i></i><i></i><i></i><i></i></button>{/if}
    {#if gap != null}<span class="gap dab stroke" style="top:{gap}px" aria-hidden="true"></span>{/if}
  {:else}
    <div class="page" bind:this={root}></div>
  {/if}
</div>
{#if edit}
  <!-- the empty paper below the text belongs to it -->
  <button type="button" class="rest" tabindex="-1" aria-hidden="true" onclick={() => ed?.focus()}></button>
  <div class="tools" role="toolbar" aria-label="Werkzeuge">
    <div class="in">
      {#each KINDS as [k, icon, label] (k)}<button type="button" aria-label={label} title={label} aria-pressed={c.kind === k} onpointerdown={hold} onclick={() => ed?.kind(k)}><Icon name={icon} size={21} sw={1.9} /></button>{/each}
      {#if list}
        <button type="button" aria-label="Ausrücken" title="Ausrücken" disabled={!c.depth} onpointerdown={hold} onclick={() => ed?.shift(-1)}><span class="flip"><Icon name="chevron" size={18} sw={2.2} /></span></button>
        <button type="button" aria-label="Einrücken" title="Einrücken" onpointerdown={hold} onclick={() => ed?.shift(1)}><Icon name="chevron" size={18} sw={2.2} /></button>
      {/if}
      <span class="sep"></span>
      <button type="button" aria-label="Fotos einfügen" title="Fotos einfügen" onpointerdown={hold} onclick={() => { chosen = ""; onlyPhotos = true; picker = true; }}><Icon name="bild" size={21} sw={1.9} /></button>
      <button type="button" aria-label="Aus Monet oder Link einfügen" title="Aus Monet oder Link einfügen{key('K')}" onpointerdown={hold} onclick={() => { chosen = ed?.selected() ?? ""; onlyPhotos = false; picker = true; }}><Icon name="verbinden" size={21} sw={1.9} /></button>
      <span class="sep"></span>
      <button type="button" class="gl t" aria-label="Überschrift" title="Überschrift" aria-pressed={c.kind === "h1" || c.kind === "h2"} onpointerdown={hold} onclick={() => ed?.kind("h1")}>{c.kind === "h2" ? "a" : "A"}</button>
      <button type="button" class="gl" aria-label="Fett" title="Fett{key('B')}" aria-pressed={c.marks.includes("b")} onpointerdown={hold} onclick={() => ed?.mark1("b")}><b>F</b></button>
      <button type="button" class="gl" aria-label="Kursiv" title="Kursiv{key('I')}" aria-pressed={c.marks.includes("i")} onpointerdown={hold} onclick={() => ed?.mark1("i")}><em>K</em></button>
      <button type="button" class="gl" aria-label="Durchgestrichen" title="Durchgestrichen" aria-pressed={c.marks.includes("s")} onpointerdown={hold} onclick={() => ed?.mark1("s")}><s>S</s></button>
      <button type="button" class="gl t" aria-label="Zitat" title="Zitat" aria-pressed={c.kind === "quote"} onpointerdown={hold} onclick={() => ed?.kind("quote")}><span class="q">„</span></button>
      <span class="sep"></span>
      <button type="button" aria-label="Rückgängig" title="Rückgängig{key('Z')}" disabled={!c.undo} onpointerdown={hold} onclick={() => ed?.undo()}><Icon name="rueckgaengig" size={20} sw={1.9} /></button>
      <button type="button" aria-label="Wiederholen" title="Wiederholen" disabled={!c.redo} onpointerdown={hold} onclick={() => ed?.undo(false)}><span class="flip"><Icon name="rueckgaengig" size={20} sw={1.9} /></span></button>
    </div>
    {#if c.link && !names.length}
      <div class="lnk"><span class="u">{webParts(c.link).host}</span><a href={c.link} target="_blank" rel="noopener noreferrer" onpointerdown={hold}>Öffnen</a><button type="button" onpointerdown={hold} onclick={() => ed?.unlink()}>Link entfernen</button></div>
    {/if}
  </div>
  {#if names.length && spot}
    <ul class="names" role="listbox" aria-label="Vorschläge" style="left:{spot.x}px;{spot.up ? 'bottom' : 'top'}:{spot.y}px">
      {#each names as r, i (r.href)}<li role="option" aria-selected={i === on}><button type="button" tabindex="-1" class:on={i === on} onpointerdown={hold} onpointerenter={() => (on = i)} onclick={() => choose(r)}><RefThumb ref={r} size={34} /><span class="nn"><b>{r.title}</b><span>{refSub(r)}</span></span></button></li>{/each}
    </ul>
  {/if}
  <NotePicker bind:open={picker} except={id} {onlyPhotos} selected={chosen} onphotos={photos} onref={ref} onlink={h => ed?.linkTo(h)} onfiles={put} />
{/if}

<style>
  .wrap { position: relative; }
  .over { outline: 3px solid var(--sun); outline-offset: 10px; border-radius: 12px; }
  .page { outline: none; font-size: 17px; line-height: 1.55; min-height: 1.6em; white-space: pre-wrap; overflow-wrap: anywhere; caret-color: var(--sun-ink); }
  .page:global(.picking) { caret-color: transparent; }
  .page:global([data-empty])::before { content: attr(data-ph); position: absolute; color: var(--muted); pointer-events: none; }
  .page :global(.nb) { position: relative; margin: 0; padding: 3px 0; }
  .page :global(h2.h1) { font-size: 31px; line-height: 1.12; padding: 18px 0 5px; }
  .page :global(h3.h2) { font-size: 23px; line-height: 1.18; padding: 13px 0 4px; }
  .page :global(.nb:first-child) { padding-top: 3px; }
  .page :global(strong) { font-weight: 680; }
  .page :global(code) { font: .88em/1.4 ui-monospace, "SF Mono", Menlo, Consolas, monospace; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); }
  .page :global(:is(.ul, .ol, .todo)) { padding-left: calc(32px + var(--d, 0) * 27px); }
  .page :global(.ul)::before { content: ""; position: absolute; left: calc(12px + var(--d, 0) * 27px); top: calc(3px + .775em - 3.5px); width: 7px; height: 7px; border-radius: 50%; background: var(--sun); }
  .page :global(.ul[data-d="1"])::before, .page :global(.ul[data-d="3"])::before { background: none; box-shadow: inset 0 0 0 1.6px var(--sun); }
  .page :global(.ol)::before { content: attr(data-n); position: absolute; left: calc(var(--d, 0) * 27px); width: 25px; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
  /* the box in the margin of its line; its look is each style's own (app.css, "Ticks") */
  .page :global(.todo)::before { content: ""; position: absolute; left: calc(3px + var(--d, 0) * 27px); top: calc(3px + .775em - 10px); width: 20px; height: 20px; }
  .page[contenteditable] :global(.todo)::after { content: ""; position: absolute; left: calc(-7px + var(--d, 0) * 27px); top: 0; width: 38px; height: 34px; cursor: pointer; }
  .page :global(.quote) { padding: 4px 0 4px 20px; font-family: var(--font-display); font-size: 21px; line-height: 1.35; }
  .page :global(.quote)::before { content: ""; position: absolute; left: 3px; top: 6px; bottom: 6px; width: 5px; border-radius: 3px; background: var(--atelier); opacity: .6; }
  .page :global(.quote.on-q)::before { top: -6px; }
  .page :global(.hr) { height: 38px; } .page :global(.hr .dab) { left: calc(50% - 60px); width: 120px; height: 7px; top: 16px; background: var(--atelier); opacity: .55; transform: rotate(-1deg); }
  .page :global(.lk) { color: var(--water); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; }
  .page[contenteditable] :global(.lk) { cursor: text; }

  /* something of Monet inside a line */
  .page :global(.chip) { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; vertical-align: -.38em; padding: 0 8px 0 3px; border-radius: 13px; background: var(--surface-2); font-weight: 600; font-size: .94em; line-height: 1.5; white-space: nowrap; user-select: none; -webkit-user-select: none; }
  .page :global(.chip:hover) { background: var(--water-soft); }
  .page :global(.chip .th) { width: 20px; height: 20px; border-radius: 6px; font-size: 0; background: none; } .page :global(.chip .th.round) { border-radius: 50%; }
  .page :global(.chip .ct) { overflow: hidden; text-overflow: ellipsis; }
  .page :global(.gone) { color: var(--muted); } .page :global(.chip.gone .ct) { text-decoration: line-through; }
  .page :global(.th) { flex: none; position: relative; display: grid; place-items: center; overflow: hidden; background: var(--surface-2); color: var(--muted); }
  .page :global(.th img) { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .page :global(.ic) { display: grid; place-items: center; }

  .page :global(.atom) { user-select: none; -webkit-user-select: none; white-space: normal; cursor: default; }
  .page :global(.photos) { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px 0; }
  .page :global(.fr) { position: relative; flex: var(--r) 1 calc(var(--r) * 150px); min-width: 0; aspect-ratio: var(--r); border-radius: 6px; overflow: hidden; background: var(--surface-2); }
  .page :global(.one .fr) { flex: 0 1 min(100%, calc(var(--r) * 62vh)); }
  .page :global(.ph) { position: absolute; inset: 0; display: grid; place-items: center; } .page :global(.ph img) { display: block; width: 100%; height: 100%; object-fit: cover; }
  .page :global(.no) { padding: 10px; text-align: center; font-size: 13px; }
  .page :global(.pl) { position: absolute; width: 44px; height: 44px; border-radius: 22px; background: var(--veil); color: #FBF8F2; }
  .page :global(.card) { padding: 6px 0; }
  .page :global(.cd) { display: flex; align-items: center; gap: 13px; min-height: 72px; max-width: 520px; padding: 10px 14px 10px 10px; border-radius: 16px; background: var(--ground); box-shadow: inset 0 0 0 1px var(--rule); }
  .page :global(.cd:hover) { background: var(--surface-2); }
  .page :global(.cd .th) { width: 52px; height: 52px; border-radius: 9px; } .page :global(.cd .th.round) { border-radius: 50%; }
  .page :global(.sg) { font-family: var(--font-display); font-size: 14px; }
  .page :global(.tx) { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
  .page :global(.tt) { font-weight: 650; font-size: 16px; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  .page :global(.ts) { font-size: 13.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .page :global(.cd > .ic) { color: var(--muted); }
  .page :global(.on:is(.photos, .hr) .fr), .page :global(.on .cd), .page :global(.in .fr), .page :global(.in .cd), .page :global(.on.hr) { outline: 3px solid var(--sun); outline-offset: 1px; border-radius: 8px; }
  .page :global(.rm) { position: absolute; z-index: 2; top: 6px; right: 6px; width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 14px; background: var(--veil); color: #FBF8F2; opacity: 0; transition: opacity .15s; }
  .page :global(.card .rm) { top: 12px; right: auto; left: min(calc(100% - 34px), 486px); }
  .page :global(:is(.fr, .card):hover .rm), .page :global(.on .rm), .page :global(.rm:focus-visible) { opacity: 1; }
  @media (pointer: coarse) { .page :global(.fr .rm) { opacity: .85; } .page :global(.rm)::before { content: ""; position: absolute; inset: -8px; } }

  .grip { position: absolute; left: -34px; width: 28px; height: 32px; margin-top: -16px; padding: 7px 8px; border: 0; border-radius: 8px; background: transparent; display: grid; grid-template-columns: 4px 4px; gap: 3px 4px; align-content: center; cursor: grab; touch-action: none; opacity: .5; }
  .grip i { width: 3.5px; height: 3.5px; border-radius: 50%; background: var(--muted); }
  .grip:hover, .held { opacity: 1; background: var(--surface-2); } .held { cursor: grabbing; z-index: 4; box-shadow: var(--shadow); }
  @media (pointer: coarse), (max-width: 899px) { .grip { left: auto; right: -14px; width: 32px; height: 40px; margin-top: -20px; } }
  .gap { left: 0; right: 0; height: 6px; margin-top: -3px; background: var(--sun); opacity: .75; pointer-events: none; }
  .rest { flex: 1; display: block; width: 100%; min-height: 90px; padding: 0; border: 0; background: none; cursor: text; border-radius: 0; }

  .tools { position: sticky; z-index: 6; bottom: 0; margin: 0 calc(var(--px, 0px) * -1); display: flex; flex-direction: column-reverse; align-items: center; pointer-events: none; padding-bottom: 14px; }
  .in { pointer-events: auto; max-width: 100%; display: flex; align-items: center; gap: 1px; padding: 5px 7px; border-radius: 27px; background: var(--glass); backdrop-filter: blur(14px); box-shadow: var(--shadow), inset 0 0 0 1px var(--rule); overflow-x: auto; scrollbar-width: none; } .in::-webkit-scrollbar { display: none; }
  .in button { flex: none; width: 42px; height: 42px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 21px; background: transparent; }
  .in button:hover:not(:disabled) { background: var(--surface-2); } .in button[aria-pressed=true] { background: var(--ink); color: var(--on-ink); } .in button:disabled { opacity: .32; }
  .gl { font-size: 18px; } .gl b { font-weight: 750; } .gl em { font-family: var(--font-display); font-size: 20px; } .t { font-family: var(--font-display); font-size: 23px; line-height: 1; } .q { font-size: 34px; line-height: 0; transform: translateY(-9px); }
  .flip { display: grid; transform: scaleX(-1); }
  .sep { flex: none; width: 1px; height: 22px; margin: 0 5px; background: var(--rule); }
  .lnk { pointer-events: auto; display: flex; align-items: center; gap: 2px; max-width: calc(100% - 20px); margin-bottom: 8px; padding: 4px 6px 4px 16px; border-radius: 22px; background: var(--ink); color: var(--on-ink); font-size: 14px; }
  .u { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 6px; opacity: .8; }
  .lnk a, .lnk button { flex: none; height: 36px; padding: 0 12px; display: inline-flex; align-items: center; border: 0; border-radius: 18px; background: transparent; color: inherit; font-weight: 650; } .lnk a:hover, .lnk button:hover { background: rgb(255 255 255 / .14); }
  @media (max-width: 899px) { .tools { padding-bottom: 0; } .in { width: 100%; border-radius: 0; padding: 4px 8px calc(4px + env(safe-area-inset-bottom)); box-shadow: 0 -1px 0 var(--rule); background: var(--surface); } }

  .names { position: fixed; z-index: 30; width: min(320px, calc(100vw - 20px)); margin: 0; padding: 6px; list-style: none; border-radius: 16px; background: var(--surface); box-shadow: var(--shadow), inset 0 0 0 1px var(--rule); }
  .names button { width: 100%; display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 4px 8px; border: 0; border-radius: 11px; background: transparent; text-align: left; } .names .on { background: var(--surface-2); }
  .nn { min-width: 0; display: flex; flex-direction: column; line-height: 1.2; } .nn b { font-weight: 650; font-size: 14.5px; } .nn span { font-size: 12.5px; color: var(--muted); } .nn > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>

<script lang="ts">
  // What is inside a zip: its folders and files, one folder at a time. The place is in the address (?in= the zip within the
  // zip, ?pfad= the folder), so back goes up the way one came. A file opens in the viewer page and comes back here.
  import { untrack } from "svelte";
  import type { ArchiveOut, DocDetail } from "../../shared/types";
  import { kindOf } from "../../viewer/read/kind";
  import { api } from "../lib/api";
  import { dayLabel } from "../lib/files.svelte";
  import { bytes, count } from "../lib/format";
  import { app } from "../lib/state.svelte";
  import Icon from "./Icon.svelte";
  import Link from "./Link.svelte";
  import Loading from "./Loading.svelte";
  let { detail }: { detail: DocDetail } = $props();

  const at = $derived.by(() => {
    const q = new URLSearchParams(app.query), chain = q.get("in") ?? "r";
    return { chain: /^r(-\d+)*$/.test(chain) ? chain : "r", path: q.get("pfad") ?? "" };
  });
  const STEP = 300;
  let out = $state<ArchiveOut | null>(null), error = $state(""), shown = $state(STEP), seq = 0;
  async function load(chain: string, path: string) {
    const my = ++seq;
    error = "";
    const get = (p: string) => api<ArchiveOut>(`/api/archiv/${detail.id}/${chain}/liste?pfad=${encodeURIComponent(p)}`);
    try {
      let r = await get(path);
      // most archives hold one folder with everything in it: it is opened with the archive
      if (!path && r.folders.length === 1 && !r.files.length) r = await get(r.folders[0].name);
      if (my === seq) { out = r; shown = STEP; }
    }
    catch (e: any) { if (my === seq) { out = null; error = e.message; } }
  }
  $effect(() => { const { chain, path } = at; untrack(() => load(chain, path)); });

  const href = (chain: string, path: string) => {
    const q = [chain === "r" ? "" : `in=${chain}`, path ? `pfad=${encodeURIComponent(path)}` : ""].filter(Boolean).join("&");
    return `/datei/${detail.id}${q ? `?${q}` : ""}`;
  };
  const fileHref = (i: number) => `/bearbeiten/archiv/${detail.id}/${at.chain}/${i}?back=${encodeURIComponent(location.pathname + location.search)}`;
  // the way here: the archive, the zips gone through, the folders of the last one
  const crumbs = $derived.by(() => {
    if (!out) return [];
    const c = [{ name: `${detail.title}.${detail.format}`, href: href("r", "") }, ...out.crumbs.map(x => ({ name: x.name, href: href(x.chain, "") }))];
    let p = "";
    for (const name of out.path.split("/").filter(Boolean)) { p = p ? `${p}/${name}` : name; c.push({ name, href: href(at.chain, p) }); }
    return c;
  });
  const ICON: Partial<Record<string, string>> = { image: "fotos", sheet: "tabellen", csv: "tabellen", mail: "mail", audio: "audio", video: "play", text: "text", html: "quelltext" };
  const iconOf = (name: string) => ICON[kindOf(name)] ?? "dokumente";
</script>

<div class="scroll">
  <div class="in">
    {#if error}
      <p class="m" role="alert">{error} <button type="button" class="secondary" onclick={() => load(at.chain, at.path)}>Erneut versuchen</button></p>
    {:else if !out}<Loading />
    {:else}
      <nav aria-label="Pfad im Archiv">
        {#each crumbs as c, k (c.href)}
          {#if k}<Icon name="chevron" size={12} sw={2.2} />{/if}
          {#if k === crumbs.length - 1}<span aria-current="page">{c.name}</span>{:else}<Link href={c.href}>{c.name}</Link>{/if}
        {/each}
      </nav>
      {#if !at.path}<p class="m tnum">{count(out.total, "Datei", "Dateien")}, ausgepackt {bytes(out.totalBytes)}</p>{/if}
      {#if !out.folders.length && !out.files.length}<p class="m empty">Hier ist nichts drin.</p>{/if}
      <ul>
        {#each out.folders as f (f.name)}
          <li><Link href={href(at.chain, out.path ? `${out.path}/${f.name}` : f.name)} class="row">
            <span class="ic dir"><Icon name="ordner" size={21} /></span><span class="n">{f.name}</span><span class="s tnum">{count(f.files, "Datei", "Dateien")}</span><span class="b tnum">{bytes(f.bytes)}</span>
          </Link></li>
        {/each}
        {#each out.files.slice(0, shown) as f (f.i)}
          <li>
            {#snippet cells()}<span class="n">{f.name}</span><span class="s tnum">{f.locked ? "Nicht lesbar" : f.at ? dayLabel(f.at) : ""}</span><span class="b tnum">{bytes(f.bytes)}</span>{/snippet}
            {#if f.locked}<span class="row off" title="Die Datei ist geschützt oder so gepackt, dass Monet sie nicht lesen kann."><span class="ic"><Icon name={iconOf(f.name)} size={20} /></span>{@render cells()}</span>
            {:else if f.zip}<Link href={href(`${at.chain}-${f.i}`, "")} class="row"><span class="ic dir"><Icon name="ordner" size={21} /></span>{@render cells()}</Link>
            {:else}<a href={fileHref(f.i)} class="row"><span class="ic"><Icon name={iconOf(f.name)} size={20} /></span>{@render cells()}</a>{/if}
          </li>
        {/each}
      </ul>
      {#if out.files.length > shown}<button type="button" class="secondary more" onclick={() => (shown += STEP)}>Mehr zeigen</button>
      {:else if out.more}<p class="m empty">{count(out.more, "weitere Datei ist", "weitere Dateien sind")} hier nicht aufgeführt. Im heruntergeladenen Archiv sind sie dabei.</p>{/if}
    {/if}
  </div>
</div>

<style>
  .scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .in { max-width: 860px; margin: 0 auto; padding: 14px 16px calc(28px + env(safe-area-inset-bottom)); }
  nav { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 7px; min-height: 40px; font-size: 15px; color: var(--muted); }
  nav :global(a), nav span { min-width: 0; overflow-wrap: anywhere; padding: 6px 0; } nav :global(a:hover) { color: var(--water); } nav span { color: var(--ink); font-weight: 620; }
  .m { color: var(--muted); font-size: 14px; } .empty { padding: 18px 0; }
  ul { list-style: none; margin: 10px 0 0; padding: 0; }
  li { box-shadow: inset 0 -1px var(--hairline); }
  li :global(.row) { display: grid; grid-template-columns: 26px minmax(0, 1fr) 130px 84px; align-items: center; gap: 10px; min-height: 50px; padding: 6px 8px; border-radius: var(--photo); color: var(--ink); }
  li :global(a.row:hover) { background: var(--surface-2); }
  .off { opacity: .55; }
  .ic { display: inline-flex; color: var(--muted); } .dir { color: var(--water); }
  .n { overflow-wrap: anywhere; line-height: 1.3; } .s, .b { font-size: 13px; color: var(--muted); text-align: right; white-space: nowrap; }
  .more { margin-top: 14px; }
  @media (max-width: 640px) { li :global(.row) { grid-template-columns: 26px minmax(0, 1fr) auto; } .s { display: none; } .off .s { display: inline; } .off .b { display: none; } }
</style>

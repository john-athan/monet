<style>
  /* ---- Ticks: a ticked box of a note lights the style's own sun (Monet's dab of light, Ernst's ring, Magritte's apple) and a
     stroke goes over the words. The same on the note's
     page (NoteEditor.svelte) and on its card (NoteFace.svelte); a component's styles are only there while it is. */
  :global(:root){--tk-r:50% 46% 52% 48%/48% 52% 46% 54%;--tk-off:var(--surface);--tk-off-line:inset 0 0 0 1.7px color-mix(in oklab,var(--muted) 72%,transparent);
    --tk-on:radial-gradient(circle at 36% 32%,color-mix(in oklab,var(--sun) 62%,#FFF3D0),var(--sun) 64%);--tk-on-line:0 0 0 2.5px color-mix(in oklab,var(--sun) 20%,transparent);
    --tk-stroke:color-mix(in oklab,var(--sun) 36%,transparent);--tk-thick:.36em}
  :global(:root[data-theme=ernst]){--tk-r:0;--tk-off:transparent;--tk-off-line:inset 0 0 0 1.4px var(--ink),1.5px 1.5px 0 color-mix(in oklab,var(--ink) 16%,transparent);
    --tk-on:transparent;--tk-on-line:inset 0 0 0 4px var(--sun),0 0 0 1.5px color-mix(in oklab,var(--sun) 32%,transparent);--tk-stroke:color-mix(in oklab,var(--atelier) 70%,transparent);--tk-thick:2.5px}
  :global(:root[data-theme=magritte]){--tk-r:50%;--tk-off-line:inset 0 0 0 1px var(--ink),inset 0 0 0 2.5px var(--surface),inset 0 0 0 3.2px var(--rule);
    --tk-on:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cdefs%3E%3CradialGradient id='a' cx='.36' cy='.36' r='.8'%3E%3Cstop stop-color='%23CFE584'/%3E%3Cstop offset='.55' stop-color='%236FAE36'/%3E%3Cstop offset='1' stop-color='%232C5716'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M12 7.4c2.2-1.7 8.6-1.8 9 4.6.3 5.200-4 10.500-6.600 10.500-1 0-1.500-.4-2.400-.4s-1.400.4-2.400.4C7 22.500 2.700 17.200 3 12c.4-6.400 6.800-6.300 9-4.600z' fill='url(%23a)'/%3E%3Cpath d='M12 8c0-2 .4-3.600 1.200-5' fill='none' stroke='%23503A20' stroke-width='1.500' stroke-linecap='round'/%3E%3Cpath d='M13 5.200c1.300-3 4.400-3.800 7-3-.6 2.700-3.700 4.600-7 3z' fill='%234F8F2A'/%3E%3C/svg%3E") center/112% no-repeat;--tk-on-line:none;
    --tk-stroke:color-mix(in oklab,var(--water) 36%,transparent);--tk-thick:.34em}
  :global(.nf .tick),:global(.nb.todo::before){border-radius:var(--tk-r);background:var(--tk-off);box-shadow:var(--tk-off-line);transition:transform .28s cubic-bezier(.3,1.7,.5,1),background .12s}
  :global(.nf .done>.tick),:global(.nb.todo[data-done]::before){background:var(--tk-on);box-shadow:var(--tk-on-line);transform:scale(1.04)}
  :global(:root[data-theme=ernst] .nf .done>.tick),:global(:root[data-theme=ernst] .nb.todo[data-done]::before){border-radius:50%}
  :global(.nf .done>.w),:global(.nb.todo[data-done]){color:var(--muted);text-decoration:line-through var(--tk-stroke);text-decoration-thickness:var(--tk-thick);text-decoration-skip-ink:none}
  /* cut paper and frames have no round corners */
  :global(:root:is([data-theme=ernst],[data-theme=magritte]) :is(.nw,.cd,.paper,.nb .chip,.nb .th:not(.round),.fr,.nb code,.names,.lnk,.gap)){border-radius:2px !important}
</style>

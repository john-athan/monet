<script lang="ts">
  import { app, light, setLight, theme } from "../lib/state.svelte";
  import { LIGHT_NAME, LIGHT_HOURS, LIGHTS, type LightMode } from "../lib/light";
  import { tokens } from "../../shared/styles";
  import { themeOf, technique } from "../lib/theme";
  import Disclosure from "./Disclosure.svelte";
  import Icon from "./Icon.svelte";

  const choices: LightMode[] = ["auto", ...LIGHTS];
  const painter = $derived(themeOf(theme()).key);
  const motif = $derived(technique(painter).sun);
  const mode = $derived(app.lightMode === "auto" ? "folgt der Uhrzeit" : "von Hand gewählt");
</script>

<!-- The same little landscape at four hours, in the map colours of this library. -->
{#snippet sample(choice: LightMode)}
  {@const p = tokens(painter, choice === "auto" ? light() : choice)}
  {@const x = choice === "morgen" ? 11 : choice === "mittag" ? 23 : choice === "abend" ? 36 : 32}
  {@const y = choice === "morgen" || choice === "abend" ? 14 : 8}
  <svg class="print" aria-hidden="true" viewBox="0 0 46 32" width="46" height="32">
    <rect width="46" height="32" fill={p.ground} />
    {#if choice === "auto"}
      <rect x="23" width="23" height="32" fill={p["water-soft"]} />
      <circle cx="23" cy="16" r="10" stroke={p.water} fill={p.surface} stroke-width="1.7" />
      <path d="M23 10v6l4 2" fill="none" stroke={p.water} stroke-width="1.8" stroke-linecap="round" />
    {:else}
      <rect width="46" height="21" fill={p["water-soft"]} opacity=".68" />
      {#if motif === "apple"}
        <path d="M0 0H46V21H0Z" fill={p["sky-top"]} opacity=".58"/>
        <path d="M0 13Q2 8 6 10Q11 3 16 11Q21 11 22 14H0ZM30 6Q34 1 36 4Q40 -1 46 4V7Z" fill={p.cloud}/>
        <path transform="translate({x} {y})" fill={p.sun} d="M0 -3C-8 -7 -6 7 -1 5L0 4.7 2 5C6 6 8 -7 0 -3M0 -4Q0 -7 5 -7Q4 -4 0 -4Z"/>
      {:else if motif === "ring"}
        <path d="M0 21V10L3 7L5 19 6 5 10 3V20L12 9 15 7 17 18 18 12 20 9 22 18 24 6 28 3V20L31 10 34 8 35 17 36 13 40 10 41 20 42 5 46 3V21Z" fill={p["k-land"]}/>
        <path d="M0 21V17L4 13V20L7 9 9 6V21L11 14 13 12 14 19 18 15 20 13 21 21 25 10 27 9V21L30 14 33 12 34 20 37 17 39 15 41 21 43 12 46 8V21Z" fill={p["k-g1"]}/>
        <circle cx={x} cy={y} r="5.8" stroke={p.sun} stroke-width="2.6" fill="none" />
      {:else}
        <path d="M0 8L10 6M16 11L27 10M31 6H45" stroke={p["k-w2"]} opacity=".7" stroke-width="3" stroke-linecap="round"/>
        <circle cx={x} cy={y} r="5" fill={p.sun}/>
        <path d="M0 17L11 16M14 18H20M24 17L30 16M35 17H46" stroke={p["k-g1"]} stroke-width="4" stroke-linecap="round" />
      {/if}
      <path d="M0 20H46V32H0Z" fill={p["k-water"]}/>
      <path d="M0 23H6M10 28L22 27M18 23H26M36 29L46 28M30 24L42 23" stroke={p["k-w1"]} stroke-width="2" stroke-linecap="round" />
      <path transform="translate({x} 23)" d="M-5 0L4 -1M-3 3H4M-2 6H1" stroke={p.sun} stroke-width="1.6" stroke-linecap="round"/>
    {/if}
  </svg>
{/snippet}

<Disclosure label={"Licht: " + LIGHT_NAME[light()] + ", " + mode + ". Wechseln."} align="right">
  {#snippet trigger()}
    <span class="sun" data-sun aria-hidden="true"></span>
    <span class="time">{LIGHT_NAME[light()]}</span>
    <span class="chev"><Icon name="chevron" size={14} /></span>
  {/snippet}
  {#each choices as choice}
    <button class="option" type="button" aria-pressed={choice === app.lightMode} onclick={() => setLight(choice)}>
      {@render sample(choice)}
      <span class="caption">
        {choice === "auto" ? "Automatisch" : LIGHT_NAME[choice]}
        <small>{choice === "auto" ? (app.dark ? "Dunkelmodus" : "Nach Uhrzeit") : LIGHT_HOURS[choice]}</small>
      </span>
      {#if choice === app.lightMode}<Icon name="check" size={16} sw={2.2} />{/if}
    </button>
  {/each}
</Disclosure>

<style>
  .sun { display: block; width: 15px; height: 15px; border-radius: 50%; background: var(--sun); flex: none; }
  .chev { transform: rotate(90deg); display: grid; color: var(--muted); }
  .print { border-radius: var(--photo); outline: 1px solid var(--hairline); outline-offset: -1px; }
  .caption { flex: 1; display: grid; line-height: 1.3; gap: 1px; }
  small { font-size: 12px; font-weight: 400; color: var(--muted); }
  @media (min-width: 900px) and (max-width: 1000px), (max-width: 520px) { .time { display: none; } }
</style>

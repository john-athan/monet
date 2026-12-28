<script lang="ts">
  import Link from "./Link.svelte";
  import Icon from "./Icon.svelte";
  import LightPicker from "./LightPicker.svelte";
  let { devices = false }: { devices?: boolean } = $props();
</script>

<header>
  <nav aria-label="Einstellungen">
    <Link href="/" class="back"><Icon name="back" size={18} sw={2} />Mediathek</Link>
    <div class="tools">
      <Link href={devices ? "/haushalt" : "/geraete"} class="other">
        <Icon name={devices ? "stil" : "cloud"} size={20} />
        {#if devices}Haushalt<span>&nbsp;und Stil</span>{:else}Geräte<span>&nbsp;und Sicherung</span>{/if}
      </Link>
      <LightPicker />
    </div>
  </nav>
  <h1>{devices ? "Geräte und Sicherung" : "Haushalt"}</h1>
  <p>{devices ? "Wo deine Fotos liegen und welche Geräte sie sichern." : "Alle im Haushalt sehen die Fotos der anderen. Nur du kannst deine eigenen ändern."}</p>
</header>
<style>
  nav,.tools,header :global(a) { display: flex; align-items: center; }
  nav { padding-top: max(14px, env(safe-area-inset-top)); justify-content: space-between; gap: 8px; }
  .tools { gap: clamp(4px, 1.5vw, 22px); }
  header :global(a) { min-height: 44px; color: var(--muted); font-size: 14px; font-weight: 580; }
  header :global(a:hover) { color: var(--ink); }
  header :global(.back) { gap: 5px; margin-left: -4px; }
  header :global(.other svg) { margin-right: 7px; }
  span { white-space: pre; }
  h1 { font-size: clamp(36px, 5vw, 58px); margin: clamp(18px, 3.2vw, 44px) 0 8px; text-wrap: balance; }
  p { color: var(--muted); font-size: clamp(15px, 1.3vw, 17px); text-wrap: pretty; }
  @media (max-width: 580px) { span { display: none; } }
</style>

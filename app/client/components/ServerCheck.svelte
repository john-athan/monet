<script lang="ts">
  // The server reads its own originals again, a few every minute (docs/replicas.md). Bad news is loud, good news is a line.
  import { api } from "../lib/api";
  import { ago, num } from "../lib/format";
  type Health = { total: number; verified: number; missing: number; issues: string[]; last: number | null };
  let health = $state<Health | null>(null);
  $effect(() => {
    let live = true;
    const read = () => api<Health>("/api/replicas/health", { of: null }).then(s => { if (live) health = s; }).catch(() => { if (live) health = null; });
    void read();
    const timer = setInterval(read, 60_000);
    return () => { live = false; clearInterval(timer); };
  });
</script>

{#if health?.total}
  {#if health.missing}
    <p role="alert">{num(health.missing)} {health.missing === 1 ? "Datei fehlt oder ist" : "Dateien fehlen oder sind"} auf dem Server beschädigt. Bewahre vorhandene Kopien auf. Betroffen: {health.issues.join(", ")}{health.missing > 10 ? " und weitere" : ""}.</p>
  {:else}
    <p>Der Server prüft seine Dateien selbst: {health.verified >= health.total ? "alle" : `${num(health.verified)} von ${num(health.total)}`} in den letzten 30 Tagen{health.last ? `, zuletzt ${ago(health.last)}` : ""}.</p>
  {/if}
{/if}

<style>
  p { color: var(--muted); font-size: 13.5px; margin-top: -12px; overflow-wrap: anywhere; }
  [role=alert] { color: var(--ink); font-weight: 580; font-size: 15px; padding: 14px 16px; border-radius: var(--radius); background: var(--surface-2); margin: 0; }
</style>

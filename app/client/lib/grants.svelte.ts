// What each device may keep or send beside the photo backup (docs/replicas.md), shared by the sections of the page
// Geräte und Sicherung.
import { api, post } from "./api";
import type { ReplicaGrant } from "../../shared/replicas";

export const grants = $state({ list: [] as ReplicaGrant[], busy: false });
let request = 0;

export async function loadGrants() {
  const id = ++request;
  const rows = await api<ReplicaGrant[]>("/api/replicas/grants", { of: null });
  if (id === request && JSON.stringify(rows) !== JSON.stringify(grants.list)) grants.list = rows;
}

/** Throws the sentence to show. */
export async function grant(device: number, selection: string, enabled: boolean) {
  grants.busy = true;
  try { await post("/api/replicas/grants", { device, selection, enabled }); await loadGrants(); }
  finally { grants.busy = false; }
}

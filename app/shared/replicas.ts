// Portable v1 format. Paths are component arrays, hashes identify bytes, keys identify entries.
// A device keeps the exact index bytes, including metadata it does not understand.
export type ReplicaBlock = { sha256: string; bytes: number };
export type ReplicaEntry = {
  key: string;
  kind: "folder" | "item" | "doc" | "version" | "file";
  path: string[];
  mtime: number;
  bytes: number;
  sha256?: string;
  blocks?: ReplicaBlock[];
  meta?: Record<string, unknown>;
};
export type ReplicaIndex = {
  version: 1; space: string; selection: string; label: string;
  entries: ReplicaEntry[];
  albums?: { id: number; name: string; cover: number | null; created: number; items: number[] }[];
};
export type ReplicaPoint = {
  digest: string; selection: string; label: string; created: number; bytes: number; files: number;
};
export type ReplicaGrant = {
  selection: string; device: number; digest: string | null; verifiedAt: number | null; pending: string | null;
  head: string | null; label: string; files: number | null; bytes: number | null; created: number | null;
  failedAt: number | null; fixedAt: number | null;
};

// A device can have every byte through different grants without having the complete index.
export type ReplicaCoverage = {
  without:number; one:number; several:number; sample:string[];
  devices:{ device:number; files:number; current:boolean }[];
};
export type ReplicaEstimate = {
  label:string; files:number; bytes:number; extra:number; rules:string[]; current:boolean; coverage:ReplicaCoverage;
};

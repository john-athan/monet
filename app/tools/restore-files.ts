// Plain files shared by server recovery and local export verification.
import { createReadStream, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ReplicaIndex } from "../shared/replicas";

export function assert(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(detail);
}
export const validHash = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const validId = (id: unknown): id is number => Number.isSafeInteger(id) && Number(id) > 0;
export const regular = (file: string) => lstatSync(file, { throwIfNoEntry:false })?.isFile();
export async function matches(file: string, n: number, sha: string) {
  const stat = lstatSync(file, { throwIfNoEntry:false });
  if (!stat?.isFile() || stat.size !== n) return false;
  const h = new Bun.CryptoHasher("sha256");
  for await (const data of createReadStream(file)) h.update(data);
  return h.digest("hex") === sha;
}

// Neither a manifest name nor an existing database path may traverse a symlink.
export function under(root: string, parts: string[]) {
  assert(Array.isArray(parts) && parts.length && parts.length <= 256, "Invalid path");
  let file = root;
  for (const p of parts) {
    assert(typeof p === "string" && p && p !== "." && p !== ".." && !/[/\\\0]/.test(p), "Invalid path");
    file = join(file,p);
    assert(!lstatSync(file, { throwIfNoEntry:false })?.isSymbolicLink(), "Symlink in path: " + file);
  }
  return file;
}

export function readRestore(from: string, point: string) {
  assert(validHash(point), "Expected a SHA-256 restore point");
  const source = realpathSync(from);
  const manifest = [`.monet-${point}.json`,`Monet-${point}.json`].map(n => join(source,n)).find(regular);
  assert(manifest, "Missing Monet manifest");
  const data = readFileSync(manifest);
  assert(new Bun.CryptoHasher("sha256").update(data).digest("hex") === point, "Manifest checksum mismatch");
  const index:ReplicaIndex = JSON.parse(data.toString("utf8"));
  assert(index.version === 1 && Array.isArray(index.entries), "Unsupported manifest");
  return { source, index, manifest };
}

// The cleanup of versions (docs/files.md, "Versions"): all of the last 30 days, then the last of each month; an original
// goes only when no file and no other version points at it.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "monet-prune-"));
process.env.MONET_DB = ":memory:";
process.env.MONET_DATA ??= join(tmp, "data");
process.env.MONET_ORIGINALS ??= join(tmp, "originals");
const { db } = await import("../server/db");
const { ORIGINALS } = await import("../server/ingest");
const { pruneVersions } = await import("../server/versions");
afterAll(() => { rmSync(join(ORIGINALS, "docs/1999"), { recursive: true, force: true }); rmSync(tmp, { recursive: true, force: true }); });

test("all of the last 30 days, then the last of each month; shared originals stay", () => {
  const day = (m: number, d: number) => Date.UTC(2026, m - 1, d, 12);
  const at = day(6, 30);
  const o = (db.query("INSERT INTO owner (name, role, created_at) VALUES ('P', 'admin', 0) RETURNING id").get() as { id: number }).id;
  const rel = (n: string) => `docs/1999/01/${n}.csv`;
  const doc = (db.query(`INSERT INTO doc (owner_id, sha256, kind, format, mime, bytes, title, modified_at, uploaded_at, source, orig_path, state)
    VALUES (?, 'head', 'sheet', 'csv', 'text/csv', 1, 'T', ?, 0, 'web', ?, 'ok') RETURNING id`).get(o, at, rel("head")) as { id: number }).id;
  const vs: [string, number, string][] = [
    ["jun20", day(6, 20), rel("jun20")], // younger than 30 days: kept
    ["may25", day(5, 25), rel("may25")], // the last of May: kept
    ["may10", day(5, 10), rel("shared")], // May again: goes, but its original is shared with April's
    ["apr05", day(4, 5), rel("shared")], // the last of April: kept, so "shared" stays
    ["apr03", day(4, 3), rel("apr03")], // April again: goes, with its original
  ];
  for (const [sha, saved, p] of vs) {
    db.query("INSERT INTO doc_version (doc_id, sha256, format, mime, bytes, orig_path, saved_at) VALUES (?, ?, 'csv', 'text/csv', 1, ?, ?)").run(doc, sha, p, saved);
    mkdirSync(dirname(join(ORIGINALS, p)), { recursive: true }); writeFileSync(join(ORIGINALS, p), sha);
  }
  expect(pruneVersions(at)).toBe(2);
  expect((db.query("SELECT sha256 FROM doc_version WHERE doc_id = ? ORDER BY saved_at DESC").all(doc) as { sha256: string }[]).map(r => r.sha256)).toEqual(["jun20", "may25", "apr05"]);
  expect(existsSync(join(ORIGINALS, rel("shared")))).toBe(true);
  expect(existsSync(join(ORIGINALS, rel("apr03")))).toBe(false);
  expect(pruneVersions(at)).toBe(0);
});

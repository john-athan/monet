import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { buildViewer, VIEWER_PATHS } from "../tools/viewer";

test("both copies of viewer.html are what a fresh build writes (run `bun tools/viewer.ts` when this fails)", async () => {
  const html = await buildViewer();
  for (const p of VIEWER_PATHS) expect(readFileSync(p, "utf8") === html, p).toBe(true);
});

test("viewer.html is self-contained and a build is deterministic", async () => {
  const a = await buildViewer(), b = await buildViewer();
  expect(a).toBe(b);
  // XML namespace names are addresses that are never fetched: the W3C's, and the Office ones the docx and xlsx writers put into files,
  // and Dublin Core's (purl.org) in the core properties of a new file (viewer/edit/blank.ts)
  expect(a).not.toMatch(/<script[^>]*\ssrc=|<link[^>]*rel=["']?stylesheet|@import|https?:\/\/(?!www\.w3\.org|schemas\.openxmlformats\.org|purl\.org\/dc\/)/);
  expect(a).toContain(":root[data-theme=ernst]");
});

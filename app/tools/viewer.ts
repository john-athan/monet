// Bundles viewer/main.ts into ONE self-contained viewer.html (script and style inline, style tokens from
// shared/styles.ts) and writes it where the apps read it:
//   mac/Resources/viewer.html   android/app/src/main/assets/viewer.html
// Deterministic: the same sources give the same bytes. tests/viewer-build.test.ts fails while a copy is stale.
//   bun tools/viewer.ts          write both copies
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { styleCss } from "./styles";

const APP = join(import.meta.dir, "..");
const ROOT = join(APP, "..");
export const VIEWER_PATHS = [join(ROOT, "mac/Resources/viewer.html"), join(ROOT, "android/app/src/main/assets/viewer.html")];

/** The minified bundle, before inlining. */
export async function bundleViewer(): Promise<string> {
  const r = await Bun.build({ entrypoints: [join(APP, "viewer/main.ts")], minify: true, target: "browser", format: "esm", sourcemap: "none", write: false });
  if (!r.success) throw new Error("viewer build failed:\n" + r.logs.map(String).join("\n"));
  return r.outputs[0].text();
}

export async function buildViewer(): Promise<string> {
  const js = (await bundleViewer()).replace(/<\/script/gi, "<\\/script");
  // viewer.css, then each part's own file in viewer/css/ (sheet, word, pdf, image), in name order
  const partsDir = join(APP, "viewer/css");
  const parts = existsSync(partsDir) ? readdirSync(partsDir).filter(n => n.endsWith(".css")).sort().map(n => readFileSync(join(partsDir, n), "utf8")) : [];
  const css = (styleCss() + readFileSync(join(APP, "viewer/viewer.css"), "utf8") + parts.join("")).replace(/<\/style/gi, "<\\/style");
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Monet</title>
<style>
${css}</style>
</head>
<body>
<script type="module">${js}</script>
</body>
</html>
`;
}

if (import.meta.main) {
  const html = await buildViewer();
  for (const p of VIEWER_PATHS) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, html); }
  console.log(`viewer.html ${html.length} bytes, bundle ${(await bundleViewer()).length} bytes`);
}

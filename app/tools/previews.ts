// The repository's two illustrations. Run from app/ with Bun, vips and rsvg-convert.
// The library in assets/screenshot.jpg must be fictional. This never reads a running server.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIGHT_HOURS, LIGHT_NAME } from "../client/lib/light";
import { LIGHTS, STYLES, THEME_KEYS, tokens } from "../shared/styles";

const dir = join(import.meta.dir, "../../assets"), client = join(import.meta.dir, "../client");
const tmp = mkdtempSync(join(tmpdir(), "monet-art-"));
function run(cmd: string[]) {
  const result = Bun.spawnSync(cmd);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}
function jpeg(file: string, w: number, quality = 85) {
  const out = join(tmp, "print.jpg");
  run(["vips", "thumbnail", file, out + `[Q=${quality},strip]`, String(w)]);
  return "data:image/jpeg;base64," + readFileSync(out, "base64");
}
const svg = (w: number, h: number, title: string, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">
${content}
</svg>\n`;
const clip = (id: string, w: number, h: number, r: number, data: string) =>
  `<clipPath id="${id}"><rect width="${w}" height="${h}" rx="${r}"/></clipPath>
<image clip-path="url(#${id})" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" xlink:href="${data}"/>`;
const serif = (name: string) => `font-family="${name}, Georgia, serif"`;

function lights() {
  const rows = THEME_KEYS.map((key, row) => {
    const s = STYLES[key], r = row === 0 ? 14 : 2;
    const type = serif(s.type.native[0]) + (s.type.headings === "italic" ? ' font-style="italic"' : "");
    const print = jpeg(join(client, `art/${key}-small.webp`), 500);
    const cards = LIGHTS.map((light, i) => {
      const p = tokens(key, light);
      const pigments = ["ink", "water", "water-soft", "teich", "garten", "esszimmer", "atelier", "seerosen"];
      const chips = pigments.map((k, j) => `<rect x="${20 + j * 21}" y="102" width="18" height="21" rx="${row === 0 ? 9 : 1}" fill="${p[k]}"/>`);
      const sun = row === 2 ? `<path fill="${p.sun}" d="M0 -9C-19 -16 -12 15 -2 12L0 11 3 12C13 15 19 -16 0 -9M0 -10Q0 -18 10 -18Q9 -10 0 -10"/>`
        : `<circle r="10" fill="${row === 0 ? p.sun : "none"}" stroke="${p.sun}" stroke-width="3"/>`;
      return `<g transform="translate(${284 + i * 218} 0)">
<rect x=".5" y=".5" width="205" height="143" fill="${p.ground}" rx="${r}" stroke="${p.rule}"/>
<text x="20" y="46" ${type} font-size="29" fill="${p.ink}" letter-spacing="-.8">${LIGHT_NAME[light]}</text>
<text x="20" y="71" font-family="Helvetica, sans-serif" font-size="16" fill="${p.muted}">${LIGHT_HOURS[light]}</text>
<g transform="translate(173 36)">${sun}</g>
${chips.join("")}
</g>`;
    });
    return `<g transform="translate(16 ${16 + row * 156})">
${clip(key, 272, 144, r, print)}
<rect width="272" height="144" rx="${r}" fill="url(#shade)"/>
<text x="20" y="122" ${type} font-size="28" fill="white" letter-spacing="-.7">${s.painter}</text>
${cards.join("\n")}
</g>`;
  });
  return svg(1176, 488, "Drei Stile in vier Lichtern. Monet, Ernst und Magritte von morgens bis nachts.",
    `<linearGradient id="shade" x2="0" y2="1"><stop offset=".35" stop-color="#081F1D" stop-opacity="0"/><stop offset="1" stop-color="#081F1D" stop-opacity=".92"/></linearGradient>
<rect width="1176" height="488" rx="22" fill="#FFFFFC"/>
${rows.join("\n")}`);
}

function social() {
  const garden = jpeg(join(client, "art/monet.webp"), 930, 73);
  const screen = jpeg(join(dir, "screenshot.jpg"), 1060, 89);
  const icon = "data:image/png;base64," + readFileSync(join(client, "icons/icon-192.png"), "base64");
  return svg(1280, 640, "Monet. A self-hosted photo library for your household.",
    `<defs>
<linearGradient id="ink"><stop offset=".25" stop-color="#132E2A"/><stop offset=".67" stop-color="#132E2A" stop-opacity=".72"/><stop offset="1" stop-color="#132E2A" stop-opacity=".22"/></linearGradient>
<filter id="shadow" x="-.18" y="-.25" width="1.36" height="1.5"><feGaussianBlur stdDeviation="18"/></filter>
</defs>
<rect width="1280" height="640" fill="#132E2A"/>
<image x="320" width="960" height="640" xlink:href="${garden}"/>
<rect width="1280" height="640" fill="url(#ink)"/>
<g transform="translate(62 111)">${clip("mark", 102, 102, 23, icon)}</g>
<text x="56" y="342" ${serif("Iowan Old Style")} letter-spacing="-6" font-size="126" fill="#FAFAF6">Monet</text>
<g font-family="Helvetica, sans-serif">
<text x="65" y="421" font-size="37" fill="#FAFAF6" letter-spacing="-.9">Self-hosted photos</text>
<text x="65" y="467" font-size="37" fill="#FAFAF6" letter-spacing="-.9">for your household.</text>
<text x="65" y="532" font-size="21" fill="#B2CFC0">Mac and Android  ·  Passkeys</text>
</g>
<g transform="translate(475 73)">
<rect width="746" height="495" y="18" rx="18" fill="#001610" filter="url(#shadow)" opacity=".78"/>
${clip("screen", 746, 495, 16, screen)}
</g>`);
}

try {
  writeFileSync(join(dir, "lights.svg"), lights());
  writeFileSync(join(dir, "social-preview.svg"), social());
  run(["rsvg-convert", "-o", join(dir, "social-preview.png"), join(dir, "social-preview.svg")]);
} finally { rmSync(tmp, { recursive: true, force: true }); }

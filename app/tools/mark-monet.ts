// bun tools/mark-monet.ts writes the web, Android and (on macOS) Mac launcher icons.
// bun tools/styles.ts then updates the small marks in the two native apps.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The bridge at Giverny above one coral water lily, drawn to stay legible in the tab bar.
// Geometry is shared by the SVG and Android's adaptive layers.
type Shape = { color: string; path: string };
const shapes: Shape[] = [];
const paint = (color: string, path: string) => shapes.push({ color, path });
const lake = "#18434A", sky = "#508D66", mist = "#275D51", cream = "#FAF9E8";
paint(lake, "M0 0H128V128H0Z");
paint(sky, "M0 0H128V56H0Z");
paint(mist, "M10 45C29 20 61 11 79 15Q98 18 115 30V50H10Z");
// Beyond the bridge
paint("#6A9E75", "M0 5Q17 16 24 31L31 28Q38 41 43 40L49 32Q53 42 57 41L67 35L72 40L81 29L86 37Q120 28 128 8V64H0Z");
paint("#32735D", "M0 0H17L27 25L35 40L42 46Q61 56 77 44L95 34L116 2L128 0V70H0Z");
paint("#144A43", "M0 27Q17 25 43 49Q57 54 62 68H0ZM75 64Q84 47 128 31V72H63Z");
// Falling leaves
paint("#4D946B", "M0 0H47L34 16L28 21L26 19Q20 42 8 53L8 37L0 43ZM81 0H128V30L123 25Q117 48 109 44L109 32L102 39Q105 18 94 13L96 26Q84 19 81 0Z");
paint("#82B478", "M0 1L12 0C11 24 12 38 0 42ZM19 0H32Q23 19 16 22ZM35 0H51Q50 10 40 14L41 6L34 18ZM90 0H100L99 12L96 10L95 22Q91 19 90 0ZM103 0H117L114 13L111 11L110 28Q103 19 103 0Z");
paint("#C6D988", "M22 0H28Q25 12 19 15ZM61 0H73L70 16L66 8L64 22ZM111 0H117Q116 18 111 19ZM121 8L125 0L124 24L120 31Z");
paint("#2D765A", "M18 29Q19 11 27 4L21 23L24 21L21 35ZM49 33Q51 21 58 20L53 33ZM85 0L89 13L86 16L84 10L83 21Q78 23 81 0ZM93 31L93 18L100 26L101 33L97 29L96 36Z");
paint("#BACA7C", "M31 3L35 2L30 15L27 15ZM57 0H63L58 10L56 9ZM74 14Q76 8 76 1L80 0L77 13ZM99 3L102 1L105 12L103 14ZM118 25L121 23L119 35L114 38Z");
paint("#206350", "M40 43L46 31L43 44ZM73 32L78 25L79 32L75 35ZM100 43L106 27L105 46ZM16 64L20 42L24 60Z");
paint("#28674E", "M14 30L15 25L19 24L17 39L14 38ZM45 20Q42 11 51 3L49 11L48 19ZM66 4L69 1L70 10L68 12ZM81 28L81 18L84 23V32ZM91 46L90 39L93 36L93 47Z");
paint("#A9C86A", "M3 30L9 20L7 28L2 35ZM31 17L36 8L34 16L28 23ZM51 27L55 19L54 28L52 30ZM67 9L68 1L71 0L70 10ZM77 26L81 21L80 28L78 32ZM125 24L128 21V27L123 32Z");
// Reflections
paint("#285C66", "M0 69Q18 60 41 63H91L128 68V98L60 112L0 94Z");
paint("#4E8B94", "M-2 72Q24 65 54 69Q40 75 13 73L-2 76ZM76 67Q108 63 130 72L103 74L104 71Z");
paint("#88BCAA", "M12 80Q28 76 60 79Q31 83 12 80ZM56 72Q72 70 85 73Q76 76 56 72ZM100 98Q118 95 129 97V99Q117 101 100 98Z");
paint("#387F79", "M0 105Q33 112 57 109Q37 117 0 111ZM68 122Q77 116 111 117Q104 121 68 122Z");
// The bridge
const arch = "M-3 58C24 6 104 6 131 58V62C102 13 26 13 -3 62Z";
paint("#112F34", "M-4 82C22 26 106 26 132 82V92C102 39 26 39 -4 92Z");
const posts = "M9 38Q10 35 12 37V68L9 70ZM23 26Q25 23 26 25V55L23 57ZM41 19Q42 16 44 18V47L41 49ZM62 16Q64 13 66 16V44H62ZM84 18Q86 16 87 19V49L84 47ZM102 25Q103 23 105 26V57L102 55ZM116 37Q118 35 119 38V70L116 68Z";
const deck = "M-5 79C25 24 103 24 133 79V87C105 36 23 36 -5 87Z";
paint(cream, posts);
paint(cream, arch);
paint("#C6DFA5", deck);
paint("#FFF3CA", "M-6 78C24 24 104 24 134 78V82C104 29 24 29 -6 82Z");
paint("#97D0AD", "M10 87Q19 84 32 88L27 89L19 89ZM99 78Q108 76 115 79L112 81L104 81ZM96 107Q116 101 124 105L112 108ZM9 105L18 104L24 107L14 108Z");
paint("#357C65", "M28 117Q59 116 64 120L40 120Z");
paint("#408F7D", "M19 93Q29 88 43 90L41 92L30 94ZM89 84L115 83L105 86L94 87ZM61 110L80 108L94 110Z");
// Water lilies
paint("#103F40", "M9 101Q22 90 55 95Q93 90 116 102Q104 114 60 114Q16 113 9 101Z");
paint("#86AD60", "M16 97Q21 92 44 92L58 100L38 100L54 105Q26 106 16 97ZM66 102Q79 92 107 95Q102 105 74 105Z");
paint("#CCD781", "M17 96Q22 91 40 92L47 96ZM85 97Q90 93 107 95Q100 99 85 97Z");
const lily = "M62 102Q42 102 27 80Q44 80 54 88Q46 79 48 65Q61 75 64 87Q69 74 80 65C82 75 76 83 74 87Q88 80 101 81Q88 102 62 102Z";
paint("#D9584F", lily);
paint("#F18B72", "M63 101Q41 92 40 72Q53 78 57 85Q50 72 64 57Q77 69 71 86Q75 77 89 71Q85 92 63 101Z");
paint("#FFCF9D", "M61 98Q50 77 64 57Q67 70 63 80Q68 83 68 90Z");
paint("#FFAF8A", "M62 102Q43 102 29 82Q47 82 62 102ZM66 102Q79 84 100 81Q85 101 66 102Z");
paint("#FFE59B", "M53 88L60 91L64 80L68 90L75 86Q71 100 64 102Q56 99 53 88Z");
paint("#78B69D", "M32 113Q56 109 89 113Q79 116 32 113Z");
paint("#92C3A6", "M5 99L15 100L12 102L3 101ZM30 118Q33 115 51 118L48 119ZM62 106Q78 105 83 108H69ZM96 115L108 111L116 112L104 115ZM50 54Q61 51 71 55L63 55ZM25 65L40 63L41 65L29 67ZM80 61Q91 60 97 64L85 64Z");
paint("#569982", "M0 79L13 75L9 81L1 83ZM23 83L25 79L34 82L29 85ZM73 117Q92 115 96 118H80ZM96 88L113 86L112 89L98 91ZM119 90L127 86L128 88L123 92ZM23 110L40 112L32 114L24 113Z");
paint("#E8946D", "M49 105Q58 103 63 106L57 107ZM60 110L70 108L74 109L69 111Z");

/** A full bleed icon where the system applies the mask. Mac icons have a 100 px margin on a 1024 px canvas. */
export function monetIcon(masked = false, mac = false) {
  const inset = mac ? 128 * 100 / 824 : 0;
  const size = 128 + 2 * inset;
  const frame = '<clipPath id="frame"><rect width="128" height="128" rx="29"/></clipPath><g clip-path="url(#frame)">';
  const paths = shapes.map(({ color, path }) => `  <path fill="${color}" d="${path}"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="${-inset} ${-inset} ${size} ${size}">
${masked ? "" : frame}
${paths}
${masked ? "" : "</g>"}
</svg>
`;
}

/** 72 dp of artwork centered in the adaptive icon's 108 dp square. */
function vector(layers: Shape[], offset: number) {
  const paths = layers.map(({ color, path }) => `        <path android:fillColor="${color}" android:pathData="${path}"/>`).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by app/tools/mark-monet.ts -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="192" android:viewportHeight="192">
    <group android:translateX="${offset}" android:translateY="${offset}">
${paths}
    </group>
</vector>
`;
}
export const androidIcon = {
  background: vector([{ color: lake, path: "M0 0H192V192H0Z" }, { color: sky, path: "M0 0H192V94H0Z" }], 0),
  foreground: vector(shapes, 32),
  monochrome: vector([arch, posts, deck, lily, "M14 101Q22 91 40 95L51 105Q33 108 14 101ZM77 105L88 95Q106 91 114 101Q95 108 77 105ZM36 113Q56 108 92 113Q79 118 36 113Z"].map(path => ({ color: "#000000", path })), 32),
};

function run(cmd: string[], input?: string) {
  const p = Bun.spawnSync(cmd, { stdin: input ? new TextEncoder().encode(input) : "ignore" });
  if (!p.success) throw new Error(p.stderr.toString() || cmd.join(" "));
}
function png(path: string, size: number, svg: string) {
  run(["rsvg-convert", "-w", String(size), "-h", String(size), "-o", path], svg);
}
if (import.meta.main) {
  const root = join(import.meta.dir, "../..");
  const web = join(root, "app/client/icons");
  writeFileSync(join(web, "icon.svg"), monetIcon());
  for (const size of [192, 512]) png(join(web, `icon-${size}.png`), size, monetIcon());
  png(join(web, "icon-maskable-512.png"), 512, monetIcon(true));
  png(join(web, "apple-touch-icon.png"), 180, monetIcon(true));
  for (const [part, xml] of Object.entries(androidIcon)) {
    writeFileSync(join(root, "android/app/src/main/res/drawable", `ic_launcher_${part}.xml`), xml);
  }
  if (process.platform === "darwin") {
    const dir = mkdtempSync(join(tmpdir(), "monet-icon-"));
    try {
      const set = join(dir, "AppIcon.iconset");
      mkdirSync(set);
      for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
        png(join(set, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`), size * scale, monetIcon(false, true));
      }
      run(["iconutil", "-c", "icns", set, "-o", join(root, "mac/Resources/AppIcon.icns")]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}

// The styles a library can wear, in one place. Everything that makes Monet, Ernst or Magritte look like itself is
// named here: the colours of the four lights, the type, and which technique paints each recurring element. The web
// client turns this into CSS at build time (tools/styles.ts); the Android and Mac apps get generated copies
// (android/.../ui/Styles.kt, mac/Sources/Panel/Styles.swift) and the marks as PNGs, so they follow without edits.
// Change a colour here, run `bun tools/styles.ts`, and every client has it. tests/styles.test.ts fails while a
// generated copy is stale.
//
// Tokens are CSS custom properties without the leading "--". `mittag` is the full set; the other lights list only
// what differs from it. "k-*" are the map's (Karte): water, three water strokes, land, two greens, ochre, lilac,
// surf, the halo behind labels and the rim round photo marks.
import type { Light, Theme } from "./types";

/** How a recurring element is painted. Clients switch on these, never on a style's name. */
export interface Technique {
  /** under titles and the current nav entry: Monet's two dabs, Ernst's pencil rubbing over wood, Magritte's strip of day sky */
  underline: "dabs" | "rubbing" | "sky";
  /** cards and fields: Monet's rounded pebbles, Ernst's square pasted-in engravings with a hairline, Magritte's framed pictures */
  card: "pebble" | "engraving" | "frame";
  /** the light indicator and the current month: a dot, Ernst's ring sun, Magritte's green apple */
  sun: "dot" | "ring" | "apple";
  /** the timeline band: dabs per month, a forest wall of trunks, clouds in a day sky */
  band: "dabs" | "forest" | "clouds";
  /** the map: dabbed sea and land, decalcomania rust land in a teal sea, a piece of day sky cut out of a night sea */
  map: "dabs" | "decalcomania" | "daysky";
}
export interface StyleDef {
  brand: string; painter: string; motif: string;
  /** the style's sign: an SVG in client/icons (served at /<file>), drawn by hand or by tools/mark-*.ts */
  mark: { file: string; alt: string };
  technique: Technique;
  /** native: font families to try in order on the Mac (Android draws with its serif) */
  type: { headings: "upright" | "italic"; tracking: number; native: string[] };
  light: { mittag: Record<string, string> } & Partial<Record<Exclude<Light, "mittag">, Record<string, string>>>;
}

export const LIGHTS: Light[] = ["morgen", "mittag", "abend", "nacht"];

export const STYLES: Record<Theme, StyleDef> = {
  monet: {
    brand: "Monet", painter: "Claude Monet", motif: "Licht auf Wasser, in Tupfern gemalt",
    mark: { file: "icon.svg", alt: "Monet-Zeichen: die japanische Brücke über dem Seerosenteich, in Tupfern gemalt" },
    technique: { underline: "dabs", card: "pebble", sun: "dot", band: "dabs", map: "dabs" },
    type: { headings: "upright", tracking: -0.02, native: ["Iowan Old Style", "Palatino", "Georgia"] },
    light: {
      mittag: {
        ground: "#FAFAF6", surface: "#FFFFFC", "surface-2": "#EBF0E9", "surface-3": "#DCE6DE", ink: "#1C3533", muted: "#586B66", rule: "#DDE4DC", sun: "#ED8953", "sun-ink": "#A04421", water: "#23695E", "water-soft": "#DDEEE7", deep: "#142D2A", "on-ink": "#FFFFFC", glass: "rgb(255 255 252 / .90)", veil: "rgb(20 45 42 / .48)", teich: "#378777", esszimmer: "#D69B2B", garten: "#658750", atelier: "#C46962", seerosen: "#8270AC", "ess-soft": "#F9EFCF", "ess-rule": "#EAD89E",
        "k-water": "#A9C4DC", "k-w1": "#7FA3CA", "k-w2": "#BFD6E8", "k-w3": "#8FB2BE", "k-land": "#EEEFDC", "k-g1": "#A3C58A", "k-g2": "#88B079", "k-oc": "#E3C27A", "k-li": "#B7A8D2", "k-surf": "#FBFCF4", "k-halo": "rgb(238 242 234 / .88)", "k-rim": "rgb(238 242 234 / .95)",
        shadow: "0 1px 2px rgb(34 48 94 / .1),0 14px 34px -14px rgb(34 48 94 / .3)", "font-display": "\"Iowan Old Style\",Palatino,\"Palatino Linotype\",Georgia,serif", "font-body": "system-ui,-apple-system,\"Segoe UI\",Roboto,\"Helvetica Neue\",sans-serif", scheme: "light",
      },
      morgen: {
        ground: "#F9F4F2", surface: "#FFFAFA", "surface-2": "#F2E7E7", "surface-3": "#E6D7DB", ink: "#302A43", muted: "#665C72", rule: "#E6DBDD", sun: "#F48253", "sun-ink": "#96401F", water: "#6E4E80", "water-soft": "#EEE4F3", deep: "#211B32", "on-ink": "#FFFAFA", glass: "rgb(255 250 250 / .90)", veil: "rgb(33 27 50 / .48)",
        "k-water": "#BCC3E2", "k-w1": "#9AA7D6", "k-w2": "#D3C4DE", "k-w3": "#A9C3DE", "k-land": "#F5EAE2", "k-g1": "#C2CC9A", "k-g2": "#AFBF8C", "k-oc": "#E6BE92", "k-li": "#CBA9CA", "k-surf": "#FFF8F4", "k-halo": "rgb(245 236 235 / .88)", "k-rim": "rgb(245 236 235 / .95)",
        shadow: "0 1px 2px rgb(46 43 92 / .1),0 14px 34px -14px rgb(46 43 92 / .3)",
      },
      abend: {
        ground: "#FBF3E9", surface: "#FFFAF4", "surface-2": "#F4E6D8", "surface-3": "#E9D6C6", ink: "#3D2934", muted: "#725C61", rule: "#EADACA", sun: "#E57F45", "sun-ink": "#933E20", water: "#87465C", "water-soft": "#F4E0E2", deep: "#30202B", "on-ink": "#FFFAF4", glass: "rgb(255 250 244 / .90)", veil: "rgb(48 32 43 / .48)",
        "k-water": "#9C93C6", "k-w1": "#7F78B8", "k-w2": "#B787AE", "k-w3": "#CC9FA9", "k-land": "#F3DEC8", "k-g1": "#B9BF7E", "k-g2": "#9DAF76", "k-oc": "#DB9A5F", "k-li": "#A98BB0", "k-surf": "#FFEFE0", "k-halo": "rgb(246 228 213 / .88)", "k-rim": "rgb(246 228 213 / .95)",
        shadow: "0 1px 2px rgb(59 37 83 / .1),0 14px 34px -14px rgb(59 37 83 / .3)",
      },
      nacht: {
        ground: "#141D2B", surface: "#1C2839", "surface-2": "#243245", "surface-3": "#324258", ink: "#E9F1ED", muted: "#A7B9C9", rule: "#304054", sun: "#FFAC70", "sun-ink": "#FFBC87", water: "#92DCC8", "water-soft": "#233E42", deep: "#101A28", "on-ink": "#141D2B", glass: "rgb(28 40 57 / .90)", veil: "rgb(16 26 40 / .68)", teich: "#7CC9B5", esszimmer: "#F2C86B", garten: "#A8CF91", atelier: "#F19899", seerosen: "#B9A6E5", "ess-soft": "#393444", "ess-rule": "#62565B",
        "k-water": "#172059", "k-w1": "#2A3E9A", "k-w2": "#141C52", "k-w3": "#3A56B0", "k-land": "#4A5497", "k-g1": "#5E9C8C", "k-g2": "#4E8A92", "k-oc": "#A8956F", "k-li": "#8470BC", "k-surf": "#7E96DE", "k-halo": "rgb(28 32 73 / .86)", "k-rim": "rgb(242 235 225 / .7)",
        shadow: "0 1px 2px rgb(8 10 30 / .4),0 18px 44px -18px rgb(8 10 30 / .8)", scheme: "dark",
      },
    },
  },
  ernst: {
    brand: "Ernst", painter: "Max Ernst", motif: "Wald, Ringsonne und Collage, in Frottage gerieben",
    mark: { file: "ernst.svg", alt: "Ernst-Zeichen: eine Ringsonne über einer Wand aus Bäumen, darin eine Taube" },
    technique: { underline: "rubbing", card: "engraving", sun: "ring", band: "forest", map: "decalcomania" },
    type: { headings: "upright", tracking: -0.025, native: ["Superclarendon", "Rockwell"] },
    light: {
      mittag: {
        ground: "#F5F0E2", surface: "#FCFAF1", "surface-2": "#EBE3CF", "surface-3": "#DFD5BC", ink: "#252B20", muted: "#625F4E", rule: "#DBD3BC", sun: "#E79B22", "sun-ink": "#7C470D", water: "#325F4E", "water-soft": "#DDE7D8", deep: "#1F241B", "on-ink": "#FCFAF1", glass: "rgb(252 250 241 / .90)", veil: "rgb(31 36 27 / .48)", teich: "#367062", esszimmer: "#C58A22", garten: "#6A7436", atelier: "#AC4723", seerosen: "#846381", "ess-soft": "#F6E6BA", "ess-rule": "#E7CE8B",
        "k-water": "#86AAA2", "k-w1": "#6F958D", "k-w2": "#A4C1B8", "k-w3": "#5D827A", "k-land": "#8E4F26", "k-g1": "#5F6F32", "k-g2": "#B57E38", "k-oc": "#4A2616", "k-li": "#D2AE62", "k-surf": "#2A1E14", "k-halo": "rgb(230 223 203 / .9)", "k-rim": "rgb(29 22 15 / .85)",
        wood: "#2B2117", scratch: "#D4B068", "paper-line": "rgb(29 42 36 / .5)",
        shadow: "0 1px 2px rgb(29 42 36 / .14),0 14px 34px -14px rgb(29 42 36 / .38)", "font-display": "Superclarendon,Rockwell,\"Bookman Old Style\",Georgia,serif", "font-body": "system-ui,-apple-system,\"Segoe UI\",Roboto,\"Helvetica Neue\",sans-serif", scheme: "light", grain: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='240'%3E%3Cfilter id='f'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.75 .018' numOctaves='3' seed='7'/%3E%3CfeColorMatrix values='0 0 0 0 .12 0 0 0 0 .14 0 0 0 0 .1 0 0 0 .075 -.01'/%3E%3C/filter%3E%3Crect width='240' height='240' filter='url(%23f)'/%3E%3C/svg%3E\")",
      },
      morgen: {
        ground: "#F6F2E6", surface: "#FCF9F1", "surface-2": "#EBE7D6", "surface-3": "#DDD9C4", ink: "#282F27", muted: "#5C6254", rule: "#DDD8C6", sun: "#E6A02D", "sun-ink": "#78500A", water: "#336355", "water-soft": "#DDE8DF", deep: "#1E241B", "on-ink": "#FCF9F1", glass: "rgb(252 249 241 / .90)", veil: "rgb(30 36 27 / .48)",
      },
      abend: {
        ground: "#F6E8D6", surface: "#FDF5E8", "surface-2": "#ECDAC3", "surface-3": "#E0C9AE", ink: "#36261D", muted: "#6A5543", rule: "#DCC7AF", sun: "#E88B32", "sun-ink": "#80391B", water: "#7B4429", "water-soft": "#EED5BE", deep: "#281B15", "on-ink": "#FDF5E8", glass: "rgb(253 245 232 / .90)", veil: "rgb(40 27 21 / .48)",
      },
      nacht: {
        ground: "#151D19", surface: "#1D2822", "surface-2": "#26342B", "surface-3": "#344438", ink: "#EFEADB", muted: "#B1BAA4", rule: "#374337", sun: "#F3B548", "sun-ink": "#F8C773", water: "#9EC7AB", "water-soft": "#263E34", deep: "#0D1512", "on-ink": "#151D19", glass: "rgb(29 40 34 / .90)", veil: "rgb(13 21 18 / .68)", teich: "#80BEA4", esszimmer: "#ECC462", garten: "#A9C476", atelier: "#EE9162", seerosen: "#C6A7CF", "ess-soft": "#333420", "ess-rule": "#5D543A",
        "k-water": "#16302C", "k-w1": "#21423D", "k-w2": "#10241F", "k-w3": "#2C524B", "k-land": "#5A321A", "k-g1": "#4C5A26", "k-g2": "#93622A", "k-oc": "#2A160C", "k-li": "#B48C46", "k-surf": "#050403", "k-halo": "rgb(18 27 23 / .86)", "k-rim": "rgb(237 228 206 / .7)",
        wood: "#B39A6A", scratch: "#2A1E12", "paper-line": "rgb(237 228 206 / .35)",
        shadow: "0 1px 2px rgb(0 0 0 / .45),0 18px 44px -18px rgb(0 0 0 / .85)", scheme: "dark", grain: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='240'%3E%3Cfilter id='f'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.75 .018' numOctaves='3' seed='7'/%3E%3CfeColorMatrix values='0 0 0 0 .9 0 0 0 0 .85 0 0 0 0 .7 0 0 0 .06 -.01'/%3E%3C/filter%3E%3Crect width='240' height='240' filter='url(%23f)'/%3E%3C/svg%3E\")",
      },
    },
  },
  magritte: {
    brand: "Magritte", painter: "René Magritte", motif: "Taghimmel, Melone und Apfel, nichts ist, was es scheint",
    mark: { file: "magritte.svg", alt: "Magritte-Zeichen: ein Mann mit Melone vor Meer und Himmel, vor seinem Gesicht schwebt ein grüner Apfel" },
    technique: { underline: "sky", card: "frame", sun: "apple", band: "clouds", map: "daysky" },
    type: { headings: "italic", tracking: -0.015, native: ["Baskerville", "Hoefler Text"] },
    light: {
      mittag: {
        ground: "#F3F7FB", surface: "#FDFEFF", "surface-2": "#E6EFF8", "surface-3": "#D4E4F2", ink: "#142947", muted: "#50637D", rule: "#D4E0EC", sun: "#86AF44", "sun-ink": "#346323", water: "#285E95", "water-soft": "#DCEBFA", deep: "#10213B", "on-ink": "#FDFEFF", glass: "rgb(253 254 255 / .90)", veil: "rgb(16 33 59 / .48)", teich: "#3779A8", esszimmer: "#D3A02F", garten: "#5B852C", atelier: "#B24540", seerosen: "#7764A8", "ess-soft": "#F9EDCB", "ess-rule": "#EAD69D",
        "k-water": "#1C2B44", "k-w1": "#3B557A", "k-w2": "#8CA6C4", "k-w3": "#2A3E5E", "k-land": "#86AED6", "k-g1": "#5E8FC4", "k-g2": "#CADCEA", "k-oc": "#FFFFFF", "k-li": "#AFC0D2", "k-surf": "#0F1726", "k-halo": "rgb(248 251 253 / .9)", "k-rim": "rgb(24 32 46 / .85)",
        "sky-top": "#5E8FC4", "sky-low": "#C2D7E8", cloud: "#FFFFFF", "cloud-shade": "#AFC0D2", "sky-band": "linear-gradient(to bottom,#6E9BCB,#CADCEA)", "sky-band-v": "linear-gradient(to right,#6E9BCB,#CADCEA)",
        shadow: "0 1px 2px rgb(24 32 46 / .1),0 14px 34px -14px rgb(24 32 46 / .32)", "font-display": "Baskerville,\"Hoefler Text\",\"Times New Roman\",serif", "font-body": "system-ui,-apple-system,\"Segoe UI\",Roboto,\"Helvetica Neue\",sans-serif", scheme: "light", sky: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='900' height='560'%3E%3Cfilter id='b' x='-50%25' y='-50%25' width='200%25' height='200%25'%3E%3CfeGaussianBlur stdDeviation='16'/%3E%3C/filter%3E%3Cg fill='white' filter='url(%23b)'%3E%3Cellipse cx='170' cy='110' rx='120' ry='30'/%3E%3Cellipse cx='235' cy='90' rx='64' ry='38'/%3E%3Cellipse cx='120' cy='96' rx='46' ry='26'/%3E%3Cellipse cx='650' cy='310' rx='150' ry='32'/%3E%3Cellipse cx='575' cy='288' rx='70' ry='40'/%3E%3Cellipse cx='700' cy='290' rx='56' ry='30'/%3E%3Cellipse cx='330' cy='470' rx='110' ry='26'/%3E%3Cellipse cx='380' cy='455' rx='50' ry='28'/%3E%3C/g%3E%3C/svg%3E\")", "font-caption": "\"Snell Roundhand\",\"Savoye LET\",\"Apple Chancery\",cursive",
      },
      morgen: {
        ground: "#F3F3FA", surface: "#FCFBFF", "surface-2": "#E8E8F4", "surface-3": "#D9DAEA", ink: "#1C2540", muted: "#59627C", rule: "#DADCEA", sun: "#8DB553", "sun-ink": "#395E23", water: "#445C94", "water-soft": "#DFE6F7", deep: "#121C30", "on-ink": "#FCFBFF", glass: "rgb(252 251 255 / .90)", veil: "rgb(18 28 48 / .48)",
      },
      abend: {
        ground: "#F6F3F1", surface: "#FFFBFA", "surface-2": "#EDE5E4", "surface-3": "#DED3D3", ink: "#27263B", muted: "#665F73", rule: "#E2D8D8", sun: "#9DAF4D", "sun-ink": "#495C1C", water: "#445984", "water-soft": "#E4E5F0", deep: "#1B1F30", "on-ink": "#FFFBFA", glass: "rgb(255 251 250 / .90)", veil: "rgb(27 31 48 / .48)",
      },
      nacht: {
        ground: "#0E1623", surface: "#172337", "surface-2": "#1F3048", "surface-3": "#2B415E", ink: "#ECF3FD", muted: "#ADCAE3", rule: "#2B3C54", sun: "#C0D66C", "sun-ink": "#C9E38C", water: "#A2CEF4", "water-soft": "#203857", deep: "#0B121C", "on-ink": "#0E1623", glass: "rgb(23 35 55 / .90)", veil: "rgb(11 18 28 / .68)", teich: "#98CDFA", esszimmer: "#E9C775", garten: "#A8CA78", atelier: "#EE9882", seerosen: "#BCB3EA", "ess-soft": "#323442", "ess-rule": "#525263",
        "k-water": "#0A0F18", "k-w1": "#2A3E5E", "k-w2": "#5E7898", "k-w3": "#1A2840", "k-land": "#22385A", "k-g1": "#172844", "k-g2": "#3A5578", "k-oc": "#C9D3DF", "k-li": "#5A6B82", "k-surf": "#E8EEF5", "k-halo": "rgb(15 21 30 / .86)", "k-rim": "rgb(238 242 246 / .7)",
        "sky-top": "#14213A", "sky-low": "#34507A", cloud: "#C9D3DF", "cloud-shade": "#55667E", "sky-band": "linear-gradient(to bottom,#14213A,#34507A)", "sky-band-v": "linear-gradient(to right,#14213A,#34507A)",
        shadow: "0 1px 2px rgb(0 0 0 / .45),0 18px 44px -18px rgb(0 0 0 / .85)", scheme: "dark", sky: "linear-gradient(to bottom,rgb(140 184 227 / .2),transparent 360px)",
      },
    },
  },
};

export const THEME_KEYS = Object.keys(STYLES) as Theme[];
/** The full token set of a style in a light. */
export const tokens = (t: Theme, l: Light): Record<string, string> => ({ ...STYLES[t].light.mittag, ...STYLES[t].light[l as Exclude<Light, "mittag">] });

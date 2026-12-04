// ──────────────────────────────────────────────────────────────────
// D2 IN DARK MODE — one SVG, recoloured by the page's own theme toggle
// ──────────────────────────────────────────────────────────────────
// A figure is drawn with a light theme (Flagship Terrastruct) and a dark one (Dark Mauve).
// d2 puts the dark palette in the SVG behind `@media (prefers-color-scheme: dark)`, which follows
// the OPERATING SYSTEM. This site has its own toggle, `.dark` on <html>, and a reader who picks
// dark on a light OS would get a light figure on a dark page. So the media block is unwrapped and
// every rule inside it is scoped under `html.dark` instead.
//
// The theme only recolours what d2 drew with theme classes (`fill-N1`, `stroke-B1`, …). An
// author's own `style.fill` / `style.stroke` / `style.font-color` arrives as a literal
// presentation attribute (`fill="#dcfce7"`), and most of the library colours its diagrams that
// way: pastel fills, dark text, slate "faded" text and arrows. Left alone in dark mode those are
// dark text on a dark card. CSS outranks a presentation attribute, so each literal hex colour
// gets one `html.dark` rule that maps it by ROLE:
//
//   · a shape fill that is light becomes a dark tint of the same hue (saturated fills stay —
//     they carry white text, which reads on dark too);
//   · text that is dark becomes light, and the order is kept: primary text ends brighter than
//     the muted text an author used to fade a label, so "faded" still reads as faded;
//   · a stroke or an arrowhead that is dark becomes light enough to see on the dark card.
//
// Colours that already read on dark (light strokes, white text) get no rule at all.
//
// One LIGHT-mode adjustment rides along: Flagship Terrastruct fills a top-level container with
// its B4 (#A6B8F8), a saturated periwinkle that turned every unstyled group ("Shared-disk") into
// the loudest thing on the page. `LIGHT_RULES` softens it to a pale lavender. Nested containers
// (B5, B6) and leaf nodes are untouched, so children inside a group still read darker than it.
// The rule is less specific than the `html.dark` ones, so Dark Mauve still wins on the dark page.
//
// Applied wherever an SVG enters the page: the SSR lookup, a board fetched from the renderer,
// and the client's own engine. It is idempotent, so a figure that passes two of those (a cached
// board re-served) is not rewritten twice.

const MARK = "/* synapse-dark */";
const DARK_MEDIA = "@media screen and (prefers-color-scheme:dark){";
const SCOPE = "html.dark";
/** Light-theme overrides: a top-level container's B4 fill, softened (see the header). */
export const LIGHT_RULES = "svg.d2-svg .fill-B4{fill:#eef1ff}";

type Role = "fill" | "text" | "stroke" | "arrow";

/** Rewrite one d2 SVG so its dark palette follows `html.dark`. */
export function themeD2Svg(svg: string): string {
  if (svg.includes(MARK)) return svg;
  const colorRules = literalColorRules(svg);
  const start = svg.indexOf(DARK_MEDIA);
  if (start === -1) {
    // No dark theme in this figure (rendered by an older contract): still fix its literal colours.
    if (colorRules === "") return svg;
    const close = svg.lastIndexOf("</svg>");
    if (close === -1) return svg;
    const style = `<style type="text/css"><![CDATA[${MARK}${colorRules}]]></style>`;
    return svg.slice(0, close) + style + svg.slice(close);
  }
  const bodyStart = start + DARK_MEDIA.length;
  const bodyEnd = matchingBrace(svg, bodyStart);
  if (bodyEnd === -1) return svg;
  const scoped = scopeRules(svg.slice(bodyStart, bodyEnd));
  return svg.slice(0, start) + MARK + LIGHT_RULES + scoped + colorRules + svg.slice(bodyEnd + 1);
}

/** Index of the `}` that closes the block whose body starts at `from`, or -1. */
function matchingBrace(css: string, from: number): number {
  let depth = 1;
  for (let i = from; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

/** `a, b{decl}` → `html.dark a, html.dark b{decl}`, for every flat rule in a block body. */
function scopeRules(body: string): string {
  return body.replace(/([^{}]+)\{([^{}]*)\}/g, (_, selectors: string, decls: string) => {
    const scoped = selectors
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "")
      .map((s) => `${SCOPE} ${s.startsWith(".d2-") ? s : `.d2-svg ${s}`}`)
      .join(",");
    return `${scoped}{${decls}}`;
  });
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** One `html.dark` rule per (role, literal hex colour) whose light value would not read on dark. */
function literalColorRules(svg: string): string {
  const seen = new Map<string, string>();
  let inMarker = false;
  for (const tag of svg.matchAll(/<(\/?)([a-zA-Z]+)\b([^>]*)>/g)) {
    const [, closing, name, attrs] = tag as unknown as [string, string, string, string];
    if (name === "marker") {
      inMarker = closing === "" && !attrs.trimEnd().endsWith("/");
      continue;
    }
    if (closing !== "") continue;
    for (const attr of attrs.matchAll(/\b(fill|stroke)="([^"]*)"/g)) {
      const [, prop, value] = attr as unknown as [string, "fill" | "stroke", string];
      if (!HEX.test(value)) continue;
      const role: Role =
        prop === "stroke" ? "stroke" : inMarker ? "arrow" : name === "text" || name === "tspan" ? "text" : "fill";
      const key = `${role}\u0000${value}`;
      if (seen.has(key)) continue;
      const mapped = darkColor(value, role);
      seen.set(key, mapped == null ? "" : ruleFor(role, value, mapped));
    }
  }
  // Generic shape-fill rules first: the text and arrowhead rules match the same attribute with a
  // more specific selector, and must win where both apply.
  const rules = [...seen.entries()].filter(([, rule]) => rule !== "");
  rules.sort(([a], [b]) => Number(a.startsWith("fill\u0000") ? 0 : 1) - Number(b.startsWith("fill\u0000") ? 0 : 1));
  return rules.map(([, rule]) => rule).join("");
}

function ruleFor(role: Role, value: string, mapped: string): string {
  const base = `${SCOPE} .d2-svg`;
  switch (role) {
    case "fill":
      return `${base} [fill="${value}"]{fill:${mapped}}`;
    case "text":
      return `${base} :is(text,tspan)[fill="${value}"]{fill:${mapped}}`;
    case "arrow":
      return `${base} marker [fill="${value}"]{fill:${mapped}}`;
    case "stroke":
      return `${base} [stroke="${value}"]{stroke:${mapped}}`;
  }
}

/**
 * The dark-mode stand-in for one authored colour, or null when the light value already reads on
 * the dark card. Hue is kept throughout, so a green group stays green and a red warning stays red.
 */
export function darkColor(hex: string, role: Role): string | null {
  const rgba = parseHex(hex);
  if (rgba == null) return null;
  const [h, s, l] = rgbToHsl(rgba[0], rgba[1], rgba[2]);
  let next: [number, number, number];
  if (role === "fill") {
    // A pastel fill (#dcfce7, #f3f4f6, white) becomes a deep tint just above the Dark Mauve
    // canvas (#1E1E2E, L≈15%). Saturation is capped so a pastel does not turn neon.
    if (l <= 0.55) return null;
    next = [h, Math.min(s, 0.4), 0.16 + (1 - l) * 0.5];
  } else if (role === "text") {
    // Dark ink becomes light ink, darker-in → brighter-out: #0f172a → ~88% L, the slate an
    // author used to fade a label (#64748b) → ~72% L. Both clear the canvas comfortably.
    if (l >= 0.6) return null;
    next = [h, s, 0.93 - 0.45 * l];
  } else {
    // Lines and arrowheads: dark strokes lift to 65–85% L, so a faded grey arrow stays visible.
    if (l >= 0.6) return null;
    next = [h, s, 0.85 - 0.35 * l];
  }
  return toHex(hslToRgb(...next), rgba[3]);
}

function parseHex(hex: string): [number, number, number, number] | null {
  if (!HEX.test(hex)) return null;
  let digits = hex.slice(1);
  if (digits.length <= 4) digits = [...digits].map((d) => d + d).join("");
  const n = (i: number) => parseInt(digits.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), digits.length === 8 ? n(6) : 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l].map((v) => Math.round(v * 255)) as [number, number, number];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)].map((v) => Math.round(v * 255)) as [
    number,
    number,
    number,
  ];
}

function toHex([r, g, b]: [number, number, number], alpha: number): string {
  const two = (v: number) => v.toString(16).padStart(2, "0");
  return `#${two(r)}${two(g)}${two(b)}${alpha === 255 ? "" : two(alpha)}`;
}

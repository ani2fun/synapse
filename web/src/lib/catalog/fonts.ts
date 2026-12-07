// The reader's type families — the one table every surface reads: the stored-token allow-list
// (`prefs.ts`), the CSS stack `applyToHtml` publishes as `--reader-family`, and the settings
// view's picker. Adding a family is one row here.
//
// A family with a `google` spec downloads only when a reader picks it: `ensureFontLoaded` adds
// its stylesheet once. Noto Sans and JetBrains Mono need none (`layouts/Base.astro` loads both
// on every page) and Georgia is a system face. The picker previews every name in its own face
// through ONE css2 request with `&text=` — Google subsets each family to the glyphs of the
// labels, so ten previews cost a few KB rather than ten families.
//
// A static family must request only the weights it has: css2 silently drops a weight the family
// lacks (Atkinson Hyperlegible has 400 and 700 only), and answers 400 for an unknown family.

export interface ReaderFont {
  /** Stored in `reader-prefs` and stamped as `data-reader-family`. Never rename one: a saved
   *  token that stops matching degrades that reader to the default. */
  token: string;
  /** The picker's label, drawn in the face itself. */
  label: string;
  /** The CSS `font-family` value. */
  stack: string;
  /** The css2 `family=` spec, spaces unescaped. Absent when the face needs no download. */
  google?: string;
}

const SANS_FALLBACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SERIF_FALLBACK = 'Georgia, "Times New Roman", serif';
const FULL_AXES = "ital,wght@0,400;0,500;0,600;0,700;1,400;1,500;1,600;1,700";

export const READER_FONTS: readonly ReaderFont[] = [
  { token: "noto-sans", label: "Noto Sans", stack: "var(--font-read)" },
  { token: "inter", label: "Inter", stack: `"Inter", ${SANS_FALLBACK}`, google: `Inter:${FULL_AXES}` },
  {
    token: "atkinson",
    label: "Atkinson",
    stack: `"Atkinson Hyperlegible", ${SANS_FALLBACK}`,
    google: "Atkinson Hyperlegible:ital,wght@0,400;0,700;1,400;1,700",
  },
  {
    token: "plex-sans",
    label: "IBM Plex Sans",
    stack: `"IBM Plex Sans", ${SANS_FALLBACK}`,
    google: `IBM Plex Sans:${FULL_AXES}`,
  },
  { token: "literata", label: "Literata", stack: `"Literata", ${SERIF_FALLBACK}`, google: `Literata:${FULL_AXES}` },
  {
    token: "source-serif",
    label: "Source Serif",
    stack: `"Source Serif 4", ${SERIF_FALLBACK}`,
    google: `Source Serif 4:${FULL_AXES}`,
  },
  {
    token: "merriweather",
    label: "Merriweather",
    stack: `"Merriweather", ${SERIF_FALLBACK}`,
    google: `Merriweather:${FULL_AXES}`,
  },
  { token: "lora", label: "Lora", stack: `"Lora", ${SERIF_FALLBACK}`, google: `Lora:${FULL_AXES}` },
  { token: "georgia", label: "Georgia", stack: SERIF_FALLBACK },
  { token: "jetbrains-mono", label: "JetBrains Mono", stack: "var(--font-mono)" },
];

export const DEFAULT_FONT = "noto-sans";

const CSS2 = "https://fonts.googleapis.com/css2";

function fontOf(token: string): ReaderFont | undefined {
  return READER_FONTS.find((f) => f.token === token);
}

/** The `font-family` value for a token; an unknown token reads as the default's. */
export function fontStack(token: string): string {
  return (fontOf(token) ?? fontOf(DEFAULT_FONT))!.stack;
}

function familyParam(spec: string): string {
  return `family=${spec.replace(/ /g, "+")}`;
}

/** The css2 stylesheet URL for one family, or null when it needs no download. */
export function fontHref(font: ReaderFont): string | null {
  return font.google ? `${CSS2}?${familyParam(font.google)}&display=swap` : null;
}

/** ONE css2 URL drawing every downloadable family at its regular weight, subset to the
 *  characters of the picker's labels. */
export function previewHref(): string {
  const remote = READER_FONTS.filter((f) => f.google);
  const families = remote.map((f) => familyParam(f.google!.split(":")[0]));
  const glyphs = [...new Set(remote.flatMap((f) => [...f.label]))].sort().join("");
  return `${CSS2}?${families.join("&")}&text=${encodeURIComponent(glyphs)}&display=swap`;
}

function ensureStylesheet(doc: Document, id: string, href: string): void {
  if (doc.getElementById(id)) return;
  const link = doc.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = href;
  doc.head.append(link);
}

/** Add the chosen family's stylesheet once. A no-op for faces that need no download. */
export function ensureFontLoaded(token: string, doc: Document = document): void {
  const font = fontOf(token);
  const href = font ? fontHref(font) : null;
  if (font && href) ensureStylesheet(doc, `reader-font-${font.token}`, href);
}

/** Add the picker's preview stylesheet once. */
export function ensurePreviewFonts(doc: Document = document): void {
  ensureStylesheet(doc, "reader-font-preview", previewHref());
}

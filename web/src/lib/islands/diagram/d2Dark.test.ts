import { describe, expect, it } from "vitest";
import { darkColor, themeD2Svg } from "./d2Dark";

// A trimmed d2 SVG: one dark-theme media block, a pastel node with dark text, a faded label, and
// an edge whose arrowhead lives in a <marker>.
const svg =
  `<svg><svg class="d2-123 d2-svg"><style type="text/css"><![CDATA[` +
  `.d2-123 .fill-N1{fill:#0A0F25;}` +
  `@media screen and (prefers-color-scheme:dark){\n\t\t.d2-123 .fill-N1{fill:#CDD6F4;}.md{--color-fg-default:#CDD6F4;}.light-code{display:none}}` +
  `]]></style>` +
  `<rect stroke="#15803d" fill="#dcfce7" /><text fill="#0f172a">a</text>` +
  `<text fill="#64748b">faded</text><rect fill="transparent" stroke="#94a3b8" />` +
  `<marker id="m"> <polygon fill="#94a3b8" class="connection" /> </marker>` +
  `<path stroke="#6b7280" fill="none" /><mask><rect fill="white" /></mask></svg></svg>`;

describe("themeD2Svg", () => {
  const out = themeD2Svg(svg);

  it("moves d2's OS-gated dark palette under the page's html.dark toggle", () => {
    expect(out).not.toContain("prefers-color-scheme");
    expect(out).toContain("html.dark .d2-123 .fill-N1{fill:#CDD6F4;}");
    // Unscoped d2 rules are confined to d2 figures, never the whole page.
    expect(out).toContain("html.dark .d2-svg .md{");
    expect(out).toContain("html.dark .d2-svg .light-code{display:none}");
    // The light rule outside the media block is untouched.
    expect(out).toContain(".d2-123 .fill-N1{fill:#0A0F25;}");
  });

  it("darkens a pastel fill and lightens dark text, strokes and arrowheads", () => {
    expect(out).toMatch(/html\.dark \.d2-svg \[fill="#dcfce7"\]\{fill:#[0-9a-f]{6}\}/);
    expect(out).toMatch(/html\.dark \.d2-svg :is\(text,tspan\)\[fill="#0f172a"\]/);
    expect(out).toMatch(/html\.dark \.d2-svg \[stroke="#15803d"\]/);
    expect(out).toMatch(/html\.dark \.d2-svg \[stroke="#6b7280"\]/);
  });

  it("leaves colours that already read on dark, and masks, alone", () => {
    // #94a3b8 is light enough for a line, an arrowhead and text on the dark card.
    expect(out).not.toContain('[stroke="#94a3b8"]');
    expect(out).not.toContain('marker [fill="#94a3b8"]');
    expect(out).not.toContain('"white"]');
    expect(out).not.toContain('"transparent"]');
  });

  it("softens the light theme's top-level container fill, and only in light mode", () => {
    expect(out).toContain("svg.d2-svg .fill-B4{fill:#eef1ff}");
    // Placed before the dark rules, which are more specific, so Dark Mauve still wins on dark.
    expect(out.indexOf("svg.d2-svg .fill-B4")).toBeLessThan(out.indexOf("html.dark .d2-123"));
  });

  it("is idempotent", () => {
    expect(themeD2Svg(out)).toBe(out);
  });

  it("adds a style block when the figure has no dark theme", () => {
    const plain = `<svg><text fill="#0f172a">a</text></svg>`;
    expect(themeD2Svg(plain)).toContain("<style");
    expect(themeD2Svg(plain).endsWith("</svg>")).toBe(true);
  });
});

describe("darkColor", () => {
  const lightness = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return (Math.max(r!, g!, b!) + Math.min(r!, g!, b!)) / 2;
  };

  it("keeps faded text dimmer than primary text, and both readable", () => {
    const primary = lightness(darkColor("#0f172a", "text")!);
    const faded = lightness(darkColor("#64748b", "text")!);
    expect(primary).toBeGreaterThan(faded);
    expect(faded).toBeGreaterThan(0.65);
  });

  it("turns a pastel fill into a dark tint and leaves a saturated fill", () => {
    expect(lightness(darkColor("#dcfce7", "fill")!)).toBeLessThan(0.25);
    expect(darkColor("#1d4ed8", "fill")).toBeNull();
  });

  it("lifts a dark arrow to a visible line", () => {
    expect(lightness(darkColor("#6b7280", "arrow")!)).toBeGreaterThan(0.6);
  });

  it("keeps an alpha channel", () => {
    expect(darkColor("#0f172a80", "text")).toMatch(/^#[0-9a-f]{6}80$/);
  });
});

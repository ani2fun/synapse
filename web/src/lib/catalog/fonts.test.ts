// The family table's invariants and the two css2 URLs built from it.

import { describe, expect, it } from "vitest";
import { DEFAULT_FONT, READER_FONTS, fontHref, fontStack, previewHref } from "./fonts";

describe("fonts", () => {
  it("everyTokenIsUniqueAndTheDefaultIsListed", () => {
    const tokens = READER_FONTS.map((f) => f.token);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokens).toContain(DEFAULT_FONT);
  });

  it("anUnknownTokenReadsAsTheDefaultStack", () => {
    expect(fontStack("literata")).toMatch(/^"Literata", /);
    expect(fontStack("nope")).toBe(fontStack(DEFAULT_FONT));
  });

  it("aDownloadableFamilyBuildsOneCss2UrlWithPlusForSpaces", () => {
    const plex = READER_FONTS.find((f) => f.token === "plex-sans")!;
    const href = fontHref(plex)!;
    expect(href.startsWith("https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:")).toBe(true);
    expect(href.endsWith("&display=swap")).toBe(true);
    expect(href).not.toContain(" ");
  });

  it("aFaceThatNeedsNoDownloadBuildsNoUrl", () => {
    for (const token of ["noto-sans", "georgia", "jetbrains-mono"]) {
      expect(fontHref(READER_FONTS.find((f) => f.token === token)!)).toBeNull();
    }
  });

  it("thePreviewUrlCarriesEveryDownloadableFamilyAndEveryLabelGlyph", () => {
    const href = previewHref();
    const url = new URL(href);
    const families = url.searchParams.getAll("family");
    const remote = READER_FONTS.filter((f) => f.google);
    expect(families).toEqual(remote.map((f) => f.google!.split(":")[0]));
    // At regular weight only: the preview draws each label once, upright.
    expect(families.every((f) => !f.includes(":"))).toBe(true);
    const text = url.searchParams.get("text")!;
    for (const f of remote) for (const ch of f.label) expect(text).toContain(ch);
    expect(url.searchParams.get("display")).toBe("swap");
  });
});

// The round trip, per-field degradation on a malformed stored string, the 4-part string stored
// before the Scrolling preference existed, and the named sizes, leadings, widths and generic
// families stored before the sliders and the family list existed.

import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS, LEADING, SIZE, WIDTH, clampTo, parse, serialize } from "./prefs";

describe("prefs", () => {
  it("roundTripsAndDegradesPerField", () => {
    const prefs = { size: 21, leading: 1.85, family: "literata", width: 52, scroll: "smooth", spoken: "underline" };
    const stored = serialize(prefs);
    expect(stored).toBe("21|1.85|literata|52|smooth|underline");
    expect(parse(stored)).toEqual(prefs);

    // One bad token degrades ONLY that field.
    const mixed = parse("21|banana|literata|52|smooth");
    expect(mixed.size).toBe(21);
    expect(mixed.leading).toBe(LEADING.fallback);
    expect(mixed.family).toBe("literata");
    expect(mixed.width).toBe(52);
    expect(mixed.scroll).toBe("smooth");
    expect(parse("21|1.85|literata|52|banana").scroll).toBe("instant");
    expect(parse("21|1.85|literata|52|smooth|banana")).toMatchObject({ scroll: "smooth", spoken: "highlight" });
    // Saved before Spoken text existed: five choices kept, the sixth at its default.
    expect(parse("21|1.85|literata|52|smooth")).toMatchObject({ width: 52, scroll: "smooth", spoken: "highlight" });
    expect(parse("21|1.85|comic-sans|52|smooth").family).toBe("noto-sans");
    expect(parse("21|1.85|literata|wider|smooth").width).toBe(WIDTH.fallback);
  });

  it("aFourPartStringKeepsItsChoicesAndScrollsInstantly", () => {
    // Every reader who saved a preference before Scrolling existed holds this shape.
    expect(parse("lg|tight|mono|wide")).toEqual({
      size: 20,
      leading: 1.5,
      family: "jetbrains-mono",
      width: 60,
      scroll: "instant",
      spoken: "highlight",
    });
  });

  it("theNamedValuesMapOntoTheValuesTheyUsedToMean", () => {
    expect(parse("sm|tight|serif|narrow|instant")).toMatchObject({
      size: 16,
      leading: 1.5,
      family: "georgia",
      width: 38,
    });
    expect(parse("md|normal|sans|standard|instant")).toEqual(DEFAULT_PREFS);
    expect(parse("lg|loose|mono|wide|instant")).toMatchObject({
      size: 20,
      leading: 1.95,
      family: "jetbrains-mono",
      width: 60,
    });
  });

  it("aValueOutsideItsSliderIsHeldInsideIt", () => {
    expect(parse("40|9|inter|200|instant")).toMatchObject({ size: SIZE.max, leading: LEADING.max, width: WIDTH.max });
    expect(parse("3|0.5|inter|10|instant")).toMatchObject({ size: SIZE.min, leading: LEADING.min, width: WIDTH.min });
    expect(clampTo(SIZE, Number.POSITIVE_INFINITY)).toBe(SIZE.max);
  });

  it("aValueBetweenStepsSnapsToTheNearestWithoutAFloatTail", () => {
    expect(parse("17.6|1.7|inter|46|instant").size).toBe(18);
    expect(parse("18|1.93|inter|46|instant").leading).toBe(1.95);
    expect(parse("18|1.7|inter|45.4|instant").width).toBe(45);
    // Every leading step is a short decimal, never 1.9500000000000002.
    for (let i = 0; i <= 18; i += 1) {
      const lh = clampTo(LEADING, LEADING.min + i * LEADING.step);
      expect(String(lh).length).toBeLessThanOrEqual(4);
    }
  });

  it("aValueThatIsNotANumberIsTheDefault", () => {
    for (const junk of ["", "big", "-5", "1e3", "18px", "constructor", "NaN"]) {
      expect(parse(`${junk}|${junk}|inter|${junk}|instant`)).toMatchObject({
        size: SIZE.fallback,
        leading: LEADING.fallback,
        width: WIDTH.fallback,
      });
    }
  });

  it("absentOrMalformedStorageIsTheDefault", () => {
    expect(parse(null)).toEqual(DEFAULT_PREFS);
    expect(parse("")).toEqual(DEFAULT_PREFS);
    expect(parse("only|three|parts")).toEqual(DEFAULT_PREFS);
    expect(parse("way|too|many|parts|here|now")).toEqual(DEFAULT_PREFS);
  });
});

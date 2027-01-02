// The stored pointer style: only an exact `ring` turns the drawn pointer on.

import { describe, expect, it } from "vitest";
import { POINTERS, parsePointer } from "./pointer";

describe("parsePointer", () => {
  it("readsBackEveryStyleTheSettingOffers", () => {
    for (const [token] of POINTERS) expect(parsePointer(token)).toBe(token);
  });

  it("fallsBackToTheSystemCursor", () => {
    for (const stored of [null, "", "Ring", "ring ", "constructor"]) expect(parsePointer(stored)).toBe("normal");
  });
});

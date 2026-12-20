import { describe, expect, it } from "vitest";

import { offerFor } from "./draft";

const page = { source: "# The page now", fingerprint: "v2" };
const draft = (source: string, baseFingerprint: string) => ({ source, baseFingerprint, savedAt: 1 });

describe("offerFor", () => {
  it("offers a draft of the page as it still reads", () => {
    const mine = draft("# The page now\n\nand my line", "v2");
    expect(offerFor(mine, page)).toEqual({ draft: mine, moved: false });
  });

  it("keeps a draft of a page that has moved on, and says so", () => {
    const mine = draft("# The page then\n\nand my line", "v1");
    expect(offerFor(mine, page)).toEqual({ draft: mine, moved: true });
  });

  it("offers nothing when there is nothing to give back", () => {
    expect(offerFor(null, page)).toBeNull();
    expect(offerFor(draft(page.source, "v1"), page)).toBeNull();
  });
});

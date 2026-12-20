import { describe, expect, it } from "vitest";

import type { TestSpec } from "../../lib/execution/judge";
import { TestsState } from "./state";

const AUTHORED: TestSpec = {
  args: [{ id: "n", label: "N", type: "int" }],
  cases: [{ args: { n: "1" }, expected: "1" }],
};

describe("TestsState.replace", () => {
  it("shows the reader's saved suite, with the case they left on and no verdicts of the old one", () => {
    const tests = new TestsState(AUTHORED);
    tests.recordVerdict(0, "Accepted");
    tests.replace({ ...AUTHORED, cases: [...AUTHORED.cases, { args: { n: "42" }, expected: null }] }, 1);
    expect(tests.spec.get().cases).toHaveLength(2);
    expect(tests.activeCase.get()).toBe(1);
    expect(tests.values.get()).toEqual({ n: "42" });
    expect(tests.verdicts.get().size).toBe(0);
  });
});

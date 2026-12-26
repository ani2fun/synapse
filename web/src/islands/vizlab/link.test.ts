import { beforeEach, describe, expect, it, vi } from "vitest";

import { encodeShare } from "../codelab/share";
import { claimTrace, decodeLink, encodeLink, traceOnArrival, vizHref } from "./link";

const PYTHON = { language: "python", source: "print(1)\n" };
const JAVA = {
  language: "java",
  source: "public class Main {\n    public static void main(String[] args) {}\n}\n",
};
const CPP = { language: "cpp", source: "int main() { return 0; }\n" };

const hashOf = (href: string | null) => href!.slice(href!.indexOf("#"));

describe("a listing's link into the lab", () => {
  it("opens on the tab that was on screen and carries the other language along", async () => {
    const href = await vizHref([PYTHON, JAVA, CPP], 1, "3\n");
    expect(href).toMatch(/^\/viz#s=/);
    expect(await decodeLink(hashOf(href))).toEqual({ programs: [JAVA, PYTHON], stdin: "3\n" });
  });

  it("folds a fence's spelling of the language onto the lab's", async () => {
    const href = await vizHref([{ language: "py", source: "print(1)\n" }], 0, "");
    expect((await decodeLink(hashOf(href)))?.programs).toEqual([PYTHON]);
  });

  it("offers nothing for code the tracer cannot follow", async () => {
    expect(await vizHref([PYTHON, JAVA, CPP], 2, "")).toBeNull();
    // One method on its own is not a program, whatever sits in the next tab.
    const method = { language: "java", source: "int twice(int n) { return 2 * n; }\n" };
    expect(await vizHref([method, PYTHON], 0, "")).toBeNull();
    expect((await decodeLink(hashOf(await vizHref([PYTHON, method], 0, ""))))?.programs).toEqual([PYTHON]);
    expect(await vizHref([], 0, "")).toBeNull();
  });
});

describe("opening a link", () => {
  it("keeps a program that has lost its main: the reader may be half way through an edit", async () => {
    const edited = { programs: [{ language: "java", source: "class Main {}\n" }], stdin: "" };
    expect(await decodeLink(await encodeLink(edited))).toEqual(edited);
  });

  it("opens the code lab's own links, on the tab they name", async () => {
    const hash = await encodeShare({
      tabs: [CPP, PYTHON, JAVA].map((program) => ({ name: "x", ...program })),
      active: 2,
      stdin: "a\n",
    });
    expect(await decodeLink(hash)).toEqual({ programs: [JAVA, PYTHON], stdin: "a\n" });
  });

  it("answers null when there is nothing to open", async () => {
    const cppOnly = await encodeShare({ tabs: [{ name: "x", ...CPP }], active: 0, stdin: "" });
    expect(await decodeLink(cppOnly)).toBeNull();
    expect(await decodeLink("")).toBeNull();
    expect(await decodeLink("#s=damaged")).toBeNull();
  });
});

describe("tracing on arrival", () => {
  beforeEach(() => {
    const held = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    });
    vi.stubGlobal("window", { localStorage });
  });

  it("happens once, and only for the link the button opened", () => {
    // A link somebody else wrote: nothing in this browser asked for it.
    expect(claimTrace("#s=theirs")).toBe(false);
    traceOnArrival("#s=ours");
    expect(claimTrace("#s=theirs")).toBe(false);
    expect(claimTrace("#s=ours")).toBe(true);
    // A reload of the same address.
    expect(claimTrace("#s=ours")).toBe(false);
  });

  it("never happens on an ordinary visit", () => {
    traceOnArrival("");
    expect(claimTrace("")).toBe(false);
  });
});

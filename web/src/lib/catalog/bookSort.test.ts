// The dashboard table's sort: the click cycle and the order each column puts rows in.

import { describe, expect, it } from "vitest";
import { compareRows, formatSort, nextSort, parseSort, sortLabel, type RowFacts, type Sort } from "./bookSort";

const row = (title: string, chapters: number, lessons: number, isPrivate = false): RowFacts => ({
  title,
  chapters,
  lessons,
  private: isPrivate,
});

const java = row("Java", 8, 51);
const dsa = row("DSA", 7, 107);
const french = row("learn French", 40, 402, true);
const sql = row("SQL", 8, 50, true);

function order(sort: Sort, rows = [java, dsa, french, sql]): string[] {
  return [...rows].sort((a, b) => compareRows(a, b, sort)).map((facts) => facts.title);
}

describe("nextSort", () => {
  it("startsEachColumnAtItsNaturalOrder", () => {
    expect(nextSort(null, "title")).toEqual({ key: "title", dir: "asc" });
    expect(nextSort(null, "lessons")).toEqual({ key: "lessons", dir: "desc" });
    expect(nextSort(null, "private")).toEqual({ key: "private", dir: "asc" });
  });

  it("reversesThenClears", () => {
    const first = nextSort(null, "chapters");
    const second = nextSort(first, "chapters");
    expect(second).toEqual({ key: "chapters", dir: "asc" });
    expect(nextSort(second, "chapters")).toBeNull();
  });

  it("restartsWhenTheColumnChanges", () => {
    expect(nextSort({ key: "title", dir: "desc" }, "lessons")).toEqual({ key: "lessons", dir: "desc" });
  });
});

describe("compareRows", () => {
  it("sortsTitlesIgnoringCase", () => {
    expect(order({ key: "title", dir: "asc" })).toEqual(["DSA", "Java", "learn French", "SQL"]);
    expect(order({ key: "title", dir: "desc" })).toEqual(["SQL", "learn French", "Java", "DSA"]);
  });

  it("sortsTitlesWithNumbersByValue", () => {
    const parts = [row("Part 10", 1, 1), row("Part 2", 1, 1)];
    expect(order({ key: "title", dir: "asc" }, parts)).toEqual(["Part 2", "Part 10"]);
  });

  it("breaksCountTiesByTitleWhicheverWayTheColumnRuns", () => {
    expect(order({ key: "chapters", dir: "desc" })).toEqual(["learn French", "Java", "SQL", "DSA"]);
    expect(order({ key: "chapters", dir: "asc" })).toEqual(["DSA", "Java", "SQL", "learn French"]);
  });

  it("putsPrivateBooksFirstThenPublicOnes", () => {
    expect(order({ key: "private", dir: "asc" })).toEqual(["learn French", "SQL", "DSA", "Java"]);
    expect(order({ key: "private", dir: "desc" })).toEqual(["DSA", "Java", "learn French", "SQL"]);
  });
});

describe("parseSort", () => {
  it("roundTripsEverySort", () => {
    for (const key of ["title", "chapters", "lessons", "private"] as const) {
      for (const dir of ["asc", "desc"] as const) expect(parseSort(formatSort({ key, dir }))).toEqual({ key, dir });
    }
  });

  it("readsAnythingElseAsNoSort", () => {
    for (const raw of [null, "", "title", "about:asc", "title:up", "title:asc:x"]) expect(parseSort(raw)).toBeNull();
  });
});

describe("sortLabel", () => {
  it("namesTheOrderInWords", () => {
    expect(sortLabel({ key: "title", dir: "asc" })).toBe("A to Z");
    expect(sortLabel({ key: "private", dir: "asc" })).toBe("private books first");
  });
});

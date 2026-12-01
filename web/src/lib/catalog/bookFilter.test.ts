// The dashboard search box's pure half: what a card carries, and which cards a query keeps.

import { describe, expect, it } from "vitest";
import { bookMatches, bookTerms } from "./bookFilter";

const dsa = bookTerms({
  title: "DSA",
  description: "Data structures and algorithms, from arrays to graphs.",
  tags: ["Interview", "Algorithms"],
});

describe("bookTerms", () => {
  it("joinsTitleDescriptionAndTagsLowerCased", () => {
    expect(dsa).toBe("dsa data structures and algorithms, from arrays to graphs. interview algorithms");
  });

  it("skipsAnEmptyDescription", () => {
    expect(bookTerms({ title: "Java", description: "", tags: [] })).toBe("java");
  });
});

describe("bookMatches", () => {
  it("keepsEveryBookForAnEmptyQuery", () => {
    expect(bookMatches(dsa, "")).toBe(true);
    expect(bookMatches(dsa, "   ")).toBe(true);
  });

  it("matchesTheTitleIgnoringCase", () => {
    expect(bookMatches(dsa, "DsA")).toBe(true);
  });

  it("matchesTheDescriptionAndTags", () => {
    expect(bookMatches(dsa, "graphs")).toBe(true);
    expect(bookMatches(dsa, "interview")).toBe(true);
  });

  it("dropsABookTheQueryDoesNotDescribe", () => {
    expect(bookMatches(dsa, "kubernetes")).toBe(false);
  });

  it("needsEveryWordInAnyOrder", () => {
    expect(bookMatches(dsa, "graphs  algorithms")).toBe(true);
    expect(bookMatches(dsa, "graphs kubernetes")).toBe(false);
  });

  it("ignoresAccentsOnEitherSide", () => {
    const french = bookTerms({ title: "Learn Français", description: "", tags: [] });
    expect(bookMatches(french, "francais")).toBe(true);
    expect(bookMatches(bookTerms({ title: "Learn Francais", description: "", tags: [] }), "FRANÇAIS")).toBe(true);
  });
});

// The dashboard's book row: the few-word blurb, and the one template both card builders render.

import { describe, expect, it } from "vitest";
import { blurbOf, bookRowHtml } from "./bookRow";
import type { components } from "../api/schema.gen";

type Book = components["schemas"]["BookDto"];

function book(overrides: Partial<Book> = {}): Book {
  return {
    kind: "book",
    slug: "dsa",
    categoryPath: [],
    title: "DSA",
    description: "Data structures and algorithms, from arrays to graphs.",
    tags: [],
    entries: [
      {
        kind: "chapter",
        slug: "arrays",
        title: "Arrays",
        entries: [{ kind: "lesson", slug: "intro", title: "Intro", path: "dsa/arrays/intro" }],
      },
    ],
    ...overrides,
  } as unknown as Book;
}

describe("blurbOf", () => {
  it("cutsAtTheFirstClauseBreak", () => {
    expect(blurbOf("Rewritten after studying it: first-principles explanations.")).toBe(
      "Rewritten after studying it…",
    );
  });

  it("capsALongClauseAtFourWords", () => {
    expect(blurbOf("A beginner-to-advanced French course in 40 lessons")).toBe("A beginner-to-advanced French course…");
  });

  it("keepsAShortDescriptionWhole", () => {
    expect(blurbOf("Java, briefly")).toBe("Java…");
    expect(blurbOf("Java guide")).toBe("Java guide");
  });

  it("isEmptyForNoDescription", () => {
    expect(blurbOf("   ")).toBe("");
  });
});

describe("bookRowHtml", () => {
  it("linksTheWholeRowToTheFirstLesson", () => {
    const html = bookRowHtml(book());
    expect(html.startsWith('<a class="lib-row"')).toBe(true);
    expect(html).toContain('href="/synapse/dsa/arrays/intro"');
    expect(html).toContain('data-book-slug="dsa"');
  });

  it("carriesTheWholeDescriptionInTheTooltip", () => {
    const html = bookRowHtml(book());
    expect(html).toContain('<span class="lib-row__tip" role="tooltip">Data structures and algorithms, from arrays to graphs.</span>');
    expect(html).toContain('aria-hidden="true">Data structures and algorithms…</span>');
  });

  it("locksOnlyAPrivateBook", () => {
    expect(bookRowHtml(book())).not.toContain("Private");
    expect(bookRowHtml(book())).not.toContain("data-private");
    const locked = bookRowHtml(book({ private: true } as Partial<Book>));
    expect(locked).toContain('<span class="lib-sr">Private</span>');
    expect(locked).toContain(" data-private href=");
  });

  it("stampsTheCountsTheSortReads", () => {
    expect(bookRowHtml(book())).toContain('data-chapters="1" data-lessons="1"');
  });

  it("opensWithAnEmptyIndexCell", () => {
    expect(bookRowHtml(book())).toContain('"><span class="lib-row__index" aria-hidden="true"></span><span class="lib-row__title">');
  });

  it("escapesEveryValue", () => {
    const html = bookRowHtml(book({ title: '<b>"x"</b>' }));
    expect(html).toContain("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("rendersAnInertRowForABookWithNoLesson", () => {
    const html = bookRowHtml(book({ entries: [] }));
    expect(html.startsWith('<div class="lib-row lib-row--empty"')).toBe(true);
  });
});

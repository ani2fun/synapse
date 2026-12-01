// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD BOOK FILTER — which book cards a search box query keeps.
// ─────────────────────────────────────────────────────────────────────────────
//
// Pure, so the rule is unit-tested: the book row template (`bookRow.ts`) stamps `bookTerms` onto
// every row as `data-book-terms`, and the search box asks `bookMatches` of each row's stamp.
// Nothing here touches the DOM.

import type { components } from "../api/schema.gen";

type Book = components["schemas"]["BookDto"];

/** Everything a reader might type to find a book — title, description and tags — in one
 *  lower-cased string, so a row carries its whole searchable text in one attribute. */
export function bookTerms(book: Pick<Book, "title" | "description" | "tags">): string {
  return [book.title, book.description, ...book.tags]
    .filter((part) => part !== "")
    .join(" ")
    .toLowerCase();
}

/** Lower-cased with accents dropped, so "francais" finds "Français". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Whether a row whose `bookTerms` are `terms` survives the search box holding `query`. Every
 *  word of the query must appear somewhere in the terms, in any order — "graphs algorithms" finds
 *  a book that says "algorithms … graphs". An empty (or all-whitespace) query keeps every row. */
export function bookMatches(terms: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return true;
  const haystack = fold(terms);
  return words.every((word) => haystack.includes(word));
}

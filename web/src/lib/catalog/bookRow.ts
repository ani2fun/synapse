// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD BOOK ROW — one book as one row of the dashboard's book table.
// ─────────────────────────────────────────────────────────────────────────────
//
// Columns: row number · title · a few-word blurb (the whole description in a tooltip on hover or focus) ·
// chapters · lessons · a lock when the book is private. The whole row is the link to the book's
// first lesson. ONE template, two callers: `BookRow.astro` renders it for the public books at SSR,
// and `islands/library.ts` renders it for the private books it adds after sign-in — so the two
// can never describe a book differently. Pure: a string in, a string out, every value escaped.

import { bookTerms } from "./bookFilter";
import { chapterCount, firstLessonPath, lessonCount } from "./tree";
import type { components } from "../api/schema.gen";

type Book = components["schemas"]["BookDto"];

/** How many words of the description the row shows before the tooltip takes over. */
export const BLURB_WORDS = 4;

/** The description's opening, cut at its first clause break (`,` `.` `:` `;` `—`) and at most
 *  `words` words long, with `…` whenever anything was left out. Empty in, empty out. */
export function blurbOf(description: string, words = BLURB_WORDS): string {
  const text = description.trim();
  if (text === "") return "";
  const clause = text.split(/[,.:;—]|\s-\s/)[0].trim();
  const kept = clause.split(/\s+/).filter((word) => word !== "").slice(0, words);
  const blurb = kept.join(" ");
  return blurb.length < text.length ? `${blurb}…` : blurb;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const LOCK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

/** The row's HTML. A book with no lesson yet renders as an inert, dimmed row instead of a link. */
export function bookRowHtml(book: Book): string {
  const path = firstLessonPath(book);
  const chapters = chapterCount(book);
  const lessons = lessonCount(book);
  const blurb = blurbOf(book.description);
  // The counts and the private mark ride as attributes too, so the table's sort reads numbers
  // rather than parsing cell text.
  const attrs =
    `class="lib-row${path ? "" : " lib-row--empty"}" data-book-slug="${escapeHtml(book.slug)}" ` +
    `data-book-terms="${escapeHtml(bookTerms(book))}" data-chapters="${chapters}" data-lessons="${lessons}"` +
    (book.private === true ? " data-private" : "");
  // The visible blurb is hidden from screen readers and the tooltip is not, so a row reads its
  // whole description once rather than its opening words and then the rest.
  const about = book.description
    ? `<span class="lib-row__about"><span class="lib-row__blurb" aria-hidden="true">${escapeHtml(blurb)}</span>` +
      `<span class="lib-row__tip" role="tooltip">${escapeHtml(book.description)}</span></span>`
    : '<span class="lib-row__about"></span>';
  // The index cell is empty: CSS counts the rows on screen into it, so it renumbers itself
  // after every search and sort.
  const cells =
    '<span class="lib-row__index" aria-hidden="true"></span>' +
    `<span class="lib-row__title"><span class="lib-row__name">${escapeHtml(book.title)}</span></span>` +
    about +
    `<span class="lib-row__num">${chapters}<span class="lib-sr"> ${chapters === 1 ? "chapter" : "chapters"}</span></span>` +
    `<span class="lib-row__num">${lessons}<span class="lib-sr"> ${lessons === 1 ? "lesson" : "lessons"}</span></span>` +
    `<span class="lib-row__lock">${book.private === true ? `${LOCK_SVG}<span class="lib-sr">Private</span>` : ""}</span>`;
  return path ? `<a ${attrs} href="/synapse/${escapeHtml(path)}">${cells}</a>` : `<div ${attrs}>${cells}</div>`;
}

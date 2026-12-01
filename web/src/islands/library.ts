import * as log from "../lib/log";
// The Dashboard's post-hydration chrome. Vanilla TS, no framework — the SSR page is plain HTML
// and reading progress is a browser-only concern (`localStorage` has no SSR equivalent), so there
// is nothing here for a component framework to hydrate INTO; this script just mutates the DOM
// Astro already rendered.
//
// Six jobs:
//   (a) inject a progress bar + pct beside each book row's title (`.lib-row__progress` / `--all`),
//   (b) render the `.lib-continue` "pick up where you left off" card above the search box,
//   (c) the search box: hide every row whose `data-book-terms` the query does not match
//       (lib/catalog/bookFilter.ts), a category band whose rows are all hidden, and say so
//       when nothing is left,
//   (d) once the session settles, the books served to THIS reader alone. The page is rendered
//       from an anonymous index and a private book is absent from it for everyone; the index
//       fetched with the bearer carries the ones the reader is listed for, marked `private`, and
//       they are added as their own group at the top of the table,
//   (e) the same books on the sidebar's browse face, through `reader/privateShelf` — imported
//       only for a signed-in reader (or to take a shelf down on sign-out), as on a lesson page, and
//   (f) the sortable column labels: a sort flattens the table into one list in the order
//       lib/catalog/bookSort.ts gives, and clearing it puts every row back in its band. The
//       choice is remembered in `localStorage`, so the table opens the way it was left.
//
// ISLAND-PROPS PATTERN CHOSEN HERE: index.astro embeds the SAME `SynapseIndexDto` it already
// fetched for SSR as a `<script type="application/json" id="library-index-data">` blob
// (`<` escaped to `<` so a title containing "</script" can't break the tag out early).
// This island parses that blob ONCE and re-uses the PURE `tree.ts`/`progress.ts` helpers the
// SSR page already computed with — no second network round trip, and no duplicated
// flatten/lookup logic living twice in two languages of client code. Each card carries
// `data-book-slug` (see lib/catalog/bookRow.ts) so this script can re-resolve a book without
// re-walking the whole catalog tree per card; the continue card resolves its book through
// `bookOf` the same way.
import * as storage from "../lib/storage";
import * as api from "../lib/api/client";
import { AUTH_CHANGED, isAuthed } from "./workbench/contracts";
import { bookMatches } from "../lib/catalog/bookFilter";
import { bookRowHtml } from "../lib/catalog/bookRow";
import { compareRows, firstSort, formatSort, nextSort, parseSort, sortLabel, type RowFacts, type Sort, type SortKey } from "../lib/catalog/bookSort";
import { completedCount, parse as parseDone } from "../lib/catalog/progress";
import { allBooksOf, bookOf, findBook, readingOrder } from "../lib/catalog/tree";
import type { SynapseIndex } from "../lib/api/client";

function readIndex(): SynapseIndex | null {
  const el = document.getElementById("library-index-data");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as SynapseIndex;
  } catch {
    return null;
  }
}

/** (a) A row's progress bar + pct — shown only once there is something to report, so an untouched
 *  library stays exactly as SSR rendered it. */
function injectProgressChips(index: SynapseIndex, done: Set<string>): void {
  if (done.size > 0) log.debug(`library: injecting progress chips (${done.size} finished lessons)`);
  for (const row of document.querySelectorAll<HTMLElement>("#library-grid [data-book-slug]")) {
    const slug = row.dataset.bookSlug;
    if (!slug) continue;
    const book = findBook(index, slug);
    if (!book) continue;
    const total = readingOrder(book).length;
    const count = completedCount(book, done);

    const cell = row.querySelector(".lib-row__title");
    if (!cell) continue;
    // Idempotent: a re-inject (after the signed-in server merge) replaces the device-only chip.
    cell.querySelector(".lib-row__progress")?.remove();
    if (count <= 0 || total <= 0) continue;

    const pct = Math.round((count / total) * 100);
    const chip = document.createElement("div");
    chip.className = count === total ? "lib-row__progress lib-row__progress--all" : "lib-row__progress";
    const bar = document.createElement("div");
    bar.className = "lib-row__progress-bar";
    const fill = document.createElement("div");
    fill.className = "lib-row__progress-fill";
    fill.style.setProperty("--pct", `${pct}%`);
    bar.append(fill);
    const label = document.createElement("span");
    label.className = "lib-row__progress-pct";
    label.textContent = count === total ? "Done" : `${pct}%`;
    chip.append(bar, label);
    cell.append(chip);
  }
}

/** (b) "Pick up where you left off" — renders nothing until there IS a last lesson. The
 *  title/book come from the index rather than being stored alongside the path: a stored title
 *  would go stale the moment a lesson is renamed. */
function renderContinueCard(index: SynapseIndex): void {
  const mount = document.getElementById("lib-continue-mount");
  const last = storage.get(storage.READER_LAST_KEY);
  if (last != null) log.debug(`library: resume card → ${last}`);
  if (!mount) return;
  const path = storage.get(storage.READER_LAST_KEY);
  if (!path) return;

  const segments = path.split("/").filter((segment) => segment !== "");
  const book = bookOf(index, segments);
  if (!book) return;
  const entry = readingOrder(book).find((candidate) => candidate.path === path);
  if (!entry) return;

  const a = document.createElement("a");
  a.className = "lib-continue";
  a.href = `/synapse/${path}`;

  const label = document.createElement("span");
  label.className = "lib-continue__label";
  label.textContent = "Pick up where you left off";

  const title = document.createElement("span");
  title.className = "lib-continue__title";
  title.textContent = entry.lesson.title;

  const bookLine = document.createElement("span");
  bookLine.className = "lib-continue__book";
  bookLine.textContent = book.title;

  a.append(label, title, bookLine);
  mount.replaceChildren(a);
}

const SEARCH_ID = "lib-search";

/** (c) Show only the rows the search box's query matches. Re-run after anything adds rows, so a
 *  private book that arrives mid-search obeys the query already typed. */
function applySearch(): void {
  const input = document.getElementById(SEARCH_ID) as HTMLInputElement | null;
  const grid = document.getElementById("library-grid");
  if (!input || !grid) return;
  const query = input.value;
  let shown = 0;
  for (const row of grid.querySelectorAll<HTMLElement>("[data-book-terms]")) {
    const keep = bookMatches(row.dataset.bookTerms ?? "", query);
    row.hidden = !keep;
    if (keep) shown += 1;
  }
  for (const group of grid.querySelectorAll<HTMLElement>(".lib-group")) {
    group.hidden = group.querySelector("[data-book-terms]:not([hidden])") === null;
  }
  const empty = document.getElementById("lib-search-empty");
  if (empty) empty.hidden = shown > 0;
  // Column labels over no rows at all would head an empty table.
  const head = grid.querySelector<HTMLElement>(".lib-table__head");
  if (head) head.hidden = shown === 0;
  log.debug(`library: search "${query}" keeps ${shown} book(s)`);
}

function wireSearch(): void {
  const input = document.getElementById(SEARCH_ID) as HTMLInputElement | null;
  if (!input) return;
  input.addEventListener("input", applySearch);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || input.value === "") return;
    input.value = "";
    applySearch();
  });
  // A query the browser restored on back/forward is already in the box before this runs.
  if (input.value !== "") applySearch();
}

// ── (f) SORT ────────────────────────────────────────────────────────────────

const SORTED_ID = "lib-sorted";
let sort: Sort | null = null;
/** Each moved row's place in the authored table, held by an empty comment left where the row
 *  stood — clearing the sort swaps each row back over its own marker, so a row returns to its
 *  exact band and position without any record of what that position was. */
const homes = new Map<HTMLElement, Comment>();

function rowFacts(row: HTMLElement): RowFacts {
  return {
    title: row.querySelector(".lib-row__name")?.textContent ?? "",
    chapters: Number(row.dataset.chapters ?? 0),
    lessons: Number(row.dataset.lessons ?? 0),
    private: row.hasAttribute("data-private"),
  };
}

/** Put the rows in the current sort's order, or back where the page authored them. Moving the
 *  rows themselves, rather than restyling their order, keeps the tab order and the # column
 *  (a CSS counter, which counts in document order) agreeing with what the reader sees. A band
 *  left with no rows hides through `applySearch`, which this always ends with. */
function applySort(): void {
  const table = document.querySelector<HTMLElement>("#library-grid > .lib-table");
  if (!table) return;
  if (sort === null) {
    for (const [row, mark] of homes) mark.replaceWith(row);
    homes.clear();
    document.getElementById(SORTED_ID)?.remove();
  } else {
    for (const row of table.querySelectorAll<HTMLElement>(".lib-row")) {
      if (homes.has(row)) continue;
      const mark = document.createComment("");
      row.before(mark);
      homes.set(row, mark);
    }
    let list = document.getElementById(SORTED_ID);
    if (!list) {
      list = document.createElement("div");
      list.id = SORTED_ID;
      list.className = "lib-rows";
      table.prepend(list);
    }
    const current = sort;
    const rows = [...homes.keys()].map((row) => ({ row, facts: rowFacts(row) }));
    rows.sort((a, b) => compareRows(a.facts, b.facts, current));
    list.append(...rows.map(({ row }) => row));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("#library-grid [data-sort-key]")) {
    const key = button.dataset.sortKey as SortKey;
    const active = sort?.key === key ? sort : null;
    if (active) button.dataset.dir = active.dir;
    else delete button.dataset.dir;
    // What the column does now, or what a click on it would do.
    const state = button.querySelector("[data-sort-state]");
    if (state) state.textContent = active ? `, sorted ${sortLabel(active)}` : `, sort ${sortLabel(firstSort(key))}`;
  }
  applySearch();
}

function wireSort(): void {
  sort = parseSort(storage.get(storage.LIBRARY_SORT_KEY));
  if (sort) {
    log.debug(`library: restoring sort ${formatSort(sort)}`);
    applySort();
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("#library-grid [data-sort-key]")) {
    button.addEventListener("click", () => {
      sort = nextSort(sort, button.dataset.sortKey as SortKey);
      log.debug(`library: sort → ${sort ? formatSort(sort) : "authored order"}`);
      if (sort) storage.set(storage.LIBRARY_SORT_KEY, formatSort(sort));
      else storage.remove(storage.LIBRARY_SORT_KEY);
      applySort();
    });
  }
}

/** Merge the signed-in reader's account progress into the chips (now or when auth adopts late).
 *  Anonymous → `listProgress` returns `[]`, a no-op; the device chips already showed. */
function syncChipsFromServer(index: SynapseIndex, done: Set<string>): void {
  if (!isAuthed()) return;
  void api
    .listProgress()
    .then((server) => {
      let added = false;
      for (const path of server) {
        if (!done.has(path)) {
          done.add(path);
          added = true;
        }
      }
      if (added) injectProgressChips(index, done);
    })
    .catch((error) => log.debug(`library progress sync skipped: ${error instanceof Error ? error.message : String(error)}`));
}

/** (d) The reader's private books, as one untitled group ahead of the public rows — each row's
 *  lock already says what the group has in common. Idempotent: the group is keyed, and a book
 *  already on the page (public, or added by an earlier pass) is skipped. Anonymous is a no-op —
 *  the anonymous index never carries a private book. */
function renderPrivateBooks(): void {
  if (!isAuthed()) return;
  const table = document.querySelector<HTMLElement>("#library-grid > .lib-table");
  if (!table) return;
  void api
    .fetchIndex()
    .then((index) => {
      const mine = allBooksOf(index).filter(
        (book) => book.private === true && !document.querySelector(`[data-book-slug="${book.slug}"]`),
      );
      if (mine.length === 0) return;
      let group = document.getElementById("lib-private-group");
      if (!group) {
        group = document.createElement("div");
        group.id = "lib-private-group";
        group.className = "lib-group";
        const rows = document.createElement("div");
        rows.className = "lib-rows";
        group.append(rows);
        table.prepend(group);
      }
      const rows = group.querySelector<HTMLElement>(".lib-rows");
      for (const book of mine) rows?.insertAdjacentHTML("beforeend", bookRowHtml(book));
      // A sort already chosen takes the new rows in too; with none this is just the search.
      applySort();
      log.info(`library: ${mine.length} private book(s) added for the signed-in reader`);
    })
    .catch((error) => log.debug(`library private books skipped: ${error instanceof Error ? error.message : String(error)}`));
}

/** (e) The sidebar's private shelf — imported only once a reader is signed in (or a shelf is
 *  already up and a sign-out must take it down), so an anonymous dashboard fetches nothing for it. */
function refreshShelf(): void {
  if (!isAuthed() && !document.querySelector("[data-private-shelf]")) return;
  void import("./reader/privateShelf").then((module) => module.refreshPrivateShelf());
}

function init(): void {
  wireSearch();
  wireSort();
  refreshShelf();
  window.addEventListener(AUTH_CHANGED, refreshShelf);
  const index = readIndex();
  if (!index) return;
  const done = parseDone(storage.get(storage.READER_PROGRESS_KEY));
  injectProgressChips(index, done);
  renderContinueCard(index);
  syncChipsFromServer(index, done);
  renderPrivateBooks();
  window.addEventListener(AUTH_CHANGED, () => {
    syncChipsFromServer(index, done);
    renderPrivateBooks();
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

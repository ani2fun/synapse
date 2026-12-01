// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD BOOK SORT — which order the book table's sortable columns put rows in.
// ─────────────────────────────────────────────────────────────────────────────
//
// Pure, so the rule is unit-tested: `islands/library.ts` reads each row's facts off the DOM
// (`bookRow.ts` stamps them), asks `compareRows` for the order, and moves the rows. A header
// click walks `nextSort`: the column's natural first order, then its reverse, then no sort at
// all — the authored order, category bands included. The choice persists as `key:dir`
// (`formatSort` / `parseSort`), so the table opens the way the reader last left it.

/** The columns a reader can sort by. The blurb is not one: a description has no useful order. */
export type SortKey = "title" | "chapters" | "lessons" | "private";
export type SortDir = "asc" | "desc";
export interface Sort {
  key: SortKey;
  dir: SortDir;
}

/** What a row is sorted on. */
export interface RowFacts {
  title: string;
  chapters: number;
  lessons: number;
  private: boolean;
}

/** The order a column's first click asks for: titles A to Z, the biggest books first, and the
 *  reader's own private books first — the order someone clicking that header most likely wants. */
const FIRST: Record<SortKey, SortDir> = { title: "asc", chapters: "desc", lessons: "desc", private: "asc" };

const LABELS: Record<SortKey, Record<SortDir, string>> = {
  title: { asc: "A to Z", desc: "Z to A" },
  chapters: { asc: "fewest chapters first", desc: "most chapters first" },
  lessons: { asc: "fewest lessons first", desc: "most lessons first" },
  private: { asc: "private books first", desc: "public books first" },
};

/** `key`'s first order — what a click on an unsorted column asks for. */
export function firstSort(key: SortKey): Sort {
  return { key, dir: FIRST[key] };
}

/** The sort after a click on `key`'s header: its first order, then the reverse, then none. A
 *  click on a different column starts that column at its first order. */
export function nextSort(current: Sort | null, key: SortKey): Sort | null {
  if (current?.key !== key) return firstSort(key);
  return current.dir === FIRST[key] ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : null;
}

const KEYS: readonly SortKey[] = ["title", "chapters", "lessons", "private"];

/** The stored form of a sort: `lessons:desc`. */
export function formatSort(sort: Sort): string {
  return `${sort.key}:${sort.dir}`;
}

/** A stored sort read back, or `null` for none. Anything this version does not recognise — a
 *  renamed column, a hand-edited value — reads as no sort rather than an error. */
export function parseSort(raw: string | null): Sort | null {
  const [key, dir, ...rest] = (raw ?? "").split(":");
  if (rest.length > 0 || !KEYS.includes(key as SortKey) || (dir !== "asc" && dir !== "desc")) return null;
  return { key: key as SortKey, dir };
}

/** The sort in words, for a screen reader and a hover title. */
export function sortLabel(sort: Sort): string {
  return LABELS[sort.key][sort.dir];
}

const titles = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Each key's value, ascending: a private book ranks before a public one. */
function rank(facts: RowFacts, key: Exclude<SortKey, "title">): number {
  return key === "private" ? (facts.private ? 0 : 1) : facts[key];
}

/** `Array.prototype.sort` comparator. Ties on the sorted column fall back to the title, A to Z
 *  whichever way the column runs, so equal counts never read as a random order. */
export function compareRows(a: RowFacts, b: RowFacts, sort: Sort): number {
  const sign = sort.dir === "asc" ? 1 : -1;
  if (sort.key === "title") return sign * titles.compare(a.title, b.title);
  const primary = rank(a, sort.key) - rank(b, sort.key);
  return primary !== 0 ? sign * primary : titles.compare(a.title, b.title);
}

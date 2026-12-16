// SQL results as tables. SQLite's shell prints rows as `1|Ada|9.5`: no column names, and a NULL
// that looks exactly like an empty string. Three settings lines in front of the program make it
// print HTML instead, which says where each result starts, names every column, and escapes every
// value, so it can be read back without guessing.
//
// HTML rather than JSON because a join may return two columns called `id`, and a JSON object keeps
// only one of them. The markup is parsed here and never reaches the page as HTML.
//
// `runShown` is what a surface that DISPLAYS a run calls. A judged run must not use it: its stdout
// is compared with an authored answer written in SQLite's plain format.

import { run } from "../api/client";
import type { RunRequest } from "../api/client";
import type { components } from "../api/schema.gen";
import { canonicalLang } from "./language";

type RunResult = components["schemas"]["RunResult"];

/** A cell's text, or null for SQL's NULL. */
export type Cell = string | null;

export interface SqlTable {
  readonly kind: "table";
  readonly columns: readonly string[];
  readonly rows: readonly (readonly Cell[])[];
  /** Per column: every value present is a number, so it reads right-aligned. */
  readonly numeric: readonly boolean[];
}

/** What the shell prints as plain text in any mode: a query plan, `.tables`, `.schema`. */
export interface SqlText {
  readonly kind: "text";
  readonly text: string;
}

export type SqlSection = SqlTable | SqlText;

/** A run ready to show. With `sections`, the program was SQL and `stdout` is the same data as CSV. */
export interface ShownResult extends RunResult {
  readonly sections?: readonly SqlSection[];
  /** The sandbox's output cap fell inside a row, which is left out. */
  readonly cut?: boolean;
}

/** Stands for NULL on the wire: a private-use character, which no keyboard types. */
const NULL_MARK = "";
const SETTINGS = [".mode html", ".headers on", `.nullvalue ${NULL_MARK}`];

/** The program sets its own output format, and gets it. The shell accepts any prefix of a name. */
const SETS_FORMAT = /^\.(?:mo|head|nullv|sep|exc|onc|ou)/m;

const ROW = /<TR>((?:<T[HD]>[^<]*<\/T[HD]>\n?)+)<\/TR>\n?/g;
const CELL = /<T([HD])>([^<]*)<\/T[HD]>/g;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };

function decode(text: string): string {
  return text.replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity]!);
}

/** The program with the settings in front, or null when it must run exactly as written. */
export function withSettings(language: string, source: string): string | null {
  if (canonicalLang(language) !== "sql" || SETS_FORMAT.test(source)) return null;
  return [...SETTINGS, source].join("\n");
}

/** SQLite's HTML output as tables, with any plain text between them kept in its place. */
export function parseSections(stdout: string): { sections: SqlSection[]; cut: boolean } {
  const sections: SqlSection[] = [];
  let open: { columns: string[]; rows: Cell[][] } | null = null;
  const close = () => {
    if (open == null) return;
    const { columns, rows } = open;
    const numeric = columns.map((_, at) => {
      const present = rows.map((row) => row[at]).filter((cell) => cell != null);
      return present.length > 0 && present.every((cell) => NUMBER.test(cell));
    });
    sections.push({ kind: "table", columns, rows, numeric });
    open = null;
  };
  const say = (text: string) => {
    if (text.trim() === "") return;
    close();
    sections.push({ kind: "text", text: text.replace(/\n+$/, "") });
  };

  let read = 0;
  for (const match of stdout.matchAll(ROW)) {
    say(stdout.slice(read, match.index));
    read = match.index + match[0].length;
    const cells = [...match[1]!.matchAll(CELL)];
    const values = cells.map((cell) => decode(cell[2]!));
    if (cells[0]![1] === "H") {
      close();
      open = { columns: values, rows: [] };
    } else {
      // Every result opens with its header row, so a row always has a table to join.
      open ??= { columns: values.map(() => ""), rows: [] };
      open.rows.push(values.map((value) => (value === NULL_MARK ? null : value)));
    }
  }
  const tail = stdout.slice(read);
  // A row the output cap cut short: its markup is noise, and half a row is worse than none.
  const cutAt = tail.search(/<TR>|<TR?$|<$/);
  say(cutAt < 0 ? tail : tail.slice(0, cutAt));
  close();
  return { sections, cut: cutAt >= 0 };
}

/** One value for a CSV file. NULL is left bare and an empty string quoted, so they stay apart. */
function csvCell(cell: Cell): string {
  if (cell == null) return "";
  return cell === "" || /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

/** Every section as text to copy or download: tables as CSV, a blank line between sections. */
export function toCsv(sections: readonly SqlSection[]): string {
  return sections
    .map((section) =>
      section.kind === "text"
        ? `${section.text}\n`
        : [section.columns, ...section.rows].map((row) => `${row.map(csvCell).join(",")}\n`).join(""),
    )
    .join("\n");
}

/** Errors count lines in the program that was SENT; put them back on the reader's own lines. */
function ownLines(stderr: string): string {
  return stderr.replace(/^(.*?\berror near line )(\d+)(?=:)/gim, (_, lead: string, line: string) =>
    `${lead}${Math.max(1, Number(line) - SETTINGS.length)}`,
  );
}

/** A run of `withSettings`' program, read back into what the reader should see. */
export function readResult(result: RunResult): ShownResult {
  const { sections, cut } = parseSections(result.stdout);
  return { ...result, stdout: toCsv(sections), stderr: ownLines(result.stderr), sections, cut };
}

/** Run a program to SHOW its result: SQL comes back as tables, anything else as it printed. */
export async function runShown(request: RunRequest): Promise<ShownResult> {
  const source = withSettings(request.language, request.source);
  return source == null ? run(request) : readResult(await run({ ...request, source }));
}

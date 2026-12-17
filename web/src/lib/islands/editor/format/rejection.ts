/**
 * A formatter's refusal, read into a sentence and a place. Each tool words and places its error its
 * own way; the reader gets one line of text pointing at the place it is about.
 */
export interface Rejection {
  /** One sentence, without the position the place already carries. */
  readonly reason: string;
  /** 1-indexed line of the source, or null when the formatter did not say. */
  readonly line: number | null;
  /**
   * 1-indexed column on `line` in UTF-16 units — the editor's own unit — or null when the formatter
   * named only a line.
   */
  readonly column: number | null;
}

/** What a formatter counts its column in. Each is converted to the editor's UTF-16 units. */
type Unit = "byte" | "char" | "utf16";

interface Place {
  /** Matches the position, with the line as its first group and the column (if any) as its second. */
  readonly pattern: RegExp;
  readonly unit: Unit;
}

const PLACES: readonly Place[] = [
  { pattern: /^\s*(\d+):(\d+):\s*/, unit: "byte" }, // gofmt, ktfmt: "2:17: expected operand"
  { pattern: /\/?\S*main\.(?:rs|scala):(\d+)(?::(\d+))?:?\s*/, unit: "char" }, // rustfmt, scalafmt
  { pattern: /\s*\((\d+):(\d+)\)/, unit: "utf16" }, // prettier: "Unexpected token (1:9)"
  { pattern: /\s*at line (\d+) column (\d+)\.?/, unit: "char" }, // sql-formatter
];

export function readRejection(raw: string, source: string): Rejection {
  const lines = source.split("\n");
  let text = raw;
  let line: number | null = null;
  let column: number | null = null;
  const bytes = / at byte range (\d+)\.\.\d+/.exec(raw); // ruff
  if (bytes != null) {
    ({ line, column } = placeOfByte(source, Number(bytes[1])));
    text = raw.replace(bytes[0], "");
  } else {
    for (const { pattern, unit } of PLACES) {
      const found = pattern.exec(raw);
      if (found == null) continue;
      line = Math.min(Math.max(Number(found[1]), 1), lines.length);
      const counted = found[2] == null ? caretColumn(raw) : Number(found[2]);
      column = counted == null ? null : toUtf16(lines[line - 1] ?? "", counted, unit);
      text = raw.replace(found[0], "");
      break;
    }
  }
  const sentence = (text.split("\n").find((part) => part.trim() !== "") ?? "")
    .replace(/^\s*(?:(?:parse |syntax )?error:\s*)+/i, "")
    .replace(/^\[dialect \w+\]\s*/, "")
    .replace(/\s*\(and \d+ more errors?\)$/, "") // gofmt
    .trim();
  return {
    reason: sentence === "" ? "The code does not parse." : sentence,
    line: line == null ? null : Math.min(Math.max(line, 1), lines.length),
    column,
  };
}

/**
 * The 1-indexed character column a `^` marks, for a formatter (scalafmt) that names only a line but
 * echoes it with a caret underneath. The echo is the source line verbatim, so the caret's offset in
 * its own line is the column.
 */
function caretColumn(raw: string): number | null {
  const caret = raw.split("\n").find((part) => /^\s*\^\s*$/.test(part));
  return caret == null ? null : Array.from(caret.slice(0, caret.indexOf("^"))).length + 1;
}

/**
 * A 1-indexed column counted in `unit`, as the editor's 1-indexed UTF-16 column on `text`. A column
 * past the end of the line (an error at end of input) lands just after its last character.
 */
function toUtf16(text: string, column: number, unit: Unit): number {
  if (unit === "utf16") return Math.min(column, text.length + 1);
  if (unit === "char") return Array.from(text).slice(0, column - 1).join("").length + 1;
  const prefix = new TextEncoder().encode(text).subarray(0, column - 1);
  return new TextDecoder().decode(prefix).length + 1;
}

/** The line and column holding UTF-8 byte `offset`: ruff counts bytes, and a string counts UTF-16 units. */
function placeOfByte(source: string, offset: number): { line: number; column: number } {
  const before = new TextDecoder().decode(new TextEncoder().encode(source).subarray(0, offset));
  const lines = before.split("\n");
  return { line: lines.length, column: (lines.at(-1) ?? "").length + 1 };
}

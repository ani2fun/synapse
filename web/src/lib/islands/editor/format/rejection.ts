/**
 * A formatter's refusal, read into a sentence and a line. Each tool words and places its error its
 * own way; the reader gets one line of text at the place it is about.
 */
export interface Rejection {
  /** One sentence, without the position the line already carries. */
  readonly reason: string;
  /** 1-indexed line of the source, or null when the formatter did not say. */
  readonly line: number | null;
}

/** The position formats, each with the line as its first group. */
const PLACES: readonly RegExp[] = [
  /^\s*(\d+):\d+:\s*/, // gofmt, ktfmt: "2:17: expected operand"
  /\/?\S*main\.(?:rs|scala):(\d+)(?::\d+)?:?\s*/, // rustfmt, scalafmt
  /\s*\((\d+):\d+\)/, // prettier: "Unexpected token (1:9)"
  /\s*at line (\d+) column \d+\.?/, // sql-formatter
];

export function readRejection(raw: string, source: string): Rejection {
  let text = raw;
  let line: number | null = null;
  const bytes = / at byte range (\d+)\.\.\d+/.exec(raw); // ruff
  if (bytes != null) {
    line = lineOfByte(source, Number(bytes[1]));
    text = raw.replace(bytes[0], "");
  } else {
    for (const place of PLACES) {
      const found = place.exec(raw);
      if (found == null) continue;
      line = Number(found[1]);
      text = raw.replace(found[0], "");
      break;
    }
  }
  const sentence = (text.split("\n").find((part) => part.trim() !== "") ?? "")
    .replace(/^\s*(?:(?:parse |syntax )?error:\s*)+/i, "")
    .replace(/^\[dialect \w+\]\s*/, "")
    .replace(/\s*\(and \d+ more errors?\)$/, "") // gofmt
    .trim();
  const last = source.split("\n").length;
  return {
    reason: sentence === "" ? "The code does not parse." : sentence,
    line: line == null ? null : Math.min(Math.max(line, 1), last),
  };
}

/** The line holding UTF-8 byte `offset`: ruff counts bytes, and a string counts UTF-16 units. */
function lineOfByte(source: string, offset: number): number {
  const before = new TextEncoder().encode(source).subarray(0, offset);
  let line = 1;
  for (const byte of before) if (byte === 10) line += 1;
  return line;
}

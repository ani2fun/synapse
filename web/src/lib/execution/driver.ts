// A solution's DRIVER, named so the tracer can step over it.
//
// A problem's program reads its arguments as text, so it carries a parser, a printer and builders
// for lists and trees around the class the reader came to watch. Traced line by line those come
// first and can spend the whole budget: one in nine of the DSA book's solutions ended before its
// own first line ran.
//
// The names go into the program as a comment — `# viz: step over parse, show` — which both tracer
// harnesses read (`lib/islands/tracer`). The reader sees it in the lab, and deleting it steps into
// those functions after all.
//
// Only for a program KNOWN to be a solution: in a lesson's listing, a function below a class is part
// of what is being shown.

import { closingBrace, PLATFORM } from "./harness";
import { canonicalLang } from "./language";

/** Python: the module functions below the last class. The content repo writes the solution first. */
function pythonDriver(source: string): string[] {
  const classes = [...source.matchAll(/^class \w+/gm)];
  const last = classes.at(-1);
  if (last === undefined) return [];
  return [...source.slice(last.index).matchAll(/^(?:async )?def (\w+)/gm)].map((found) => found[1]!);
}

/** Java: what `Main` declares beside `main`, when the solution is a class of its own — nested in
 *  `Main` or next to it. `main` itself is stepped: it is where the solution is called from. */
function javaDriver(source: string): string[] {
  const main = /^(?:(?:public|final)\s+)*class Main\b/m.exec(source);
  if (main === null) return [];
  const others = [...source.matchAll(/\bclass (\w+)/g)].map((found) => found[1]!);
  if (!others.some((name) => !PLATFORM.has(name))) return [];
  const body = source.slice(main.index, closingBrace(source, main.index) ?? source.length);
  // Its own members only: a nested class's sit deeper than the first line of `Main` does.
  const indent = /\{[^\n]*\n(?:[ \t]*\n)*([ \t]+)/.exec(body)?.[1];
  if (indent === undefined) return [];
  const member = new RegExp(`^${indent}(?:(?:public|private|protected|static|final)\\s+)+[^=;(){}]*?(\\w+)\\s*\\(`, "gm");
  return [...body.matchAll(member)].map((found) => found[1]!).filter((name) => name !== "main").map((name) => `Main.${name}`);
}

/** `source` with its driver's functions named for the tracer, or unchanged when it has none. */
export function stepOverDriver(language: string, source: string): string {
  const token = canonicalLang(language);
  const names = token === "python" ? pythonDriver(source) : token === "java" ? javaDriver(source) : [];
  if (names.length === 0) return source;
  return `${token === "java" ? "//" : "#"} viz: step over ${[...new Set(names)].join(", ")}\n${source}`;
}

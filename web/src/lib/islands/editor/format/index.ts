/**
 * Format Document: a whole program in, the same program laid out by its language's own formatter.
 *
 * Nine languages are formatted here in the browser; Rust and Scala have no formatter that runs in
 * one, so the sandbox runs theirs (`POST /api/format`). Every engine sits behind its own dynamic
 * import and downloads on the first Format in its language, so a page that never formats pays
 * nothing for any of them.
 *
 * A formatter parses, so a program with a syntax error is REJECTED, with the line when the formatter
 * names one, and left as it is. C, C++ and Java are the exception: clang-format lays out whatever it
 * is given.
 */
import { canonicalLang } from "../../../execution/language";
import type { Engine } from "./engines";
import { readRejection, type Rejection } from "./rejection";

export type FormatOutcome =
  | { readonly kind: "formatted"; readonly source: string }
  | { readonly kind: "unchanged" }
  | ({ readonly kind: "rejected" } & Rejection);

/** Per canonical language: how to get its engine. */
export const ENGINES: Record<string, () => Promise<Engine>> = {
  python: () => import("./engines").then((m) => m.python()),
  java: () => import("./engines").then((m) => m.clang("main.java")),
  c: () => import("./engines").then((m) => m.clang("main.c")),
  cpp: () => import("./engines").then((m) => m.clang("main.cc")),
  go: () => import("./engines").then((m) => m.go()),
  kotlin: () => import("./engines").then((m) => m.ktfmt()),
  javascript: () => import("./engines").then((m) => m.prettier("babel")),
  typescript: () => import("./engines").then((m) => m.prettier("typescript")),
  sql: () => import("./engines").then((m) => m.sql()),
  rust: () => import("./engines").then((m) => m.sandbox("rust")),
  scala: () => import("./engines").then((m) => m.sandbox("scala")),
};

/** Whether a fence language (any alias) can be formatted. */
export function canFormat(language: string): boolean {
  return (canonicalLang(language) ?? "") in ENGINES;
}

/**
 * Format `source`. Throws only when formatting could not be attempted (an engine that did not load,
 * a sandbox that is busy or down); a program the formatter refuses is an outcome.
 */
export async function formatSource(source: string, language: string, tabSize: number): Promise<FormatOutcome> {
  const load = ENGINES[canonicalLang(language) ?? ""];
  if (load == null) throw new Error(`There is no formatter for ${language}.`);
  if (source.trim() === "") return { kind: "unchanged" };
  const engine = await load();
  const answer = await engine(source, tabSize);
  if (answer.kind === "rejected") return { kind: "rejected", ...readRejection(answer.reason, source) };
  // Whatever the engine's reason, a program is never replaced by nothing.
  if (answer.source.trim() === "") throw new Error("The formatter returned nothing.");
  const formatted = keepEnding(source, answer.source);
  return formatted === source ? { kind: "unchanged" } : { kind: "formatted", source: formatted };
}

/**
 * Every formatter ends a file with a newline, and a lesson's code block has none. Following the
 * source keeps an already-formatted block "unchanged" instead of growing a blank last line.
 */
function keepEnding(source: string, formatted: string): string {
  const body = formatted.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return source.endsWith("\n") ? `${body}\n` : body;
}

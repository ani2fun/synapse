/**
 * The formatters themselves, each behind its own dynamic import. Settings follow two rules: the
 * indent is the editor's, and nothing a reader wrote is reordered, removed or reworded. So includes
 * and imports stay in their order, unused imports stay, and comments are never re-wrapped.
 */
import clangWasm from "@wasm-fmt/clang-format/wasm?url";
import gofmtWasm from "@wasm-fmt/gofmt/wasm?url";
import ruffWasm from "@wasm-fmt/ruff_fmt/wasm?url";

import { formatCode, type FormatResult } from "../../../api/client";

/** Answers in the sandbox endpoint's own shape, so a local refusal and a remote one are one thing. */
export type Engine = (source: string, tabSize: number) => FormatResult | Promise<FormatResult>;

// The three `@wasm-fmt` modules export `format` as a LIVE binding: a stub that throws until `default()`
// has loaded the wasm. It is read off the module at each call, never destructured before that.

/** The column every formatter here that has one breaks a long line at. */
const LINE_WIDTH = 100;

/**
 * Wraps a formatter that THROWS on source it cannot parse. A WebAssembly trap is the engine
 * breaking, not the program, and must not be shown to a reader as their syntax error.
 */
function parsing(format: (source: string, tabSize: number) => string | Promise<string>): Engine {
  return async (source, tabSize) => {
    try {
      return { kind: "formatted", source: await format(source, tabSize) };
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) throw new Error("The formatter stopped working. Reload the page.");
      return { kind: "rejected", reason: error instanceof Error ? error.message : String(error) };
    }
  };
}

export async function python(): Promise<Engine> {
  const ruff = await import("@wasm-fmt/ruff_fmt/web");
  await ruff.default(ruffWasm);
  return parsing((source, tabSize) =>
    ruff.format(source, "main.py", { indent_style: "space", indent_width: tabSize, line_width: LINE_WIDTH, line_ending: "lf" }),
  );
}

export async function go(): Promise<Engine> {
  const gofmt = await import("@wasm-fmt/gofmt/web");
  await gofmt.default(gofmtWasm);
  return parsing((source) => gofmt.format(source));
}

export async function clang(file: "main.c" | "main.cc" | "main.java"): Promise<Engine> {
  const clangFormat = await import("@wasm-fmt/clang-format/web");
  await clangFormat.default(clangWasm);
  return parsing((source, tabSize) => clangFormat.format(source, file, clangStyle(file, tabSize)));
}

export function clangStyle(file: string, tabSize: number): string {
  return JSON.stringify({
    BasedOnStyle: "Google",
    IndentWidth: tabSize,
    TabWidth: tabSize,
    UseTab: "Never",
    ColumnLimit: LINE_WIDTH,
    ContinuationIndentWidth: file === "main.java" ? tabSize * 2 : tabSize,
    ...(file === "main.java" ? {} : { AccessModifierOffset: -tabSize }),
    AllowShortFunctionsOnASingleLine: "Empty",
    AllowShortLoopsOnASingleLine: false,
    AllowShortIfStatementsOnASingleLine: "Never",
    BreakStringLiterals: false,
    FixNamespaceComments: false,
    ReflowComments: "Never",
    SortIncludes: "Never",
    SortUsingDeclarations: "Never",
  });
}

let kotlinReady: Promise<(typeof import("@scalar/kotlin-fmt"))["format"]> | null = null;

export async function ktfmt(): Promise<Engine> {
  kotlinReady ??= import("@scalar/kotlin-fmt")
    .then(async ({ format, init }) => {
      await init();
      return format;
    })
    .catch((error: unknown) => {
      // A failed download must not stick for the life of the page.
      kotlinReady = null;
      throw error;
    });
  const format = await kotlinReady;
  return parsing((source, tabSize) =>
    format(source, {
      style: "kotlinlang",
      blockIndent: tabSize,
      continuationIndent: tabSize,
      maxWidth: LINE_WIDTH,
      removeUnusedImports: false,
    }),
  );
}

export async function prettier(parser: "babel" | "typescript"): Promise<Engine> {
  const [{ format }, estree, language] = await Promise.all([
    import("prettier/standalone"),
    import("prettier/plugins/estree"),
    parser === "babel" ? import("prettier/plugins/babel") : import("prettier/plugins/typescript"),
  ]);
  return parsing((source, tabSize) =>
    format(source, {
      parser,
      plugins: [language, estree.default as never],
      tabWidth: tabSize,
      printWidth: LINE_WIDTH,
      embeddedLanguageFormatting: "off",
    }),
  );
}

export async function sql(): Promise<Engine> {
  const { formatDialect, sqlite } = await import("sql-formatter");
  return parsing((source, tabSize) =>
    aroundDotCommands(source, (statements) => formatDialect(statements, { dialect: sqlite, tabWidth: tabSize })),
  );
}

/**
 * The sandbox runs SQL through the `sqlite3` shell, whose own commands (`.tables`, `.mode box`) are
 * a line starting with a dot. They are not SQL: the statements around them are formatted and the
 * lines themselves stay as they are.
 */
export function aroundDotCommands(source: string, format: (statements: string) => string): string {
  const out: string[] = [];
  let statements: string[] = [];
  const flush = () => {
    const chunk = statements.join("\n");
    if (chunk.trim() !== "") out.push(format(chunk).trim());
    statements = [];
  };
  for (const line of source.split("\n")) {
    if (/^\.[a-z]/i.test(line)) {
      flush();
      out.push(line.trimEnd());
    } else statements.push(line);
  }
  flush();
  return `${out.join("\n")}\n`;
}

/** Rust and Scala, formatted where they run. Needs an account, as a run does. */
export function sandbox(language: "rust" | "scala"): Engine {
  return (source, tabSize) => formatCode({ language, source, tabSize });
}

import { describe, expect, it, vi } from "vitest";
import type * as monaco from "monaco-editor";
// @ts-expect-error — Monaco's internals ship no types; this is the compiler the editor itself runs.
import { compile } from "monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js";
// @ts-expect-error — as above.
import { MonarchTokenizer } from "monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js";
import { REFINED_LANGUAGES, refineNames } from "./nameColours";

type Language = monaco.languages.IMonarchLanguage;

const load = async (id: string): Promise<Language> =>
  (await import(`../../../../node_modules/monaco-editor/esm/vs/basic-languages/${id}/${id}.js`)).language;

/** Each word of `source` with the token Monaco gives it, the language's own suffix removed. */
async function tokens(id: string, source: string): Promise<Record<string, string>> {
  const configuration = { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) };
  const lexer = compile(id, refineNames(id, await load(id)));
  const tokenizer = new MonarchTokenizer({}, {}, id, lexer, configuration);
  const found: Record<string, string> = {};
  let state = tokenizer.getInitialState();
  for (const line of source.split("\n")) {
    const result = tokenizer.tokenize(line, true, state);
    state = result.endState;
    result.tokens.forEach((token: { offset: number; type: string }, index: number) => {
      const text = line.slice(token.offset, result.tokens[index + 1]?.offset).trim();
      if (text !== "") found[text] ??= token.type.replace(/\.(?:java|go|cpp|rust|kt|ts|js|scala|python|sql)$/, "");
    });
  }
  return found;
}

// Python's and TypeScript's grammars import the whole browser editor for one enum.
vi.mock("../../../../node_modules/monaco-editor/esm/vs/editor/editor.api.js", () => ({
  languages: { IndentAction: {} },
}));

describe("refineNames", () => {
  it("tells a Java type, variable, method and keyword apart", async () => {
    const found = await tokens(
      "java",
      "import java.util.Scanner;\npublic class Main {\n  static final int MAX_SIZE = 3;\n  void run(String[] args) {\n    Integer x = 5;\n    var y = new Scanner(System.in);\n    out.println(x);\n    if (x > 1) {}\n  }\n}",
    );
    expect(found).toMatchObject({
      Integer: "type", x: "variable", println: "function", Scanner: "type", String: "type",
      Main: "type", MAX_SIZE: "variable.constant", run: "function", args: "variable", var: "keyword",
    });
    expect(found.int).toMatch(/^keyword/);
    expect(found.if).toMatch(/^keyword/);
  });

  it.each<[string, string, Record<string, string>]>([
    ["python", "class Person:\n  def greet(self, other):\n    LIMIT = Person(other)", { Person: "type", greet: "function", other: "variable", LIMIT: "variable.constant", def: "keyword" }],
    ["scala", "def twice(n: Int): Int =\n  val total = compute(n)\n  total", { twice: "function", Int: "type", compute: "function", total: "variable" }],
    ["cpp", "std::vector<int> items;\nstring name;\nsize_t n = count(items);\nPerson p;", { std: "type", vector: "type", items: "variable", string: "type", size_t: "type", count: "function", Person: "type" }],
    ["go", "total := compute(os.Stdin)\nfmt.Println(total)\nvar p Person", { total: "variable", compute: "function", Stdin: "variable", Println: "function", Person: "type" }],
    ["rust", "let total = compute(5);\nlet p: Person = parse::<Person>();", { total: "variable", compute: "function", Person: "type", parse: "function", let: "keyword" }],
    ["kotlin", "val total: Int = compute(MAX_SIZE)\nitems.forEach { }", { total: "variable", Int: "type", compute: "function", MAX_SIZE: "variable.constant", forEach: "function" }],
    ["typescript", "const total: Person = compute(MAX_SIZE);", { const: "keyword", total: "variable", Person: "type", compute: "function", MAX_SIZE: "variable.constant" }],
    ["javascript", "const total = new Person(compute(5));", { const: "keyword", total: "variable", Person: "type", compute: "function" }],
    ["sql", "CREATE TABLE greeting (message TEXT);\nSELECT message FROM greeting", { SELECT: "keyword", message: "variable", greeting: "variable" }],
  ])("names %s's types, functions and variables", async (id, source, expected) => {
    expect(await tokens(id, source)).toMatchObject(expected);
  });

  it.each(REFINED_LANGUAGES)("leaves no name uncoloured in %s, and the stock grammar as it was", async (id) => {
    const stock = await load(id);
    const before = JSON.stringify(stock);
    expect(JSON.stringify(refineNames(id, stock))).not.toContain('"identifier"');
    expect(JSON.stringify(stock)).toBe(before);
  });

  it("hands back a grammar it does not know", () => {
    const language = { tokenizer: { root: [] } } as Language;
    expect(refineNames("d2", language)).toBe(language);
  });
});

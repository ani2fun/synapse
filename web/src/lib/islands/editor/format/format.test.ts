import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { LANGUAGES } from "../../../execution/language";
import { LAB_LANGUAGES, starterFor } from "../../../../islands/codelab/starters";
import { caretAfter } from "./caret";
import { aroundDotCommands } from "./engines";
import { canFormat, ENGINES, formatSource } from "./index";
import { readRejection } from "./rejection";

const IN_SANDBOX = ["rust", "scala"];
const HERE = LAB_LANGUAGES.map((info) => info.id).filter((id) => !IN_SANDBOX.includes(id));

// The engines fetch their wasm by URL, which in this runner is a path under web/.
beforeAll(() => {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!/\.wasm(\.br)?(\?|$)/.test(url)) return real(input, init);
    const path = decodeURIComponent(url.replace(/^file:\/\//, "").replace(/^\/@fs/, "").replace(/\?.*$/, ""));
    const file = path.startsWith("/node_modules/") ? resolve(`.${path}`) : path;
    return Promise.resolve(new Response(readFileSync(file), { headers: { "Content-Type": "application/wasm" } }));
  });
});
afterAll(() => vi.unstubAllGlobals());

async function formatted(source: string, language: string, tabSize = 4): Promise<string> {
  const outcome = await formatSource(source, language, tabSize);
  if (outcome.kind === "rejected") throw new Error(outcome.reason);
  return outcome.kind === "formatted" ? outcome.source : source;
}

describe("formatSource", () => {
  it("has an engine for every language the app runs", () => {
    expect(Object.keys(ENGINES).sort()).toEqual(LANGUAGES.map(([id]) => id).sort());
    expect(canFormat("py")).toBe(true);
    expect(canFormat("markdown")).toBe(false);
  });

  it.each([
    ["python", "def f(a,b):\n  return a+b", "def f(a, b):\n    return a + b"],
    ["java", "class A{int x=5;void f(){if(x>3){x++;}}}", "class A {\n    int x = 5;\n    void f() {\n        if (x > 3) {\n            x++;\n        }\n    }\n}"],
    ["c", "int main(){int x=5;return x;}", "int main() {\n    int x = 5;\n    return x;\n}"],
    ["cpp", "class A{public:int x;};", "class A {\npublic:\n    int x;\n};"],
    ["go", "package main\nfunc main(){\nx:=5;_=x}", "package main\n\nfunc main() {\n\tx := 5\n\t_ = x\n}"],
    ["kotlin", "fun main(){val x=5;println(x)}", "fun main() {\n    val x = 5\n    println(x)\n}"],
    ["javascript", "const f=(a)=>{return a+1}", "const f = (a) => {\n    return a + 1;\n};"],
    ["typescript", "const x:number=5", "const x: number = 5;"],
    ["sql", "select a,b from t where a=1;", "select\n    a,\n    b\nfrom\n    t\nwhere\n    a = 1;"],
  ])("lays out %s", async (language, messy, clean) => {
    expect(await formatted(messy, language)).toBe(clean);
  });

  it.each(HERE)("leaves its own output alone (%s)", async (language) => {
    const once = await formatted(starterFor(language), language);
    expect((await formatSource(once, language, 4)).kind).toBe("unchanged");
  });

  it("uses the editor's indent width", async () => {
    expect(await formatted("def f():\n    return 1\n", "python", 2)).toBe("def f():\n  return 1\n");
    expect(await formatted("int f(){return 1;}\n", "c", 2)).toBe("int f() {\n  return 1;\n}\n");
  });

  it("never reorders, removes or rewords what was written", async () => {
    const cpp = '#include <vector>\n#include <algorithm>\nusing std::vector;\nusing std::max;\nnamespace n {\nint x;\n}\n';
    expect(await formatted(cpp, "cpp")).toBe(cpp);
    const kotlin = "import kotlin.math.min\nimport kotlin.math.max\n\nfun main() {}\n";
    expect(await formatted(kotlin, "kotlin")).toContain("kotlin.math.min");
  });

  it.each([
    ["python", "x = 1\ny = (", 2],
    ["go", "package main\n\nfunc main() {\n\tx := \n}\n", 4],
    ["kotlin", "fun main() {\n    val x = = 3\n}\n", 2],
    ["javascript", "const x = 1;\nconst y = ;\n", 2],
    ["typescript", "const x = 1;\nconst y = ;\n", 2],
  ])("refuses %s that does not parse, and says where", async (language, broken, line) => {
    const outcome = await formatSource(broken, language, 4);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected") return;
    // Some parsers report the token AFTER the mistake, on the next line.
    expect(Math.abs((outcome.line ?? 99) - line)).toBeLessThanOrEqual(1);
    expect(outcome.reason).not.toMatch(/^\s*error|byte range|\(\d+:\d+\)/i);
  });

  it("does nothing to an empty buffer", async () => {
    expect(await formatSource(" \n", "python", 4)).toEqual({ kind: "unchanged" });
  });
});

describe("aroundDotCommands", () => {
  it("formats the SQL and leaves the shell's own lines where they are", () => {
    const calls: string[] = [];
    const out = aroundDotCommands(".mode box\nselect 1;\n.tables\n", (sql) => {
      calls.push(sql);
      return "SELECT";
    });
    expect(calls).toEqual(["select 1;"]);
    expect(out).toBe(".mode box\nSELECT\n.tables\n");
  });
});

describe("readRejection", () => {
  const source = "a\nbé\nc€ = ;\nd\n";
  it.each([
    ["2:17: expected operand, found '}' (and 1 more errors)", "expected operand, found '}'", 2, 3],
    ["1:10: error: Expecting ')'", "Expecting ')'", 1, 2],
    ["Unexpected token (3:9)\n> 3 | const x=;", "Unexpected token", 3, 7],
    ["Parse error: Unexpected \"'abc\" at line 1 column 16.\nSQL dialect used: \"sqlite\".", "Unexpected \"'abc\"", 1, 2],
    ["error: expected expression, found `;`\n --> /w/main.rs:3:6\n  |", "expected expression, found `;`", 3, 6],
    // The caret under scalafmt's echo of the line is the only column it gives.
    ["/w/main.scala:3: error: [dialect scala3] illegal start of simple expression\nc€ = ;\n     ^\n", "illegal start of simple expression", 3, 6],
    ["/w/main.scala:2: error: [dialect scala3] illegal start of simple expression\n  val", "illegal start of simple expression", 2, null],
    // Byte 6 is the start of line 3: `é` is two bytes.
    ["Expected an expression at byte range 6..7", "Expected an expression", 3, 1],
    ["something odd", "something odd", null, null],
  ])("reads %j", (raw, reason, line, column) => {
    expect(readRejection(raw, source)).toEqual({ reason, line, column });
  });

  it("converts each formatter's unit to the editor's", () => {
    // `€` is one character, one UTF-16 unit and three bytes; the `;` after it is character 6.
    expect(readRejection("3:8: expected operand", source).column).toBe(6); // gofmt counts bytes
    expect(readRejection("error: x\n --> /w/main.rs:3:6", source).column).toBe(6); // rustfmt counts characters
    expect(readRejection("x at byte range 13..14", source)).toMatchObject({ line: 3, column: 6 }); // ruff
    expect(readRejection("error: x\n --> /w/main.rs:1:2", "😀;").column).toBe(3); // an astral char is two units
  });

  it("puts a column past the end of its line just after the line", () => {
    expect(readRejection("1:10: unexpected end of input", "ab").column).toBe(3);
  });

  it("keeps the line inside the source", () => {
    expect(readRejection("99:1: boom", "a\nb").line).toBe(2);
  });
});

describe("caretAfter", () => {
  it("stays beside the same character", () => {
    const before = "if(x){y()}";
    const after = "if (x) {\n    y();\n}\n";
    const at = caretAfter(before, before.indexOf("y") + 1, after);
    expect(after.slice(0, at).endsWith("y")).toBe(true);
    expect(caretAfter(before, 0, after)).toBe(0);
    expect(caretAfter("a b", 3, "a")).toBe(1);
  });
});

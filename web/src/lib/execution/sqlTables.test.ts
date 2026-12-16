import { describe, expect, it } from "vitest";

import { parseSections, readResult, toCsv, withSettings } from "./sqlTables";

const HEAD = "<TR><TH>id</TH>\n<TH>name</TH>\n</TR>\n";
const row = (...cells: string[]) => `<TR>${cells.map((cell) => `<TD>${cell}</TD>\n`).join("")}</TR>\n`;

describe("withSettings", () => {
  it("puts three lines in front of SQL, under any of its names", () => {
    expect(withSettings("sql", "SELECT 1;")!.split("\n")).toHaveLength(4);
    expect(withSettings("sqlite", "SELECT 1;")).toMatch(/\nSELECT 1;$/);
  });

  it("leaves other languages alone, and a program that picks its own format", () => {
    expect(withSettings("python", "print(1)")).toBeNull();
    for (const line of [".mode box", ".headers off", ".separator ,", ".nullvalue -"]) {
      expect(withSettings("sql", `${line}\nSELECT 1;`)).toBeNull();
    }
    expect(withSettings("sql", ".tables\nSELECT 1;")).not.toBeNull();
  });
});

describe("parseSections", () => {
  it("starts a table at each header row", () => {
    const { sections, cut } = parseSections(HEAD + row("1", "Ada") + row("2", "Bob") + "<TR><TH>n</TH>\n</TR>\n" + row("7.5"));
    expect(cut).toBe(false);
    expect(sections).toEqual([
      { kind: "table", columns: ["id", "name"], rows: [["1", "Ada"], ["2", "Bob"]], numeric: [true, false] },
      { kind: "table", columns: ["n"], rows: [["7.5"]], numeric: [true] },
    ]);
  });

  it("keeps two columns of the same name", () => {
    const { sections } = parseSections("<TR><TH>id</TH>\n<TH>id</TH>\n</TR>\n" + row("1", "2"));
    expect(sections[0]).toMatchObject({ columns: ["id", "id"], rows: [["1", "2"]] });
  });

  it("tells NULL from an empty string, and a NULL leaves its column numeric", () => {
    const { sections } = parseSections(HEAD + row("1", "") + row("", ""));
    expect(sections[0]).toMatchObject({ rows: [["1", ""], [null, null]], numeric: [true, false] });
  });

  it("decodes each value once, line breaks included", () => {
    const { sections } = parseSections(HEAD + row("1", "a &lt;b&gt; &amp;amp; &quot;q&quot; &#39;s&#39;\ntwo"));
    expect(sections[0]).toMatchObject({ rows: [["1", "a <b> &amp; \"q\" 's'\ntwo"]] });
  });

  it("keeps a query plan's text between the tables around it", () => {
    const { sections } = parseSections(HEAD + row("1", "Ada") + "QUERY PLAN\n`--SCAN t\n" + HEAD + row("2", "Bob"));
    expect(sections.map((section) => section.kind)).toEqual(["table", "text", "table"]);
    expect(sections[1]).toEqual({ kind: "text", text: "QUERY PLAN\n`--SCAN t" });
  });

  it.each(["<TR><TD>2</TD>\n<TD>Bo", "<TR><TD>2</T", "<TR", "<"])("drops a row the output cap cut short: %s", (tail) => {
    const { sections, cut } = parseSections(HEAD + row("1", "Ada") + tail);
    expect(cut).toBe(true);
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ rows: [["1", "Ada"]] });
  });
});

describe("toCsv", () => {
  it("quotes what needs it, and separates results with a blank line", () => {
    const { sections } = parseSections(HEAD + row("1", "a, &quot;b&quot;") + row("", "") + "<TR><TH>n</TH>\n</TR>\n" + row("3"));
    expect(toCsv(sections)).toBe('id,name\n1,"a, ""b"""\n,""\n\nn\n3\n');
  });
});

describe("readResult", () => {
  const result = (stdout: string, stderr: string) =>
    ({ status: "RuntimeError", stdout, stderr, compileOutput: "", timeSeconds: null, memoryKb: null }) as Parameters<typeof readResult>[0];

  it("counts error lines from the reader's first line", () => {
    const read = readResult(result("", 'Parse error near line 11: near "SELEC"\nRuntime error near line 4: CHECK constraint failed'));
    expect(read.stderr).toBe('Parse error near line 8: near "SELEC"\nRuntime error near line 1: CHECK constraint failed');
    expect(read.sections).toEqual([]);
  });
});

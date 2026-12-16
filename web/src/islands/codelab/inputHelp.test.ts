import { describe, expect, it } from "vitest";

import { inputHelpFor } from "./inputHelp";
import { LAB_LANGUAGES } from "./starters";

describe("inputHelpFor", () => {
  it("has an example for every language the lab runs except SQL, whose stdin is the program", () => {
    const without = LAB_LANGUAGES.filter((info) => inputHelpFor(info.id) == null).map((info) => info.id);
    expect(without).toEqual(["sql"]);
  });

  it("keeps every example free of the template escapes it is written with", () => {
    for (const { id } of LAB_LANGUAGES) {
      const help = inputHelpFor(id);
      if (help == null) continue;
      expect(help.code, id).not.toContain("\\$");
      expect(help.code, id).not.toContain("\\`");
      expect(help.code.endsWith("}\n") || help.code.endsWith(")\n") || help.code.endsWith(";\n"), id).toBe(true);
    }
  });
});

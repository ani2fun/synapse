import { describe, expect, it } from "vitest";

import { stepOverDriver } from "./driver";

const firstLine = (source: string) => source.split("\n")[0];

const PYTHON = `class ListNode:
    pass

class Solution:
    def reverse(self, head):
        return head

def parse(s):
    def val(i): return i
    return val(s)
def show(v): print(v)

show(Solution().reverse(parse(input())))
`;

const NESTED = `import java.util.*;

public class Main {
    static class Solution {
        public static int twice(int n) { return 2 * n; }
        private int helper(int n) { return n; }
    }

    public static void main(String[] args) {
        System.out.println(show(new Solution().twice(parse("[1, {2}]"))));
    }
    static Object parse(String s) { return parseAt(s.trim(), new int[]{0}); }
    static Object parseAt(String s, int[] p) { return null; }
    private static final Map<String, List<Integer>> SEEN = new HashMap<>();
    static List<int[]> show(Object v) { return null; }
}
`;

describe("naming a solution's driver", () => {
  it("names Python's functions below the last class, and not what they nest", () => {
    const named = stepOverDriver("python", PYTHON);
    expect(firstLine(named)).toBe("# viz: step over parse, show");
    expect(named.split("\n").slice(1).join("\n")).toBe(PYTHON);
  });

  it("names what Java's Main declares beside main, and none of the solution's methods", () => {
    expect(firstLine(stepOverDriver("java", NESTED))).toBe(
      "// viz: step over Main.parse, Main.parseAt, Main.show",
    );
  });

  it("finds the driver when the solution stands beside Main", () => {
    const beside = `class Queue {
    private boolean full() { return false; }
}
class Main {
    // ── Driver ──
    public static void main(String[] args) throws Exception { show(parse("{")); }

    static Object parse(String s) { return s; }
    static String show(Object v) { return "" + v; }
}
class After {
    static void last() {}
}
`;
    expect(firstLine(stepOverDriver("java", beside))).toBe("// viz: step over Main.parse, Main.show");
  });

  it("leaves a program alone when nothing marks its helpers off from the solution", () => {
    const functions = "def solve(n):\n    return n\nprint(solve(3))\n";
    expect(stepOverDriver("python", functions)).toBe(functions);
    const onlyMain = "class Main {\n    static int f() { return 1; }\n    public static void main(String[] a) { f(); }\n}\n";
    expect(stepOverDriver("java", onlyMain)).toBe(onlyMain);
    expect(stepOverDriver("cpp", "class S {};\nint main() {}\n")).toBe("class S {};\nint main() {}\n");
  });
});

/**
 * What the code lab offers per language: its name on the menu, the program a fresh tab opens on,
 * and the file extension it downloads and opens as.
 *
 * The list is the client's own runnable vocabulary (`lib/execution/language.ts` `LANGUAGES`,
 * mirroring the server's `Language::ALL`), so the menu can never offer a language go-judge has
 * no recipe for. Each starter compiles under that language's recipe as-is: Java's class is `Main`
 * because the recipe compiles `Main.java`, and SQL is SQLite's dialect against `:memory:`.
 */
import { LANGUAGES } from "../../lib/execution/language";

export interface LanguageInfo {
  /** The canonical token the server resolves — `cpp`, not `c++`. */
  readonly id: string;
  readonly label: string;
  readonly extension: string;
}

const INFO: Record<string, { label: string; extension: string }> = {
  python: { label: "Python", extension: "py" },
  java: { label: "Java", extension: "java" },
  scala: { label: "Scala", extension: "scala" },
  c: { label: "C", extension: "c" },
  cpp: { label: "C++", extension: "cpp" },
  go: { label: "Go", extension: "go" },
  rust: { label: "Rust", extension: "rs" },
  kotlin: { label: "Kotlin", extension: "kt" },
  typescript: { label: "TypeScript", extension: "ts" },
  javascript: { label: "JavaScript", extension: "js" },
  sql: { label: "SQL", extension: "sql" },
};

/** Every language the lab runs, in the server's order. */
export const LAB_LANGUAGES: readonly LanguageInfo[] = LANGUAGES.map(([id]) => ({
  id,
  label: INFO[id]?.label ?? id,
  extension: INFO[id]?.extension ?? "txt",
}));

export const DEFAULT_LANGUAGE = "python";

export function languageInfo(id: string): LanguageInfo {
  return LAB_LANGUAGES.find((info) => info.id === id) ?? LAB_LANGUAGES[0]!;
}

/** The language a file opens as, from its extension; null for one the lab cannot run. */
export function languageForFile(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === "h") return "c";
  if (ext === "cc" || ext === "cxx" || ext === "hpp") return "cpp";
  if (ext === "mjs" || ext === "cjs") return "javascript";
  return LAB_LANGUAGES.find((info) => info.extension === ext)?.id ?? null;
}

/**
 * Each starter ends in a commented block that echoes the Input box. Uncommenting it, and nothing
 * else, must give a program that compiles, so whatever the block needs from the top of the file is
 * already there: an unused import is legal in Java, and Go, which refuses one, gets a
 * package-level reader that uses its imports. SQL has no block, since its programs take no input.
 */
const STARTERS: Record<string, string> = {
  python: `def greet(name: str) -> str:
    return f"Hello, {name}!"


print(greet("World"))

# Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
# line = input()
# print("You typed:", line)
`,
  java: `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        System.out.println("Hello, World!");

        // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
        // Scanner sc = new Scanner(System.in);
        // String line = sc.nextLine();
        // System.out.println("You typed: " + line);
    }
}
`,
  scala: `@main def hello(): Unit =
  println("Hello, World!")

  // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
  // val line = scala.io.StdIn.readLine()
  // println(s"You typed: $line")
`,
  c: `#include <stdio.h>

int main(void) {
    printf("Hello, World!\\n");

    // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
    // char line[256] = "";
    // scanf("%255[^\\n]", line);
    // printf("You typed: %s\\n", line);

    return 0;
}
`,
  cpp: `#include <iostream>
#include <string>

int main() {
    std::cout << "Hello, World!" << std::endl;

    // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
    // std::string line;
    // std::getline(std::cin, line);
    // std::cout << "You typed: " << line << std::endl;

    return 0;
}
`,
  go: `package main

import (
	"bufio"
	"fmt"
	"os"
)

var input = bufio.NewScanner(os.Stdin)

func main() {
	fmt.Println("Hello, World!")

	// Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
	// input.Scan()
	// fmt.Println("You typed:", input.Text())
}
`,
  rust: `fn main() {
    println!("Hello, World!");

    // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
    // let mut line = String::new();
    // std::io::stdin().read_line(&mut line).unwrap();
    // println!("You typed: {}", line.trim_end());
}
`,
  kotlin: `fun main() {
    println("Hello, World!")

    // Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
    // val line = readln()
    // println("You typed: $line")
}
`,
  typescript: `const greet = (name: string): string => \`Hello, \${name}!\`;

console.log(greet("World"));

// Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
// import { readFileSync } from "node:fs";
// const input: string = readFileSync(0, "utf8");
// console.log("You typed:", input);
`,
  javascript: `const greet = (name) => \`Hello, \${name}!\`;

console.log(greet("World"));

// Read the Input box: uncomment these lines (⌘/ or Ctrl+/)
// const { readFileSync } = require("node:fs");
// const input = readFileSync(0, "utf8");
// console.log("You typed:", input);
`,
  sql: `CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT, born INTEGER);
CREATE TABLE book (title TEXT, author_id INTEGER, year INTEGER);

INSERT INTO author VALUES
  (1, 'Ursula K. Le Guin', 1929),
  (2, 'Octavia E. Butler', 1947),
  (3, 'Homer', NULL);
INSERT INTO book VALUES
  ('A Wizard of Earthsea', 1, 1968),
  ('The Dispossessed', 1, 1974),
  ('Kindred', 2, 1979);

-- Each SELECT shows one table.
SELECT * FROM author;

SELECT author.name, book.title, book.year
FROM author
LEFT JOIN book ON book.author_id = author.id
ORDER BY author.name, book.year;
`,
};

/** The program a fresh tab in `language` opens on. */
export function starterFor(language: string): string {
  return STARTERS[language] ?? "";
}

/**
 * How a program reads the Input box, per language — what the Input pane's help popover shows.
 *
 * Every example is the SAME program over the same two lines (a name, then an age), so a reader who
 * knows one language can find its line in another. Each one is a whole program that runs under its
 * language's recipe as-is: a reader who copies it into the editor must get `EXAMPLE_OUTPUT`.
 */

export interface InputHelp {
  readonly code: string;
  /** The trap of this language's reader, where it has one: a word read for a line. */
  readonly tip?: string;
}

/** What to type in Input for the examples, and what each of them then prints. */
export const EXAMPLE_INPUT = "Ada Lovelace\n36";
export const EXAMPLE_OUTPUT = "Ada Lovelace turns 37\n";

/** SQL is absent: its sandbox reads the program itself from stdin, so there is nothing to type. */
const HELP: Record<string, InputHelp> = {
  python: {
    code: `name = input()
age = int(input())
print(f"{name} turns {age + 1}")
`,
    tip: "Each input() reads one line, as text.",
  },
  java: {
    code: `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        String name = sc.nextLine();
        int age = sc.nextInt();
        System.out.println(name + " turns " + (age + 1));
    }
}
`,
    tip: "next() reads one word. nextLine() reads the whole line.",
  },
  scala: {
    code: `import scala.io.StdIn.{readInt, readLine}

@main def hello(): Unit =
  val name = readLine()
  val age = readInt()
  println(s"$name turns \${age + 1}")
`,
  },
  c: {
    code: `#include <stdio.h>

int main(void) {
    char name[100];
    int age;
    scanf("%99[^\\n]", name);
    scanf("%d", &age);
    printf("%s turns %d\\n", name, age + 1);
    return 0;
}
`,
    tip: "%s reads one word. %[^\\n] reads up to the end of the line.",
  },
  cpp: {
    code: `#include <iostream>
#include <string>

int main() {
    std::string name;
    int age;
    std::getline(std::cin, name);
    std::cin >> age;
    std::cout << name << " turns " << age + 1 << std::endl;
    return 0;
}
`,
    tip: "cin >> reads one word. getline reads the whole line.",
  },
  go: {
    code: `package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
)

func main() {
	in := bufio.NewScanner(os.Stdin)
	in.Scan()
	name := in.Text()
	in.Scan()
	age, _ := strconv.Atoi(in.Text())
	fmt.Println(name, "turns", age+1)
}
`,
    tip: "Each in.Scan() moves to the next line. fmt.Scan reads one word instead.",
  },
  rust: {
    code: `use std::io;

fn main() {
    let mut name = String::new();
    let mut age = String::new();
    io::stdin().read_line(&mut name).unwrap();
    io::stdin().read_line(&mut age).unwrap();
    let age: i32 = age.trim().parse().unwrap();
    println!("{} turns {}", name.trim(), age + 1);
}
`,
    tip: "read_line keeps the line break, so trim() before you parse.",
  },
  kotlin: {
    code: `fun main() {
    val name = readln()
    val age = readln().toInt()
    println("$name turns \${age + 1}")
}
`,
  },
  typescript: {
    code: `import { readFileSync } from "node:fs";

const lines: string[] = readFileSync(0, "utf8").split("\\n");
const age = Number(lines[1]);
console.log(\`\${lines[0]} turns \${age + 1}\`);
`,
    tip: "File 0 is standard input. This reads all of it at once.",
  },
  javascript: {
    code: `const { readFileSync } = require("node:fs");

const lines = readFileSync(0, "utf8").split("\\n");
const age = Number(lines[1]);
console.log(\`\${lines[0]} turns \${age + 1}\`);
`,
    tip: "File 0 is standard input. This reads all of it at once.",
  },
};

/** The example for `language` (a canonical id), or null for one whose programs take no input. */
export function inputHelpFor(language: string): InputHelp | null {
  return HELP[language] ?? null;
}

/** Whether a program in `language` can read the Input box at all. */
export function takesInput(language: string): boolean {
  return language in HELP;
}

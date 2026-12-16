// ──────────────────────────────────────────────────────────────────
// NAME COLOURS
// telling types, functions, constants and variables apart in an editor
// ──────────────────────────────────────────────────────────────────
// Most of Monaco's grammars give every name that is not a keyword one token, `identifier`, and no
// theme colours it: `int` is blue while `Integer`, `println` and `x` are all plain text. This
// rewrites a grammar so each name says what it is, judged by the only evidence a tokenizer has —
// its spelling and the character after it:
//
//   name followed by `(`      function            greet(…)
//   ALL_CAPS                  variable.constant   MAX_SIZE
//   PascalCase                type                Integer, Scanner
//   anything else             variable            x, line
//
// It is a heuristic, not a compiler, so a class named in lower case reads as a variable. The
// grammar it is given is never modified: JavaScript's shares its rules with TypeScript's.

import type * as monaco from "monaco-editor";

type Language = monaco.languages.IMonarchLanguage;
type Rule = monaco.languages.IMonarchLanguageRule;
type Cases = Record<string, unknown>;

export const FUNCTION = "function";
export const TYPE = "type";
export const VARIABLE = "variable";
export const CONSTANT = "variable.constant";

const ALL_CAPS = "[A-Z][A-Z0-9_]+";
const PASCAL = "[A-Z][\\w$]*";

interface Dialect {
  /** A PascalCase call builds an object (`new Scanner(…)`, `Person(…)`). Go is the exception:
   *  there a capital only means "exported", so `fmt.Println(…)` is a plain function call. */
  readonly pascalCallIsType: boolean;
  /** What may stand between a function's name and its arguments. */
  readonly call: string;
  /** Rules tried before the grammar's own, for spellings the shared heuristic gets wrong. */
  readonly before: readonly Rule[];
}

const COMMON: Dialect = { pascalCallIsType: true, call: "\\s*\\(", before: [] };

const DIALECTS: Record<string, Dialect> = {
  python: COMMON,
  java: {
    ...COMMON,
    // A keyword only where a declaration starts; the grammar leaves it out.
    before: [[/var(?=\s+[\w$])/, "keyword"]],
  },
  scala: { ...COMMON, before: [[/\b(def)([ \t]+)(@name)/, ["keyword", "white", FUNCTION]]] },
  cpp: {
    ...COMMON,
    // The standard library spells its types in lower case. A container counts only with its `<`,
    // because `map`, `list` and `stack` are everyday variable names.
    before: [
      [/(?:std|string|string_view|[a-z]\w*_t)\b(?!\s*\()/, TYPE],
      [
        /(?:vector|array|deque|list|map|set|multimap|multiset|unordered_map|unordered_set|stack|queue|priority_queue|pair|tuple|optional|function|unique_ptr|shared_ptr)(?=<)/,
        TYPE,
      ],
    ],
  },
  go: {
    ...COMMON,
    pascalCallIsType: false,
    // `os.Stdin`, `p.Name`: after a dot a capital marks an exported member.
    before: [[/(\.)([A-Z]\w*)\b(?!\s*\()/, ["delimiter", VARIABLE]]],
  },
  rust: { ...COMMON, call: "\\s*(?:\\(|::<)" },
  kotlin: { ...COMMON, call: "\\s*[({]" },
  typescript: COMMON,
  javascript: COMMON,
  sql: COMMON,
};

/** The grammars `refineNames` knows how to rewrite, by Monaco language id. */
export const REFINED_LANGUAGES: readonly string[] = Object.keys(DIALECTS);

/** `identifier` → the given token, keeping whatever else the action says (`next: "@allowMethod"`). */
function retoken(action: unknown, token: string): unknown {
  if (action === "identifier") return token;
  if (Array.isArray(action)) return action.map((part) => retoken(part, token));
  if (action == null || typeof action !== "object") return action;
  return Object.fromEntries(
    Object.entries(action).map(([key, value]) => [
      key,
      key === "token" || key === "cases" || key.startsWith("@") ? retoken(value, token) : value,
    ]),
  );
}

/** The fallback of a `cases` action when that fallback is a plain name, else null. */
function nameCases(action: unknown): Cases | null {
  const cases = (action as { cases?: Cases } | null)?.cases;
  const fallback = cases?.["@default"];
  const token = typeof fallback === "object" ? (fallback as { token?: string } | null)?.token : fallback;
  return token === "identifier" ? cases! : null;
}

/** The grammar's own cases, then `named` in order, then `otherwise`. Keywords are tested first. */
function withCases(cases: Cases, named: readonly [string, string][], otherwise: string): Cases {
  const { "@default": fallback, ...own } = cases;
  const extra = named.map(([pattern, token]) => [pattern, retoken(fallback, token)]);
  return { ...own, ...Object.fromEntries(extra), "@default": retoken(fallback, otherwise) };
}

function refineRule(rule: Rule, dialect: Dialect, ignoreCase: boolean): Rule[] {
  if (!Array.isArray(rule)) return [rule];
  const [pattern, action, ...rest] = rule as unknown as [RegExp | string, unknown, ...unknown[]];
  const source = typeof pattern === "string" ? pattern : pattern.source;
  const make = (regex: RegExp | string, next: unknown) => [regex, next, ...rest] as unknown as Rule;

  // A grammar that ignores case (SQL) has no capitals to read, and its `name (` is as often a
  // table's column list as a call, so there every name is simply a name.
  const cases = ignoreCase ? null : nameCases(action);
  if (cases) {
    const called: [string, string][] = dialect.pascalCallIsType
      ? [[ALL_CAPS, FUNCTION], [PASCAL, TYPE]]
      : [];
    return [
      make(new RegExp(`(?:${source})(?=${dialect.call})`), { cases: withCases(cases, called, FUNCTION) }),
      make(pattern, { cases: withCases(cases, [[ALL_CAPS, CONSTANT], [PASCAL, TYPE]], VARIABLE) }),
    ];
  }
  // Kotlin and TypeScript already split PascalCase off, constants included.
  if (action === "type.identifier") {
    return [make(new RegExp(`${ALL_CAPS}(?![\\w$])`), CONSTANT), make(pattern, TYPE)];
  }
  return [make(pattern, retoken(action, VARIABLE))];
}

/** `language` with its names split by kind; a grammar this module does not know comes back as is. */
export function refineNames(id: string, language: Language): Language {
  const dialect = DIALECTS[id];
  if (!dialect) return language;
  const states = Object.entries(language.tokenizer).map(([state, rules]) => [
    state,
    rules.flatMap((rule) => refineRule(rule, dialect, language.ignoreCase === true)),
  ]);
  const tokenizer = Object.fromEntries(states) as Language["tokenizer"];
  // TypeScript keeps its names in `common`, which `root` includes; `root` is where a file starts.
  tokenizer.root = [...dialect.before, ...tokenizer.root!];
  return { ...language, tokenizer };
}

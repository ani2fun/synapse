// ──────────────────────────────────────────────────────────────────
// MONACO EDITOR ISLAND
// vanilla monaco-editor, set up once, behind the @editor lazy chunk
// ──────────────────────────────────────────────────────────────────
// The runnable code block mounts a read-only Monaco here to show a
// snippet; editing unlocks with identity. This module is reached
// only through loader.ts's dynamic import(), so monaco's editor core + web
// worker land in their own on-demand chunk — never on the initial bundle.
//
// We pull the editor *core + all editor contributions* (edcore.main) plus Monarch
// tokenizers for the languages we run — NOT the ts/json/css/html *language services*
// — so a single editor web-worker is all monaco ever asks for.
//
// IMPORTANT: use `edcore.main`, not `editor.api`. `editor.api` is only the bare API
// surface — it registers NONE of the editor feature contributions, so multi-cursor
// (Cmd/Ctrl+D), find (Cmd/Ctrl+F), comment toggle (Cmd/Ctrl+/), line move (Alt+↑/↓),
// go-to-line, the command palette, etc. all silently do nothing. `edcore.main` pulls
// `editor.all.js` (every contribution) + the standalone quick-access features and
// re-exports the same API — the full VSCode editor keymap, minus the bundled
// languages (we still register only our own Monarch grammars below).

import * as monaco from "monaco-editor/esm/vs/editor/edcore.main";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";

import { isDark } from "../../theme";
import { canFormat } from "./format";
import { installFormat } from "./formatAction";
import { HOUSE_FONT_SIZE, HOUSE_LINE_HEIGHT } from "./houseLook";
import { CONSTANT, FUNCTION, refineNames, TYPE, VARIABLE } from "./nameColours";

// Syntax highlighting (Monarch) for the runnable languages — see the server's
// Language registry (execution/domain). C maps onto the cpp grammar.
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import "monaco-editor/esm/vs/basic-languages/java/java.contribution";
import "monaco-editor/esm/vs/basic-languages/scala/scala.contribution";
import "monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution";
import "monaco-editor/esm/vs/basic-languages/go/go.contribution";
import "monaco-editor/esm/vs/basic-languages/rust/rust.contribution";
import "monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution";
// Markdown — the content editor's language. Prose lessons carry fenced code, and Monaco's
// markdown grammar highlights those fences with their own sub-language, which is exactly what a
// contributor editing a lesson wants to see.
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution";

// ── names ────────────────────────────────────────────────────────────────────
// The stock grammars give every name one uncoloured token; `refineNames` splits types, functions,
// constants and variables. Each `.contribution` above has registered its grammar's lazy factory,
// and the last factory registered for a language wins, so these replace the tokenizer alone:
// brackets, comments and indentation stay the contribution's. Still lazy — a page loads only the
// grammars it shows.
const grammars: Record<string, () => Promise<{ language: monaco.languages.IMonarchLanguage }>> = {
  python: () => import("monaco-editor/esm/vs/basic-languages/python/python.js"),
  java: () => import("monaco-editor/esm/vs/basic-languages/java/java.js"),
  scala: () => import("monaco-editor/esm/vs/basic-languages/scala/scala.js"),
  cpp: () => import("monaco-editor/esm/vs/basic-languages/cpp/cpp.js"),
  go: () => import("monaco-editor/esm/vs/basic-languages/go/go.js"),
  rust: () => import("monaco-editor/esm/vs/basic-languages/rust/rust.js"),
  kotlin: () => import("monaco-editor/esm/vs/basic-languages/kotlin/kotlin.js"),
  typescript: () => import("monaco-editor/esm/vs/basic-languages/typescript/typescript.js"),
  javascript: () => import("monaco-editor/esm/vs/basic-languages/javascript/javascript.js"),
  sql: () => import("monaco-editor/esm/vs/basic-languages/sql/sql.js"),
};
for (const [id, load] of Object.entries(grammars)) {
  // `c` is a language id of its own in the cpp contribution, but `languageIds` sends C to `cpp`.
  monaco.languages.registerTokensProviderFactory(id, {
    create: async () => refineNames(id, (await load()).language),
  });
}

// ── d2 ───────────────────────────────────────────────────────────────────────
// The one grammar monaco does not ship. d2 is small enough to tokenize honestly: keys before a
// colon, the connection arrows, the keywords that change what a shape IS, block strings, and
// `#` comments. `link:` gets its own token because it is the whole interaction in a walkthrough
// and an author needs to see at a glance that they typed one.

monaco.languages.register({ id: "d2", extensions: [".d2"], aliases: ["D2", "d2"] });
monaco.languages.setLanguageConfiguration("d2", {
  comments: { lineComment: "#" },
  brackets: [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
});
monaco.languages.setMonarchTokensProvider("d2", {
  keywords: [
    "shape", "style", "label", "icon", "link", "tooltip", "width", "height", "constraint",
    "direction", "near", "grid-rows", "grid-columns", "grid-gap", "vertical-gap",
    "horizontal-gap", "classes", "class", "vars", "layers", "scenarios", "steps",
  ],
  shapes: [
    "rectangle", "square", "page", "parallelogram", "document", "cylinder", "queue", "package",
    "step", "callout", "stored_data", "person", "diamond", "oval", "circle", "hexagon", "cloud",
    "text", "code", "class", "sql_table", "image", "sequence_diagram",
  ],
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      // Block strings carry prose (and often markdown) rather than structure.
      [/\|{3}/, { token: "string", next: "@block3" }],
      [/\|/, { token: "string", next: "@block1" }],
      // The connections — the reason a d2 file is a graph and not a list.
      [/<->|->|<-|--/, "operators"],
      // `link:` is the walkthrough's whole vocabulary, so it reads as its own thing.
      [/\blink\b(?=\s*:)/, "type.identifier"],
      [/[A-Za-z_][\w-]*(?=\s*:)/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
      [/\b(?:true|false|null)\b/, "constant"],
      [/@?[a-zA-Z][\w-]*/, { cases: { "@shapes": "attribute.value", "@default": "" } }],
      [/"/, { token: "string.quote", next: "@dquote" }],
      [/'/, { token: "string.quote", next: "@squote" }],
      [/#[0-9a-fA-F]{3,8}\b/, "number.hex"],
      [/\d+(\.\d+)?/, "number"],
      [/[{}[\]()]/, "@brackets"],
      [/[;,.]/, "delimiter"],
    ],
    dquote: [
      [/[^\\"]+/, "string"],
      [/\\./, "string.escape"],
      [/"/, { token: "string.quote", next: "@pop" }],
    ],
    squote: [
      [/[^\\']+/, "string"],
      [/'/, { token: "string.quote", next: "@pop" }],
    ],
    block1: [
      [/[^|]+/, "string"],
      [/\|/, { token: "string", next: "@pop" }],
    ],
    block3: [
      [/[^|]+/, "string"],
      [/\|{3}/, { token: "string", next: "@pop" }],
      [/\|/, "string"],
    ],
  },
});

// ── mermaid ──────────────────────────────────────────────────────────────────
// The other grammar monaco does not ship. What an author needs to SEE in a mermaid file is which
// line opens the diagram (the type is the one token that decides how everything under it parses),
// where the arrows are, and which text is a label rather than an id — so those three get real
// tokens and the rest stays plain. `%%` comments and the `%%{init: …}%%` directive read as
// comments, since that is what they are to everything but the config parser.

monaco.languages.register({ id: "mermaid", extensions: [".mmd", ".mermaid"], aliases: ["Mermaid", "mermaid"] });
monaco.languages.setLanguageConfiguration("mermaid", {
  comments: { lineComment: "%%" },
  brackets: [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: '"', close: '"' },
  ],
});
monaco.languages.setMonarchTokensProvider("mermaid", {
  // The openers. One of these has to be the first non-comment word in the file, so they are
  // matched at any position and coloured as the keyword that they are.
  diagrams: [
    "flowchart", "graph", "sequenceDiagram", "classDiagram", "classDiagram-v2", "stateDiagram",
    "stateDiagram-v2", "erDiagram", "journey", "gantt", "pie", "quadrantChart", "requirementDiagram",
    "gitGraph", "mindmap", "timeline", "zenuml", "sankey-beta", "xychart-beta", "block-beta",
    "packet-beta", "architecture-beta", "kanban", "radar", "treemap", "C4Context", "C4Container",
    "C4Component", "C4Dynamic", "C4Deployment",
  ],
  // The words that structure a diagram once its type is known.
  keywords: [
    "subgraph", "end", "direction", "participant", "actor", "note", "over", "activate", "deactivate",
    "loop", "alt", "else", "opt", "par", "and", "rect", "critical", "option", "break", "autonumber",
    "state", "class", "classDef", "classDefs", "click", "call", "href", "style", "linkStyle",
    "click", "title", "section", "dateFormat", "axisFormat", "excludes", "accTitle", "accDescr",
    "TB", "TD", "BT", "RL", "LR",
  ],
  tokenizer: {
    root: [
      // `%%{init: …}%%` before plain `%%`, or the directive reads as a comment that never ends.
      [/%%\{/, { token: "comment", next: "@directive" }],
      [/%%.*$/, "comment"],
      // The `---` YAML frontmatter block a fence may open with (title, config).
      [/^---\s*$/, { token: "comment", next: "@frontmatter" }],
      // Arrows, in longest-first order — `-->>` must not lex as `-->` plus a stray `>`.
      [/(?:-{2,}|={2,}|\.-|-\.)[>ox|]{0,2}|<-{2,}>|<?\|?--\|?>?|~~~/, "operators"],
      [/[A-Za-z_][\w-]*/, {
        cases: {
          "@diagrams": "keyword.flow",
          "@keywords": "keyword",
          "@default": "identifier",
        },
      }],
      // Node labels. mermaid's shape brackets are the only place free text lives unquoted, and
      // reading them as strings is what stops a label's punctuation lighting up as operators.
      [/"/, { token: "string.quote", next: "@dquote" }],
      [/[[({]/, "@brackets"],
      [/[\])}]/, "@brackets"],
      [/#[0-9a-fA-F]{3,8}\b/, "number.hex"],
      [/\d+(\.\d+)?/, "number"],
      [/[;,]/, "delimiter"],
      [/\|/, "delimiter"],
    ],
    dquote: [
      [/[^\\"]+/, "string"],
      [/\\./, "string.escape"],
      [/"/, { token: "string.quote", next: "@pop" }],
    ],
    directive: [
      [/\}%%/, { token: "comment", next: "@pop" }],
      [/./, "comment"],
    ],
    frontmatter: [
      [/^---\s*$/, { token: "comment", next: "@pop" }],
      [/.*$/, "comment"],
    ],
  },
});

// One editor worker for every label — we don't load the language services that
// need dedicated workers, so the base worker is all monaco requests.
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

// Fence alias → Monaco language id (they mostly match; a few differ / collapse).
const languageIds: Record<string, string> = {
  python: "python",
  java: "java",
  scala: "scala",
  c: "cpp",
  cpp: "cpp",
  "c++": "cpp",
  go: "go",
  rust: "rust",
  kotlin: "kotlin",
  typescript: "typescript",
  javascript: "javascript",
  sql: "sql",
  markdown: "markdown",
  md: "markdown",
  d2: "d2",
  mermaid: "mermaid",
};

function monacoLanguage(fenceLang: string): string {
  return languageIds[fenceLang.toLowerCase()] ?? "plaintext";
}

// Two themes on the Synapse palette (tokens live in tailwind.css; Monaco needs
// literal hexes, so these mirror --card). Picked by the reader's light/dark mode
// at creation time. Defined once, lazily.
let themesDefined = false;

// VS Code's own light and dark colours for the kinds of name `refineNames` tells apart. Every one
// clears 4.5:1 on its editor background.
const LIGHT_NAMES = { type: "1f6f87", function: "795e26", variable: "001080", constant: "0063ad" };
const DARK_NAMES = { type: "4ec9b0", function: "dcdcaa", variable: "9cdcfe", constant: "4fc1ff" };

function nameRules(colours: typeof LIGHT_NAMES): monaco.editor.ITokenThemeRule[] {
  return [
    { token: TYPE, foreground: colours.type },
    { token: FUNCTION, foreground: colours.function },
    { token: VARIABLE, foreground: colours.variable },
    { token: CONSTANT, foreground: colours.constant },
  ];
}

function defineThemes(): void {
  if (themesDefined) return;
  monaco.editor.defineTheme("synapse-light", {
    base: "vs",
    inherit: true,
    rules: nameRules(LIGHT_NAMES),
    colors: { "editor.background": "#f5f2ea" }, // HelloInterview --code-bg (light)
  });
  monaco.editor.defineTheme("synapse-dark", {
    base: "vs-dark",
    inherit: true,
    rules: nameRules(DARK_NAMES),
    colors: { "editor.background": "#181b21" }, // HelloInterview --code-bg (dark)
  });
  // Monaco's own themes, offered by the code lab's settings, have no rule for a function name.
  for (const base of ["vs", "vs-dark", "hc-light", "hc-black"] as const) {
    const names = base === "vs" || base === "hc-light" ? LIGHT_NAMES : DARK_NAMES;
    monaco.editor.defineTheme(base, { base, inherit: true, rules: nameRules(names), colors: {} });
  }
  themesDefined = true;
}

export interface EditorHandle {
  dispose: () => void;
  setTheme: (dark: boolean) => void;
  /**
   * Toggle read-only in place (the ⌘E unlock) without recreating the editor — cursor and undo
   * history survive.
   */
  setReadOnly: (readOnly: boolean) => void;
  /** Replace the whole buffer (the workbench's Reset-to-starter). */
  setValue: (value: string) => void;
  /**
   * Format Document: lay the buffer out with its language's formatter, as one undoable edit. The
   * editor itself says what happened (`formatAction.ts`); this resolves once it has, for a button
   * that shows it is working.
   */
  format: () => Promise<void>;
  /** Read the live buffer (the one-click copy overlay). */
  getValue: () => string;
  /**
   * Paint the debugger's two arrows: the line that just EXECUTED and the line about to. Both are
   * 1-indexed; either may be null (nothing has run yet at the first step, and nothing is next
   * once the trace ends). Scrolls the line about to run into view, because that is where the
   * story goes next.
   *
   * A trace event fires BEFORE its line runs, so `next` is the step's own line and `executed` is
   * its predecessor's — get that backwards and both arrows sit one line late.
   */
  setLineHighlights: (executed: number | null, next: number | null) => void;
  /**
   * Put the caret on a 1-indexed line, scroll it into view, and take focus — the `/d2` editor's
   * "Go to line N" on a compile error. Distinct from `setLineHighlights`, which paints a line
   * the reader is being SHOWN; this one hands them the cursor so they can fix it.
   */
  goToLine: (line: number) => void;
  /** Re-tokenize the buffer as another fence language — the workbench language tabs. */
  setLanguage: (fenceLang: string) => void;
  /**
   * Force a re-measure. `automaticLayout` observes the container, but a container inside a
   * `display: none` ancestor measures 0×0 and renders no lines; revealing it does not reliably
   * produce an observation monaco acts on. The editorial mounts its solution viewers inside
   * collapsed section wrappers, so the reveal calls this.
   */
  relayout: () => void;
  /** Restyle in place — the code lab's settings popover. Cursor, undo and scroll survive. */
  applySettings: (settings: EditorLook) => void;
  /** Take keyboard focus. */
  focus: () => void;
}

/**
 * How the editor LOOKS, separate from what it holds. Every field is optional so the reader's
 * blocks keep the house look; the code lab passes all four from its settings.
 *
 * `theme` is a Monaco theme id (`vs`, `vs-dark`, `hc-black`, `hc-light`) or `"default"`, which is
 * the Synapse pair following the site's light/dark mode.
 */
export interface EditorLook {
  theme?: string;
  tabSize?: number;
  fontFamily?: string;
  fontSize?: number;
}

const HOUSE_FONT = '"JetBrains Mono", ui-monospace, monospace';

function themeId(theme: string | undefined, dark: boolean): string {
  if (theme == null || theme === "default") return dark ? "synapse-dark" : "synapse-light";
  return theme;
}

/** Line height tracks the font size, or a 20px line under a 22px face clips every descender. */
function lineHeightFor(fontSize: number): number {
  return Math.round(fontSize * 1.55);
}

export interface EditorOptions extends EditorLook {
  value: string;
  language: string; // fence alias
  readOnly: boolean;
  dark: boolean;
  /** Fires with the full buffer on every edit — problem workbenches feed their code state from it. */
  onChange?: (value: string) => void;
  /** Workbench keymap (VS Code muscle memory on our own verbs) — wired only where the surface has the verb. */
  onRun?: () => void; // Cmd/Ctrl+Enter — run the block
  onSubmit?: () => void; // Cmd/Ctrl+Shift+Enter — submit against the hidden suite (problems)
  onToggleEdit?: () => void; // Cmd/Ctrl+E — toggle the page-local Edit unlock (lesson blocks)
  onCopy?: () => void; // Alt+C — copy the whole buffer (the code lab)
  onSave?: () => void; // Cmd/Ctrl+S — save now instead of the browser's "save page" (the code lab)
  /** Fires after Format Document changed the buffer — for a host that sizes itself to the code. */
  onFormatted?: () => void;
  /** Fires on every caret move and edit with the 1-indexed caret and the buffer's line count. */
  onCursor?: (line: number, column: number, lines: number) => void;
}

/** Create a Monaco editor in `container`; returns a dispose handle for unmount. */
export function createEditor(container: HTMLElement, opts: EditorOptions): EditorHandle {
  defineThemes();
  const editor = monaco.editor.create(container, {
    value: opts.value,
    language: monacoLanguage(opts.language),
    readOnly: opts.readOnly,
    domReadOnly: opts.readOnly,
    theme: themeId(opts.theme, opts.dark),
    automaticLayout: true, // monaco's own ResizeObserver — no manual layout dance
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    lineNumbers: "on",
    fontFamily: opts.fontFamily ?? HOUSE_FONT,
    fontSize: opts.fontSize ?? HOUSE_FONT_SIZE,
    lineHeight: opts.fontSize == null ? HOUSE_LINE_HEIGHT : lineHeightFor(opts.fontSize),
    tabSize: opts.tabSize ?? 4,
    padding: { top: 12, bottom: 12 },
    // Let the page keep scrolling once the editor's own scroll is exhausted.
    scrollbar: { alwaysConsumeMouseWheel: false },
    overviewRulerLanes: 0,
    renderLineHighlight: opts.readOnly ? "none" : "line",
    // ── Harness Monaco's built-in richness (it IS VSCode's editor core, so most VSCode keybindings work as
    //    they do there — multi-cursor Cmd/Ctrl+D, line move Alt+↑/↓, comment toggle Cmd/Ctrl+/, find Cmd/Ctrl+F,
    //    the command palette F1, go-to-line, etc.). We only turn OFF what's genuinely noise at prose width. ──
    contextmenu: !opts.readOnly, // right-click menu (shows the actions + their keybindings) on editable blocks
    folding: true, // code folding + the fold gutter
    bracketPairColorization: { enabled: true },
    matchBrackets: "always",
    multiCursorModifier: "ctrlCmd", // VSCode's default (Cmd/Ctrl+Click adds a cursor)
    quickSuggestions: !opts.readOnly, // word-based IntelliSense as you type (editable only)
    suggestOnTriggerCharacters: !opts.readOnly,
    wordBasedSuggestions: opts.readOnly ? "off" : "currentDocument",
    tabCompletion: "on",
    autoClosingBrackets: "languageDefined",
    autoIndent: "full",
    formatOnPaste: true,
    cursorBlinking: "smooth",
    smoothScrolling: true,
    stickyScroll: { enabled: false }, // cramped at ~700px prose width; the fence stays scannable without it
  });
  if (opts.onChange) {
    const notify = opts.onChange;
    editor.onDidChangeModelContent(() => notify(editor.getValue()));
  }
  // ── The workbench keymap. `addAction` (not `addCommand`): actions surface in the right-click menu and the
  //    F1 command palette with their keybinding shown, so the shortcuts are discoverable, not folklore. They
  //    fire in read-only editors too — Run works on the read-only starter, and Cmd/Ctrl+E is exactly how a
  //    locked editor becomes editable. Everything else (multi-cursor Cmd/Ctrl+D, find Cmd/Ctrl+F, line move
  //    Alt+↑/↓, the palette F1, …) is already VSCode's own keymap via edcore.main — see the header note. ──
  if (opts.onRun) {
    const run = opts.onRun;
    editor.addAction({
      id: "synapse.run",
      label: "Run code",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      contextMenuGroupId: "1_synapse",
      contextMenuOrder: 1,
      run: () => run(),
    });
  }
  if (opts.onSubmit) {
    const submit = opts.onSubmit;
    editor.addAction({
      id: "synapse.submit",
      label: "Submit solution",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
      contextMenuGroupId: "1_synapse",
      contextMenuOrder: 2,
      run: () => submit(),
    });
  }
  if (opts.onToggleEdit) {
    const toggle = opts.onToggleEdit;
    editor.addAction({
      id: "synapse.toggleEdit",
      label: "Toggle editing",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyE],
      contextMenuGroupId: "1_synapse",
      contextMenuOrder: 3,
      run: () => toggle(),
    });
  }
  if (opts.onCopy) {
    const copy = opts.onCopy;
    editor.addAction({
      id: "synapse.copy",
      label: "Copy editor code",
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyC],
      contextMenuGroupId: "1_synapse",
      contextMenuOrder: 4,
      run: () => copy(),
    });
  }
  if (opts.onSave) {
    const save = opts.onSave;
    editor.addAction({
      id: "synapse.save",
      label: "Save in this browser",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => save(),
    });
  }
  // The fence language, not Monaco's id, which folds C into C++.
  let language = opts.language;
  const format = canFormat(language)
    ? installFormat(monaco, editor, {
        language: () => language,
        tabSize: () => (opts.tabSize == null ? null : (editor.getModel()?.getOptions().indentSize ?? opts.tabSize)),
        onFormatted: opts.onFormatted,
      })
    : async () => {};
  if (opts.onCursor) {
    const report = opts.onCursor;
    const notify = () => {
      const at = editor.getPosition();
      report(at?.lineNumber ?? 1, at?.column ?? 1, editor.getModel()?.getLineCount() ?? 1);
    };
    editor.onDidChangeCursorPosition(notify);
    editor.onDidChangeModelContent(notify);
    notify();
  }
  // Monaco's tab size lives on the MODEL, and a new model resets it from `detectIndentation`;
  // pin it there too so the status bar's "Spaces: N" is what Tab actually inserts.
  if (opts.tabSize != null) editor.getModel()?.updateOptions({ tabSize: opts.tabSize, indentSize: opts.tabSize });
  // One collection, replaced wholesale on every step (SourcePane calls this once per step change).
  const highlights = editor.createDecorationsCollection([]);
  /** The line the highlights keep in view. */
  let followed: number | null = null;
  const follow = () => {
    if (followed != null) editor.revealLineInCenterIfOutsideViewport(followed);
  };
  // Whatever sits under the editor grows and shrinks as the reader steps — output arrives, a strip
  // is opened — and each change can push the line being shown out of the space that is left.
  editor.onDidLayoutChange(follow);
  return {
    dispose: () => editor.dispose(),
    // monaco.editor.setTheme is GLOBAL (re-themes every editor) — cheap + idempotent. The reader's theme
    // toggle calls this so the editor recolors immediately instead of keeping its creation-time theme
    // until the next full reload.
    setTheme: (dark: boolean) => monaco.editor.setTheme(dark ? "synapse-dark" : "synapse-light"),
    setReadOnly: (readOnly: boolean) => {
      editor.updateOptions({
        readOnly,
        domReadOnly: readOnly,
        renderLineHighlight: readOnly ? "none" : "line",
        contextmenu: !readOnly,
        quickSuggestions: !readOnly,
        suggestOnTriggerCharacters: !readOnly,
        wordBasedSuggestions: readOnly ? "off" : "currentDocument",
      });
    },
    setValue: (value: string) => editor.setValue(value),
    format,
    getValue: () => editor.getValue(),
    setLanguage: (fenceLang: string) => {
      language = fenceLang;
      const model = editor.getModel();
      if (model) monaco.editor.setModelLanguage(model, monacoLanguage(fenceLang));
    },
    relayout: () => editor.layout(),
    focus: () => editor.focus(),
    applySettings: (look: EditorLook) => {
      if (look.theme != null) {
        monaco.editor.setTheme(themeId(look.theme, isDark()));
      }
      editor.updateOptions({
        ...(look.fontFamily != null ? { fontFamily: look.fontFamily } : {}),
        ...(look.fontSize != null ? { fontSize: look.fontSize, lineHeight: lineHeightFor(look.fontSize) } : {}),
        ...(look.tabSize != null ? { tabSize: look.tabSize } : {}),
      });
      if (look.tabSize != null) {
        editor.getModel()?.updateOptions({ tabSize: look.tabSize, indentSize: look.tabSize });
      }
    },
    goToLine: (line: number) => {
      // Clamped: the line comes from a compiler message about a buffer the author may have kept
      // editing, so it can point past the end by the time it is clicked.
      const last = editor.getModel()?.getLineCount() ?? 1;
      const at = Math.min(Math.max(Math.trunc(line), 1), last);
      editor.setPosition({ lineNumber: at, column: 1 });
      editor.revealLineInCenter(at);
      editor.focus();
    },
    setLineHighlights: (executed: number | null, next: number | null) => {
      const decos: monaco.editor.IModelDeltaDecoration[] = [];
      if (executed != null && executed === next) {
        // A loop on one line, or a return: the line that just ran is the one about to run again.
        // Two decorations here would paint both arrows at the same gutter spot, the red one over
        // the green, so it reads as one arrow — one decoration draws them stacked instead.
        decos.push({
          range: new monaco.Range(executed, 1, executed, 1),
          options: {
            isWholeLine: true,
            className: "wb-source-next-line",
            linesDecorationsClassName: "wb-source-both-gutter",
          },
        });
      } else if (executed != null) {
        decos.push({
          range: new monaco.Range(executed, 1, executed, 1),
          options: {
            isWholeLine: true,
            className: "wb-source-done-line",
            linesDecorationsClassName: "wb-source-done-gutter",
          },
        });
      }
      if (next != null && next !== executed) {
        decos.push({
          range: new monaco.Range(next, 1, next, 1),
          options: {
            isWholeLine: true,
            className: "wb-source-next-line",
            linesDecorationsClassName: "wb-source-next-gutter",
          },
        });
      }
      highlights.set(decos);
      // Follow the line about to run; fall back to the one that just did, so the last step of a
      // trace still scrolls somewhere rather than nowhere.
      followed = next ?? executed;
      follow();
    },
  };
}

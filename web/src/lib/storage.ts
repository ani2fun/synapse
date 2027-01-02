// The one `localStorage` accessor. Every preference in the app persists through here: reader
// prefs, reading progress, the sidebar face, the workbench language, the problem-page panes, the
// theme.
//
// Both read and write swallow failure by design — Safari's private mode and a
// cookies-disabled profile both make `localStorage` throw rather than return `null`, and a
// preference that cannot be saved must never take the page down with it. The explicit
// `typeof window` check below covers Astro's server render, which has no `window` at all.
//
// Any new preference feature should add its own key here rather than reinventing the accessor.

/** Read a key; absent, unreadable, storage-denied, or server-rendered (no `window`) all read
 *  as `null`. */
export function get(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write a key; a denied write (or no `window`) is silently a no-op. */
export function set(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // swallow — see the module doc.
  }
}

/** Drop a key; a denied removal (or no `window`) is silently a no-op. Used by the account
 *  page's "erase all my data", which must be able to take reading progress with it. */
export function remove(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // swallow — see the module doc.
  }
}

/** Drop every key under a prefix. The inventory below holds two kinds of name: exact keys, which
 *  `remove` handles, and PREFIXES, whose real keys are minted at runtime and so cannot be listed
 *  ahead of time. The account page's "erase all my data" needs both. Enumeration and removal are
 *  guarded together — a profile that denies `localStorage` throws on `key()` just as it does on
 *  `getItem`. */
export function removeByPrefix(prefix: string): void {
  if (typeof window === "undefined") return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key !== null && key.startsWith(prefix)) doomed.push(key);
    }
    // Collected first: removing during the walk reindexes the store underneath it.
    for (const key of doomed) window.localStorage.removeItem(key);
  } catch {
    // swallow — see the module doc.
  }
}

// ── the key inventory ───────────────────────────────────────────────────────────────────────
// One name per feature, spelled once, so a typo in a second call site can't silently start a
// new key instead of colliding with a lint.

/** The four-field reading-preferences pack (size · leading · family · width). */
export const READER_PREFS_KEY = "reader-prefs";
/** The newline-set of finished lesson paths (`progress.ts`). */
export const READER_PROGRESS_KEY = "reader-progress";
/** The last lesson path opened — the library's "continue where you left off" card. */
export const READER_LAST_KEY = "reader-last";
/** The sidebar's persisted face: expanded / compact / hidden. */
export const READER_SIDEBAR_KEY = "reader-sidebar";
/** The dashboard book table's sort, as `key:dir` (`bookSort.ts`); absent means the authored order. */
export const LIBRARY_SORT_KEY = "library-sort";
/** The problem workbench's two-pane split percentage. */
export const PROBLEM_PANE_KEY = "problem-pane";
/** The problem workbench's remembered editorial approach tab. */
export const PROBLEM_APPROACH_KEY = "problem-approach";
/** Which side of the workbench a problem OPENS on — `"think"`, `"code"` or `"notes"`. Absent means Think,
 *  because the method the page is built around says the plan comes first.
 *
 *  Written only by the explicit pin, never by switching tabs: peeking at the editor is not the
 *  same statement as "this is how I want to start", and a preference a casual click can
 *  overwrite is not a preference. */
export const PROBLEM_MODE_KEY = "problem-mode";
/** The reader's PINNED code language, as a canonical token (`python`, `java`, `cpp`, …). Every
 *  code surface opens on it — a lesson's language tabs, the runnable workbench, the solution
 *  viewer — and a pin on any of them writes it (`lib/execution/pinnedLanguage`).
 *
 *  Written only by a pin, never by switching tabs, for the reason `PROBLEM_MODE_KEY` gives: a
 *  glance at the C++ version is not "show me C++ everywhere". The value is still `wb-language`
 *  so a reader keeps the language this key held before it became a pin. */
export const LANGUAGE_PIN_KEY = "wb-language";
/** The signed-in session's refresh token, which is how a sign-in survives quitting the browser
 *  (`lib/islands/auth/sessionToken`). A credential, unlike everything else here: it is removed at
 *  sign-out and when Keycloak rejects it, and it is never logged. */
export const AUTH_REFRESH_KEY = "auth-refresh-token";
/** The same session's access token, reused by the next page until it is about to expire, so a page
 *  load does not repeat the Keycloak handshake. A credential under the same rules as the refresh
 *  token beside it, and worth less: it lives minutes, not days. */
export const AUTH_ACCESS_KEY = "auth-access-token";
/** `"dark" | "light"` — read pre-paint by `Base.astro`'s inline bootstrap script too. */
export const THEME_KEY = "theme";
/** `"normal" | "ring"` — the mouse pointer's style, site-wide (`lib/pointer`). A preference of the
 *  device, like the theme. */
export const POINTER_KEY = "pointer";
/** The listen bar's voice — one of the server's voice ids. A preference of the device, like the
 *  theme, so "erase my data" leaves it. */
export const LISTEN_VOICE_KEY = "listen-voice";
/** The listen bar's playback speed (`"1"` … `"2"`) — `playbackRate`, never a synthesis setting. */
export const LISTEN_RATE_KEY = "listen-rate";
/** The audio transcript's playback speed (`"0.5"` … `"1.5"`). Its own key, not the listen bar's: a
 *  learner slows a recording in a foreign language down, and speeds a lesson read aloud up. */
export const TRANSCRIPT_RATE_KEY = "transcript-rate";
/** The diagram editors' two-pane split percentage. Shared by `/d2` and `/mermaid`: how wide the
 *  source pane sits is a preference about the workspace, not about the language in it. */
export const DIAGRAM_LAB_PANE_KEY = "diagram-lab-pane";
/** The diagram editors' in-progress diagram — a key PREFIX. The language is appended, and a
 *  diagram opened from a lesson appends its path and ordinal too (see `diagramlab/Lab`), so two
 *  languages and two diagrams never overwrite each other's autosave. No account is involved: a
 *  diagram only becomes anyone's when it is copied into a lesson or proposed as an edit. */
export const DIAGRAM_LAB_DRAFT_PREFIX = "diagram-lab-draft";
/** `/viz` writes the BLANK d2 draft (`diagram-lab-draft:d2`) and navigates — that is how "Open in
 *  /d2" hands a traced figure over, since `Lab` opens on `storageGet(draftKey) ?? starter`. Named
 *  here rather than left implicit: a second page writing another page's key is a real coupling,
 *  and an unwritten one is the kind that rots. */
export const D2_BLANK_DRAFT_KEY = `${DIAGRAM_LAB_DRAFT_PREFIX}:d2`;
/** The viz lab's two-pane split percentage. Its own key, not the diagram editors': the panes hold
 *  different things (a canvas beside an editor, rather than two views of one document), so a
 *  reader's preferred width for one says nothing about the other. */
export const VIZ_LAB_PANE_KEY = "viz-lab-pane";
/** The viz lab's in-progress program — a key PREFIX with the language appended, so switching tabs
 *  does not have one language's draft overwrite the other's. */
export const VIZ_LAB_DRAFT_PREFIX = "viz-lab-draft";
/** The viz lab's structure choice, stored as the composed `<structure>[:<root>]` hint — the same
 *  spelling a `viz=` fence carries and the URL's `?s=` uses, so the three never need translating. */
export const VIZ_LAB_HINT_KEY = "viz-lab-hint";
/** The viz lab's stdin box. Shared by Run and Trace, so it is remembered like the buffer is. */
export const VIZ_LAB_STDIN_KEY = "viz-lab-stdin";
/** The link a lesson's "Visualise" button has just opened, left for the viz lab to take: the one
 *  thing that lets the lab trace a linked program without being asked (`vizlab/link.ts`). */
export const VIZ_LAB_TRACE_KEY = "viz-lab-trace";
/** The code lab's open buffers: a JSON list of `{id, name, language, source}`. One key for the
 *  whole list, because tabs are added, renamed and closed together and a half-written list is
 *  worse than a lost keystroke. */
export const CODE_LAB_TABS_KEY = "code-lab-tabs";
/** Which of the code lab's tabs is on screen, by tab id. */
export const CODE_LAB_ACTIVE_KEY = "code-lab-active";
/** The code lab's Input box. One for the page rather than one per tab: it is the program's stdin
 *  for whatever tab is run next, which is how the reference editors behave. */
export const CODE_LAB_STDIN_KEY = "code-lab-stdin";
/** The code lab's editor look: theme, tab size, font family, font size (JSON). */
export const CODE_LAB_SETTINGS_KEY = "code-lab-settings";
/** The code lab's editor/IO split percentage (the column seam). */
export const CODE_LAB_PANE_KEY = "code-lab-pane";
/** The code lab's Input/Output split percentage (the row seam inside the right pane). */
export const CODE_LAB_IO_PANE_KEY = "code-lab-io-pane";
/** The content editor's per-page draft key PREFIX — the username and lesson path are appended
 *  (`content-draft:<username>:<lesson-path>`) so one browser can hold a draft for each page a
 *  contributor is editing, and a draft never leaks across accounts. See islands/authoring/draft. */
export const CONTENT_DRAFT_PREFIX = "content-draft:";
/** The popup codebench's edited buffer — a key PREFIX. The username, the page path, the language
 *  and a fingerprint of the authored fence are appended, so two snippets never overwrite each
 *  other's draft, a draft never surfaces under another account, and an edit to the lesson retires
 *  the draft that no longer applies. See islands/widgets/codebenchDraft. */
export const CODEBENCH_DRAFT_PREFIX = "codebench-draft:";
/** The problem page's live test suite — a key PREFIX. The username and the problem path are
 *  appended (`tests-draft:<username>:<problem-path>`), so one account's scratch inputs never
 *  surface under another and two problems never overwrite each other.
 *
 *  Inputs only: the cases the reader appended and the values they typed. Verdict ticks and run
 *  output are deliberately NOT here — see islands/workbench/testsDraft. */
export const TESTS_DRAFT_PREFIX = "tests-draft:";
/** The design canvas's in-progress draft — a key PREFIX. The username and the problem path
 *  are appended (`canvas-draft:<username>:<problem-path>`), so a draft never surfaces under
 *  another account and two problems never overwrite each other. SAVED entries are not here:
 *  they are the account's, in Postgres, the way submissions are. See islands/canvas/draft. */
export const CANVAS_DRAFT_PREFIX = "canvas-draft:";
/** The problem page's Notes tab — a key PREFIX. The username and the problem path are appended
 *  (`problem-notes:<username>:<problem-path>`), so one account's notes never surface under another
 *  and two problems never overwrite each other. See islands/notes/store. */
export const PROBLEM_NOTES_PREFIX = "problem-notes:";

/**
 * The workbench's cross-island contracts. Islands cannot share signals, so every seam becomes a
 * named CustomEvent or a window-scoped provider — ALL of them declared here, once, because an
 * event name in two files is a typo waiting to disagree.
 */

/** Dispatched ON a workbench root by the editorial (copy-to-editor). detail: LoadCode. The event
 *  itself is the tick — re-dispatching the same code fires again by construction. */
export const LOAD_CODE = "synapse:load-code";
export interface LoadCode {
  language: string;
  code: string;
}

/** Dispatched ON a workbench root by the Submissions rows (reproduce a failing input).
 *  detail: UseCase — the TestsPanel appends and selects it. */
export const USE_CASE = "synapse:use-case";
export interface UseCase {
  args: Record<string, string>;
  expected: string | null;
}

/** Dispatched (bubbling) FROM a workbench root when a submit lifecycle completes — the
 *  Submissions tab refetches on it. */
export const SUBMITTED = "synapse:submitted";

/** Dispatched (bubbling) FROM a workbench root on every buffer edit / tab switch — the coach
 *  pane snapshots it at send time. detail: CodeSnapshot. */
export const CODE_CHANGED = "synapse:code-changed";
export interface CodeSnapshot {
  source: string;
  language: string;
}

/** Fired on window when the auth state flips (the auth store dispatches; gates re-render). */
export const AUTH_CHANGED = "synapse:auth-changed";

/** Fired on window to open the reader's nav drawer (the book's contents). Two surfaces in other
 *  islands raise it: the problem page's Browse pill (its docked nav bar has no sidebar column of
 *  its own) and the lesson page's reader menu (`islands/reader/menu`, its Browse row).
 *  `reader.ts` (already loaded for progress/prefs) opens the same drawer the desktop Browse pill
 *  drives; that pill sits in reader.ts's own markup and is wired directly. */
export const OPEN_CONTENTS = "synapse:open-contents";

/** Fired on window to open the ⌘K palette. The reader menu's Search Book row raises it with the
 *  lesson's book as `detail.book`, which scopes both the title ranking and the server's full-text
 *  search to that book; no detail opens the palette unscoped, as ⌘K does. */
export const OPEN_SEARCH = "synapse:open-search";
export interface OpenSearch {
  book?: SearchScope;
}
/** The one book a palette search is confined to — its slug (the wire's `bookSlug`) and the
 *  title the scope chip shows. */
export interface SearchScope {
  slug: string;
  title: string;
}

/** Fired on window after the light/dark theme flips, from whichever control flipped it (the
 *  header toggle or the reader menu's settings). Every theme control re-reads `<html>.dark` on
 *  it, so two controls never disagree about which theme is on. detail: `{ dark: boolean }`. */
export const THEME_CHANGED = "synapse:theme-changed";
export interface ThemeChanged {
  dark: boolean;
}

/** Fired on window after the mouse pointer's style changes in the reader menu's settings. The
 *  island that draws the ring re-reads the choice on it. No detail. */
export const POINTER_CHANGED = "synapse:pointer-changed";

/** Fired on window when the reader pins a code language (`lib/execution/pinnedLanguage`).
 *  Every code surface on the page that offers that language switches to it, and every pin
 *  repaints — including the ones on blocks that lack the language, which must stop reading as
 *  pressed. detail: LanguagePinned, the CANONICAL token. */
export const LANGUAGE_PINNED = "synapse:language-pinned";
export interface LanguagePinned {
  language: string;
}

/** The relayout nudge — panes that unhide a Monaco fire it so the editor re-measures. */
export const RELAYOUT = "synapse:relayout";

/** Fired on window when the lazy viz loader has installed `__synapseViz` — workbenches
 *  re-render so the Visualise button appears (its presence is a render-time check). */
export const VIZ_READY = "synapse:viz-ready";

/** Fired on window by surfaces that render markdown LATE (the editorial pane) and may have
 *  planted fresh `.viz-widget`s — the viz loader re-sweeps (mounting is marker-idempotent),
 *  loading the wasm first if the page had no reason to before. */
export const VIZ_RESCAN = "synapse:viz-rescan";

declare global {
  interface Window {
    /** The auth store installs the real provider; absent = anonymous. */
    __synapseAuth?: () => boolean;
    /** The signed-in handle, or null when anonymous. Separate from `__synapseAuth` because the
     *  gates only ever need the boolean, while anything that KEYS per-account storage needs the
     *  name — the codebench's draft does. Same seam rather than an import: the codebench modal
     *  mounts on every page kind, and pulling in the auth store would drag its module graph into
     *  every page's eager bundle. */
    __synapseUser?: () => string | null;
    /** Whether the session question has an answer yet. False from page load until the auth store
     *  has restored a session or found none; `__synapseUser` is null in both, and a surface that
     *  stores something per account must tell "signed out" from "not known yet". */
    __synapseAuthSettled?: () => boolean;
    /** Start the sign-in redirect. A seam for the same reason as `__synapseUser`: a signed-out
     *  Run must ask for an account (the server refuses an anonymous run), and the workbench
     *  cannot import the auth store without growing every page's eager bundle. */
    __synapseSignIn?: () => void;
    /** The viz loader installs the viz entry; its presence is what makes Visualise render at all. */
    __synapseViz?: (detail: {
      language: string;
      source: string;
      vizHint: string;
      stdin: string;
    }) => void;
    /** The viz crate's bearer, indirected: the auth store sets THIS; the viz loader hands the
     *  wasm a wrapper that reads it per-request — so identity and the lazy wasm can load in
     *  either order and a token refresh needs no re-install. */
    __synapseVizToken?: () => string | null;
    /** The docked player, installed by the same loader alongside `__synapseViz` — the `/viz`
     *  page's seam into the wasm. The page owns the buffer, the stdin and the structure; the
     *  panel owns the canvas and the playback, and the two only ever meet here. `mount` is
     *  idempotent, and every verb answers `false`/`null` rather than throwing when the panel is
     *  not up yet, because the page renders before the wasm arrives. */
    __synapseVizPanel?: {
      mount: (host: HTMLElement) => boolean;
      /** The page's SECOND wasm surface: the call stack, the program's output and the prompt a
       *  waiting program is stopped at. It goes under the editor rather than under the canvas,
       *  because every one of those reads the code. Same store as `mount`, so the two cannot
       *  disagree about which step is on screen. */
      mountConsole: (host: HTMLElement) => boolean;
      trace: (detail: {
        language: string;
        source: string;
        vizHint: string;
        stdin: string;
      }) => boolean;
      /** Follow the reader's step: the line that just EXECUTED and the line about to, both
       *  1-indexed, either null when there is no such line. The crate reports lines and nothing
       *  else — what a painted line looks like is the page's business, and the page is the one
       *  holding the editor. One listener; a second call replaces the first. */
      onCursor: (listener: (executed: number | null, next: number | null) => void) => void;
      /** The step on screen, or the whole walkthrough, as d2 SOURCE (no fence — the page owns
       *  the markdown wrapper). Null when there is nothing traced to export. */
      exportD2: (mode: "step" | "walkthrough") => string | null;
      /** The structure tokens the crate can draw — the picker's only source. */
      structures: () => string[];
      /** Turn to Frames & objects, the lens that needs no structure and no root. For a program that
       *  arrived by link and names neither. */
      lookAtMemory: () => void;
      /** Take the trace off both surfaces. For when the traced code is EDITED: a trace of other
       *  code paints its arrows onto the wrong lines, and its prompt would answer for a program
       *  that no longer exists. */
      clear: () => void;
    };
  }
}

export function isAuthed(): boolean {
  return window.__synapseAuth?.() ?? false;
}

/** Whether it is known who is reading. Before this `currentUser()` is null for everybody, so do
 *  not load or save anything per account — `followOwner` (`ownedDraft.ts`) waits for it. */
export function isAuthSettled(): boolean {
  return window.__synapseAuthSettled?.() ?? false;
}

/** Send the reader to sign in. A no-op until the auth store has installed the seam, which is
 *  the moment before the header chip could offer the same thing. */
export function requestSignIn(): void {
  window.__synapseSignIn?.();
}

/** The signed-in handle, or null when anonymous (or before the auth store has installed its
 *  provider). Read per call — a sign-in mid-session changes the answer without a re-install. */
export function currentUser(): string | null {
  return window.__synapseUser?.() ?? null;
}

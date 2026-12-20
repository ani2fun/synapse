/**
 * The auth store + boot flow.
 *
 * Islands cannot share a signal, so the singleton lives here as a plain module (Vite dedupes it
 * into one shared chunk, so the header chip, the account page and the admin page all observe the
 * SAME instance) with a subscribe/notify seam plus the window-scoped contracts the
 * workbench/problem gates read. The state starts `loading` — never a "Sign in" flash before
 * the session is known — adopts the session by echoing `GET /api/me` (the SERVER, not the token,
 * is the identity authority), and a 30 s loop refreshes the token when < 60 s remain; a refresh
 * Keycloak rejects degrades to `anonymous`, in every open tab. Every failure lands on `anonymous`,
 * never an error page. NEVER logs a token.
 *
 * A page first tries the access token the previous page saved (`resumeAuth`), and only asks
 * Keycloak when there is none or our server refuses it. A saved token is a GUESS until `/api/me`
 * accepts it, so it never reaches the shared bearer seam before then: an island that met a 401 from
 * it would conclude its feature is off, or load one account's data under another's key. The one
 * caller that cannot wait — a private lesson, which has nothing to show until it has asked — takes
 * it explicitly from `earlyBearer()` and handles the refusal itself. Everyone else has `settled()`.
 */

import * as api from "../../lib/api/client";
import type { Me } from "../../lib/api/client";
import * as log from "../../lib/log";
import * as storage from "../../lib/storage";
import type { AuthHandle } from "../../lib/islands/auth/loader";
import { bootAuth, resumeAuth } from "../../lib/islands/auth/loader";
import { forgetAccess, isRejected } from "../../lib/islands/auth/sessionToken";
import { AUTH_CHANGED } from "../workbench/contracts";
import { askUntilAnswered } from "./adoption";

// ─────────────────────────────────────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────────────────────────────────────

export type AuthState =
  | { readonly kind: "loading" }
  | { readonly kind: "anonymous" }
  | { readonly kind: "authed"; readonly me: Me };

let state: AuthState = { kind: "loading" };
/** The live keycloak handle — session-scoped, owned here (a JS object). */
let handle: AuthHandle | null = null;
let booted = false;
let seamsInstalled = false;

const listeners = new Set<() => void>();

export function getState(): AuthState {
  return state;
}

/**
 * Subscribe to state flips; returns an unsubscribe.
 *
 * NOTIFY-ONLY: the listener is not called on registration, so a subscriber that read the state
 * before subscribing has a snapshot that may already be stale. Read `getState()` again after
 * subscribing — `useSyncExternalStore` (what `Chip.tsx` uses) does this for you, and the gap is
 * how the header chip once got stuck on its placeholder for a whole session.
 */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let announceBearer: (token: string | null) => void = () => {};
const firstBearer = new Promise<string | null>((resolve) => {
  announceBearer = resolve;
});

let announceSettled: (state: AuthState) => void = () => {};
const firstSettled = new Promise<AuthState>((resolve) => {
  announceSettled = resolve;
});

/** The first token this page holds, BEFORE `/api/me` has accepted it; null once the caller is known
 *  to be anonymous. For a fetch the server gates itself. The token may be one an earlier page saved
 *  and can still be refused — a 401 then means "await `settled()` and ask again", never "signed
 *  out". */
export function earlyBearer(): Promise<string | null> {
  return firstBearer;
}

/** The first state that is not `loading`. Later flips (a sign-out) come through `subscribe`. */
export function settled(): Promise<AuthState> {
  return firstSettled;
}

/** The current bearer, or null until the server has adopted the session — read afresh per call (a
 *  refresh needs no re-install). The api client and the viz wasm both read the token through this. */
function currentToken(): string | null {
  return state.kind === "authed" ? (handle?.token() ?? null) : null;
}

/** The bearer seam + the workbench/viz window contracts. Installed ONCE, before the first
 *  `/api/me` — the getters read the live `handle`/`state`, so a token refresh needs no re-install. */
function installSeams(): void {
  if (seamsInstalled) return;
  seamsInstalled = true;
  api.installTokenProvider(currentToken);
  // The viz wasm's bearer seam (contracts.ts) — identity and the lazy wasm load in either order.
  window.__synapseVizToken = currentToken;
  // The workbench/problem gates read this at render time (contracts.ts).
  window.__synapseAuth = () => state.kind === "authed";
  // The codebench keys its draft per account (contracts.ts) — the gates need only the boolean
  // above, but a per-account storage key needs the name.
  window.__synapseUser = () => (state.kind === "authed" ? state.me.username : null);
  // Panes that store something per account wait for this before they load it (contracts.ts).
  window.__synapseAuthSettled = () => state.kind !== "loading";
  // A signed-out Run asks for a sign-in instead of a run the server would refuse (contracts.ts).
  window.__synapseSignIn = () => signIn();
}

/** Flip the state: notify Preact subscribers AND dispatch AUTH_CHANGED so already-mounted
 *  workbenches / problem pages re-render their Edit/Submit gates. */
function setState(next: AuthState): void {
  state = next;
  announceBearer(currentToken());
  announceSettled(next);
  for (const listener of listeners) listener();
  window.dispatchEvent(new Event(AUTH_CHANGED));
}

export function isAuthed(): boolean {
  return state.kind === "authed";
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOT — the saved access token, else config → check-sso (PKCE S256) → adopt → refresh loop
// ─────────────────────────────────────────────────────────────────────────────

/** Idempotent: the header island calls this on every page; it runs once per document. */
export async function boot(): Promise<void> {
  if (booted) return;
  booted = true;
  installSeams();
  if (await resume()) return;

  let config: api.AuthConfig;
  try {
    config = await api.authConfig();
  } catch {
    log.warn("auth: config unavailable — staying anonymous");
    setState({ kind: "anonymous" });
    return;
  }
  log.debug(`auth: config realm '${config.realm}' at ${config.url} (client ${config.clientId})`);

  try {
    handle = await bootAuth(config);
  } catch (error) {
    log.warn(`auth: boot failed — staying anonymous (${describe(error)})`);
    setState({ kind: "anonymous" });
    return;
  }

  if (!handle.authenticated) {
    log.info("auth: check-sso → anonymous");
    setState({ kind: "anonymous" });
    return;
  }
  if (!(await adopt(handle))) {
    log.info("auth: check-sso → anonymous (server did not adopt the token)");
    setState({ kind: "anonymous" });
  }
  followSignOutElsewhere();
  void refreshLoop(REFRESH_POLL_MS);
}

/** Carry on from an earlier page's access token. False when there is none, or when our server will
 *  not have it — the token is dropped then, and the full handshake decides. */
async function resume(): Promise<boolean> {
  handle = resumeAuth(api.authConfig);
  if (!handle) return false;
  log.debug("auth: resuming with the saved access token");
  if (!(await adopt(handle))) {
    log.info("auth: saved access token not accepted — asking Keycloak");
    forgetAccess();
    handle = null;
    return false;
  }
  followSignOutElsewhere();
  // At once, not in 30 s: the saved token may have little more than that left.
  void refreshLoop(0);
  return true;
}

/** The session is adopted only when OUR server verifies the token (`/api/me`). A server that is
 *  restarting has not refused anybody, so it is asked again before the token counts as refused. */
async function adopt({ token }: AuthHandle): Promise<boolean> {
  const unproven = token();
  if (!unproven) return false;
  announceBearer(unproven);
  try {
    const me = await askUntilAnswered(() => api.me(unproven), sleep);
    setState({ kind: "authed", me });
    log.info(`auth: adopted @${me.username}${me.admin ? " (admin)" : ""}`);
    return true;
  } catch (error) {
    log.debug(`auth: the server did not adopt the token (${describe(error)})`);
    return false;
  }
}

/** Another tab dropping the saved token means the session is over — it signed out, or Keycloak
 *  rejected it. `storage` events fire only in the OTHER tabs. */
function followSignOutElsewhere(): void {
  window.addEventListener("storage", (event) => {
    if (event.key !== storage.AUTH_REFRESH_KEY || event.newValue !== null) return;
    if (state.kind !== "authed") return;
    log.info("auth: session ended in another tab — signed out");
    handle?.clear();
    setState({ kind: "anonymous" });
  });
}

const REFRESH_POLL_MS = 30_000;

/** Poll every 30 s after `firstDelay`, refreshing when < 60 s remain. Only Keycloak's refusal means
 *  the session is gone: a laptop waking up with no network yet must not sign the reader out, so any
 *  other failure just waits for the next tick. Polls `updateToken` on an interval rather than
 *  relying on keycloak-js's `onTokenExpired` callback. */
async function refreshLoop(firstDelay: number): Promise<void> {
  for (let delay = firstDelay; ; delay = REFRESH_POLL_MS) {
    await sleep(delay);
    if (state.kind !== "authed") return;
    try {
      await handle?.updateToken(60);
    } catch (error) {
      if (!isRejected(error)) {
        log.warn("auth: session refresh failed — will retry");
        continue;
      }
      log.warn("auth: session refresh rejected — signed out");
      setState({ kind: "anonymous" });
      return;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SESSION ACTIONS
// ─────────────────────────────────────────────────────────────────────────────

export function signIn(): void {
  handle?.login();
}

export function signOut(): void {
  handle?.logout(window.location.origin);
  setState({ kind: "anonymous" });
  log.info("auth: signed out");
}

export function accountUrl(): string | null {
  return handle?.accountUrl() ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT ACTIONS
// Deleting the account orchestrates erase → delete → sign-out ON THE CLIENT, so the server's
// identity context never depends on submissions.
// ─────────────────────────────────────────────────────────────────────────────

/** The browser-side state the account owns — reading preferences + progress. Theme is a
 *  preference of the DEVICE, not "my data", so it's excluded. */
const LOCAL_KEYS = [
  storage.READER_PREFS_KEY,
  storage.READER_PROGRESS_KEY,
  storage.READER_LAST_KEY,
] as const;

/** Both callers run while still signed in — the erase legs need the bearer, and `deleteAccount`
 *  only signs out afterwards — so the handle needed for the per-account sweep is still readable. */
function clearReaderStorage(): void {
  for (const key of LOCAL_KEYS) storage.remove(key);
  // These drafts are keyed per account, so their real key names are minted at runtime
  // and cannot sit in the list above.
  if (state.kind === "authed") {
    storage.removeByPrefix(`${storage.CODEBENCH_DRAFT_PREFIX}${state.me.username}:`);
    storage.removeByPrefix(`${storage.CANVAS_DRAFT_PREFIX}${state.me.username}:`);
    storage.removeByPrefix(`${storage.TESTS_DRAFT_PREFIX}${state.me.username}:`);
    storage.removeByPrefix(`${storage.PROBLEM_NOTES_PREFIX}${state.me.username}:`);
    storage.removeByPrefix(`${storage.CONTENT_DRAFT_PREFIX}${state.me.username}:`);
  }
}

/** Erase every submission of the caller ("reset my data"). Returns the deleted count. */
export async function eraseSubmissions(): Promise<number> {
  const result = await api.eraseSubmissions();
  return result.deleted;
}

/** Reset the caller's completion progress — clears the ✓ ticks BOTH server-side and in this
 *  browser's local set. Submissions are untouched (this is not "erase my data"). Returns the
 *  server row count removed. */
export async function resetProgress(): Promise<number> {
  const result = await api.resetProgress();
  storage.remove(storage.READER_PROGRESS_KEY);
  return result.deleted;
}

/** Erase server data (submissions + canvas entries + notes + progress) AND this browser's reading
 *  state, then reload. Every store the account owns is named here — a leg left out is data that
 *  outlives the erase that promised to remove it. */
export async function eraseAllData(): Promise<void> {
  await api.eraseSubmissions();
  await api.eraseCanvasEntries();
  await api.eraseNotes();
  await api.resetProgress();
  clearReaderStorage();
  window.location.reload();
}

/** Erase → delete → sign out; any failed leg throws before the next, stopping the chain. */
export async function deleteAccount(): Promise<void> {
  await api.eraseSubmissions();
  await api.eraseCanvasEntries();
  await api.eraseNotes();
  await api.resetProgress();
  await api.deleteMe();
  clearReaderStorage();
  signOut();
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

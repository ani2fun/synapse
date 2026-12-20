// ──────────────────────────────────────────────────────────────────
// THE SAVED SESSION — the tokens the next page starts from
// ──────────────────────────────────────────────────────────────────
// Keycloak's SSO cookie has no expiry for a GitHub login, so quitting the browser loses it and
// check-sso answers "anonymous" while the 30-day session is still alive on the server. The refresh
// token kept here is what picks that session back up on the next page.
//
// The realm ROTATES refresh tokens, and using one too often ends the session outright. So every
// refresh runs under one lock shared by the tabs, and starts from whatever token is saved: a tab
// holding the token another tab has since replaced would otherwise spend it. NEVER log a token.
//
// The ACCESS token is kept beside it, and for a different reason: speed. Asking Keycloak who the
// reader is costs two hidden iframes and a token exchange, and a lesson in a private book cannot be
// requested until it has answered. A page that finds an access token with life left uses it and asks
// Keycloak nothing. Refreshing on every page instead would be as quick and is NOT safe: it spends a
// rotating token per click, and a reader who leaves before the answer lands loses its replacement.

import * as storage from "../../storage";

/** The part of keycloak-js this module drives. */
export interface RefreshClient {
  refreshToken?: string | undefined;
  token?: string | undefined;
  tokenParsed?: AccessClaims | undefined;
  idToken?: string | undefined;
  /** Seconds this device's clock runs ahead of Keycloak's; null until a token has been issued. */
  timeSkew?: number | null | undefined;
  updateToken(minValidity: number): Promise<boolean>;
}

/** The claim this module reads off an access token. */
export interface AccessClaims {
  exp?: number;
}

/** An access token an earlier page was issued, with what a client needs to carry on from it. The
 *  ID token is the hint that lets Keycloak sign out without stopping to ask "are you sure?". */
export interface SavedAccess {
  readonly token: string;
  readonly idToken?: string | undefined;
  readonly timeSkew: number;
  readonly claims: AccessClaims;
}

/** Below this many seconds of life an access token is not worth starting a page on. */
const MIN_REUSE_SECONDS = 30;

/** A forced refresh: spend the token whatever the access token's remaining life. */
const FORCE = -1;
const LOCK = "synapse-auth-refresh";

function exclusive<T>(task: () => Promise<T>): Promise<T> {
  // Absent outside a secure context, where a second tab's refresh is the risk accepted.
  return navigator.locks ? navigator.locks.request(LOCK, task) : task();
}

/** Keycloak answered and said no — the token or its session is over. A network failure or a 5xx is
 *  not this: the session may be fine, so it must not cost the reader their sign-in. */
export function isRejected(error: unknown): boolean {
  return (error as { response?: { status?: number } } | null)?.response?.status === 400;
}

/** Keep the client's current tokens for the next page. */
export function saveSession(client: RefreshClient): void {
  if (client.refreshToken) storage.set(storage.AUTH_REFRESH_KEY, client.refreshToken);
  if (client.token) {
    const { token, idToken, timeSkew } = client;
    storage.set(storage.AUTH_ACCESS_KEY, JSON.stringify({ token, idToken, timeSkew: timeSkew ?? 0 }));
  }
}

/** The refresh token goes LAST: its removal is the event that signs the other tabs out. */
export function forgetSession(): void {
  forgetAccess();
  storage.remove(storage.AUTH_REFRESH_KEY);
}

/** Drop only the access token — the session may be fine, this token is not. */
export function forgetAccess(): void {
  storage.remove(storage.AUTH_ACCESS_KEY);
}

/** Whether this browser has been signed in and not signed out: a hint to prepare for a reader,
 *  never proof of one. */
export function hasSavedSession(): boolean {
  return storage.get(storage.AUTH_REFRESH_KEY) !== null;
}

/** The claims of a JWT, unverified: the server is what verifies a token, this only reads its age. */
function claimsOf(token: string): AccessClaims {
  const payload = (token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload)) as AccessClaims;
}

/** The saved access token, if it has enough life left to start a page on. Null without a refresh
 *  token beside it: that pair is the session, and half of one cannot be kept alive. */
export function savedAccess(): SavedAccess | null {
  const raw = storage.get(storage.AUTH_ACCESS_KEY);
  if (!raw || !hasSavedSession()) return null;
  try {
    const { token, idToken, timeSkew } = JSON.parse(raw) as Omit<SavedAccess, "claims">;
    const claims = claimsOf(token);
    const left = (claims.exp ?? 0) + timeSkew - Date.now() / 1000;
    return left >= MIN_REUSE_SECONDS ? { token, idToken, timeSkew, claims } : null;
  } catch {
    return null; // not something this module wrote: the full handshake replaces it
  }
}

/** Put a client where the page that saved `access` left off. `init({ token })` is not this: it
 *  forces a refresh, which is the round trip — and the spent token — reuse exists to avoid. */
export function adoptAccess(client: RefreshClient, access: SavedAccess): void {
  client.token = access.token;
  client.tokenParsed = access.claims;
  client.idToken = access.idToken;
  client.timeSkew = access.timeSkew;
}

async function refreshFromSaved(client: RefreshClient, minValidity: number): Promise<boolean> {
  const saved = storage.get(storage.AUTH_REFRESH_KEY);
  if (saved) client.refreshToken = saved;
  try {
    const refreshed = await client.updateToken(minValidity);
    // Only a refresh has anything new to keep. Saving regardless would put this tab's older access
    // token over the fresher one another tab has just been issued.
    if (refreshed) saveSession(client);
    return refreshed;
  } catch (error) {
    if (isRejected(error)) forgetSession();
    throw error;
  }
}

/** Refresh when fewer than `minValidity` seconds remain; resolves false when still valid. Rejects
 *  when the refresh fails — `isRejected` says whether the session is over. */
export function refreshSession(client: RefreshClient, minValidity: number): Promise<boolean> {
  return exclusive(() => refreshFromSaved(client, minValidity));
}

/** Pick up a saved session on a client check-sso found no session for. True when it is signed in. */
export function restoreSession(client: RefreshClient): Promise<boolean> {
  return exclusive(async () => {
    if (!storage.get(storage.AUTH_REFRESH_KEY)) return false;
    try {
      await refreshFromSaved(client, FORCE);
      return true;
    } catch {
      delete client.refreshToken;
      return false;
    }
  });
}

// ──────────────────────────────────────────────────────────────────
// AUTH LOADER — keycloak-js behind a dynamic import
// ──────────────────────────────────────────────────────────────────
// A thin async wrapper around keycloak-js, with two ways in and one handle
// out; islands/auth/store.ts owns the store/refresh-loop/UI.
//
//   resumeAuth  an earlier page's access token still has life: carry on from
//               it at once and ask Keycloak nothing.
//   bootAuth    it does not: the check-sso PKCE handshake, falling back to
//               the saved session (sessionToken.ts).
//
// keycloak-js only loads when auth boots — never on the critical path — and a
// resumed page loads it only to keep the session going, after the page has
// what it needs.
//
// The login iframe is OFF. It reports "changed" the moment the SSO cookie is
// gone, which is exactly the state a restored session lives in, and it would
// clear the tokens every few seconds.

import type Keycloak from "keycloak-js";

import { adoptAccess, forgetSession, refreshSession, restoreSession, savedAccess, saveSession } from "./sessionToken";

export interface AuthHandle {
  /** True when check-sso or the saved session adopted a session (or a login redirect landed). */
  authenticated: boolean;
  token: () => string | undefined;
  login: () => void;
  logout: (redirectUri: string) => void;
  /** Refresh when fewer than minValidity seconds remain; resolves false when still valid. */
  updateToken: (minValidity: number) => Promise<boolean>;
  /** Drop this tab's tokens, for a session another tab has ended. */
  clear: () => void;
  /** Null while a resumed session has not loaded keycloak-js yet. */
  accountUrl: () => string | null;
}

/** Where the realm lives — the wire shape of `GET /api/auth/config`. */
export interface RealmConfig {
  url: string;
  realm: string;
  clientId: string;
}

async function newClient({ url, realm, clientId }: RealmConfig): Promise<Keycloak> {
  const { default: KeycloakCtor } = await import("keycloak-js");
  return new KeycloakCtor({ url, realm, clientId });
}

export async function bootAuth(config: RealmConfig): Promise<AuthHandle> {
  const kc = await newClient(config);
  const authenticated = await kc.init({
    onLoad: "check-sso",
    pkceMethod: "S256",
    silentCheckSsoRedirectUri: `${location.origin}/silent-check-sso.html`,
    checkLoginIframe: false,
  });
  if (authenticated) saveSession(kc);
  const restored = !authenticated && (await restoreSession(kc));
  return {
    authenticated: authenticated === true || restored,
    token: () => kc.token,
    login: () => void kc.login(),
    logout: (redirectUri: string) => {
      forgetSession();
      void kc.logout({ redirectUri });
    },
    updateToken: (minValidity: number) => refreshSession(kc, minValidity),
    clear: () => kc.clearToken(),
    accountUrl: () => kc.createAccountUrl(),
  };
}

/** A page Keycloak has just redirected back to carries its answer in the fragment, and only the
 *  full handshake can redeem it. */
function isLoginCallback(): boolean {
  return /[#&]state=/.test(location.hash);
}

/**
 * Carry on from the access token an earlier page saved, or null when there is none worth using.
 * The handle is live as it is returned. The client behind it is connected on first need — the
 * first refresh check, or a sign-out — and a connection that failed is tried again by the next.
 */
export function resumeAuth(loadConfig: () => Promise<RealmConfig>): AuthHandle | null {
  const saved = isLoginCallback() ? null : savedAccess();
  if (!saved) return null;

  let token: string | undefined = saved.token;
  let client: Keycloak | null = null;
  let connecting: Promise<Keycloak> | null = null;

  const open = async (): Promise<Keycloak> => {
    const kc = await newClient(await loadConfig());
    // No `onLoad`: this sets the client up and sends nothing.
    await kc.init({ pkceMethod: "S256", checkLoginIframe: false });
    if (token) adoptAccess(kc, saved); // unless the session was cleared while this was loading
    client = kc;
    return kc;
  };
  const connect = (): Promise<Keycloak> => {
    connecting ??= open().catch((error: unknown) => {
      connecting = null;
      throw error;
    });
    return connecting;
  };

  return {
    authenticated: true,
    token: () => (client ? client.token : token),
    login: () => void connect().then((kc) => kc.login()),
    logout: (redirectUri: string) => {
      forgetSession();
      void connect().then((kc) => kc.logout({ redirectUri }));
    },
    updateToken: async (minValidity: number) => refreshSession(await connect(), minValidity),
    clear: () => {
      token = undefined;
      void client?.clearToken();
    },
    accountUrl: () => client?.createAccountUrl() ?? null,
  };
}

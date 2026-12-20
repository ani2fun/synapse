// Resuming from an earlier page's access token: what it sends, and what it does not.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_ACCESS_KEY, AUTH_REFRESH_KEY } from "../../storage";
import { resumeAuth } from "./loader";

const clients: FakeKeycloak[] = [];

class FakeKeycloak {
  token?: string;
  idToken?: string;
  refreshToken?: string;
  init = vi.fn(async (_options: Record<string, unknown>) => false);
  updateToken = vi.fn(async (_minValidity: number) => false);
  clearToken = vi.fn(() => {
    delete this.token;
  });
  /** The ID token is read as the redirect is built, so it is recorded at the call. */
  logout = vi.fn(async (_options: { redirectUri: string }) => this.idToken);
  constructor() {
    clients.push(this);
  }
}

vi.mock("keycloak-js", () => ({ default: FakeKeycloak }));

const CONFIG = { url: "http://kc", realm: "synapse", clientId: "synapse-web" };
const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 200 })).toString("base64url");
const TOKEN = `h.${payload}.s`;

describe("resumeAuth", () => {
  beforeEach(() => {
    clients.length = 0;
    const items = new Map<string, string>([
      [AUTH_REFRESH_KEY, "refresh"],
      [AUTH_ACCESS_KEY, JSON.stringify({ token: TOKEN, idToken: "id", timeSkew: 0 })],
    ]);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("location", { hash: "", origin: "http://app" });
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hasABearerAtOnceAndAsksNobody", () => {
    const config = vi.fn(async () => CONFIG);
    const handle = resumeAuth(config);
    expect(handle?.authenticated).toBe(true);
    expect(handle?.token()).toBe(TOKEN);
    expect(config).not.toHaveBeenCalled();
    expect(clients).toEqual([]);
  });

  it("hasNothingToResumeWithoutASavedToken", () => {
    window.localStorage.removeItem(AUTH_ACCESS_KEY);
    expect(resumeAuth(async () => CONFIG)).toBeNull();
  });

  it("leavesALoginRedirectToTheFullHandshake", () => {
    vi.stubGlobal("location", { hash: "#state=abc&code=def", origin: "http://app" });
    expect(resumeAuth(async () => CONFIG)).toBeNull();
  });

  it("connectsOnTheFirstRefreshCheckWithoutCheckSso", async () => {
    const handle = resumeAuth(async () => CONFIG)!;
    expect(await handle.updateToken(60)).toBe(false);
    await handle.updateToken(60);
    expect(clients).toHaveLength(1);
    expect(clients[0]!.init.mock.calls[0]![0]).not.toHaveProperty("onLoad");
    expect(clients[0]!.updateToken).toHaveBeenCalledWith(60);
    expect(handle.token()).toBe(TOKEN);
  });

  it("triesTheConnectionAgainAfterOneThatFailed", async () => {
    const config = vi.fn(async () => CONFIG).mockRejectedValueOnce(new TypeError("offline"));
    const handle = resumeAuth(config)!;
    await expect(handle.updateToken(60)).rejects.toThrow("offline");
    expect(await handle.updateToken(60)).toBe(false);
    expect(config).toHaveBeenCalledTimes(2);
  });

  it("signsOutWithTheIdTokenSoKeycloakDoesNotStopToAsk", async () => {
    const handle = resumeAuth(async () => CONFIG)!;
    handle.logout("http://app");
    expect(window.localStorage.getItem(AUTH_REFRESH_KEY)).toBeNull();
    expect(window.localStorage.getItem(AUTH_ACCESS_KEY)).toBeNull();
    await vi.waitFor(() => expect(clients[0]?.logout).toHaveBeenCalledWith({ redirectUri: "http://app" }));
    expect(await clients[0]!.logout.mock.results[0]!.value).toBe("id");
  });

  it("aSessionClearedWhileConnectingStaysCleared", async () => {
    const handle = resumeAuth(async () => CONFIG)!;
    const connecting = handle.updateToken(60);
    handle.clear();
    expect(handle.token()).toBeUndefined();
    await connecting;
    expect(handle.token()).toBeUndefined();
  });
});

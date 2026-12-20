// Boot order: when a page may send its first gated request, and what happens when the token an
// earlier page saved is no longer good.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthHandle } from "../../lib/islands/auth/loader";

const resumeAuth = vi.fn<() => AuthHandle | null>();
const bootAuth = vi.fn<() => Promise<AuthHandle>>();
const forgetAccess = vi.fn();
const me = vi.fn();
const installTokenProvider = vi.fn<(provider: () => string | null) => void>();

vi.mock("../../lib/islands/auth/loader", () => ({ resumeAuth, bootAuth }));
vi.mock("../../lib/islands/auth/sessionToken", () => ({ forgetAccess, isRejected: () => false }));
vi.mock("../../lib/api/client", () => ({
  me,
  installTokenProvider,
  authConfig: async () => ({ url: "http://kc", realm: "synapse", clientId: "synapse-web" }),
}));

const ME = { username: "tester", admin: false };

function handle(token: string, authenticated = true): AuthHandle {
  return {
    authenticated,
    token: () => token,
    login: () => {},
    logout: () => {},
    updateToken: async () => false,
    clear: () => {},
    accountUrl: () => null,
  };
}

/** A fresh copy of the module: it is a per-document singleton. */
async function load() {
  vi.resetModules();
  const store = await import("./store");
  return { store, token: () => installTokenProvider.mock.calls.at(-1)![0]() };
}

describe("auth boot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal("window", { location: { hostname: "test" }, dispatchEvent: () => true, addEventListener: () => {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("offersTheSavedTokenEarlyButKeepsItOffTheSharedSeam", async () => {
    resumeAuth.mockReturnValue(handle("saved"));
    let answer: (value: unknown) => void = () => {};
    me.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { store, token } = await load();

    const booting = store.boot();
    expect(await store.earlyBearer()).toBe("saved");
    expect(me).toHaveBeenCalledWith("saved");
    // Every other island still asks anonymously: a 401 from a stale token would read to them as
    // "this feature is off".
    expect(token()).toBeNull();
    expect(store.getState().kind).toBe("loading");

    answer(ME);
    await booting;
    expect(token()).toBe("saved");
    expect((await store.settled()).kind).toBe("authed");
    expect(bootAuth).not.toHaveBeenCalled();
  });

  it("asksKeycloakWhenTheServerRefusesTheSavedToken", async () => {
    resumeAuth.mockReturnValue(handle("stale"));
    bootAuth.mockResolvedValue(handle("fresh"));
    me.mockRejectedValueOnce(new Error("401")).mockResolvedValueOnce(ME);
    const { store, token } = await load();

    await store.boot();
    expect(forgetAccess).toHaveBeenCalled();
    expect(token()).toBe("fresh");
    // Never anonymous on the way: a page waiting on `settled` must not offer a sign-in.
    expect((await store.settled()).kind).toBe("authed");
  });

  it("aReaderWithNoSessionIsAnonymousToBothWaits", async () => {
    resumeAuth.mockReturnValue(null);
    bootAuth.mockResolvedValue(handle("", false));
    const { store } = await load();

    await store.boot();
    expect(await store.earlyBearer()).toBeNull();
    expect((await store.settled()).kind).toBe("anonymous");
    expect(me).not.toHaveBeenCalled();
  });
});

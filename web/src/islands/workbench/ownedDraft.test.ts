import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTH_CHANGED } from "./contracts";
import { followOwner, OWNER_PATIENCE_MS, OwnedDraft } from "./ownedDraft";

const DEBOUNCE = 400;

function bench() {
  const stored = new Map<string, string>();
  let text = "";
  const draft = new OwnedDraft<string>(
    {
      load: (key) => stored.get(key) ?? null,
      save: (key, value) => void stored.set(key, value),
      clear: (key) => void stored.delete(key),
    },
    () => text,
    DEBOUNCE,
  );
  return {
    stored,
    draft,
    show: (saved: string | null) => (text = saved ?? ""),
    type: (value: string) => {
      text = value;
      draft.touch();
    },
    text: () => text,
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("OwnedDraft", () => {
  it("keeps the account's draft when the session arrives after the pane and the tab is then hidden", () => {
    const { stored, draft, show, text } = bench();
    stored.set("ada", "half a plan");
    draft.open("@anon", show);
    draft.open("ada", show);
    expect(text()).toBe("half a plan");
    draft.flush();
    expect(stored.get("ada")).toBe("half a plan");
    expect(stored.has("@anon")).toBe(false);
  });

  it("saves what was typed under the key it was typed under", () => {
    const { stored, draft, show, type } = bench();
    stored.set("ada", "hers");
    draft.open("@anon", show);
    type("typed while signed out");
    draft.open("ada", show);
    expect(stored.get("@anon")).toBe("typed while signed out");
    expect(stored.get("ada")).toBe("hers");
    vi.advanceTimersByTime(DEBOUNCE * 2);
    expect(stored.get("ada")).toBe("hers");
  });

  it("saves a change after the debounce, or at once when flushed", () => {
    const { stored, draft, show, type } = bench();
    draft.open("ada", show);
    type("a");
    expect(stored.has("ada")).toBe(false);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(stored.get("ada")).toBe("a");
    type("ab");
    draft.flush();
    expect(stored.get("ada")).toBe("ab");
  });

  it("has nowhere to save before it is opened", () => {
    const { stored, draft, type } = bench();
    type("too early");
    vi.advanceTimersByTime(DEBOUNCE);
    draft.flush();
    expect(stored.size).toBe(0);
  });

  it("does not bring a discarded draft back with a save that was pending", () => {
    const { stored, draft, show, type } = bench();
    draft.open("ada", show);
    type("gone");
    draft.discard();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(stored.size).toBe(0);
  });
});

describe("followOwner", () => {
  function page(session: { settled: boolean; user: string | null }) {
    const window = Object.assign(new EventTarget(), {
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout> | undefined) => clearTimeout(id),
      __synapseAuthSettled: () => session.settled,
      __synapseUser: () => session.user,
    });
    vi.stubGlobal("window", window);
    vi.stubGlobal("performance", { now: () => 1_000 });
    return (user: string | null) => {
      Object.assign(session, { settled: true, user });
      window.dispatchEvent(new Event(AUTH_CHANGED));
    };
  }

  it("says nothing while the session is loading, then names the reader once", () => {
    const settle = page({ settled: false, user: null });
    const heard: Array<string | null> = [];
    followOwner((user) => heard.push(user));
    expect(heard).toEqual([]);
    settle("ada");
    vi.advanceTimersByTime(OWNER_PATIENCE_MS);
    expect(heard).toEqual(["ada"]);
  });

  it("answers at once when the session is already known", () => {
    page({ settled: true, user: null });
    const heard: Array<string | null> = [];
    followOwner((user) => heard.push(user));
    expect(heard).toEqual([null]);
  });

  it("gives up waiting, and still follows a session that arrives later", () => {
    const settle = page({ settled: false, user: null });
    const heard: Array<string | null> = [];
    const stop = followOwner((user) => heard.push(user));
    vi.advanceTimersByTime(OWNER_PATIENCE_MS - 1_000);
    expect(heard).toEqual([null]);
    settle("ada");
    expect(heard).toEqual([null, "ada"]);
    stop();
    settle(null);
    expect(heard).toEqual([null, "ada"]);
  });
});

import { describe, expect, it } from "vitest";

import { ApiFailure } from "../../lib/api/client";
import { ADOPTION_WAITS_MS, askUntilAnswered } from "./adoption";

/** Answers with each of `script` in turn: an error is thrown, anything else is returned. */
function server(...script: unknown[]) {
  const waits: number[] = [];
  let asked = 0;
  const ask = async () => {
    const next = script[Math.min(asked, script.length - 1)];
    asked += 1;
    if (next instanceof Error) throw next;
    return next;
  };
  const wait = async (ms: number) => void waits.push(ms);
  return { ask, wait, waits, asked: () => asked };
}

describe("askUntilAnswered", () => {
  it("keeps asking a server that is restarting", async () => {
    const s = server(new ApiFailure(503, null), new TypeError("Failed to fetch"), "ada");
    await expect(askUntilAnswered(s.ask, s.wait)).resolves.toBe("ada");
    expect(s.waits).toEqual(ADOPTION_WAITS_MS.slice(0, 2));
  });

  it.each([401, 403])("takes a %i for an answer", async (status) => {
    const s = server(new ApiFailure(status, null), "ada");
    await expect(askUntilAnswered(s.ask, s.wait)).rejects.toMatchObject({ status });
    expect(s.asked()).toBe(1);
  });

  it("gives up with the last failure", async () => {
    const s = server(new ApiFailure(503, null));
    await expect(askUntilAnswered(s.ask, s.wait)).rejects.toMatchObject({ status: 503 });
    expect(s.asked()).toBe(ADOPTION_WAITS_MS.length + 1);
  });
});

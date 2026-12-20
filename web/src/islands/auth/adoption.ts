// How long to ask the server who this is. Split from the store so it runs under vitest.

import { ApiFailure } from "../../lib/api/client";

/** The waits between tries. A deploy replaces the server in a few seconds; past this the reader is
 *  better served by a page that has settled on "signed out" than by one still thinking. */
export const ADOPTION_WAITS_MS = [1_000, 3_000, 6_000] as const;

/** The server looked at the token and said no. Asking again gets the same answer. */
function isRefusal(error: unknown): boolean {
  return error instanceof ApiFailure && (error.status === 401 || error.status === 403);
}

/** Ask until the server answers: a refusal ends it at once, anything else is tried again. Throws
 *  the last failure. */
export async function askUntilAnswered<T>(ask: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (const pause of ADOPTION_WAITS_MS) {
    try {
      return await ask();
    } catch (error) {
      if (isRefusal(error)) throw error;
      await wait(pause);
    }
  }
  return ask();
}

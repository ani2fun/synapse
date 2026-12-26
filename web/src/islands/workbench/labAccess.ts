/**
 * "May this account open the labs?" — asked once per page and shared by every listing on it.
 *
 * The labs admit only accounts on the submit allowlist (`labshell/LabGate`), so a way in is offered
 * only to those: anyone else would follow it to a refusal. Signed out counts as no.
 *
 * It listens to AUTH_CHANGED rather than importing the auth store, which would put the store's
 * module graph into every lesson's eager bundle (`contracts.ts`).
 */
import { submitAccess } from "../../lib/api/client";
import * as log from "../../lib/log";
import { AUTH_CHANGED, isAuthed } from "./contracts";

let opened: Promise<void> | null = null;

async function firstAdmission(): Promise<void> {
  if (!isAuthed()) {
    await new Promise<void>((resolve) => {
      const onAuth = () => {
        if (!isAuthed()) return;
        window.removeEventListener(AUTH_CHANGED, onAuth);
        resolve();
      };
      window.addEventListener(AUTH_CHANGED, onAuth);
    });
  }
  const admitted = await submitAccess().then(
    ({ canSubmit }) => canSubmit,
    (error: unknown) => {
      log.warn(`lab access: check failed — ${error instanceof Error ? error.message : String(error)}`);
      return false;
    },
  );
  log.debug(`lab access: ${admitted ? "open" : "closed"}`);
  // Never settling is the answer for everyone else: there is nothing to show them.
  if (!admitted) await new Promise<never>(() => {});
}

/** Call `then` once the labs are known to be open to this reader; never call it otherwise. */
export function whenLabsOpen(then: () => void): void {
  opened ??= firstAdmission();
  void opened.then(then);
}

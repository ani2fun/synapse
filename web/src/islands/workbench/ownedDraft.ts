// Whose draft a pane is holding.
//
// A page is interactive before it knows who is reading: the session is restored a moment after the
// islands mount. A pane that reads its draft at mount reads the ANONYMOUS copy, and one that asks
// "whose key?" only when it saves then writes that copy over the account's. Two rules keep a draft
// from ever landing on somebody else's, or on an older version of itself:
//
//   1. The key is fixed when a draft is OPENED. What is typed is saved under that key, whoever is
//      signed in by the time the save runs.
//   2. Only a draft the reader CHANGED is saved. Hiding a tab nobody typed in writes nothing.
//
// `followOwner` says when to open and whose; `OwnedDraft` keeps the rules. Neither touches the DOM,
// so both run under vitest.

import { AUTH_CHANGED, currentUser, isAuthSettled } from "./contracts";

/** How long after the page started a pane waits to hear who is reading. Past this the identity
 *  provider is slow or down, and an anonymous draft beats a locked pane. */
export const OWNER_PATIENCE_MS = 5_000;

/**
 * Tell `listener` whose page this is: once, as soon as that is known, and again whenever it
 * changes. `null` is a reader who is signed out. Returns the unsubscribe.
 */
export function followOwner(listener: (user: string | null) => void): () => void {
  let timer: number | undefined;
  const tell = () => {
    window.clearTimeout(timer);
    listener(currentUser());
  };
  window.addEventListener(AUTH_CHANGED, tell);
  if (isAuthSettled()) tell();
  else timer = window.setTimeout(tell, Math.max(0, OWNER_PATIENCE_MS - performance.now()));
  return () => {
    window.removeEventListener(AUTH_CHANGED, tell);
    window.clearTimeout(timer);
  };
}

/** Where drafts live: this browser's storage, behind each pane's own format. */
export interface DraftPlace<T> {
  load: (key: string) => T | null;
  save: (key: string, draft: T) => void;
  clear: (key: string) => void;
}

export class OwnedDraft<T> {
  /** Null until the first `open`: a pane that does not know its owner has nowhere to save. */
  private key: string | null = null;
  private changed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly place: DraftPlace<T>,
    /** The live document, read at the moment it is written. */
    private readonly current: () => T,
    private readonly debounceMs: number,
  ) {}

  /** Hand over to `key`: what was typed so far is saved under the OLD key first, then `show` gets
   *  the copy saved under the new one. `show` replacing the document does not count as a change. */
  open(key: string, show: (saved: T | null) => void): void {
    this.flush();
    this.key = key;
    show(this.place.load(key));
    this.settle();
  }

  /** The reader changed the document. */
  touch(): void {
    if (this.key === null) return;
    this.changed = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }

  /** Write now. The debounce leaves the last moment of typing unsaved, and a tab being hidden or
   *  closed is exactly when that matters. */
  flush(): void {
    if (this.key !== null && this.changed) this.place.save(this.key, this.current());
    this.settle();
  }

  /** Drop the saved copy, and whatever was about to be written over it. */
  discard(): void {
    if (this.key !== null) this.place.clear(this.key);
    this.settle();
  }

  private settle(): void {
    this.changed = false;
    clearTimeout(this.timer);
  }
}

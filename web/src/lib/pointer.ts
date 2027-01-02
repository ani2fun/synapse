// The mouse pointer's style, one choice for the whole site. `normal` is the system cursor; `ring` is
// a drawn one — a thin circle with a centre dot that fills over anything clickable. The choice is the
// device's, like the theme, so it is stored under a key of its own rather than in the reading
// preferences, which only lesson pages apply. `islands/pointer.ts` draws the ring; the reader menu's
// settings view (`islands/reader/settings.ts`) is where it is chosen.

import * as storage from "./storage";
import { POINTER_CHANGED } from "../islands/workbench/contracts";

export type Pointer = "normal" | "ring";

export const POINTERS: readonly [Pointer, string][] = [
  ["normal", "Normal"],
  ["ring", "Ring"],
];

/** Anything that is not a known style reads as the system cursor. */
export function parsePointer(stored: string | null): Pointer {
  return stored === "ring" ? "ring" : "normal";
}

/** The choice made on THIS page, which outranks the stored one: a profile that denies
 *  `localStorage` still gets the pointer it asked for until it leaves. */
let chosen: Pointer | null = null;

export function currentPointer(): Pointer {
  return chosen ?? parsePointer(storage.get(storage.POINTER_KEY));
}

/** Switch the pointer, persist the choice, and tell the island that draws it. */
export function setPointer(pointer: Pointer): void {
  chosen = pointer;
  storage.set(storage.POINTER_KEY, pointer);
  window.dispatchEvent(new Event(POINTER_CHANGED));
}

/** Can this device show a drawn pointer? It needs a mouse or trackpad, and a reader in a
 *  forced-colours mode keeps the system cursor, whose size and colour they chose in the OS. */
export function canDrawPointer(): boolean {
  return (
    window.matchMedia("(any-hover: hover) and (any-pointer: fine)").matches &&
    !window.matchMedia("(forced-colors: active)").matches
  );
}

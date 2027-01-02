import * as log from "../lib/log";
import { canDrawPointer, currentPointer } from "../lib/pointer";
import { POINTER_CHANGED } from "./workbench/contracts";

// The ring pointer: a circle with a centre dot drawn in place of the system cursor, for a reader who
// chose it in Themes & Settings. Global, like the theme toggle, because the choice covers every page.
// While the choice is the normal cursor this island listens for that choice and nothing else.
//
// The system cursor is hidden only while the ring is actually on screen: `data-ring-pointer` on
// <html> is what `pointer.css` keys `cursor: none` on, and it is set by the same call that shows the
// ring. Before the first mouse move, and everywhere the ring stands down, the page has its own cursor.

/** Where the system cursor stays, because its shape says something a ring cannot: an I-beam to place
 *  a caret, a resize or grab hand on a surface that drags, "not allowed" on a control that is off. An
 *  iframe is here because its mouse events never reach this page. A new surface that drags or takes
 *  text belongs on this list. */
const NATIVE = [
  ".monaco-editor",
  ".runnable__preview",
  "textarea",
  "input:not([type=range], [type=checkbox], [type=radio], [type=button], [type=submit], [type=file])",
  "[contenteditable]:not([contenteditable=false])",
  "iframe",
  "[role=separator]",
  ".wb-split",
  ".wb-hsplit",
  ".reader-scrub",
  ".diagram-zoom__viewport",
  ".viz-panel__stage .viz-widget-host__canvas",
  ":disabled",
  "[aria-disabled=true]",
].join(",");

/** What the ring fills over. The last two are clickable without a role to say so. */
const CLICKABLE = [
  "a[href]",
  "button",
  "summary",
  "label",
  "select",
  "input",
  "[role=button]",
  "[role=link]",
  "[role=menuitem]",
  "[role=tab]",
  "[role=option]",
  "[role=switch]",
  ".transcript-line",
  "abbr[data-cite]",
].join(",");

/** Draw the ring until the returned function is called. */
function mountRing(): () => void {
  const root = document.documentElement;
  const pointer = document.createElement("div");
  pointer.className = "ring-pointer";
  pointer.setAttribute("aria-hidden", "true");
  pointer.hidden = true;
  const ring = document.createElement("div");
  ring.className = "ring-pointer__ring";
  const dot = document.createElement("div");
  dot.className = "ring-pointer__dot";
  pointer.append(ring, dot);
  document.body.append(pointer);

  const show = (on: boolean): void => {
    if (pointer.hidden === !on) return;
    pointer.hidden = !on;
    if (on) root.setAttribute("data-ring-pointer", "on");
    else root.removeAttribute("data-ring-pointer");
  };
  const standDown = (): void => show(false);

  const follow = (event: PointerEvent): void => {
    // Fullscreen shows one element's subtree, and the ring is not in it.
    if (event.pointerType !== "mouse" || document.fullscreenElement) {
      standDown();
      return;
    }
    pointer.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
    // A drag keeps the pointer it began with, whatever it passes over on the way.
    if (event.buttons !== 0 && event.type !== "pointerdown") return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(NATIVE)) {
      standDown();
      return;
    }
    pointer.classList.toggle("ring-pointer--over", !!target?.closest(CLICKABLE));
    show(true);
  };

  const listening = new AbortController();
  const passive = { capture: true, passive: true, signal: listening.signal };
  // `pointerover` as well as `pointermove`: scrolling changes what is under a mouse that is still.
  for (const type of ["pointermove", "pointerover", "pointerdown", "pointerup"] as const) {
    window.addEventListener(type, follow, passive);
  }
  // The browser takes over the cursor for a drag-and-drop, and says so by cancelling the pointer.
  window.addEventListener("pointercancel", standDown, passive);
  root.addEventListener("pointerleave", standDown, { signal: listening.signal });
  document.addEventListener("fullscreenchange", standDown, { signal: listening.signal });

  return () => {
    listening.abort();
    standDown();
    pointer.remove();
  };
}

function init(): void {
  let unmount: (() => void) | null = null;
  const sync = (): void => {
    const wanted = currentPointer() === "ring" && canDrawPointer();
    if (wanted === (unmount !== null)) return;
    if (wanted) {
      unmount = mountRing();
    } else {
      unmount?.();
      unmount = null;
    }
    log.info(`pointer: ${wanted ? "ring" : "normal"}`);
  };
  sync();
  window.addEventListener(POINTER_CHANGED, sync);
  log.debug("pointer: wired");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

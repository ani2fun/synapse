// The `#heading` of a lesson rendered in the browser. The browser looks for it as the page loads,
// before the lesson is in the page, and does not look again; so the island that puts the lesson
// there finishes the jump, and does what the browser's own jump does: decode the fragment, open the
// closed `<details>` around the target, and stop at its `scroll-margin-top`, clear of the header.
//
// One landing is not enough. Figures, diagrams and simulators above the heading take their height
// after it, and not every browser anchors the scroll position while they do. So the heading is held
// where it landed until the reader moves.

import * as log from "../../lib/log";

/** A move smaller than this is layout rounding, not a reader. */
const MOVED_PX = 1;

/** The element id a fragment names. One that does not decode is taken as written. */
function fragmentId(): string {
  const raw = window.location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Land on the element in `body` that the address names, unless the reader has already scrolled.
 *  Call it as soon as `body` is filled. */
export function landOnHash(body: HTMLElement): void {
  const id = fragmentId();
  const target = id === "" ? null : body.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!target) return;
  if (window.scrollY > 0) {
    log.debug(`reader: "#${id}" left alone, the reader has already scrolled`);
    return;
  }
  for (let el = target.closest("details"); el; el = el.parentElement?.closest("details") ?? null) el.open = true;

  const topNow = (): number => target.getBoundingClientRect().top;
  const pageHeight = (): number => document.documentElement.scrollHeight;
  let top = 0;
  let height = 0;
  const land = (): void => {
    // Instant, whatever the reader's Scrolling preference: nobody asked to watch this move.
    target.scrollIntoView({ behavior: "instant" });
    top = topNow();
    height = pageHeight();
  };
  land();
  log.debug(`reader: landed on "#${id}"`);

  const resizes = new ResizeObserver(land);
  resizes.observe(document.body);
  const held = new AbortController();
  const release = (): void => {
    held.abort();
    resizes.disconnect();
    log.debug(`reader: "#${id}" released, the reader has moved`);
  };
  const options = { signal: held.signal, capture: true, passive: true };
  for (const input of ["wheel", "pointerdown", "keydown"]) window.addEventListener(input, release, options);
  // A scroll that came from none of those: a screen reader, or a wheel over a simulator's iframe.
  // While the page is changing height the heading may be off its mark on its own account.
  const onScroll = (): void => {
    if (pageHeight() === height && Math.abs(topNow() - top) > MOVED_PX) release();
  };
  window.addEventListener("scroll", onScroll, options);
}

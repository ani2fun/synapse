/**
 * Glosses: a phrase that shows its meaning on hover and, when it is a link, opens its grammar topic.
 *
 *   [J'aime beaucoup](/synapse/…/grammar "I really like | Present Simple: First Group")
 *   <span class="gloss" title="game">jeu</span>
 *
 * The title carries the hint, so without JS a phrase is still a link with a native tooltip. This
 * replaces that tooltip, which is slow, unstyled and absent on touch, with one bubble shared by the
 * whole page. The link opens in a new tab: the reader is in the middle of a dialogue and must find
 * it where they left it.
 *
 * On touch there is no hover, so the first tap shows the hint and a second one follows the link.
 */
import { parseHint } from "./transcript";

/** Inside a transcript every titled link or span is a gloss; anywhere else it says so. */
const GLOSS =
  ".audio-transcript a[title], .audio-transcript span[title], a.gloss[title], span.gloss[title]";

let bubble: HTMLElement | null = null;
let shownFor: HTMLElement | null = null;

function hide(): void {
  if (bubble) bubble.hidden = true;
  shownFor?.removeAttribute("aria-describedby");
  shownFor = null;
}

function theBubble(): HTMLElement {
  if (bubble) return bubble;
  bubble = document.createElement("div");
  bubble.className = "gloss-tip";
  bubble.id = "gloss-tip";
  bubble.setAttribute("role", "tooltip");
  bubble.hidden = true;
  document.body.append(bubble);
  // It is placed against the viewport, so anything that moves the page puts it in the wrong place.
  document.addEventListener("scroll", hide, { capture: true, passive: true });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  document.addEventListener("pointerdown", (event) => {
    if (shownFor && event.target instanceof Node && !shownFor.contains(event.target)) hide();
  });
  return bubble;
}

function part(className: string, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

/** Show `el`'s hint (the phrase, its meaning, then under a rule the grammar it opens) above the
 *  line of it at height `y`: a phrase can wrap over two. */
function show(el: HTMLElement, meaning: string, note: string | null, y?: number): void {
  const tip = theBubble();
  if (shownFor !== el) hide();
  shownFor = el;
  const phrase = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  tip.replaceChildren(part("gloss-tip__phrase", phrase), part("gloss-tip__meaning", meaning));
  if (note) tip.append(part("gloss-tip__note", note));
  tip.hidden = false;
  el.setAttribute("aria-describedby", tip.id);
  const rects = Array.from(el.getClientRects());
  const line = rects.find((r) => y !== undefined && y >= r.top && y <= r.bottom) ?? rects[0];
  if (!line) return;
  const { width, height } = tip.getBoundingClientRect();
  const left = line.left + line.width / 2 - width / 2;
  tip.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
  const above = line.top - height - 6;
  tip.style.top = `${above >= 8 ? above : line.bottom + 6}px`;
}

function hydrate(el: HTMLElement): void {
  const { meaning, topic } = parseHint(el.title);
  el.removeAttribute("title"); // or the browser shows its own tooltip on top of ours
  el.classList.add("gloss");
  el.dataset.gloss = meaning;
  const link = el instanceof HTMLAnchorElement ? el : null;
  if (link) {
    link.target = "_blank";
    link.rel = "noopener";
  } else {
    el.tabIndex = 0;
  }
  const noteFor = (touch: boolean): string | null => {
    if (!topic) return null;
    if (!link) return `Grammar: ${topic} (page not added yet)`;
    return `${touch ? "Tap again" : "Click"} for the grammar: ${topic}`;
  };

  let touched = false;
  el.addEventListener("pointerdown", (event) => (touched = event.pointerType === "touch"));
  el.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") show(el, meaning, noteFor(false), event.clientY);
  });
  el.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") hide();
  });
  el.addEventListener("focus", () => {
    if (!touched) show(el, meaning, noteFor(false));
  });
  el.addEventListener("blur", hide);
  el.addEventListener("click", (event) => {
    if (!touched) return;
    if (shownFor === el) return; // the second tap: let the link open
    event.preventDefault();
    show(el, meaning, noteFor(true), event.clientY);
  });
}

/** Say once per page that the blue text answers to the pointer: at the top of the lesson, or in a
 *  transcript under the title its recording opens with. */
function announce(first: HTMLElement): void {
  const box = first.closest(".audio-transcript") ?? first.closest(".lesson-body");
  if (!box || box.querySelector(".gloss-hint")) return;
  const hint = document.createElement("p");
  hint.className = "gloss-hint not-prose";
  hint.textContent = window.matchMedia("(hover: none)").matches
    ? "Tap French text in blue to see the English translation"
    : "Mouse over French text in blue to see the English translation";
  const title = box.matches(".audio-transcript") ? box.querySelector(":scope > h2") : null;
  if (title) title.after(hint);
  else box.prepend(hint);
}

/** Hydrate every gloss under `root`; returns how many. Idempotent: a hydrated one has no title. */
export function hydrateGlosses(root: ParentNode): number {
  const found = root.querySelectorAll<HTMLElement>(GLOSS);
  found.forEach(hydrate);
  if (found.length > 0) announce(found[0]);
  return found.length;
}

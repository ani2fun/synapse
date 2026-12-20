import * as log from "../lib/log";
// The reader's post-hydration chrome: done-ticks on the sidebar, reading-progress WRITES, the
// book-progress indicators (rail card + sidebar bar), the Browse drawer, and reflecting saved
// reading-preferences onto `<html>`. Vanilla TS, same
// reasoning as `islands/library.ts` — the SSR page is plain HTML and every job here is either
// `localStorage` (no SSR equivalent) or a scroll/click listener, so there is nothing for a
// component framework to hydrate INTO. This island loads on EVERY lesson page, including problem
// pages — which render no "Mark as read" switch, because the markup lives in the lesson branch of
// the page template, so the exclusion is structural rather than a runtime guard.
//
// Built on the pure `progress.ts`/`prefs.ts` helpers:
//   - done-ticks + the `--active`/`--done` classes (the exact class list, `.reader-sidebar__tick`
//     span, `aria-label="Finished"`).
//   - book-progress painting: the rail card + the sidebar bar, counted from the sidebar's links
//     and the done-set, re-painted after each server sync.
//   - progress WRITES (`reader-last`, `reader-progress`): idempotent both ways — a re-mark of an
//     already-finished lesson writes nothing, and so does un-marking one that was never marked —
//     driven by the end-of-page "Mark as read" switch. The reader decides; nothing marks a page
//     on their behalf.
//   - the Browse drawer (desktop pill, or `OPEN_CONTENTS` from the reader menu's Browse row or
//     the problem page's pill → scrim + drawer, closes on scrim/Escape/any nav-link tap via
//     `closest("a")`).
//   - prefs: the `applyToHtml` half only — the editing UI lives in the reader menu's settings
//     view (`islands/reader/settings.ts`).
//
// The Compact rail, the on-this-page outline (desktop rail), the top progress bar, the
// scroll-top FAB, and the reader menu with its scrubber live in `islands/chrome.ts` and
// `islands/reader/` (lesson pages only, not problem pages). Not implemented
// anywhere yet: focus mode, the sidebar filter box, and the Learn-browse toggle — none of the
// e2e specs exercise them, and the SSR sidebar (`Sidebar.astro`/`SidebarTree.astro`) never
// renders their markup, so there is nothing half-wired left inert.

import * as storage from "../lib/storage";
import * as progress from "../lib/catalog/progress";
import * as api from "../lib/api/client";
import { AUTH_CHANGED, isAuthed, OPEN_CONTENTS } from "./workbench/contracts";
import { parse as parsePrefs, applyToHtml } from "../lib/catalog/prefs";

const SYNAPSE_PREFIX = "/synapse/";

function currentLessonPath(): string | null {
  const { pathname } = window.location;
  if (!pathname.startsWith(SYNAPSE_PREFIX)) return null;
  const path = decodeURIComponent(pathname.slice(SYNAPSE_PREFIX.length)).replace(/\/+$/, "");
  return path === "" ? null : path;
}

/** A sidebar link's own lesson path, read off its `href` — works for both the desktop sidebar
 *  and any clone of it (the mobile drawer), since both carry the same `/synapse/{path}` hrefs. */
function lessonPathFromHref(href: string): string | null {
  try {
    const url = new URL(href, window.location.origin);
    if (!url.pathname.startsWith(SYNAPSE_PREFIX)) return null;
    return decodeURIComponent(url.pathname.slice(SYNAPSE_PREFIX.length)).replace(/\/+$/, "");
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DONE-TICKS
// ─────────────────────────────────────────────────────────────────────────────

function markLinkDone(link: HTMLAnchorElement): void {
  if (link.classList.contains("reader-sidebar__link--done")) return;
  link.classList.add("reader-sidebar__link--done");
  const tick = document.createElement("span");
  tick.className = "reader-sidebar__tick";
  tick.setAttribute("aria-label", "Finished");
  tick.textContent = "✓";
  link.append(tick);
}

/** `markLinkDone`'s inverse, for one lesson: drop the class and the ✓ span from every sidebar
 *  copy of that link — the desktop sidebar AND any drawer clone, hence `querySelectorAll` rather
 *  than a single lookup. */
function removeDoneTick(root: ParentNode, path: string): void {
  root.querySelectorAll<HTMLAnchorElement>(".reader-sidebar__link--done").forEach((link) => {
    if (lessonPathFromHref(link.getAttribute("href") ?? "") !== path) return;
    link.classList.remove("reader-sidebar__link--done");
    link.querySelector(".reader-sidebar__tick")?.remove();
  });
}

/** Apply done-ticks to every sidebar link within `root` whose lesson is in the finished set —
 *  the desktop sidebar on load, and the SAME call re-run against a cloned drawer (a clone
 *  copies the classes/tick along with it, but re-running costs nothing and stays correct if
 *  the done set changed between the initial render and the drawer opening). */
function applyDoneTicks(root: ParentNode, done: Set<string>): void {
  root.querySelectorAll<HTMLAnchorElement>(".reader-sidebar__link").forEach((link) => {
    const path = lessonPathFromHref(link.getAttribute("href") ?? "");
    if (path && done.has(path)) markLinkDone(link);
  });
}

function readDone(): Set<string> {
  return progress.parse(storage.get(storage.READER_PROGRESS_KEY));
}

/** Paint the book-progress indicators — the right-rail card and the sidebar bar — from the
 *  done-set. The sidebar shows only the current book, so counting its links is an exact "N of M".
 *  Re-run after each server sync (and each fresh tick) so the % follows the account, not just the
 *  device. A no-op where neither indicator is present (e.g. the sidebar-less problem page). */
function paintProgress(done: Set<string>): void {
  const links = Array.from(
    document.querySelectorAll<HTMLAnchorElement>(".reader-sidebar .reader-sidebar__link"),
  );
  const total = links.length;
  if (total === 0) return;
  let complete = 0;
  for (const link of links) {
    const path = lessonPathFromHref(link.getAttribute("href") ?? "");
    if (path && done.has(path)) complete += 1;
  }
  const pct = Math.round((complete / total) * 100);

  // The right-rail progress card.
  const pctEl = document.querySelector("[data-progress-pct]");
  if (pctEl) pctEl.textContent = `${pct}%`;
  const subEl = document.querySelector("[data-progress-sub]");
  if (subEl) subEl.textContent = `${complete}/${total} lessons`;
  const fillEl = document.querySelector<HTMLElement>("[data-progress-fill]");
  if (fillEl) fillEl.style.setProperty("--pct", `${pct}%`);

  // The sidebar book-progress bar (rides into the Browse drawer via the sidebar clone).
  document.querySelectorAll<HTMLElement>("[data-book-progress]").forEach((box) => {
    box.hidden = false;
    box.querySelector<HTMLElement>("[data-book-progress-fill]")?.style.setProperty("--pct", `${pct}%`);
    const lbl = box.querySelector("[data-book-progress-sub]");
    if (lbl) lbl.textContent = `${complete} of ${total} lessons complete`;
  });

  log.debug(`reader: progress ${complete}/${total} (${pct}%)`);
}

// ─────────────────────────────────────────────────────────────────────────────
// PROGRESS WRITES
// ─────────────────────────────────────────────────────────────────────────────

/** Visit semantics: skip the write when the last-opened lesson hasn't changed. */
function visit(path: string): void {
  if (storage.get(storage.READER_LAST_KEY) === path) return;
  log.debug(`reader-last → ${path}`);
  storage.set(storage.READER_LAST_KEY, path);
}

/** The LOCAL half of a ✓ change — storage, the lesson's own sidebar tick, and the book-progress
 *  paint. Reports whether anything actually moved, so an idempotent no-op costs neither a write
 *  nor a request.
 *
 *  Split out from the server call because a ROLLBACK has to be able to undo the local change
 *  without firing the opposite request and starting a loop. */
function applyDoneLocally(path: string, read: boolean): boolean {
  const done = readDone();
  if (read ? done.has(path) : !done.has(path)) return false;
  if (read) done.add(path);
  else done.delete(path);
  storage.set(storage.READER_PROGRESS_KEY, progress.serialize(done));
  // The lesson's own sidebar row changes immediately, not only after the next reload.
  if (read) applyDoneTicks(document, done);
  else removeDoneTick(document, path);
  paintProgress(done);
  return true;
}

/** Mark or un-mark one lesson: locally always, and on the account when there is one.
 *
 *  Fire-and-forget so the switch answers the click at once — but a FAILED call is rolled back
 *  rather than left for the next sync to sort out. `syncFromServer` is additive in BOTH
 *  directions and has no concept of a deletion, which makes the two verbs fail differently: a
 *  lost mark is re-sent by the next sync's push, while a lost un-mark is quietly pulled back
 *  down, and the switch appears to flip itself on. Undoing the local half keeps the two ends
 *  agreeing, and the switch snapping back is the reader's signal that it did not take. */
function setRead(path: string, read: boolean, repaint: () => void): void {
  if (!applyDoneLocally(path, read)) return;
  log.info(`lesson ${read ? "marked read" : "un-marked"} → reader-progress (${path})`);
  // A signed-in reader's progress is the ACCOUNT's, not the device's — persist it so the tick
  // survives a cache wipe and follows them to another browser. Anonymous stays localStorage-only.
  if (!isAuthed()) return;
  const sent = read ? api.markProgress(path) : api.unmarkProgress(path);
  void sent.catch((error: unknown) => {
    log.warn(
      `progress ${read ? "mark" : "un-mark"} rejected, rolling back (${path}) — ` +
        (error instanceof Error ? error.message : String(error)),
    );
    applyDoneLocally(path, !read);
    repaint();
  });
}

/** Reconcile the local ✓ set with the server for a signed-in reader: pull the account's completed
 *  paths down (mutating `done` IN PLACE so the nav-drawer closure that captured it still shows the
 *  new ticks), then push this browser's pre-sign-in ticks up. The push list drains to empty once
 *  the server has them, so later syncs only download. Anonymous callers never reach here. */
async function syncFromServer(done: Set<string>): Promise<void> {
  try {
    const server = await api.listProgress();
    let added = false;
    for (const path of server) {
      if (!done.has(path)) {
        done.add(path);
        added = true;
      }
    }
    if (added) {
      storage.set(storage.READER_PROGRESS_KEY, progress.serialize(done));
      applyDoneTicks(document, done);
      paintProgress(done);
    }
    const onServer = new Set(server);
    const localOnly = [...done].filter((path) => !onServer.has(path));
    // A tick the server refuses (a lesson since renamed or removed, or a book no longer open to
    // this reader) stays local: the refusal is expected, and must not surface as an unhandled
    // rejection on every page.
    for (const path of localOnly) {
      api.markProgress(path).catch((error: unknown) => {
        log.debug(
          `progress push refused (${path}) — ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    log.info(`progress synced — ${server.length} down, ${localOnly.length} up`);
  } catch (error) {
    log.debug(`progress sync skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The end-of-page "Mark as read" switch: the reader's own decision, replacing the scroll
 *  threshold that used to make it for them.
 *
 *  Rendered unchecked by SSR because the server cannot know — the ✓ set lives in localStorage —
 *  so the first job here is to show the truth. `paint` is also the re-sync hook: a signed-in
 *  reader's account state lands after `syncFromServer`, and the switch has to follow it. */
function wireReadToggle(path: string): () => void {
  const button = document.querySelector<HTMLButtonElement>("[data-read-switch]");
  if (!button) return () => {};
  const paint = (): void => {
    button.setAttribute("aria-checked", readDone().has(path) ? "true" : "false");
  };
  button.addEventListener("click", () => {
    // Read from storage rather than the attribute: the attribute is what the reader SEES, and a
    // sync landing mid-click would make it the stale half of the pair.
    setRead(path, !readDone().has(path), paint);
    paint();
  });
  paint();
  return paint;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE NAV DRAWER
// ─────────────────────────────────────────────────────────────────────────────

// Three triggers, one drawer. A LESSON page carries the labelled Browse pill inside `.reader-nav`,
// shown at and above 1024px; at every width its reader menu's Browse row fires the
// `OPEN_CONTENTS` window event. The PROBLEM page carries no pill of this page's own — its docked
// `.pwb__nav` Browse pill fires the same event. The mount host is the PINNED
// `.reader-nav--pinned` when the page has one (the problem layout), then `.reader-nav`, then
// `document.body`. scrim/drawer are
// `position: fixed`, so the parent choice is presentational, not positional.
//
// EVERYTHING IS FOUND AT OPEN, never at load. A private lesson renders after this runs: it fills
// the sidebar in, and a private PROBLEM replaces the whole `<main>` — the `.reader-nav` inside it
// included — with the problem frame. Anything captured here was empty or detached by the time the
// reader clicked, and the drawer opened into a node that was no longer on the page: a Contents
// pill that did nothing at all.
/** The lesson page's own drawer trigger — the desktop pill. Below 1024px the reader menu's
 *  Browse row opens the drawer, by `OPEN_CONTENTS`. */
const TRIGGERS = ".reader-contents-pill";

/** Why the drawer is changing state: it just opened, the reader dismissed it (✕, scrim, Escape),
 *  or a link inside it was followed and the page is about to navigate away. */
type DrawerMoment = "open" | "dismiss" | "navigate";

/** Where keyboard focus goes as the drawer opens and closes. `closeBtn` is the drawer's ✕ (null
 *  once the drawer is gone); `opener` is whatever held focus when the drawer opened — the reader
 *  menu's button, the desktop pill, the problem page's pill, or `document.body` after a mouse
 *  click on a page that focuses nothing. */
function moveDrawerFocus(moment: DrawerMoment, closeBtn: HTMLElement | null, opener: HTMLElement | null): void {
  // Opening puts focus INSIDE the drawer, so a keyboard reader's next Tab walks the tree rather
  // than the page behind the scrim. A mouse-opened drawer shows no ring on the ✕: `:focus-visible`
  // follows the interaction that led here, not the programmatic call.
  if (moment === "open") {
    closeBtn?.focus({ preventScroll: true });
    return;
  }
  // A followed link is about to replace the page; moving focus now would only scroll something
  // the reader is leaving.
  if (moment === "navigate") return;
  // Dismissed: back to whatever opened it, so the reader resumes where they were. `body` is what a
  // mouse click leaves on a page that focuses nothing, and a detached opener (a private problem
  // swaps its frame in) cannot take focus — both mean there is nowhere sensible to return to.
  if (opener && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
}

function wireNavDrawer(done: Set<string>): void {
  const sidebarInner = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(".reader-sidebar .reader-sidebar__inner");
  const host = (): HTMLElement =>
    document.querySelector<HTMLElement>(".reader-nav--pinned") ??
    document.querySelector<HTMLElement>(".reader-nav") ??
    document.body;
  const triggers = (): NodeListOf<HTMLButtonElement> =>
    document.querySelectorAll<HTMLButtonElement>(`.reader-nav :is(${TRIGGERS})`);
  const setExpanded = (expanded: boolean): void =>
    triggers().forEach((trigger) => trigger.setAttribute("aria-expanded", String(expanded)));

  let scrim: HTMLDivElement | null = null;
  let drawer: HTMLElement | null = null;
  let opener: HTMLElement | null = null;

  const close = (moment: DrawerMoment = "dismiss"): void => {
    scrim?.remove();
    drawer?.remove();
    scrim = null;
    drawer = null;
    setExpanded(false);
    moveDrawerFocus(moment, null, opener);
    opener = null;
  };

  const open = (): void => {
    if (drawer) return;
    const source = sidebarInner();
    if (!source) {
      log.debug("contents drawer: nothing to open — the page has no sidebar source");
      return;
    }
    log.debug("contents drawer opened");
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    scrim = document.createElement("div");
    scrim.className = "reader-nav-scrim";
    scrim.addEventListener("click", () => close());

    drawer = document.createElement("aside");
    drawer.className = "reader-nav-drawer";
    drawer.addEventListener("click", (event) => {
      const target = event.target;
      // "Back to Main" and its way back are `<a>`s too, but they flip the drawer's view in place
      // (wireSidebarViewToggle) rather than leaving the page — closing on them threw the view away.
      if (target instanceof Element && target.closest("a:not([data-sidebar-view])")) close("navigate");
    });

    const head = document.createElement("div");
    head.className = "reader-nav-drawer__head";
    const title = document.createElement("span");
    title.className = "reader-nav-drawer__title";
    // Named like the pills that open it, so the control and the panel it raises say one thing.
    title.textContent = "Browse";
    const closeBtn = document.createElement("button");
    closeBtn.className = "reader-nav-drawer__close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => close());
    head.append(title, closeBtn);
    drawer.append(head);

    const clone = source.cloneNode(true) as HTMLElement;
    // The Compact sidebar face hides its inner with an INLINE `display: none` (islands/chrome), and
    // a clone copies inline styles — so on that face the drawer opened empty.
    clone.style.removeProperty("display");
    applyDoneTicks(clone, done);
    drawer.append(clone);

    host().append(scrim, drawer);
    setExpanded(true);
    moveDrawerFocus("open", closeBtn, opener);
  };

  // Delegated, so a trigger that arrives (or is replaced) after load still opens the drawer.
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(TRIGGERS)) open();
  });
  // The problem page's Browse pill lives in another island; it reaches this drawer by event.
  window.addEventListener(OPEN_CONTENTS, open);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drawer) close();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// TWO-MODE SIDEBAR (book contents ⇄ all-books browse)
// ─────────────────────────────────────────────────────────────────────────────

/** "Back to Main" flips the Expanded face from the current book's contents to the browse list (all
 *  books); the current book's row in that list flips it back. Delegated on `document`, so one
 *  handler drives the desktop sidebar AND the cloned drawer (a clone carries no listeners). Both
 *  triggers are links, so without JS they fall back to the dashboard and the book's first lesson. */
function wireSidebarViewToggle(): void {
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const toggle = target.closest<HTMLElement>("[data-sidebar-view]");
    if (!toggle) return;
    const inner = toggle.closest<HTMLElement>(".reader-sidebar__inner");
    if (!inner) return;
    event.preventDefault();
    const view = toggle.getAttribute("data-sidebar-view") ?? "book";
    inner.setAttribute("data-view", view);
    log.debug(`reader: sidebar view → ${view}`);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// PREFS (`applyToHtml` half only)
// ─────────────────────────────────────────────────────────────────────────────

function applyStoredPrefs(): void {
  const prefs = parsePrefs(storage.get(storage.READER_PREFS_KEY));
  applyToHtml(prefs);
}

function init(): void {
  applyStoredPrefs();

  const path = currentLessonPath();
  const done = readDone();
  applyDoneTicks(document, done);
  paintProgress(done);
  wireNavDrawer(done);
  wireSidebarViewToggle();

  // Wired before the first sync so the switch shows local truth immediately; `repaintToggle` is
  // how the ACCOUNT's answer reaches it once that lands. A problem page renders no switch — the
  // markup is inside the lesson branch — so this is a no-op there, and a problem still earns its
  // tick from an accepted submission rather than from a control nobody sees.
  const repaintToggle = path ? wireReadToggle(path) : () => {};

  // Signed-in readers reconcile with the account's progress — now, and again whenever auth adopts
  // late (the store fetches its config async, so `isAuthed()` is often false on first paint).
  const sync = (): void => {
    if (isAuthed()) void syncFromServer(done).then(repaintToggle);
  };
  sync();
  window.addEventListener(AUTH_CHANGED, sync);

  // The private shelf on the browse face — imported only once a reader is signed in (or a shelf
  // is already up and a sign-out must take it down), so an anonymous page fetches nothing for it.
  const shelf = (): void => {
    if (!isAuthed() && !document.querySelector("[data-private-shelf]")) return;
    void import("./reader/privateShelf").then((module) => module.refreshPrivateShelf());
  };
  shelf();
  window.addEventListener(AUTH_CHANGED, shelf);

  if (path) visit(path);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

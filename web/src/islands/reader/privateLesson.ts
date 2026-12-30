// A PRIVATE book's lesson, rendered in the browser.
//
// The lesson page is server-rendered from an anonymous fetch, and a private book refuses that
// fetch — the Keycloak token exists only here, in the browser. So the page ships a shell (the
// reader chrome, the title humanised from the URL, an empty body) and this island fills it: it asks
// the API again WITH the bearer, and renders the payload through the exact pipeline and hydrators
// the authoring preview already runs client-side (`renderPreview` + `hydratePreview`). What it
// cannot do is prerender d2 figures — those fall to the client renderer, as they do whenever the
// sidecar is absent.
//
// A public lesson arrives finished, so every wait here is one the reader can feel. Nothing queues
// behind anything it does not need: the lesson and the index go out together the moment there is a
// token (`earlyBearer`, not the settled session — the server gates both itself), and the renderer
// and its highlighter load while they are in flight.
//
// Three outcomes, each said plainly in the shell's status line: sign in (anonymous), you are not
// on this book's reader list (403), or the lesson. A `kind: problem` lesson gets the problem PAGE:
// the same frame the server renders for a public one (`lib/catalog/problemFrame`), built here from
// the payload, and then `islands/problem` hydrates it — workbench, tabs, canvas, submissions.
//
// Loaded ONLY in the page's private mode, so the ordinary lesson's eager budget does not move.
import { ApiFailure, bearerHeaders, fetchIndex, lesson as fetchLesson } from "../../lib/api/client";
import type { LessonPayload, SynapseIndex } from "../../lib/api/client";
import type { components } from "../../lib/api/schema.gen";
import { DEFAULT_LEFT_PCT } from "../../lib/catalog/pane";
import { bookVersionHtml } from "../../lib/catalog/bookVersion";
import { humanize, problemFrame } from "../../lib/catalog/problemFrame";
import { CHEVRON_ICON, HOME_ICON } from "../../lib/catalog/sidebarIcons";
import { allBooksOf, bookOf, chapterProblems, problemContentSplit, shelfOrder } from "../../lib/catalog/tree";
import * as log from "../../lib/log";
import { hasSavedSession } from "../../lib/islands/auth/sessionToken";
import { installPrivateMedia, resolveMedia } from "../../lib/privateMedia";
import { boot, earlyBearer, settled, signIn } from "../auth/store";
import { landOnHash } from "./hashLanding";
import { mountPrivateShelf } from "./privateShelf";
import { browseRowsHtml, escapeHtml as escape } from "./shelf";

type Book = components["schemas"]["BookDto"];
type BookEntry = components["schemas"]["BookEntryDto"];

const root = document.querySelector<HTMLElement>("[data-private-lesson]");

function status(text: string, action?: { label: string; run: () => void }): void {
  const line = root?.querySelector<HTMLElement>("[data-private-status]");
  if (!line) return;
  line.textContent = text;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "account-page__signin private-lesson__signin";
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    line.append(" ", button);
  }
}

/** The sidebar tree the Astro `SidebarTree` renders for a public book, rebuilt from the index
 *  the reader was admitted to. Same classes, so the reader chrome styles it the same. */
function tree(entries: BookEntry[], prefix: string[], current: string): string {
  return entries
    .map((entry) => {
      if (entry.kind === "lesson") {
        const full = [...prefix, entry.slug].join("/");
        const active = current === full ? " reader-sidebar__link--active" : "";
        return `<li><a class="reader-sidebar__link${active}" href="/synapse/${full}">${escape(entry.title)}</a></li>`;
      }
      const segments = [...prefix, entry.slug];
      const only = entry.entries.length === 1 && entry.entries[0].kind === "lesson" ? entry.entries[0] : null;
      if (only && only.slug === entry.slug) {
        const leaf = [...segments, only.slug].join("/");
        const active = current === leaf ? " reader-sidebar__link--active" : "";
        return `<li><a class="reader-sidebar__link${active}" href="/synapse/${leaf}">${escape(only.title)}</a></li>`;
      }
      const open = `${current}/`.startsWith(`${segments.join("/")}/`) ? " open" : "";
      return (
        `<li><details class="reader-sidebar__section"${open}><summary class="reader-sidebar__summary">` +
        `<span class="reader-sidebar__name">${escape(entry.title)}</span></summary>` +
        `<ul class="reader-sidebar__children">${tree(entry.entries, segments, current)}</ul></details></li>`
      );
    })
    .join("");
}

/** The same two faces `Sidebar.astro` renders for a public book: the book's contents, and — behind
 *  "Back to Main" — every public book, then the reader's private shelf with this book marked. */
function renderSidebar(aside: HTMLElement, book: Book, index: SynapseIndex, current: string): void {
  const publicBooks = shelfOrder(allBooksOf(index).filter((candidate) => candidate.private !== true));
  aside.innerHTML =
    `<div class="reader-sidebar__inner" data-view="book" data-book-slug="${escape(book.slug)}">` +
    `<div class="reader-sidebar__book-view">` +
    `<div class="reader-sidebar__toprow"><a class="reader-sidebar__home" href="/" data-sidebar-view="browse">` +
    `${CHEVRON_ICON}<span>Back to Main</span></a></div>` +
    `<div class="reader-sidebar__book-head"><div class="reader-sidebar__book-txt">` +
    `<div class="reader-sidebar__eyebrow">🔒 Private book</div>` +
    `<div class="reader-sidebar__title">${escape(book.title)}</div></div></div>` +
    (book.description ? `<div class="reader-sidebar__desc">${escape(book.description)}</div>` : "") +
    `<ul class="reader-sidebar__tree">${tree(book.entries, [...book.categoryPath, book.slug], current)}</ul>` +
    `</div>` +
    `<div class="reader-sidebar__browse">` +
    `<div class="reader-sidebar__toprow"><a class="reader-sidebar__home" href="/">` +
    `${HOME_ICON}<span>Your Dashboard</span></a></div>` +
    `<div class="reader-sidebar__eyebrow">Start Learning</div>` +
    `<ul class="reader-sidebar__browse-list">${browseRowsHtml(publicBooks, book.slug)}</ul>` +
    `</div></div>`;
  mountPrivateShelf(index, aside);
}

/** `two-sum` → `Two Sum`, the pager's own rule. */
function humanise(path: string): string {
  return humanize(path.split("/").pop() ?? path);
}

/** The aside's Up next card: the shell cannot know the neighbour before the payload, so it ships
 *  without one. Mirrors components/ReaderAside.astro. */
function renderUpNext(payload: LessonPayload): void {
  const aside = root?.querySelector<HTMLElement>(".reader-aside");
  if (!aside || !payload.next || aside.querySelector(".reader-aside__next")) return;
  aside.insertAdjacentHTML(
    "beforeend",
    `<a class="reader-aside__next" href="/synapse/${payload.next}">` +
      `<span class="reader-aside__eyebrow">Up next</span>` +
      `<span class="reader-aside__next-title">${escape(humanise(payload.next))}</span>` +
      `<span class="reader-aside__next-go">Continue ` +
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
      `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>` +
      `</span></a>`,
  );
}

function renderPager(payload: LessonPayload): void {
  const nav = root?.querySelector<HTMLElement>("[data-private-pager]");
  if (!nav) return;
  const card = (target: string | null | undefined, label: string, next: boolean) => {
    const cls = next ? "reader-pager__card reader-pager__card--next" : "reader-pager__card";
    if (!target) return `<span class="${cls} reader-pager__card--empty" aria-hidden="true"></span>`;
    return (
      `<a class="${cls}" href="/synapse/${target}"><span class="reader-pager__label">${label}</span>` +
      `<span class="reader-pager__title">${escape(humanise(target))}</span></a>`
    );
  };
  nav.innerHTML = card(payload.prev, "Previous", false) + card(payload.next, "Next", true);
  // A private lesson has no Mark-as-read row to carry the version chip, so it gets a row of its
  // own above the pager.
  const chip = bookVersionHtml(payload.version);
  if (chip) nav.insertAdjacentHTML("beforebegin", `<div class="reader-version">${chip}</div>`);
}

/** Fetch one gated file WITH the bearer. After the session has settled, which the prose does not
 *  wait for: a file has no retry of its own, so it goes out with a token known to be good. */
async function fetchGated(src: string): Promise<Response> {
  await settled();
  const response = await fetch(src, { headers: bearerHeaders() });
  if (!response.ok) throw new Error(`${response.status}`);
  return response;
}

/** One gated `/media/…` file as a blob URL the page can show. */
async function blobUrlOf(src: string): Promise<string> {
  return URL.createObjectURL(await (await fetchGated(src)).blob());
}

/** One gated `/content-assets/…` file (a lesson-local widget's page or script) as text. */
async function textOf(src: string): Promise<string> {
  return (await fetchGated(src)).text();
}

const GATED_MEDIA =
  'img[src^="/media/"], img[src^="/content-assets/"], video[src^="/media/"], audio[src^="/media/"], ' +
  'audio[src^="/content-assets/"], source[src^="/media/"]';
/** Where a gated file's path waits until its bytes have been fetched with the bearer. */
const HELD_SRC = "data-private-src";

/**
 * Rendered HTML as nodes that have not asked for their gated media. An `<img>` requests its `src`
 * the moment it is parsed into a document, and here that request can only be refused: it would cost
 * a 401 per figure, racing the real fetch for the same connection. A `<template>` is inert, so the
 * paths are moved aside there, before the nodes are ever live. `attachPrivateMedia` finishes the job.
 */
function holdMedia(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll(GATED_MEDIA)) {
    node.setAttribute(HELD_SRC, node.getAttribute("src") ?? "");
    node.removeAttribute("src");
  }
  return template.content;
}

/**
 * A private source's `/media/…` files are gated like its prose, and an `<img>` (or a `<video>`,
 * `<audio>`, `<source>`) carries no bearer. So every media reference `holdMedia` set aside is
 * fetched here WITH the bearer and handed to the browser as a blob URL. A file that is refused or
 * missing gets its original `src` back, so the broken-image mark says what happened rather than a
 * blank. Widgets that load media only after hydration (a frame slideshow's frames) resolve each
 * file through the same fetcher, installed here, as they need it.
 */
async function attachPrivateMedia(body: HTMLElement): Promise<void> {
  installPrivateMedia(blobUrlOf, textOf);
  const nodes = body.querySelectorAll<HTMLImageElement | HTMLMediaElement | HTMLSourceElement>(`[${HELD_SRC}]`);
  let swapped = 0;
  await Promise.all(
    Array.from(nodes).map(async (node) => {
      const src = node.getAttribute(HELD_SRC);
      if (!src) return;
      const shown = await resolveMedia(src);
      node.src = shown;
      node.removeAttribute(HELD_SRC);
      if (shown === src) log.debug(`private media skipped: ${src}`);
      else swapped += 1;
    }),
  );
  // A `<source>` swap only takes effect once its parent reloads.
  for (const media of body.querySelectorAll<HTMLMediaElement>("video, audio")) media.load();
  if (swapped > 0) log.debug(`private lesson: ${swapped} media file(s) fetched with the bearer`);
}

/** Ask the API something it gates, as the reader. The first token may be one an earlier page saved,
 *  and the server can still refuse it; a 401 is then an answer about that TOKEN, so this waits for
 *  the sign-in to settle and asks once more before it is an answer about the reader. */
async function asReader<T>(ask: (bearer?: string) => Promise<T>): Promise<T> {
  try {
    return await ask((await earlyBearer()) ?? undefined);
  } catch (error) {
    if (!(error instanceof ApiFailure) || error.status !== 401) throw error;
    if ((await settled()).kind !== "authed") throw error;
    log.debug("private lesson: asking again with a fresh token");
    return ask();
  }
}

interface Admitted {
  readonly book: Book;
  readonly index: SynapseIndex;
}

/** The book this lesson sits in, and the index the reader was admitted to — or null when the
 *  index cannot be read; the page still renders, without a rail or a counter. */
async function admittedBook(segments: string[]): Promise<Admitted | null> {
  try {
    const index = await asReader(fetchIndex);
    const book = bookOf(index, segments);
    return book ? { book, index } : null;
  } catch (error) {
    log.debug(`private lesson: no index (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

/**
 * A problem lesson becomes the problem PAGE: the shell is replaced by the frame the server
 * renders for a public problem, built from the payload — description rendered through the
 * reader's pipeline, the raw editorial for the stepper, the sample suite for the workbench, the
 * chapter counter from the admitted index — and `islands/problem` then hydrates it exactly as it
 * would after a server render. The judge reads the suite from the same mounted source, so Submit
 * works; the Contents drawer clones the hidden sidebar source the public page also carries.
 */
async function renderProblem(
  payload: LessonPayload,
  segments: string[],
  admission: Promise<Admitted | null>,
): Promise<void> {
  const main = root?.closest<HTMLElement>("main.shell-main");
  if (!main) return;
  const [descriptionMd, inlineEditorial] = problemContentSplit(payload.raw);
  const editorialMd = inlineEditorial.trim() !== "" ? inlineEditorial : (payload.editorial ?? "");
  const { renderLesson } = await import("../../lib/markdown/render");
  const descriptionHtml = await renderLesson(descriptionMd, { slugPath: segments.join("/") });
  const admitted = await admission;
  const book = admitted?.book ?? null;
  const current = segments.join("/");

  const frame = problemFrame({
    title: payload.frontmatter.title,
    lede: payload.frontmatter.summary ?? null,
    bookName: humanize(payload.book.slug),
    difficulty: payload.frontmatter.difficulty ?? null,
    descriptionHtml,
    editorialMd,
    tests: payload.tests ?? null,
    counter: book ? chapterProblems(book, current) : null,
    prev: payload.prev ?? null,
    next: payload.next ?? null,
    version: payload.version ?? null,
    leftPct: DEFAULT_LEFT_PCT,
  });
  main.replaceChildren(holdMedia(frame));
  if (admitted) {
    const src = document.createElement("div");
    src.className = "pwb-sidebar-src";
    src.hidden = true;
    const aside = document.createElement("aside");
    aside.className = "reader-sidebar";
    src.append(aside);
    main.append(src);
    renderSidebar(aside, admitted.book, admitted.index, current);
  }
  // The drawer's PINNED mount host, as the server-rendered problem page carries: the problem
  // frame's own Browse pill is this page's trigger, and `--pinned` stands the reader's FAB and
  // desktop pill down so they never stack beside it.
  const pinned = document.createElement("div");
  pinned.className = "reader-nav reader-nav--pinned";
  main.append(pinned);
  const description = main.querySelector<HTMLElement>(".pwb-description");
  // Started, not awaited: the workbench does not need the figures. Awaited at the end, so a failure
  // still reaches `load`.
  const media = description ? attachPrivateMedia(description) : Promise.resolve();
  document.title = `${payload.book.title} · ${payload.frontmatter.title} — Synapse`;
  // The problem island hydrates `.pwb[data-problem]` on import: the DOM is ready by now, so it
  // runs at once. Loaded here, not by the page script, because the page could not know the shape
  // of a lesson it was refused.
  await import("../problem");
  await media;
  log.info(`private problem rendered client-side: /synapse/${current}`);
}

async function render(
  payload: LessonPayload,
  segments: string[],
  admission: Promise<Admitted | null>,
): Promise<void> {
  if (payload.frontmatter.kind === "problem") return renderProblem(payload, segments, admission);

  const title = root?.querySelector<HTMLElement>("[data-private-title]");
  if (title) title.textContent = payload.frontmatter.title;
  const lede = root?.querySelector<HTMLElement>("[data-private-lede]");
  if (lede) {
    lede.textContent = payload.frontmatter.summary ?? "";
    lede.hidden = !payload.frontmatter.summary;
  }
  document.title = `${payload.book.title} · ${payload.frontmatter.title} — Synapse`;
  // The book the reader menu's Search Book confines a search to — the attributes a public lesson
  // is server-rendered with, on the same element.
  root?.setAttribute("data-book-slug", payload.book.slug);
  root?.setAttribute("data-book-title", payload.book.title);

  // The rail waits for the index alone, so it is in place before or after the prose, whichever
  // the network decides.
  const rail = admission.then((admitted) => {
    const aside = root?.querySelector<HTMLElement>("[data-private-sidebar]");
    if (admitted && aside) renderSidebar(aside, admitted.book, admitted.index, segments.join("/"));
  });

  const { renderPreview, hydratePreview } = await import("../authoring/preview");
  const { bodyHtml } = await renderPreview(payload.raw, { slugPath: segments.join("/") });
  const body = root?.querySelector<HTMLElement>("[data-private-body]");
  if (!body) return;
  body.replaceChildren(holdMedia(bodyHtml));
  status("");
  landOnHash(body);
  // Start the media fetch, but do not wait for it here: a private lesson video is fetched whole
  // with the bearer (tens of MB), and the widgets, pager, sidebar and chrome below do not need it.
  // The media nodes are collected synchronously before the first await, so the hydrators' DOM
  // changes cannot hide one from the swap. Awaited at the end so a failure still reaches `load`.
  const media = attachPrivateMedia(body);
  await hydratePreview(body);
  renderPager(payload);
  await rail;
  renderUpNext(payload);
  // The reader chrome (sidebar faces, reader menu + scrubber, outline, scroll-to-top) reads the
  // rendered headings and the sidebar once, at init, so it loads only now that both are in the
  // page. A public lesson gets it from the page script; this is the same island, one step later.
  await import("../chrome");
  // Read aloud: the same island a public lesson loads, now that there is prose to read. The pill
  // stays hidden until here, so a reader refused the book is never offered to hear it. A narrated
  // book has recordings of its own (RS016), and offers no speech on demand beside them.
  const tip = root?.querySelector<HTMLElement>("[data-listen-tip]");
  if (payload.book.narrated) {
    tip?.remove();
  } else {
    tip?.removeAttribute("hidden");
    await import("../listen");
  }
  await media;
  log.info(`private lesson rendered client-side: /synapse/${segments.join("/")}`);
}

/** Load the renderer before there is anything to render. The fence is the point of the call: the
 *  first one starts the highlighter (a wasm engine), which every later render then shares. */
function warmRenderer(): void {
  void import("../authoring/preview");
  void import("../../lib/markdown/render").then(({ renderLesson }) => renderLesson("```text\nwarm\n```"));
}

async function load(segments: string[]): Promise<void> {
  status("Checking your access…");
  const admission = admittedBook(segments);
  try {
    await render(await asReader((bearer) => fetchLesson(segments, bearer)), segments, admission);
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 403) {
      status("This book is private, and you are not on its reader list. Ask the site admin to add you.");
    } else if (error instanceof ApiFailure && error.status === 401) {
      status("Sign in to read this book.", { label: "Sign in", run: () => signIn() });
    } else {
      status(`Could not load this lesson: ${error instanceof Error ? error.message : String(error)}`);
    }
    log.info(`private lesson refused: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function start(): Promise<void> {
  if (!root) return;
  const segments = (root.dataset.privateLesson ?? "").split("/").filter((s) => s !== "");
  // Somebody has signed in on this browser, so there is very likely a lesson to render: say what is
  // happening instead of the shell's "Sign in", and use the wait.
  if (hasSavedSession()) {
    status("Checking your access…");
    warmRenderer();
  }
  void boot();
  if (await earlyBearer()) return load(segments);
  status("Sign in to read this book.", { label: "Sign in", run: () => signIn() });
  log.info("private lesson: anonymous, waiting for a sign-in");
}

void start();

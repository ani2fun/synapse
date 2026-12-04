// ──────────────────────────────────────────────────────────────────
// D2 RENDERER — ```d2 fence source → SVG string, via @terrastruct/d2
// ──────────────────────────────────────────────────────────────────
// d2, like mermaid, is a self-contained declarative-diagram renderer (ADR-S026, orthogonal to
// the viz engine). The ENGINE half here is the CLIENT's alone: every caller of it is an island,
// and the prod image drops `@terrastruct/d2` from node_modules, so it cannot load in the pod.
// `d2Salt` is the half SSR shares — it needs the same salt to find a pre-drawn figure, which
// `dev-tools/render-d2.mjs` writes out of the `dist/node-esm` build.
//
// ONE instance, and every compile+render serialised through it. A `D2` is not a cheap handle:
// constructing one spawns a worker and instantiates a ~21 MB WASM module, and in the browser it
// first base64-decodes and brotli-decompresses that binary ON THE MAIN THREAD. A page holding N
// diagrams must therefore construct ONE, not N.
//
// Sharing is what forces the queue. The worker binding tracks a SINGLE in-flight request — one
// resolve/reject pair, overwritten on every send — so two overlapping calls clobber each other's
// continuation and both hang. `enqueue` is the precondition for sharing an instance at all, not
// a throughput tweak layered on top of it.

import { type CompiledBoard, type WalkedBoard, boardsOf, saltForBoard } from "./boards";
import { themeD2Svg } from "./d2Dark";
import { fnv1a } from "../../hash";
import * as log from "../../log";

type D2Module = typeof import("@terrastruct/d2");
type D2Instance = InstanceType<D2Module["D2"]>;

// The two halves of the render contract. `dev-tools/render-d2.mjs` draws a content repo's
// diagrams ahead of time and must produce byte-identical output, or every lookup misses and the
// page quietly falls back to compiling here — so both are exported and pinned by a test.

/** dagre or elk. Both ship in the worker — it evals `elk.js` at init either way, so the choice
 *  costs nothing in bundle size or startup, and measures the same on this catalog's diagrams. */
export const LAYOUT = "elk";

/**
 * Two themes in one SVG: Flagship Terrastruct (3) for the light page, Dark Mauve (200) for the
 * dark one. d2 gates the dark palette on the OS's `prefers-color-scheme`; `themeD2Svg` (d2Dark.ts)
 * moves it under the page's own `html.dark` toggle and recolours the authors' literal pastel
 * fills, dark text and slate arrows so they read on the dark card too.
 */
export const d2RenderOptions = (salt: string) => ({
  themeID: 3, // Flagship Terrastruct
  darkThemeID: 200, // Dark Mauve
  pad: 20,
  noXMLTag: true, // embedding into HTML, not writing a file
  salt,
});

// ── THE SHARED INSTANCE ──────────────────────────────────────────

let instance: Promise<D2Instance> | null = null;

function d2(): Promise<D2Instance> {
  if (instance == null) {
    const started = Date.now();
    instance = import("@terrastruct/d2").then((mod) => {
      log.debug(`d2: worker + wasm booting (${Date.now() - started} ms to module)`);
      return new mod.D2();
    });
  }
  return instance;
}

// ── THE QUEUE ────────────────────────────────────────────────────

let queue: Promise<unknown> = Promise.resolve();

/** Run `job` after every job queued before it. A rejection reaches its own caller and leaves
 *  the queue runnable — one malformed diagram must not strand every later one. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job);
  queue = result.catch(() => undefined);
  return result;
}

// ── SALT ─────────────────────────────────────────────────────────

/**
 * The suffix d2 appends to every id inside one SVG, so several diagrams coexist in one document.
 *
 * Derived from the SOURCE rather than a counter, which buys two things: the same diagram renders
 * identically wherever it appears, so a cache keyed on the salt hits across pages and across
 * requests; and SSR output is stable, so the same lesson serves the same bytes every time.
 * `seen` disambiguates the rare case of one document repeating a diagram verbatim — pass one
 * map per document, since uniqueness is only required within a document.
 */
export function d2Salt(source: string, seen: Map<string, number>): string {
  const digest = fnv1a(source);
  const nth = (seen.get(digest) ?? 0) + 1;
  seen.set(digest, nth);
  return nth === 1 ? `d2-${digest}` : `d2-${digest}-${nth}`;
}

// ── RENDER ───────────────────────────────────────────────────────

/**
 * Compile + render one d2 diagram to an SVG string.
 *
 * The reader reaches this only for figures nobody drew ahead of time — a fence newer than its
 * content repo's last CI run, a repo with no workflow, a slideshow's later slides, the authoring
 * preview. Rejects on a malformed diagram so the caller can show a visible `.diagram-error` card,
 * never a blank figure.
 *
 * `compile` and `render` run as ONE queued unit: they are two round-trips to a worker that
 * serves one request at a time, and interleaving another diagram between them is exactly the
 * overlap that hangs it.
 */
export async function renderD2Source(source: string, salt: string): Promise<string> {
  const engine = await d2();
  return enqueue(async () => {
    // `index.d.ts` declares this second argument as `Omit<CompileRequest, "fs">` — an object
    // WRAPPING `options` — but the wrapper assigns whatever it receives straight to `options`.
    // The runtime contract is CompileOptions, and passing the declared shape would nest one
    // level too deep and silently lose the layout. Verified against the engine: `layout` does
    // change geometry, and an unrecognised engine name is rejected outright.
    // BOUND, not detached: `compile` reaches the instance's worker through `this`.
    const compile = engine.compile.bind(engine) as unknown as (
      source: string,
      options: { layout: typeof LAYOUT },
    ) => Promise<{ diagram: Parameters<D2Instance["render"]>[0] }>;
    const result = await compile(source, { layout: LAYOUT });
    return themeD2Svg(await engine.render(result.diagram, d2RenderOptions(salt)));
  });
}

// ── WALKTHROUGHS ─────────────────────────────────────────────────

/**
 * Compile a ```d2 boards source into its board TREE, without rendering any of it.
 *
 * Split from rendering on purpose. A walkthrough opens on one board and the reader may never
 * click past it, so drawing all N up front would put the whole diagram through the single-worker
 * queue to show a fifth of it. The returned boards each carry their compiled node, so a later
 * `renderD2Board` costs one render and no second compile.
 *
 * This is the FALLBACK for the reader — a fence its repo has not drawn yet — and the ordinary
 * path for the `/d2` editor, where the source changes on every keystroke.
 */
export async function compileD2Boards(
  source: string,
  rootTitle: string | null,
): Promise<WalkedBoard[]> {
  const engine = await d2();
  return enqueue(async () => {
    const compile = engine.compile.bind(engine) as unknown as (
      source: string,
      options: { layout: typeof LAYOUT },
    ) => Promise<{ diagram: CompiledBoard & Parameters<D2Instance["render"]>[0] }>;
    const result = await compile(source, { layout: LAYOUT });
    return boardsOf(result.diagram, rootTitle);
  });
}

/** One board of an already-compiled walkthrough. The salt is per-board, so several boards can
 *  sit in one document without colliding on `<defs>` ids. */
export async function renderD2Board(board: WalkedBoard, sourceHash: string): Promise<string> {
  const engine = await d2();
  return enqueue(async () =>
    themeD2Svg(
      await engine.render(
        board.node as Parameters<D2Instance["render"]>[0],
        d2RenderOptions(saltForBoard(sourceHash, board.id)),
      ),
    ),
  );
}

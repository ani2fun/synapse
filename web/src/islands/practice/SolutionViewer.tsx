/**
 * The read-only solution viewer. A `.solution-block` placeholder — one or more `solution` fences
 * grouped by render.ts — becomes a read-only Monaco behind the SAME language dropdown as the
 * workbench's language pill; switching swaps the buffer + tokenizer in place. "Copy to editor"
 * dispatches LOAD_CODE ON the workbench root (the `workbench/contracts.ts` contract), so the
 * ACTIVE tab's code lands in its matching language tab on the right — language-exact across the
 * pane boundary.
 *
 * Two callers, both mounting it outright: the embedded practice widget and the problem-page
 * editorial.
 *
 * Monaco is a lazy chunk and is therefore allowed to be UNAVAILABLE. When it is, the viewer falls
 * back to the plain source in the same box rather than to nothing: the reader came here to read
 * the code, and highlighting is the only thing actually lost. Language switching keeps working,
 * because the fallback renders the active variant rather than a buffer someone has to set.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import { displayLang } from "../../lib/execution/blocks";
import { stepOverDriver } from "../../lib/execution/driver";
import { joinHarness } from "../../lib/execution/harness";
import type { Variant } from "../../lib/execution/blocks";
import { canonicalLang, preferredIndex } from "../../lib/execution/language";
import type { EditorHandle } from "../../lib/islands/editor/monaco";
import { editorHeightPx as defaultHeightPx } from "../../lib/islands/editor/houseLook";
import { pinnedLanguage } from "../../lib/execution/pinnedLanguage";
import { CopyButton } from "../workbench/CopyButton";
import { LanguagePin } from "../workbench/LanguagePin";
import { VizLink } from "../workbench/VizLink";
import { LANGUAGE_PINNED, LOAD_CODE, RELAYOUT } from "../workbench/contracts";
import type { LanguagePinned, LoadCode } from "../workbench/contracts";
import * as log from "../../lib/log";

const CHEVRON = (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="m6 9 6 6 6-6"></path>
  </svg>
);

export interface SolutionViewerProps {
  variants: Variant[];
  /** The workbench root LOAD_CODE targets — the practice widget's own root, or the problem page's
   *  right-pane root. `null` (no workbench) makes Copy-to-editor a harmless no-op. */
  workbenchRoot: () => HTMLElement | null;
  /** A sample case's stdin, for Visualise: a solution reads its arguments, so it traces nothing
   *  without them. */
  sampleInput: string;
}

export function SolutionViewer({ variants, workbenchRoot, sampleInput }: SolutionViewerProps) {
  const start = preferredIndex(variants, pinnedLanguage());
  const [active, setActive] = useState(start);
  const [menuOpen, setMenuOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<EditorHandle | null>(null);
  const [unmountable, setUnmountable] = useState(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const variant = variants[active]!;
  /** What Visualise opens: the class shown here, back inside its hidden driver, which is run but
   *  not stepped through. */
  const programs = useMemo(
    () =>
      variants.map(({ language, harness, source }) => ({
        language,
        source: stepOverDriver(language, joinHarness(language, harness, source)),
      })),
    [],
  );

  // Lazy Monaco, mounted VISIBLE (so it measures right away). Dynamic import keeps monaco a lazy chunk.
  useEffect(() => {
    const node = host.current;
    if (!node || mounted.current) return;
    const first = variants[start]!;
    const dark = document.documentElement.classList.contains("dark");
    void (async () => {
      try {
        const { createEditor } = await import("../../lib/islands/editor/monaco");
        if (mounted.current) return;
        mounted.current = createEditor(node, {
          value: first.source,
          language: first.language,
          readOnly: true,
          dark,
        });
        // Measure NOW, against the box as it actually is. The reveal broadcasts RELAYOUT the
        // moment it mounts this component, which is BEFORE this import resolves -- so the
        // listener below has no editor to nudge and the event never comes again. An editor
        // created into a container that was 0x0, or whose size monaco's ResizeObserver never
        // saw change, then renders no lines forever: mounted, sized, and blank.
        // Between the two, both orders are covered -- this call for a show that happened
        // before the editor existed, the listener for one that happens after.
        mounted.current.relayout();
        log.debug(`solution viewer monaco mounted (${first.language})`);
      } catch (error) {
        // A lazy chunk that will not load is not a hypothetical: a dev server re-optimizes its
        // dependencies and answers the open page's stale URLs with 504, and a deploy retires the
        // hashed chunk an already-open tab is about to ask for. Unhandled, the rejection went to
        // the console and the reader got a box that stayed empty forever -- every other part of
        // the viewer renders, so nothing on screen suggested anything had failed.
        // The source is already here; show it.
        log.warn(`solution viewer: monaco unavailable (${error instanceof Error ? error.message : String(error)}) -- showing plain source`);
        setUnmountable(true);
      }
    })();
    return () => {
      mounted.current?.dispose();
      mounted.current = null;
    };
  }, []);

  // A viewer inside a collapsed editorial section (or a hidden tab) mounts 0×0 and renders no
  // lines; the pane broadcasts RELAYOUT and re-measuring here makes the code appear.
  useEffect(() => {
    const onRelayout = () => mounted.current?.relayout();
    window.addEventListener(RELAYOUT, onRelayout);
    return () => window.removeEventListener(RELAYOUT, onRelayout);
  }, []);

  // Theme follows the toggle: the theme island flips `.dark` on `<html>`; observe it.
  useEffect(() => {
    const observer = new MutationObserver(() =>
      mounted.current?.setTheme(document.documentElement.classList.contains("dark")),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const switchTo = (index: number) => {
    if (index === activeRef.current) return;
    setActive(index);
    const v = variants[index]!;
    mounted.current?.setValue(v.source);
    mounted.current?.setLanguage(v.language);
  };

  // A pin set anywhere on the page shows the solution in that language too, if there is one.
  useEffect(() => {
    const onPinned = (event: Event) => {
      const { language } = (event as CustomEvent<LanguagePinned>).detail;
      const index = preferredIndex(variants, language);
      if (canonicalLang(variants[index]!.language) === language) switchTo(index);
    };
    window.addEventListener(LANGUAGE_PINNED, onPinned);
    return () => window.removeEventListener(LANGUAGE_PINNED, onPinned);
  }, []);

  const copyToEditor = () => {
    const root = workbenchRoot();
    if (!root) {
      log.debug("copy-to-editor: no workbench root in reach");
      return;
    }
    const v = variants[activeRef.current]!;
    log.debug(`solution copied toward the ${v.language} tab`);
    const detail: LoadCode = { language: v.language, code: v.source };
    root.dispatchEvent(new CustomEvent(LOAD_CODE, { detail }));
  };

  const height = Math.max(...variants.map((v) => defaultHeightPx(v.source)));

  const langChrome =
    variants.length > 1 ? (
      <div class="wb__lang">
        <button
          class="wb__lang-pill wb__lang-pill--btn"
          aria-label="Solution language"
          onClick={() => setMenuOpen((o) => !o)}
        >
          <span>{displayLang(variant.language)}</span>
          {CHEVRON}
        </button>
        {menuOpen && (
          <div>
            <div class="wb__lang-scrim" onClick={() => setMenuOpen(false)}></div>
            <div class="wb__lang-menu">
              {variants.map((v, i) => (
                <button
                  class={`wb__lang-opt${active === i ? " wb__lang-opt--active" : ""}`}
                  onClick={() => {
                    switchTo(i);
                    setMenuOpen(false);
                  }}
                >
                  {displayLang(v.language)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    ) : (
      <span class="wb__lang-pill">{displayLang(variant.language)}</span>
    );

  return (
    <div class="runnable not-prose solution">
      <div class="runnable__bar">
        <span class="wb__eyebrow">
          <span class="wb__prompt">{"✓"}</span> SOLUTION
        </span>
        <span class="wb__actions">
          {langChrome}
          {variants.length > 1 && canonicalLang(variant.language) !== null && (
            <LanguagePin language={variant.language} />
          )}
          <VizLink class="wb__ghost wb__viz" programs={programs} active={active} stdin={sampleInput} />
          <button class="wb__ghost" title="Load this solution into its language tab on the right" onClick={copyToEditor}>
            Copy to editor
          </button>
        </span>
      </div>
      <div class="runnable__editor" style={`height: ${height}px;`} ref={host}>
        {unmountable && (
          <div class="runnable__preview">
            <pre>
              <code>{variant.source}</code>
            </pre>
          </div>
        )}
        {/* Inside the editor box, not up in the toolbar beside "Copy to editor": that is where the
            hover-reveal rule applies, and where the workbench two panes over already puts it. The
            viewer is read-only, so the variant on screen IS the buffer — including in the
            monaco-unavailable fallback, which renders the same `variant.source`. */}
        <CopyButton text={() => variants[activeRef.current]!.source} />
      </div>
    </div>
  );
}

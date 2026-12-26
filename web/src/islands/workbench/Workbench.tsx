/**
 * One runnable code block. Multi-variant language tabs over ONE Monaco; each variant keeps its
 * own buffer/run state in its own BlockStore; switching swaps the editor's value + tokenizer in
 * place. Viewport-lazy Monaco with the page-wide cap; shiki placeholder until then.
 *
 * Auth and viz are read through window-scoped checks rather than props: until the auth island
 * installs `window.__synapseAuth`, the editor is read-only and Edit and Submit render disabled
 * with the sign-in copy, which is exactly the anonymous experience; a signed-in reader gets an
 * editable buffer outright (no unlock step — the Edit button is not shown to them). Reset is for
 * everyone, live whenever the buffer differs from the authored source — LOAD_CODE dirties an
 * anonymous buffer too. Until the viz island installs `window.__synapseViz`, Visualise doesn't
 * render at all.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import { displayLang, canVisualise, expectedFor, seedValues } from "../../lib/execution/blocks";
import type { Variant } from "../../lib/execution/blocks";
import * as executor from "../../lib/execution/executor";
import { judge, pendingPrompt, ranOutOfInput, stdinFor } from "../../lib/execution/judge";
import { joinHarness, visiblePart } from "../../lib/execution/harness";
import type { TestSpec } from "../../lib/execution/judge";
import { canonicalLang, preferredIndex } from "../../lib/execution/language";
import type { EditorHandle } from "../../lib/islands/editor/monaco";
import { editorHeightPx as defaultHeightPx } from "../../lib/islands/editor/houseLook";
import { pinnedLanguage } from "../../lib/execution/pinnedLanguage";
import { Store, useStore } from "../../lib/store";
import {
  AUTH_CHANGED,
  CODE_CHANGED,
  LANGUAGE_PINNED,
  LOAD_CODE,
  RELAYOUT,
  SUBMITTED,
  USE_CASE,
  VIZ_READY,
  isAuthed,
  requestSignIn,
} from "./contracts";
import type { LanguagePinned, LoadCode, UseCase } from "./contracts";
import * as log from "../../lib/log";
import { CopyButton } from "./CopyButton";
import { FormatButton } from "./FormatButton";
import { LanguagePin } from "./LanguagePin";
import * as lazy from "./lazy";
import { followOwner, OwnedDraft } from "./ownedDraft";
import { Output, TestsPanel, VerdictPanel } from "./panels";
import { BlockStore, SubmitStore, TestsState } from "./state";
import * as testsDraft from "./testsDraft";

/** How long typing settles before the test suite is written to this browser. Long enough that a
 *  typed matrix is one write rather than one per character; short enough that a reader who edits
 *  and immediately reloads keeps it — and the hide-flush covers the rest. */
const DRAFT_SAVE_MS = 600;

const PLAY = (cls: string) => (
  <svg class={cls} viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z"></path>
  </svg>
);

export interface WorkbenchProps {
  variants: Variant[];
  spec: TestSpec | null;
  lessonPath: string[];
  /** The hydrated placeholder — the event-contract surface (load-code / use-case listeners,
   *  submitted / code-changed dispatches). */
  root: HTMLElement;
  /** Embedded practice: Run only — the Submit verb never renders. */
  practice?: boolean;
  /** Problem page right pane: editor fills the free height until a drag pins one. */
  fill?: boolean;
  /** A playground (`/viz`): the buffer takes typing outright, and neither the Edit lock nor Reset
   *  renders. The lock guards an AUTHORED example; a playground has no authored source to guard,
   *  so a lock there would only be one more click between the reader and the editor. */
  editable?: boolean;
  /** The variant to open on, over the reader's pinned language — for a host that was asked for a
   *  particular one (`/viz` opened from a listing's Java tab). */
  openOn?: number;
  /** stdin for a Run when the block has no suite to read one from — the viz lab's shared input
   *  pair, so Run and Trace are fed the same thing. Ignored when `spec` is set: a suite's cases
   *  own the stdin, and two sources for it is how they disagree. */
  stdin?: () => string | null;
  /** Handed the live Monaco whenever one exists, and NULL whenever one stops existing — the viz
   *  lab paints the traced line on it. Both edges matter: Monaco here is lazy AND evictable, so a
   *  caller holding the handle past an eviction would be decorating a disposed editor. */
  onEditor?: (handle: EditorHandle | null) => void;
  /** Told after every Run whether the program stopped to ASK for a value: the question it left
   *  (`""` when it asked without one), or null when it did not. A host with somewhere to type the
   *  answer — the viz lab's STDIN — takes it from there, and the output then reads "waiting for
   *  input" rather than as a failure. */
  onNeedsInput?: (prompt: string | null) => void;
  /** Told as a Run starts — not when one is refused for want of a sign-in. The viz lab shows one
   *  output at a time, and this is when it becomes the Run's. */
  onRunStart?: () => void;
  /** Handed a function that starts a Run exactly as the button does — how an answer typed
   *  outside the workbench runs the program on. */
  onRunner?: (run: () => void) => void;
  /** Keep the live test suite in this browser (`testsDraft`) — the problem page opts in. Separate
   *  from `fill` on purpose: where the editor sits and whether the reader's cases outlive the tab
   *  are different claims, and coupling them would strand the next filled-but-transient caller. */
  persistTests?: boolean;
}

export function Workbench({
  variants,
  spec,
  lessonPath,
  root,
  practice = false,
  fill = false,
  editable = false,
  openOn,
  stdin: stdinProp,
  onEditor,
  onNeedsInput,
  onRunStart,
  onRunner,
  persistTests = false,
}: WorkbenchProps) {
  // ── the tests draft: the authored fingerprint is taken ONCE, from the suite the page was served
  //    with, so the reader's own edits never retire their own draft ──
  const authoredPrint = useMemo(() => (spec ? testsDraft.fingerprintOf(spec) : ""), []);

  // ── stores, minted once ──
  const stores = useMemo(() => variants.map((v) => new BlockStore(v.source)), []);
  const submit = useMemo(() => new SubmitStore(), []);
  const tests = useMemo(() => (spec ? new TestsState(spec) : null), []);
  // A suite kept in this browser belongs to whoever is reading, and that is not known at mount.
  const [testsLocked, setTestsLocked] = useState(persistTests === true && spec != null);
  const start = useMemo(() => openOn ?? preferredIndex(variants, pinnedLanguage()), []);
  const [active, setActive] = useState(start);
  const [menuOpen, setMenuOpen] = useState(false);
  const [authTick, setAuthTick] = useState(0);
  const [mountedTick, setMountedTick] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [pinnedHeight, setPinnedHeight] = useState<number | null>(null);

  const editorHost = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const mounted = useRef<EditorHandle | null>(null);
  const near = useRef(false);
  const wantsEditor = useRef(false);
  const registryId = useRef<number | null>(null);

  const activeStore = stores[active]!;
  const state = useStore(activeStore.state);
  const submitState = useStore(submit.state);
  const authed = isAuthed();
  const hasSubmit = spec != null && !practice;
  const variant = variants[active]!;

  const emitCode = (source: string, language: string) => {
    root.dispatchEvent(
      new CustomEvent(CODE_CHANGED, { bubbles: true, detail: { source, language } }),
    );
  };

  // ── run, judged against the LAUNCHED case ──
  const stdin = () =>
    spec && tests ? stdinFor(tests.spec.get().args, tests.values.get()) : (stdinProp?.() ?? null);
  const run = () => {
    // The server refuses an anonymous run, so a signed-out Run (button or ⌘⏎) asks for an
    // account instead of sending a request that can only come back 401.
    if (!isAuthed()) {
      log.info("workbench: run needs a sign-in");
      requestSignIn();
      return;
    }
    wantsEditor.current = true;
    if (tests) tests.ranCase.set(tests.activeCase.get());
    activeStore.launch(variant.language, stdin(), variant.harness, spec != null);
    onRunStart?.();
  };
  // The verdict recorder (the Rust Effect): a store subscription that reacts to a NEW runId
  // reaching done, judges against ranCase, and badges the chip.
  useEffect(() => {
    const seen = { id: null as number | null };
    const unsubs = stores.map((store, storeIndex) =>
      store.state.subscribe(() => {
        if (storeIndex !== active) return;
        const s = store.state.get();
        if (s.runState !== "done" || seen.id === s.runId || !tests) return;
        seen.id = s.runId;
        const ranCase = tests.ranCase.get();
        if (s.result && ranCase != null) {
          const expected = expectedFor(tests.spec.get(), ranCase);
          const verdict = judge(s.result, expected);
          log.debug(`case ${ranCase + 1} judged: ${verdict}`);
          tests.recordVerdict(ranCase, verdict);
        }
      }),
    );
    return () => unsubs.forEach((u) => u());
  }, [active]);

  // ── submit + the submitted tick ──
  const doSubmit = () => {
    if (!hasSubmit || !isAuthed()) return;
    submit.submit(
      lessonPath,
      variant.language,
      joinHarness(variant.language, variant.harness, activeStore.state.get().code),
    );
  };
  useEffect(() => {
    let wasDone = false;
    const unsub = submit.state.subscribe(() => {
      const done = submit.state.get().kind === "done";
      if (done && !wasDone) root.dispatchEvent(new CustomEvent(SUBMITTED, { bubbles: true }));
      wasDone = done;
    });
    return unsub;
  }, []);

  // ── tab switch: swap the ONE Monaco in place ──
  const switchTo = (index: number) => {
    if (index === active) return;
    log.debug(`workbench tab → ${variants[index]!.language}`);
    wantsEditor.current = true;
    setActive(index);
    const store = stores[index]!;
    const v = variants[index]!;
    const code = store.state.get().code;
    if (mounted.current) {
      mounted.current.setValue(code);
      mounted.current.setLanguage(v.language);
    }
    emitCode(code, v.language);
  };

  // ── the event contracts on the hydrated root ──
  useEffect(() => {
    const onLoadCode = (event: Event) => {
      const { language, code: loaded } = (event as CustomEvent<LoadCode>).detail;
      // Canonical, not raw: a `python3` solution must find the `py` tab. Guarded on non-null
      // so two UNKNOWN languages don't both read as null and match.
      const wanted = canonicalLang(language);
      const target = variants.findIndex(
        (v) => wanted !== null && canonicalLang(v.language) === wanted,
      );
      const index = target >= 0 ? target : active;
      // A problem tab shows its class alone, so a whole program arriving (a past submission)
      // lands as just its class; the tab's own harness drives it again on Run.
      const code = variants[index]!.harness ? visiblePart(variants[index]!.language, loaded) : loaded;
      log.debug(`solution copied into the ${variants[index]!.language} tab`);
      switchTo(index);
      stores[index]!.state.update((s) => executor.setCode(s, code));
      mounted.current?.setValue(code);
      emitCode(code, variants[index]!.language);
    };
    const onUseCase = (event: Event) => {
      if (!tests) return;
      const { args, expected } = (event as CustomEvent<UseCase>).detail;
      log.debug("failing input pushed into the tests panel");
      const index = tests.append({ args, expected });
      onCaseSwitch(index);
    };
    // A sign-in mid-session opens the editor in place; a sign-out closes it WITHOUT reverting the
    // buffer — what was typed is still on screen to read, it just cannot be typed into further.
    const onAuth = () => {
      mounted.current?.setReadOnly(!editable && !isAuthed());
      setAuthTick((n) => n + 1);
    };
    // A pin set on any block opens this one in that language too, if it has it. Each variant
    // keeps its own BlockStore, so what was typed in the tab being left is still there on return.
    const onPinned = (event: Event) => {
      const { language } = (event as CustomEvent<LanguagePinned>).detail;
      const index = preferredIndex(variants, language);
      if (canonicalLang(variants[index]!.language) === language) switchTo(index);
    };
    root.addEventListener(LOAD_CODE, onLoadCode);
    root.addEventListener(USE_CASE, onUseCase);
    window.addEventListener(AUTH_CHANGED, onAuth);
    window.addEventListener(LANGUAGE_PINNED, onPinned);
    return () => {
      root.removeEventListener(LOAD_CODE, onLoadCode);
      root.removeEventListener(USE_CASE, onUseCase);
      window.removeEventListener(AUTH_CHANGED, onAuth);
      window.removeEventListener(LANGUAGE_PINNED, onPinned);
    };
  }, [active]);

  // ── chip switch clears every variant's stale run output; badges stay ──
  const onCaseSwitch = (_index: number) => {
    for (const store of stores) store.state.update((s) => executor.clearOutcome(s));
  };

  // ── viewport-lazy Monaco ──
  useEffect(() => {
    void import("../../lib/markdown/render").then(({ highlightCode }) =>
      highlightCode(variants[start]!.source, variants[start]!.language).then(setPreview),
    );
    const node = rootRef.current;
    if (!node) return;
    const watch = lazy.watchNear(node, (isNear) => {
      near.current = isNear;
      if (isNear && !mounted.current) {
        wantsEditor.current = true;
        setMountedTick((n) => n + 1);
      }
    });
    return () => {
      watch?.disconnect();
      if (registryId.current != null) lazy.deregister(registryId.current);
      mounted.current?.dispose();
      mounted.current = null;
      onEditorRef.current?.(null);
      submit.dispose();
    };
  }, []);
  useEffect(() => {
    const node = editorHost.current;
    if (!node || mounted.current || !wantsEditor.current) return;
    const store = stores[active]!;
    const v = variants[active]!;
    void (async () => {
      // createEditor directly, not the loader shim: mountEditor's flat-positional signature is
      // the wasm-bindgen FFI shape the viz-wasm crate's bindings call through, which this caller
      // doesn't need. The dynamic import keeps Monaco lazy.
      const { createEditor } = await import("../../lib/islands/editor/monaco");
      if (mounted.current) return;
      const dark = document.documentElement.classList.contains("dark");
      const handle = createEditor(node, {
        value: store.state.get().code,
        language: v.language,
        // Signed in = editable, from the first keystroke. The lock is not a security boundary
        // (the run endpoint takes any source from anyone, metered) — it only keeps an anonymous
        // reader from typing over an example they cannot submit anyway.
        // A playground has no authored source to type over, so `editable` lifts the lock outright.
        readOnly: !editable && !isAuthed(),
        dark,
        onChange: (code: string) => {
          const i = stores.indexOf(activeStoreRef.current);
          stores[i]!.state.update((s) => executor.setCode(s, code));
          emitCode(code, variants[i]!.language);
        },
        onRun: () => runRef.current(),
        onSubmit: hasSubmit ? () => submitRef.current() : undefined,
        // A one-liner can format to a dozen lines, and a box still sized for the one hides them.
        onFormatted: () => {
          if (fill || mounted.current == null) return;
          const wanted = defaultHeightPx(mounted.current.getValue());
          setPinnedHeight((pinned) => Math.max(pinned ?? defaultHeightPx(variants[start]!.source), wanted));
        },
      });
      log.debug(`monaco mounted (${v.language})`);
      mounted.current = handle;
      onEditorRef.current?.(handle);
      registryId.current = lazy.register(
        () => near.current,
        () => {
          // Eviction: drop the editor, refresh the placeholder from the LIVE buffer, re-arm.
          log.debug("monaco evicted (over the page cap, far from viewport)");
          mounted.current?.dispose();
          mounted.current = null;
          onEditorRef.current?.(null);
          wantsEditor.current = false;
          registryId.current = null;
          const i = stores.indexOf(activeStoreRef.current);
          void import("../../lib/markdown/render").then(({ highlightCode }) =>
            highlightCode(stores[i]!.state.get().code, variants[i]!.language).then(setPreview),
          );
          setMountedTick((n) => n + 1);
        },
      );
      setMountedTick((n) => n + 1);
    })();
  }, [mountedTick, active]);

  // Latest-closure refs for every callback read from a once-installed listener — the editor's, and
  // the host's three — so a host that passes a new function each render is still the one called.
  const onEditorRef = useRef(onEditor);
  onEditorRef.current = onEditor;
  const onNeedsInputRef = useRef(onNeedsInput);
  onNeedsInputRef.current = onNeedsInput;
  const onRunnerRef = useRef(onRunner);
  onRunnerRef.current = onRunner;
  const activeStoreRef = useRef(activeStore);
  activeStoreRef.current = activeStore;
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => onRunnerRef.current?.(() => runRef.current()), []);

  // ── a run that stopped to ask ──
  // Once per finished run, like the verdict recorder: a program that ran out of input is reported
  // with the question it left, anything else as not asking — which is what takes a host's answer
  // box away again once the program has what it wanted.
  // The question is worked out HERE, once per run, because reading it needs the run before: a
  // re-run that answered one prompt carries that prompt on the same stdout line as the next one
  // (`pendingPrompt`'s `earlier`). The output panel quotes the same question the host is told.
  const answerable = onNeedsInput != null;
  const [asked, setAsked] = useState<{ runId: executor.RunHandle; question: string | null } | null>(null);
  useEffect(() => {
    if (!answerable) return;
    const seen = { id: null as number | null };
    /** The stdout of the last run that stopped to ask — empty once a run gets what it wanted. */
    let earlier = "";
    const unsubs = stores.map((store, storeIndex) =>
      store.state.subscribe(() => {
        if (storeIndex !== active) return;
        const s = store.state.get();
        if (s.runState !== "done" || seen.id === s.runId) return;
        seen.id = s.runId;
        const waiting = s.result != null && ranOutOfInput(s.result);
        const stdout = s.result?.stdout ?? "";
        const question = waiting ? pendingPrompt(stdout, earlier) : null;
        earlier = waiting ? stdout : "";
        setAsked({ runId: s.runId, question });
        log.debug(waiting ? `run: waiting for input (${question ?? "no prompt"})` : "run: finished without asking");
        onNeedsInputRef.current?.(waiting ? (question ?? "") : null);
      }),
    );
    return () => unsubs.forEach((u) => u());
  }, [active, answerable]);
  const submitRef = useRef(doSubmit);
  submitRef.current = doSubmit;

  // A pane that unhides a Monaco fires RELAYOUT (the problem page's tabs) so the editor
  // re-measures — fulfils the contract's editor half. `automaticLayout` catches most reveals via
  // its ResizeObserver; this is the belt for the display:none→shown case it can miss.
  useEffect(() => {
    const onRelayout = () => mounted.current?.relayout();
    window.addEventListener(RELAYOUT, onRelayout);
    return () => window.removeEventListener(RELAYOUT, onRelayout);
  }, []);

  // The Visualise button is a render-time `__synapseViz` check; the lazy viz loader announces
  // its arrival, and this tick makes the button appear on already-mounted blocks.
  useEffect(() => {
    const onVizReady = () => setAuthTick((n) => n + 1);
    window.addEventListener(VIZ_READY, onVizReady);
    return () => window.removeEventListener(VIZ_READY, onVizReady);
  }, []);

  // Theme follows the toggle: the theme island flips .dark on <html>; observe it.
  useEffect(() => {
    const observer = new MutationObserver(() =>
      mounted.current?.setTheme(document.documentElement.classList.contains("dark")),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // ── initial code snapshot for the coach seam ──
  useEffect(() => emitCode(variants[start]!.source, variants[start]!.language), []);

  // ── the tests draft: debounced autosave, flushed before the tab can take it away ──
  useEffect(() => {
    if (!persistTests || !tests || !spec) return;
    const draft = new OwnedDraft<testsDraft.RestoredDraft>(
      testsDraft.placeFor(authoredPrint),
      () => ({ cases: tests.spec.get().cases, activeCase: tests.activeCase.get() }),
      DRAFT_SAVE_MS,
    );
    let started = false;
    const unfollow = followOwner((user) => {
      draft.open(testsDraft.keyFor(user, lessonPath), (saved) => {
        if (saved) log.debug(`tests: restored ${saved.cases.length} case(s) from this browser`);
        // The authored suite is already on screen the first time, so there is nothing to replace.
        if (saved) tests.replace({ ...spec, cases: saved.cases }, saved.activeCase);
        else if (started) tests.replace(spec, 0);
      });
      started = true;
      setTestsLocked(false);
    });
    const touch = () => draft.touch();
    const flush = () => draft.flush();
    // `pagehide` and a hidden `visibilitychange` are what a closed tab and a backgrounded one
    // actually fire — `beforeunload` is unreliable on mobile — so the last keystrokes survive
    // rather than dying inside the debounce window. (CanvasPane's reasoning verbatim.)
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const unsubs = [tests.spec.subscribe(touch), tests.activeCase.subscribe(touch)];
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      for (const unsub of unsubs) unsub();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      unfollow();
      flush();
    };
  }, []);

  // ── the resize strip ──
  const dragFrom = useRef<[number, number] | null>(null);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const from = dragFrom.current;
      if (!from) return;
      setPinnedHeight(Math.min(Math.max(from[1] + (event.clientY - from[0]), 140), 900));
    };
    const up = () => (dragFrom.current = null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  const running = state.runState === "running";
  const judging = submitState.kind === "judging";
  const height = pinnedHeight ?? defaultHeightPx(variants[start]!.source);
  const vizReady = typeof window.__synapseViz === "function" && canVisualise(variant);

  const langChrome =
    variants.length > 1 ? (
      <div class="wb__lang">
        <button
          class="wb__lang-pill wb__lang-pill--btn"
          aria-label="Language"
          onClick={() => setMenuOpen((o) => !o)}
        >
          {PLAY("wb__lang-play")}
          <span>{displayLang(variant.language)}</span>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="m6 9 6 6 6-6"></path>
          </svg>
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
                  {PLAY("wb__lang-play")}
                  {displayLang(v.language)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    ) : (
      <span class="wb__lang-pill">
        {PLAY("wb__lang-play")}
        <span>{displayLang(variant.language)}</span>
      </span>
    );

  return (
    <div class="runnable not-prose" ref={rootRef} data-auth-tick={authTick}>
      <div class="runnable__bar">
        <span class="wb__eyebrow">
          <span class="wb__prompt">{">_"}</span> CODE
        </span>
        <span class="wb__actions">
          {langChrome}
          {variants.length > 1 && canonicalLang(variant.language) !== null && (
            <LanguagePin language={variant.language} />
          )}
          {/* The lock is shown only to the reader it applies to. A signed-in reader's editor is
              editable from the first keystroke, so an Edit button would be a step that does
              nothing; an anonymous reader sees it disabled, and the tooltip is where they learn
              why the buffer will not take their typing. */}
          {!authed && !editable && (
            <span class="wb__tip" data-tip="Sign in to edit this code">
              <button class="wb__ghost" disabled>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <rect width="18" height="11" x="3" y="11" rx="2" ry="2"></rect>
                  <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                </svg>
                <span>Edit</span>
              </button>
            </span>
          )}
          {/* Only where the buffer takes typing: a format is an edit, and the lock stops those. */}
          {(editable || authed) && (
            <FormatButton class="wb__ghost wb__ghost--live wb__ghost--icon" editor={() => mounted.current} />
          )}
          {/* Reset is NOT gated on auth, because a dirty buffer is not: the read-only lock stops
              typing, and only typing. LOAD_CODE — an editorial's "Copy to editor", a past
              submission's — replaces the buffer programmatically for anyone, so an anonymous reader
              can hold a solution they cannot type over and needs the way back too. Disabled, not
              hidden, while the buffer already matches: a Reset that would do nothing is honest
              about it, and a button that comes and goes shifts the toolbar. A playground has no
              starter to restore — its buffer IS the reader's draft — so it gets none. */}
          {!editable && (
            <button
              class="wb__ghost wb__ghost--live wb__ghost--icon"
              title="Restore the starter code"
              aria-label="Reset"
              disabled={!executor.isDirty(state, variant.source)}
              onClick={() => {
                activeStore.state.update((s) => executor.setCode(s, variant.source));
                mounted.current?.setValue(variant.source);
              }}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
                <path d="M3 3v5h5"></path>
              </svg>
            </button>
          )}
          {hasSubmit && (
            <span
              class="wb__tip"
              data-tip={
                authed
                  ? "Submit against the hidden suite (⇧⌘⏎)"
                  : "Sign in to submit. Submit runs your code against every hidden test and saves your attempt. Saving needs an approved account — ask the operator for access."
              }
            >
              <button class="wb__submit" disabled={!authed || judging} onClick={doSubmit}>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path>
                  <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path>
                </svg>
                <span>{judging ? "Judging…" : "Submit"}</span>
              </button>
            </span>
          )}
          {vizReady && (
            <button
              class="wb__ghost"
              title={authed ? "Trace this code and watch the structure animate" : "Sign in to trace this code"}
              onClick={() => {
                if (!authed) {
                  requestSignIn();
                  return;
                }
                window.__synapseViz?.({
                  language: variant.language,
                  source: joinHarness(variant.language, variant.harness, activeStore.state.get().code),
                  vizHint: variant.viz ?? "",
                  stdin: stdin() ?? "",
                });
              }}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
              <span>Visualise</span>
            </button>
          )}
          <button
            class="runnable__run"
            title={authed ? "Run (⌘⏎)" : "Running code needs an account"}
            disabled={running}
            onClick={run}
          >
            {PLAY("runnable__run-ic")}
            <span>{running ? "Running…" : authed ? "Run" : "Sign in to run"}</span>
          </button>
        </span>
      </div>
      <div
        class={fill && pinnedHeight == null ? "runnable__editor runnable__editor--fill" : "runnable__editor"}
        ref={editorHost}
        style={`height: ${height}px;`}
      >
        {!mounted.current && (
          <div
            class="runnable__preview"
            onClick={() => {
              wantsEditor.current = true;
              setMountedTick((n) => n + 1);
            }}
            dangerouslySetInnerHTML={{ __html: preview ?? "" }}
          ></div>
        )}
        {/* The LIVE buffer, not the authored source: a reader who edits and copies expects what
            they can see. Falls back to the store for a block whose Monaco is not mounted. */}
        <CopyButton text={() => mounted.current?.getValue() ?? activeStore.state.get().code} />
      </div>
      {/* Wherever the editor shares its height with something below it — a test panel, or the viz
          lab's console. `fill` says the editor is stretching to whatever is left, which is exactly
          the case where a reader may want to give some of it back. */}
      {(spec != null || fill) && (
        <div
          class="wb-hsplit"
          title="Drag to resize the editor — double-click to reset"
          onPointerDown={(event) => {
            event.preventDefault();
            const live = editorHost.current?.getBoundingClientRect().height ?? height;
            dragFrom.current = [event.clientY, live];
          }}
          onDblClick={() => setPinnedHeight(null)}
        >
          <div class="wb-hsplit__grip">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
      )}
      {tests && <TestsPanel tests={tests} onSwitch={onCaseSwitch} locked={testsLocked} />}
      <Output
        state={state}
        tests={tests}
        answerable={answerable}
        question={asked != null && asked.runId === state.runId ? asked.question : undefined}
      />
      <VerdictPanel submit={submit} tests={tests} onSwitch={onCaseSwitch} />
    </div>
  );
}

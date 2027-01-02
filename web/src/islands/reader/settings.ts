import * as log from "../../lib/log";
// The reader menu's "Themes & Settings" view: the light/dark theme and the mouse pointer, which cover
// the whole site, then the six reading preferences — the type family as a grid of faces, size /
// leading / width as sliders, scrolling and the mark on spoken text as segmented controls. The pure
// parse/serialize/applyToHtml half of the preferences lives in `lib/catalog/prefs.ts`, the family
// table in `lib/catalog/fonts.ts`, the theme in `lib/theme.ts` and the pointer in `lib/pointer.ts`;
// this file is only the editing UI, built when the view opens and torn down when it closes.

import * as storage from "../../lib/storage";
import { ensurePreviewFonts, fontStack } from "../../lib/catalog/fonts";
import {
  DEFAULT_PREFS,
  FAMILIES,
  LEADING,
  SCROLLS,
  SIZE,
  SPOKEN,
  WIDTH,
  applyToHtml,
  clampTo,
  parse as parsePrefs,
  serialize as serializePrefs,
  type NumericPref,
  type Prefs,
} from "../../lib/catalog/prefs";
import { POINTERS, canDrawPointer, currentPointer, parsePointer, setPointer } from "../../lib/pointer";
import { isDark, setTheme } from "../../lib/theme";
import { THEME_CHANGED } from "../workbench/contracts";
import { icon } from "./headings";

const THEMES: readonly [string, string][] = [
  ["light", "Light"],
  ["dark", "Dark"],
];

interface Control {
  group: HTMLElement;
  refresh: () => void;
}

interface SegmentedLook {
  /** Draws each option in the face it names (`style.fontFamily`). */
  face?: (token: string) => string;
  /** Two columns of cells instead of one pill row, for lists too long to share a row. */
  grid?: boolean;
}

/** A segmented control over one allow-list. `current` is read on every refresh, so the control
 *  always shows the live value rather than the one it was built with. */
function segmented(
  label: string,
  options: readonly [string, string][],
  current: () => string,
  choose: (token: string) => void,
  look: SegmentedLook = {},
): Control {
  const group = document.createElement("div");
  group.className = "reader-settings__group";
  const labelEl = document.createElement("div");
  labelEl.className = "reader-settings__label";
  labelEl.textContent = label;
  const seg = document.createElement("div");
  seg.className = look.grid ? "reader-settings__seg reader-settings__seg--grid" : "reader-settings__seg";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);

  const buttons: { token: string; el: HTMLButtonElement }[] = [];
  for (const [token, display] of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "reader-settings__opt";
    btn.dataset.token = token;
    btn.textContent = display;
    if (look.face) btn.style.fontFamily = look.face(token);
    btn.addEventListener("click", () => choose(token));
    seg.append(btn);
    buttons.push({ token, el: btn });
  }
  group.append(labelEl, seg);

  const refresh = (): void => {
    const now = current();
    for (const { token, el } of buttons) {
      const on = token === now;
      el.classList.toggle("reader-settings__opt--active", on);
      el.setAttribute("aria-pressed", String(on));
    }
  };
  return { group, refresh };
}

interface SliderSpec {
  label: string;
  pref: NumericPref;
  /** The read-out beside the label, e.g. `18px`. */
  show: (value: number) => string;
  /** What a screen reader announces for the value, e.g. `18 pixels`. */
  say: (value: number) => string;
  /** The glyphs at the low and high ends of the track. */
  ends: () => [Element, Element];
}

/** A slider over one numeric preference, its value read out beside the label. `slide` runs on
 *  every step of a drag (the page follows live); `settle` once the thumb is let go. */
function slider(
  spec: SliderSpec,
  current: () => number,
  slide: (value: number) => void,
  settle: (value: number) => void,
): Control {
  const group = document.createElement("div");
  group.className = "reader-settings__group";
  const head = document.createElement("div");
  head.className = "reader-settings__label-row";
  const labelEl = document.createElement("div");
  labelEl.className = "reader-settings__label";
  labelEl.textContent = spec.label;
  const value = document.createElement("output");
  value.className = "reader-settings__value";
  head.append(labelEl, value);

  const input = document.createElement("input");
  input.type = "range";
  input.className = "reader-settings__range";
  input.min = String(spec.pref.min);
  input.max = String(spec.pref.max);
  input.step = String(spec.pref.step);
  input.setAttribute("aria-label", spec.label);
  const read = (): number => clampTo(spec.pref, Number(input.value));
  input.addEventListener("input", () => slide(read()));
  input.addEventListener("change", () => settle(read()));
  const [low, high] = spec.ends();
  const row = document.createElement("div");
  row.className = "reader-settings__range-row";
  row.append(low, input, high);
  group.append(head, row);

  const refresh = (): void => {
    const now = current();
    input.value = String(now);
    input.setAttribute("aria-valuetext", spec.say(now));
    value.textContent = spec.show(now);
  };
  return { group, refresh };
}

/** A letter "A" at one end of the size track. */
function letter(end: "lo" | "hi"): HTMLElement {
  const a = document.createElement("span");
  a.className = `reader-settings__end reader-settings__end--${end}`;
  a.setAttribute("aria-hidden", "true");
  a.textContent = "A";
  return a;
}

/** Three text lines, for the ends of the leading and width tracks. */
function lines(path: string): SVGSVGElement {
  return icon("reader-settings__end reader-settings__end--ic", `<path d="${path}"></path>`);
}

const SLIDERS: Record<"size" | "leading" | "width", SliderSpec> = {
  size: {
    label: "Size",
    pref: SIZE,
    show: (px) => `${px}px`,
    say: (px) => `${px} pixels`,
    ends: () => [letter("lo"), letter("hi")],
  },
  leading: {
    label: "Leading",
    pref: LEADING,
    show: (lh) => lh.toFixed(2),
    say: (lh) => `line height ${lh.toFixed(2)}`,
    ends: () => [lines("M5 9h14M5 12h14M5 15h14"), lines("M5 5h14M5 12h14M5 19h14")],
  },
  width: {
    label: "Width",
    pref: WIDTH,
    show: (rem) => `${rem * 16}px`,
    say: (rem) => `${rem * 16} pixels wide`,
    ends: () => [lines("M9 7h6M9 12h6M9 17h6"), lines("M3 7h18M3 12h18M3 17h18")],
  },
};

export interface SettingsView {
  el: HTMLElement;
  /** The back control, for focus on open. */
  back: HTMLButtonElement;
  destroy: () => void;
}

/** Build the settings view. `onBack` returns to the menu's root view. */
export function buildSettings(onBack: () => void): SettingsView {
  let prefs: Prefs = parsePrefs(storage.get(storage.READER_PREFS_KEY));
  const groups: Control[] = [];
  const refreshAll = (): void => {
    for (const g of groups) g.refresh();
  };
  const commit = (next: Prefs): void => {
    prefs = next;
    applyToHtml(next);
    storage.set(storage.READER_PREFS_KEY, serializePrefs(next));
    refreshAll();
  };

  const el = document.createElement("div");
  el.className = "reader-settings";

  const head = document.createElement("div");
  head.className = "reader-settings__head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "reader-settings__back";
  back.setAttribute("aria-label", "Back to the reader menu");
  back.append(icon("reader-settings__back-ic", '<path d="m15 18-6-6 6-6"></path>'));
  back.addEventListener("click", onBack);
  const title = document.createElement("span");
  title.className = "reader-settings__title";
  title.textContent = "Themes & Settings";
  head.append(back, title);
  el.append(head);

  const theme = segmented(
    "Theme",
    THEMES,
    () => (isDark() ? "dark" : "light"),
    (token) => {
      setTheme(token === "dark");
      log.debug(`reader menu: theme → ${token}`);
    },
  );
  groups.push(theme);
  el.append(theme.group);

  // A phone has no pointer to style, so it is not offered the choice.
  if (canDrawPointer()) {
    const pointer = segmented("Pointer", POINTERS, currentPointer, (token) => {
      setPointer(parsePointer(token));
      refreshAll();
      log.debug(`reader menu: pointer → ${token}`);
    });
    groups.push(pointer);
    el.append(pointer.group);
  }

  // The face, then how big it is: one group, so the two read as a pair.
  ensurePreviewFonts();
  const family = segmented(
    "Type family",
    FAMILIES,
    () => prefs.family,
    (token) => {
      commit({ ...prefs, family: token });
      log.debug(`reader menu: prefs family → ${token}`);
    },
    { face: fontStack, grid: true },
  );
  const sliderFor = (field: "size" | "leading" | "width"): Control => {
    const spec = SLIDERS[field];
    return slider(
      spec,
      () => prefs[field],
      (value) => commit({ ...prefs, [field]: value }),
      (value) => log.debug(`reader menu: prefs ${field} → ${spec.show(value)}`),
    );
  };
  const size = sliderFor("size");
  const type = document.createElement("div");
  type.className = "reader-settings__type";
  type.append(family.group, size.group);
  groups.push(family, size);
  el.append(type);

  for (const field of ["leading", "width"] as const) {
    const control = sliderFor(field);
    groups.push(control);
    el.append(control.group);
  }

  const scroll = segmented(
    "Scrolling",
    SCROLLS,
    () => prefs.scroll,
    (token) => {
      commit({ ...prefs, scroll: token });
      log.debug(`reader menu: prefs scroll → ${token}`);
    },
  );
  groups.push(scroll);
  el.append(scroll.group);

  const spoken = segmented(
    "Spoken text",
    SPOKEN,
    () => prefs.spoken,
    (token) => {
      commit({ ...prefs, spoken: token });
      log.debug(`reader menu: prefs spoken → ${token}`);
    },
  );
  groups.push(spoken);
  el.append(spoken.group);

  const reset = document.createElement("button");
  reset.className = "reader-settings__reset";
  reset.type = "button";
  reset.textContent = "Reset to defaults";
  reset.addEventListener("click", () => {
    setPointer("normal");
    commit(DEFAULT_PREFS);
    log.info("reader menu: prefs reset to defaults");
  });
  el.append(reset);
  refreshAll();

  // The header's own toggle can flip the theme while this view is open.
  window.addEventListener(THEME_CHANGED, refreshAll);
  return { el, back, destroy: () => window.removeEventListener(THEME_CHANGED, refreshAll) };
}

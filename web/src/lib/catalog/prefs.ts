// Reading-preferences tokens — the pure half. Six independent choices: three numbers behind
// sliders (font size, line height, column width) and three allow-lists (family, scrolling, how the
// words being read aloud are marked).
// Persisted as one `|`-joined string. Unknown or out-of-range values degrade per-field to the
// default (a bad stored value must never break the reader).
//
// This module is otherwise pure — no `localStorage`, no DOM — except for `applyToHtml`, folded
// in here since the reflect-onto-`<html>` step is cheap enough not to need a separate file. The
// family table lives in `fonts.ts`. The editing UI that lets a reader change these is the reader
// menu's settings view (`islands/reader/settings.ts`).

import { DEFAULT_FONT, READER_FONTS, ensureFontLoaded, fontStack } from "./fonts";

export interface Prefs {
  /** The lesson body's font size, in CSS pixels. */
  size: number;
  /** The lesson body's unitless line height. */
  leading: number;
  family: string;
  /** The lesson column's maximum width, in rem. */
  width: number;
  /** Whether an in-page jump (an outline row, a `#` link, scroll-to-top) animates. */
  scroll: string;
  /** How the words being read aloud are marked on the page. */
  spoken: string;
}

/** One slider-backed preference: its bounds, its step, its default, and the named values a reader
 *  could save before the slider existed. The legacy table is a Map, not an object literal: a
 *  stored `constructor` must not resolve. */
export interface NumericPref {
  min: number;
  max: number;
  step: number;
  fallback: number;
  legacy: ReadonlyMap<string, number>;
}

/** 14px is the smallest body text that stays comfortable; at 26px a narrow column still holds a
 *  readable line. */
export const SIZE: NumericPref = {
  min: 14,
  max: 26,
  step: 1,
  fallback: 18,
  legacy: new Map([
    ["sm", 16],
    ["md", 18],
    ["lg", 20],
  ]),
};

/** Below 1.3 descenders meet the next line's ascenders; past 2.2 the eye loses the next line. */
export const LEADING: NumericPref = {
  min: 1.3,
  max: 2.2,
  step: 0.05,
  fallback: 1.7,
  legacy: new Map([
    ["tight", 1.5],
    ["normal", 1.7],
    ["loose", 1.95],
  ]),
};

/** 32rem holds about 55 characters a line, 72rem about 125 — the two ends of what still reads as
 *  a column. A viewport narrower than the value caps the column anyway. */
export const WIDTH: NumericPref = {
  min: 32,
  max: 72,
  step: 1,
  fallback: 46,
  legacy: new Map([
    ["narrow", 38],
    ["standard", 46],
    ["wide", 60],
  ]),
};

export const DEFAULT_PREFS: Prefs = {
  size: SIZE.fallback,
  leading: LEADING.fallback,
  family: DEFAULT_FONT,
  width: WIDTH.fallback,
  scroll: "instant",
  spoken: "highlight",
};

export const FAMILIES: [string, string][] = READER_FONTS.map((f) => [f.token, f.label]);
/** Instant is the default: a reader jumping between sections wants to be there, not to watch
 *  the page travel. */
export const SCROLLS: [string, string][] = [
  ["instant", "Instant"],
  ["smooth", "Smooth"],
];

/** A tint behind the spoken words, or a line under them for a reader the tint distracts. */
export const SPOKEN: [string, string][] = [
  ["highlight", "Highlight"],
  ["underline", "Underline"],
];

/** The three generic families a reader could save before the family list existed. */
const LEGACY_FAMILIES = new Map([
  ["sans", "noto-sans"],
  ["serif", "georgia"],
  ["mono", "jetbrains-mono"],
]);

function canonical(options: [string, string][], token: string, fallback: string): string {
  const found = options.find(([t]) => t === token);
  return found ? found[0] : fallback;
}

function decimals(step: number): number {
  const text = String(step);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

/** Snap to the slider's grid and hold inside its bounds. The `toFixed` round trip drops the
 *  binary-fraction tail (`1.9500000000000002`) a decimal step leaves behind. */
export function clampTo(pref: NumericPref, value: number): number {
  const stepped = Math.round((value - pref.min) / pref.step) * pref.step + pref.min;
  const held = Math.min(pref.max, Math.max(pref.min, stepped));
  return Number(held.toFixed(decimals(pref.step)));
}

function parseNumber(pref: NumericPref, token: string): number {
  const legacy = pref.legacy.get(token);
  if (legacy !== undefined) return legacy;
  if (!/^\d+(\.\d+)?$/.test(token)) return pref.fallback;
  return clampTo(pref, Number(token));
}

/** Parse a stored `size|leading|family|width|scroll|spoken` string; anything malformed degrades per
 *  field. */
export function parse(stored: string | null | undefined): Prefs {
  if (stored === null || stored === undefined) return DEFAULT_PREFS;
  const parts = stored.split("|");
  // A shorter string is what a reader saved before Scrolling (4 parts) or Spoken text (5) existed: it
  // keeps the choices it has and takes the default for the rest.
  if (parts.length < 4 || parts.length > 6) return DEFAULT_PREFS;
  const [s, l, f, w, sc = DEFAULT_PREFS.scroll, sp = DEFAULT_PREFS.spoken] = parts;
  return {
    size: parseNumber(SIZE, s),
    leading: parseNumber(LEADING, l),
    family: canonical(FAMILIES, LEGACY_FAMILIES.get(f) ?? f, DEFAULT_PREFS.family),
    width: parseNumber(WIDTH, w),
    scroll: canonical(SCROLLS, sc, DEFAULT_PREFS.scroll),
    spoken: canonical(SPOKEN, sp, DEFAULT_PREFS.spoken),
  };
}

export function serialize(prefs: Prefs): string {
  return `${prefs.size}|${prefs.leading}|${prefs.family}|${prefs.width}|${prefs.scroll}|${prefs.spoken}`;
}

/** Reflect the six choices onto `<html>` — the stylesheet reads these (`reader.css`'s
 *  `html[data-reader-size] .synapse-prose`, etc). Size, leading, width and family travel as
 *  custom properties (`--reader-*`) because their values are open-ended; the `data-reader-*`
 *  attributes stay too, since `practice.css` outranks the size rule by matching the attribute's
 *  presence. Set once on load, before the FAB itself mounts — a saved preference must apply even
 *  before the editing UI is ready. */
export function applyToHtml(prefs: Prefs, root: HTMLElement = document.documentElement): void {
  root.setAttribute("data-reader-size", String(prefs.size));
  root.style.setProperty("--reader-size", `${prefs.size / 16}rem`);
  root.setAttribute("data-reader-leading", String(prefs.leading));
  root.style.setProperty("--reader-leading", String(prefs.leading));
  root.setAttribute("data-reader-family", prefs.family);
  root.style.setProperty("--reader-family", fontStack(prefs.family));
  ensureFontLoaded(prefs.family, root.ownerDocument);
  root.setAttribute("data-reader-width", String(prefs.width));
  root.style.setProperty("--reader-width", `${prefs.width}rem`);
  root.setAttribute("data-reader-scroll", prefs.scroll);
  root.setAttribute("data-reader-spoken", prefs.spoken);
}

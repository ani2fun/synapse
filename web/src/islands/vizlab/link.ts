// ──────────────────────────────────────────────────────────────────
// A PROGRAM CARRIED INTO THE LAB BY ITS LINK
// ──────────────────────────────────────────────────────────────────
// `/viz#s=…`, in the code lab's own share format, so a link made for either lab opens in both. It
// is a FRAGMENT because browsers never send one: code from a private book stays out of every
// request, log and cache.
//
// A link opens a program and never runs it — anyone can write a link, and a trace spends the
// reader's sandbox budget. The button in a lesson is the exception a link cannot fake: on the click
// it leaves a note in this browser naming the fragment it opened (`traceOnArrival`), and the lab
// traces at once only when the note matches its own address.

import { canonicalLang, TRACED_LANGUAGES } from "../../lib/execution/language";
import {
  VIZ_LAB_TRACE_KEY,
  get as storageGet,
  remove as storageRemove,
  set as storageSet,
} from "../../lib/storage";
import { decodeShare, encodeShare } from "../codelab/share";

export interface Program {
  readonly language: string;
  readonly source: string;
}

export interface LinkedPrograms {
  /** One per language, and the FIRST is the one the lab opens on. */
  readonly programs: readonly Program[];
  readonly stdin: string;
}

const FILE_NAME: Record<string, string> = { python: "main.py", java: "Main.java" };

/** One program per language the tracer reads, `programs[active]` first. Its own language is never
 *  given to another program, so what opens is what the reader was looking at. */
function openingOn(programs: readonly Program[], active: number): Program[] {
  const opened = programs[active];
  const traced: readonly string[] = TRACED_LANGUAGES;
  const kept = new Map<string, Program>();
  for (const { language, source } of opened == null ? programs : [opened, ...programs]) {
    const token = canonicalLang(language);
    if (token != null && traced.includes(token) && !kept.has(token)) {
      kept.set(token, { language: token, source });
    }
  }
  return [...kept.values()];
}

/** Whether running this listing does anything. Java starts at a `main`, and many a lesson's Java is
 *  one method on its own; Python runs from its first line whatever it holds. */
function starts({ language, source }: Program): boolean {
  return language !== "java" || /\bmain\s*\(/.test(source);
}

export async function encodeLink({ programs, stdin }: LinkedPrograms): Promise<string> {
  const tabs = programs.map(({ language, source }) => ({
    name: FILE_NAME[language] ?? language,
    language,
    source,
  }));
  return encodeShare({ tabs, active: 0, stdin });
}

/** What a fragment carries, or null when it is not a link or holds nothing the lab can trace. */
export async function decodeLink(hash: string): Promise<LinkedPrograms | null> {
  const shared = await decodeShare(hash);
  if (shared == null) return null;
  const programs = openingOn(shared.tabs, shared.active);
  return programs.length === 0 ? null : { programs, stdin: shared.stdin };
}

/**
 * The lab's address for `programs[active]`, or null when that one cannot be traced. The other
 * languages of the same listing go along, so the lab's language menu offers them too.
 */
export async function vizHref(
  programs: readonly Program[],
  active: number,
  stdin: string,
): Promise<string | null> {
  const opened = programs[active];
  if (opened == null) return null;
  const linked = openingOn(programs, active);
  const first = linked[0];
  if (first == null || first.language !== canonicalLang(opened.language) || !starts(first)) return null;
  return `/viz${await encodeLink({ programs: linked.filter(starts), stdin })}`;
}

/** Leave the note: the reader pressed the button that opens `hash`. */
export function traceOnArrival(hash: string): void {
  storageSet(VIZ_LAB_TRACE_KEY, hash);
}

/** Take the note, if it is for `hash`. Once only, so a reload does not spend another run. */
export function claimTrace(hash: string): boolean {
  if (hash === "" || storageGet(VIZ_LAB_TRACE_KEY) !== hash) return false;
  storageRemove(VIZ_LAB_TRACE_KEY);
  return true;
}

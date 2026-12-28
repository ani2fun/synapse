/**
 * The arithmetic behind the audio transcript (`AudioTranscript.ts`): which characters of a line are
 * a word, which words make a sentence, and what is being said at a given second. No DOM, so all of
 * it is unit-tested.
 *
 * A line's timings are one start time per word, in order. They are made offline from the recording
 * by the book's own tooling, which counts words by the rule in `wordSpans`; the two must agree.
 * When they do not (somebody edited the line and did not re-time it) the line stays playable from
 * its start rather than jumping to the wrong place.
 */

/** Characters `[start, end)` of a line's text, first spoken at `at` seconds. */
export interface Timed {
  start: number;
  end: number;
  at: number;
}

/** A run of non-space characters holding a letter or a digit: `J'ai`, `l'agriculture,`. A lone `?`
 *  or `«`, which French typography sets apart with spaces, is not a word. */
const WORD = /\S*[\p{L}\p{N}]\S*/gu;

/** A full stop that does not end a sentence: `M. Nicot`. */
const ABBREVIATION = /^(?:M|MM|Mme|Mlle|Dr|St|Ste|etc)\.$/i;

/** The words of a line with their times. A count that differs yields one "word": the whole line. */
export function timedWords(text: string, at: readonly number[]): Timed[] {
  const words = Array.from(text.matchAll(WORD), (m) => ({ start: m.index, end: m.index + m[0].length }));
  if (at.length === 0 || words.length === 0) return [];
  if (words.length !== at.length) return [{ start: 0, end: text.trimEnd().length, at: at[0] }];
  return words.map((word, i) => ({ ...word, at: at[i] }));
}

/** The words grouped into sentences, each running from its first word to its closing mark. */
export function sentencesOf(text: string, words: readonly Timed[]): Timed[] {
  const sentences: Timed[] = [];
  let open: Timed | null = null;
  words.forEach((word, i) => {
    open ??= { ...word };
    // Everything from this word's last letter to the next word: its own punctuation, and any
    // spaced-off mark (` ?`, ` !`, ` »`) that belongs to it.
    const next = words[i + 1]?.start ?? text.length;
    const spoken = text.slice(word.start, word.end);
    const tail = text.slice(word.start + spoken.search(/[^\p{L}\p{N}]*$/u), next);
    const mark = /^.*[.!?…](?:\s*[»”"')\]])*/su.exec(tail);
    const ends = mark !== null && !ABBREVIATION.test(spoken);
    if (!ends && i < words.length - 1) return;
    open.end = ends ? next - tail.length + mark[0].length : word.end;
    sentences.push(open);
    open = null;
  });
  return sentences;
}

/** The last entry that has started by `time`, or -1 before the first. `entries` are in time order. */
export function indexAt(entries: readonly { at: number }[], time: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle].at <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * Where playback starts when the reader clicks `word`, which sits in `sentence`.
 *
 * TODO(human): decide how a click should feel. Today it starts exactly on the word.
 */
export function seekTarget(word: Timed, sentence: Timed): number {
  void sentence;
  return word.at;
}

/** `m:ss`, for the player's clock. */
export function clock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The timings file, `{"lines": [[seconds, …], …]}`, or null when it is not one. */
export function parseTimings(json: string): number[][] | null {
  try {
    const lines = (JSON.parse(json) as { lines?: unknown }).lines;
    const good =
      Array.isArray(lines) && lines.every((l) => Array.isArray(l) && l.every((t) => typeof t === "number"));
    return good ? (lines as number[][]) : null;
  } catch {
    return null;
  }
}

/** A hint as authored in a link's title: the meaning, then (after a bar) the grammar topic. */
export function parseHint(title: string): { meaning: string; topic: string | null } {
  const bar = title.indexOf("|");
  if (bar < 0) return { meaning: title.trim(), topic: null };
  return { meaning: title.slice(0, bar).trim(), topic: title.slice(bar + 1).trim() || null };
}

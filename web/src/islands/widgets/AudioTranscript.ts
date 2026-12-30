/**
 * The audio transcript: a recording and its text, tied together word by word.
 *
 *   <div class="audio-transcript" data-timings="_assets/dialogue-1.timings.json">
 *
 *   <audio controls src="_assets/dialogue-1.mp3"></audio>
 *
 *   ## The Articles: le, la, les
 *
 *   **Catherine :** J'ai une idée, Rylan…
 *
 *   </div>
 *
 * Click a word and the recording plays from it, or the speaker's name to hear the whole line; play,
 * and the word being said is highlighted and kept on screen. Each paragraph that opens with a bold
 * speaker is one line, and so is a heading (a recording can read its title aloud); they are matched
 * in order with the timings file's lines.
 *
 * A narrated book has no speakers: with `data-mode="prose"` on the wrapper, every paragraph, list item
 * and heading in it is a line, by the rule the read-aloud player reads a lesson with (`proseInRange`:
 * code, tables and figures are not prose). A line can sit in a `<details>`, such as what the narrator
 * says of a figure. While that is closed the highlight rests on its summary, and nothing opens by itself.
 *
 * The prose is never rewrapped. Words are offsets into a line's text and are painted with CSS
 * Custom Highlights, the way the read-aloud player does it (`listen/follow.ts`, reused here), so
 * `d'**un** objet`, one spoken word across two DOM nodes, needs no special case.
 *
 * Both files sit in the `_assets/` folder beside the lesson (ADR-RS016). Without JS, or when the
 * timings cannot be read, the authored `<audio controls>` still plays.
 */
import * as log from "../../lib/log";
import { mediaText } from "../../lib/privateMedia";
import * as storage from "../../lib/storage";
import type { ProseBlock } from "../listen/extract";
import { proseFrom, rangeOf } from "../listen/extract";
import type { Follower } from "../listen/follow";
import { follow } from "../listen/follow";
import { clock, indexAt, parseTimings, seekTarget, sentencesOf, timedWords, type Timed } from "./transcript";

const RATES = ["0.5", "0.75", "1", "1.25", "1.5"] as const;
const SKIP_SECONDS = 5;
/** How far from a word a click may land and still mean it: the space either side of it. */
const REACH_PX = 12;

interface Line {
  block: ProseBlock;
  words: Timed[];
  sentences: Timed[];
}
type Placed = Timed & { line: number };

function button(label: string, text: string, className: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = text;
  el.setAttribute("aria-label", label);
  el.title = label;
  return el;
}

/** The bold `Catherine :` a line opens with, or null when the paragraph is not a line. */
function speakerOf(p: HTMLElement): HTMLElement | null {
  const first = p.firstElementChild;
  const opens = first?.tagName === "STRONG" && p.textContent?.trimStart().startsWith(first.textContent ?? "\0");
  return opens && /:\s*$/.test(first.textContent ?? "") ? (first as HTMLElement) : null;
}

/** A line's spoken text, every character knowing the node it came from. */
function spoken(p: HTMLElement, speaker: HTMLElement | null): ProseBlock {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const block: ProseBlock = { text: "", element: p, origins: [] };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (speaker?.contains(node)) continue;
    const text = node as Text;
    for (let i = 0; i < text.data.length; i += 1) block.origins.push({ node: text, offset: i });
    block.text += text.data;
  }
  return block;
}

/** What a wrapper asks to have followed: each line's text, and the bold name a dialogue's opens with. */
function linesOf(root: HTMLElement): { block: ProseBlock; speaker: HTMLElement | null }[] {
  if (root.dataset.mode === "prose") return proseFrom(root, root).map((block) => ({ block, speaker: null }));
  return Array.from(root.querySelectorAll<HTMLElement>(":scope > p, :scope > h2, :scope > h3")).flatMap((p) => {
    const speaker = speakerOf(p);
    return speaker || p.tagName !== "P" ? [{ block: spoken(p, speaker), speaker }] : [];
  });
}

/** The outermost closed `<details>` hiding `el` from the reader, or null when it is in view. */
function foldOver(el: Element, root: HTMLElement): HTMLDetailsElement | null {
  let shut: HTMLDetailsElement | null = null;
  for (let at = el.closest("details"); at && root.contains(at); at = at.parentElement?.closest("details") ?? null) {
    if (!at.open) shut = at;
  }
  return shut;
}

/** The word of `line` under (or right beside) a point on the page. */
function wordAt(line: Line, x: number, y: number): Timed | null {
  let best: { word: Timed; away: number } | null = null;
  for (const word of line.words) {
    for (const rect of rangeOf(line.block, word.start, word.end)?.getClientRects() ?? []) {
      if (y < rect.top || y > rect.bottom) continue;
      const away = Math.max(rect.left - x, x - rect.right, 0);
      if (away <= REACH_PX && (!best || away < best.away)) best = { word, away };
    }
  }
  return best?.word ?? null;
}

/** The control bar around the authored `<audio>`; what it needs from the transcript comes in. */
function controls(audio: HTMLAudioElement, onJump: () => void) {
  const bar = document.createElement("div");
  bar.className = "transcript-bar not-prose";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Audio player");
  const toggle = button("Play", "▶", "transcript-bar__btn transcript-bar__btn--primary");
  const back = button(`Back ${SKIP_SECONDS} seconds`, `−${SKIP_SECONDS}`, "transcript-bar__btn");
  const ahead = button(`Forward ${SKIP_SECONDS} seconds`, `+${SKIP_SECONDS}`, "transcript-bar__btn");
  const time = document.createElement("span");
  time.className = "transcript-bar__time";
  const seek = document.createElement("input");
  seek.type = "range";
  seek.className = "transcript-bar__seek";
  seek.min = "0";
  seek.step = "0.1";
  seek.value = "0";
  seek.setAttribute("aria-label", "Position in the recording");
  const jump = button("Jump to what is being said", "Jump to speech", "transcript-bar__jump");
  jump.hidden = true;
  jump.addEventListener("click", onJump);
  const rate = document.createElement("select");
  rate.className = "transcript-bar__rate";
  rate.setAttribute("aria-label", "Playback speed");
  for (const value of RATES) rate.add(new Option(`${value}×`, value));
  const saved = storage.get(storage.TRANSCRIPT_RATE_KEY);
  rate.value = RATES.find((r) => r === saved) ?? "1";
  const applyRate = (): void => {
    audio.defaultPlaybackRate = Number(rate.value); // survives the reload a private file's swap causes
    audio.playbackRate = Number(rate.value);
  };
  rate.addEventListener("change", () => {
    applyRate();
    storage.set(storage.TRANSCRIPT_RATE_KEY, rate.value);
  });
  applyRate();
  // On a phone this wraps into two rows, and the break falls before the slider.
  bar.append(toggle, back, ahead, time, rate, seek, jump, audio);

  const say = (text: string): void => {
    time.textContent = text;
  };
  const draw = (): void => {
    toggle.textContent = audio.paused ? "▶" : "❚❚";
    toggle.setAttribute("aria-label", audio.paused ? "Play" : "Pause");
    toggle.title = audio.paused ? "Play" : "Pause";
    if (audio.readyState < HTMLMediaElement.HAVE_METADATA) return;
    seek.max = String(audio.duration);
    seek.value = String(audio.currentTime);
    seek.setAttribute("aria-valuetext", `${clock(audio.currentTime)} of ${clock(audio.duration)}`);
    say(`${clock(audio.currentTime)} / ${clock(audio.duration)}`);
  };
  say("Loading…");
  return { bar, toggle, back, ahead, seek, jump, say, draw };
}

function hydrate(root: HTMLElement): boolean {
  const audio = root.querySelector("audio");
  const timingsUrl = root.dataset.timings;
  if (!audio || !timingsUrl) {
    log.warn("audio transcript skipped: needs an <audio> and data-timings");
    return false;
  }
  root.dataset.hydrated = "1";

  let lines: Line[] = [];
  let words: Placed[] = [];
  /** The folds that hold lines, each standing in for its lines while it is closed. */
  let folds: { details: HTMLDetailsElement; block: ProseBlock }[] = [];
  let follower: Follower | null = null;
  /** Where to start once the recording has loaded: a click can come before the file does. */
  let wanted: number | null = null;

  const holder = audio.closest("p"); // asked before the bar takes the element out of it
  const ui = controls(audio, () => follower?.jump());
  audio.removeAttribute("controls");
  // Last, and sticky to the foot of the window while any of the dialogue is on screen.
  root.append(ui.bar);
  if (holder && holder.textContent?.trim() === "" && holder.childElementCount === 0) holder.remove();

  /** Highlight the word being said now. */
  const paint = (): void => {
    ui.draw();
    const word = indexAt(words, audio.currentTime);
    if (word < 0) {
      follower?.show(null);
      return;
    }
    const shut = folds.length > 0 ? foldOver(lines[words[word].line].block.element, root) : null;
    const fold = shut ? folds.findIndex(({ details }) => details === shut) : -1;
    follower?.show(fold < 0 ? word : words.length + fold); // a fold's span follows the words' (`refollow`)
  };
  /** Start following afresh, so a reader who had scrolled away is followed again. */
  const refollow = (): void => {
    follower?.dispose();
    ui.jump.hidden = true;
    follower = follow(
      [...lines, ...folds].map(({ block }) => block),
      [
        ...words.map((w) => ({ text: "", block: w.line, start: w.start, end: w.end })),
        ...folds.map(({ block }, i) => ({ text: "", block: lines.length + i, start: 0, end: block.text.length })),
      ],
      (away) => (ui.jump.hidden = !away),
    );
  };
  const start = (): void => {
    void audio.play().catch((error: unknown) => {
      // A source swapped in under a pending play aborts it; `loadedmetadata` below starts it again.
      log.debug(`transcript: play deferred (${error instanceof Error ? error.name : String(error)})`);
    });
  };
  const playFrom = (seconds: number): void => {
    refollow();
    if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
      audio.currentTime = seconds;
    } else {
      wanted = seconds;
    }
    start();
    paint();
    log.debug(`transcript: playing from ${clock(seconds)}`);
  };

  // `timeupdate` comes about four times a second, too coarse to follow words; a frame loop does.
  let frame = 0;
  const loop = (): void => {
    paint();
    frame = requestAnimationFrame(loop);
  };
  audio.addEventListener("play", () => {
    if (!follower) refollow();
    cancelAnimationFrame(frame);
    loop();
    // One voice at a time: a lesson can also hold a video, or be read aloud.
    for (const other of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
      if (other !== audio) other.pause();
    }
  });
  document.addEventListener(
    "play",
    (event) => {
      if (event.target !== audio) audio.pause();
    },
    { capture: true },
  );
  audio.addEventListener("pause", () => {
    cancelAnimationFrame(frame);
    paint();
  });
  audio.addEventListener("seeked", paint);
  audio.addEventListener("loadedmetadata", () => {
    ui.draw();
    if (wanted === null) return;
    audio.currentTime = wanted;
    wanted = null;
    start();
  });
  const failed = (): void => {
    if (audio.getAttribute("src")) ui.say("The recording could not be loaded.");
  };
  audio.addEventListener("error", failed);
  // The file and this widget load side by side, so the recording may have settled already, with
  // nobody listening for the event that said so.
  if (audio.error) failed();
  else ui.draw();

  ui.toggle.addEventListener("click", () => {
    if (audio.paused) start();
    else audio.pause();
  });
  const nudge = (by: number) => (): void => {
    audio.currentTime = Math.min(Math.max(0, audio.currentTime + by), audio.duration || 0);
  };
  ui.back.addEventListener("click", nudge(-SKIP_SECONDS));
  ui.ahead.addEventListener("click", nudge(SKIP_SECONDS));
  ui.seek.addEventListener("input", () => {
    refollow();
    audio.currentTime = Number(ui.seek.value);
  });

  // The grammar opens in a new tab; the dialogue waits for the reader to come back.
  root.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a.gloss") : null;
    if (link && !event.defaultPrevented) audio.pause();
  });

  const tie = (timings: number[][]): void => {
    const found = linesOf(root);
    if (found.length !== timings.length) {
      log.warn(`transcript: ${found.length} lines but ${timings.length} timed; words are not clickable`);
      return;
    }
    lines = found.map(({ block }, i) => {
      const timed = timedWords(block.text, timings[i]);
      return { block, words: timed, sentences: sentencesOf(block.text, timed) };
    });
    words = lines.flatMap((line, i) => line.words.map((word) => ({ ...word, line: i })));
    const stale = lines.filter((line, i) => line.words.length !== timings[i].length);
    if (stale.length > 0) {
      log.warn(`transcript: ${stale.length} line(s) edited since they were timed: ${stale[0].block.text.slice(0, 60)}`);
    }
    folds = Array.from(root.querySelectorAll("details"))
      .filter((details) => lines.some(({ block }) => details.contains(block.element)))
      .flatMap((details) => {
        const summary = details.querySelector<HTMLElement>(":scope > summary");
        return summary ? [{ details, block: spoken(summary, null) }] : [];
      });

    found.forEach(({ block: { element: p }, speaker }, i) => {
      const line = lines[i];
      if (line.words.length === 0) return;
      p.classList.add("transcript-line");
      (p as HTMLElement).addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("a, button")) return;
        if (document.getSelection()?.isCollapsed === false) return; // the end of a drag-select
        // The name is the way in to a line that opens with a linked phrase, whose click is taken.
        if (event.target instanceof Node && speaker?.contains(event.target)) {
          playFrom(line.words[0].at);
          return;
        }
        const word = wordAt(line, event.clientX, event.clientY);
        if (!word) return;
        const sentence = line.sentences[indexAt(line.sentences, word.at)] ?? word;
        playFrom(seekTarget(word, sentence));
      });
    });
    const hint = document.createElement("p");
    hint.className = "transcript-hint not-prose";
    const tap = window.matchMedia("(hover: none)").matches;
    if (root.dataset.mode === "prose") {
      hint.textContent = `${tap ? "Tap" : "Click"} a word to hear the page from there.`;
      root.prepend(hint);
      log.info(`transcript: ${lines.length} lines, ${words.length} words tied to the recording`);
      return;
    }
    hint.textContent = tap
      ? "Tap a word to hear it from there, or a name to hear the line. Tap an underlined phrase twice for its grammar."
      : "Click a word to hear it from there, or a name to hear the line. Click an underlined phrase for its grammar.";
    found.find(({ speaker }) => speaker)?.block.element.before(hint);
    log.info(`transcript: ${lines.length} lines, ${words.length} words tied to the recording`);
  };
  void mediaText(timingsUrl)
    .then((json) => {
      const timings = parseTimings(json);
      if (!timings) throw new Error("not a timings file");
      tie(timings);
    })
    .catch((error: unknown) => {
      log.warn(`transcript: no timings (${error instanceof Error ? error.message : String(error)})`);
    });
  return true;
}

/** Hydrate every audio transcript under `root`; returns how many. Idempotent. */
export function hydrateAudioTranscripts(root: ParentNode): number {
  let count = 0;
  for (const el of root.querySelectorAll<HTMLElement>("div.audio-transcript:not([data-hydrated])")) {
    if (hydrate(el)) count += 1;
  }
  return count;
}

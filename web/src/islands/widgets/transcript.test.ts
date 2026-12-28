import { describe, expect, it } from "vitest";

import { clock, indexAt, parseHint, parseTimings, sentencesOf, timedWords } from "./transcript";

const words = (text: string, count: number) =>
  timedWords(text, Array.from({ length: count }, (_, i) => i));
const said = (text: string, spans: { start: number; end: number }[]) =>
  spans.map((s) => text.slice(s.start, s.end));

describe("timedWords", () => {
  it("keeps an elision whole and leaves spaced-off punctuation out", () => {
    const text = "Si je te dis « ballon » et l'agriculture, tu penses à quoi ?";
    expect(said(text, words(text, 11))).toEqual([
      "Si",
      "je",
      "te",
      "dis",
      "ballon",
      "et",
      "l'agriculture,",
      "tu",
      "penses",
      "à",
      "quoi",
    ]);
  });

  it("falls back to the line's start when the line was edited and not re-timed", () => {
    expect(timedWords("Oui bien sûr. ", [39.59, 39.82])).toEqual([{ start: 0, end: 13, at: 39.59 }]);
  });

  it("has nothing to play on a line with no timings", () => {
    expect(timedWords("Non.", [])).toEqual([]);
  });
});

describe("sentencesOf", () => {
  const split = (text: string, count: number) => said(text, sentencesOf(text, words(text, count)));

  it("ends a sentence at its mark, spaced or not, and starts the next at its first word", () => {
    expect(split("On va faire un jeu ? J'aime beaucoup les quizzes. Bon", 10)).toEqual([
      "On va faire un jeu ?",
      "J'aime beaucoup les quizzes.",
      "Bon",
    ]);
  });

  it("does not end one at an abbreviation", () => {
    expect(split("C'est M. Nicot qui a découvert cette substance ?", 8)).toHaveLength(1);
  });

  it("keeps a closing guillemet with the sentence it closes", () => {
    expect(split("« Un joli scooter ! » Voilà", 4)).toEqual(["Un joli scooter ! »", "Voilà"]);
  });

  it("carries the first word's time", () => {
    const text = "Non. Et toi ?";
    expect(sentencesOf(text, timedWords(text, [5, 6.5, 7])).map((s) => s.at)).toEqual([5, 6.5]);
  });
});

describe("indexAt", () => {
  const entries = [{ at: 11 }, { at: 11.24 }, { at: 23.2 }];

  it("is the last entry that has started", () => {
    expect([0, 11, 11.3, 23.19, 23.2, 99].map((t) => indexAt(entries, t))).toEqual([-1, 0, 1, 1, 2, 2]);
  });

  it("is -1 when there is nothing", () => {
    expect(indexAt([], 5)).toBe(-1);
  });
});

describe("the small readers", () => {
  it("writes a clock", () => {
    expect([0, 23.2, 267.5, Number.NaN].map(clock)).toEqual(["0:00", "0:23", "4:27", "0:00"]);
  });

  it("reads a timings file and refuses anything else", () => {
    expect(parseTimings('{"lines":[[1,2],[]]}')).toEqual([[1, 2], []]);
    expect(parseTimings('{"lines":[["1"]]}')).toBeNull();
    expect(parseTimings("<!doctype html>")).toBeNull();
  });

  it("splits a hint into its meaning and its topic", () => {
    expect(parseHint("I really like | Present Simple: First Group")).toEqual({
      meaning: "I really like",
      topic: "Present Simple: First Group",
    });
    expect(parseHint("game")).toEqual({ meaning: "game", topic: null });
  });
});

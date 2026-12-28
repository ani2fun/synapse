// Where the page moves while a voice reads: early enough that the lines to come are in view, and to a
// place a little above the middle.
import { describe, expect, it } from "vitest";
import { landing, strayed } from "./follow";

const VIEWPORT = 1000;
const word = (top: number) => ({ top, bottom: top + 30 });

describe("strayed", () => {
  it("lets the voice run down to three quarters of the window, and no further", () => {
    expect(strayed(word(400), VIEWPORT)).toBe(false);
    expect(strayed(word(720), VIEWPORT)).toBe(false);
    expect(strayed(word(721), VIEWPORT)).toBe(true);
  });

  it("follows a voice that is above the window or behind the header", () => {
    expect(strayed(word(-200), VIEWPORT)).toBe(true);
    expect(strayed(word(40), VIEWPORT)).toBe(true);
    expect(strayed(word(64), VIEWPORT)).toBe(false);
  });
});

describe("landing", () => {
  it("brings the line to a little above the middle, from below or from above", () => {
    expect(landing(word(750), VIEWPORT)).toBe(350);
    expect(landing(word(-200), VIEWPORT)).toBe(-600);
  });

  it("lands where it does not have to move again", () => {
    const by = landing(word(750), VIEWPORT);
    expect(strayed(word(750 - by), VIEWPORT)).toBe(false);
  });

  it("puts a tall passage higher, so that all of it shows, but never behind the header", () => {
    const passage = { top: 700, bottom: 1200 };
    expect(700 - landing(passage, VIEWPORT)).toBe(250);
    expect(700 - landing({ top: 700, bottom: 2700 }, VIEWPORT)).toBe(80);
  });
});

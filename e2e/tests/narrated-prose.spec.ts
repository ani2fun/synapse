import { expect, test, type Page } from "@playwright/test";

/**
 * A narrated page (ADR-RS016, `data-mode="prose"`): every paragraph and list item is a line, a click
 * on a word plays from it, and a line inside a closed `<details>` is shown on the fold's summary.
 * The fixture's recording is a 12 s tone, so only its clock matters.
 */
const LESSON = "/synapse/programming-languages/java/first-steps/a-narrated-page";

const clock = (page: Page) => page.locator("audio").evaluate((el: HTMLAudioElement) => el.currentTime);
/** The text painted as being said now. */
const saying = (page: Page) =>
  page.evaluate(() => {
    const highlight = (CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get("listen-now");
    return highlight ? Array.from(highlight, (range) => range.toString()).join("") : null;
  });
const seek = (page: Page, seconds: number) =>
  page.locator("audio").evaluate((el: HTMLAudioElement, at) => {
    el.pause();
    el.currentTime = at;
  }, seconds);

test.beforeEach(async ({ page }) => {
  await page.goto(LESSON);
  await expect(page.locator(".transcript-hint")).toHaveText(/a word to hear the page from there/);
});

test("a click on a word plays the page from that word", async ({ page }) => {
  await page.locator("article em, .synapse-prose em").filter({ hasText: "six" }).first().click();
  await expect.poll(() => clock(page)).toBeGreaterThanOrEqual(2.5);
  expect(await page.locator("audio").evaluate((el: HTMLAudioElement) => el.paused)).toBe(false);
});

test("a list item is a line, and code between lines is not", async ({ page }) => {
  await seek(page, 0.6);
  await page.getByRole("button", { name: "Play" }).click();
  await seek(page, 5.1);
  await expect.poll(() => saying(page)).toBe("five");
  await seek(page, 10.6);
  await expect.poll(() => saying(page)).toBe("last");
});

test("a line in a closed fold is shown on the summary, and in place once it is open", async ({ page }) => {
  await page.getByRole("button", { name: "Play" }).click();
  await seek(page, 7.6);
  await expect.poll(() => saying(page)).toBe("What the narrator says");
  await expect(page.locator(".audio-transcript details")).not.toHaveAttribute("open", /.*/);
  await page.locator(".audio-transcript summary").click();
  await seek(page, 8.1);
  await expect.poll(() => saying(page)).toBe("the");
});

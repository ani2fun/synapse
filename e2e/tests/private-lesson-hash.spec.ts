// A link to a heading in a PRIVATE book. The page ships as an empty shell, so the browser looks for
// the heading before the island has rendered it, finds nothing and stays at the top; the island has
// to finish the jump. A public lesson is server-rendered and needs none of this, which is why the
// last test here opens one: its jump is the browser's own.
//
// No Keycloak, so CI runs it. The page is the real one, private shell and all, and the reader is a
// stand-in: a saved access token (a page starts from it before anything has verified it), with
// `/api/me` and the lesson itself answered here. What the real gate says to a real token is
// private-book-authed.spec.ts's subject.
import type { Page, Route } from "@playwright/test";

import { expect, test } from "./fixtures";

const LESSON = "/synapse/programming-languages/insight-earned/notes/selection-sort";
/** `scroll-margin-top: 5.5rem` on a prose heading: where a jump leaves it, clear of the header. */
const LANDING = 88;
const FIGURE_HEIGHT = 600;

const filler = (count: number) =>
  Array.from({ length: count }, (_, i) => `Paragraph ${i + 1} of a lesson long enough to scroll.`).join("\n\n");

const RAW = [
  filler(20),
  "![A tall figure](/media/insight-earned/tall.svg)",
  filler(20),
  "## Café culture",
  filler(40),
  `<details><summary>More</summary>\n\n### Folded away\n\n${filler(3)}\n\n</details>`,
  filler(40),
].join("\n\n");

const PAYLOAD = {
  book: { slug: "insight-earned", title: "Insight Earned" },
  frontmatter: { title: "A Long Lesson", summary: null },
  lesson: { slug: "selection-sort", title: "A Long Lesson" },
  raw: RAW,
};

/** A browser that signed in on an earlier page: the pair of tokens that page saved. */
async function signedInReader(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const claims = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
    localStorage.setItem("auth-refresh-token", "stand-in");
    localStorage.setItem("auth-access-token", JSON.stringify({ token: `x.${claims}.x`, timeSkew: 0 }));
  });
  await page.route("**/api/me", (route) => route.fulfill({ json: { id: "1", username: "tester", admin: false } }));
  await page.route(`**/api${LESSON}`, (route) => route.fulfill({ json: PAYLOAD }));
}

/** The figure above the heading, held back until the test lets it arrive. */
async function heldFigure(page: Page): Promise<() => Promise<void>> {
  let arrived: (route: Route) => void;
  const asked = new Promise<Route>((resolve) => (arrived = resolve));
  await page.route("**/media/insight-earned/tall.svg", (route) => arrived(route));
  return async () => {
    await (await asked).fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="${FIGURE_HEIGHT}"/>`,
    });
    const figure = page.locator('[data-private-body] img[alt="A tall figure"]');
    await expect.poll(() => figure.evaluate((el) => el.getBoundingClientRect().height)).toBe(FIGURE_HEIGHT);
  };
}

const heading = (page: Page) => page.locator('[id="café-culture"]');
const topOf = (page: Page) => heading(page).evaluate((el) => Math.round(el.getBoundingClientRect().top));
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

test("a direct load lands on the heading, clear of the header", async ({ page }) => {
  await signedInReader(page);
  const release = await heldFigure(page);
  await page.goto(`${LESSON}#café-culture`);
  await expect.poll(() => topOf(page)).toBe(LANDING);
  // The address carries the accent percent-encoded; the heading's id does not.
  expect(new URL(page.url()).hash).toBe("#caf%C3%A9-culture");
  await release();
  await expect.poll(() => topOf(page)).toBe(LANDING);
});

test("a link from another lesson lands on the heading", async ({ page }) => {
  await signedInReader(page);
  await page.goto("/synapse/programming-languages/java/first-steps/what-java-is");
  await page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = "The other lesson";
    document.querySelector(".lesson-body")!.prepend(link);
  }, `${LESSON}#café-culture`);
  await page.getByRole("link", { name: "The other lesson" }).click();
  await expect(heading(page)).toBeAttached();
  await expect.poll(() => topOf(page)).toBe(LANDING);
});

test("a figure that arrives late does not carry the heading away", async ({ page }) => {
  await signedInReader(page);
  // Scroll anchoring hides this in Chromium. Not every browser has it, so the page cannot rely on it.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.setProperty("overflow-anchor", "none");
    });
  });
  const release = await heldFigure(page);
  await page.goto(`${LESSON}#café-culture`);
  await expect.poll(() => topOf(page)).toBe(LANDING);
  const before = await scrollY(page);
  await release();
  await expect.poll(() => topOf(page)).toBe(LANDING);
  expect(await scrollY(page)).toBeGreaterThan(before + FIGURE_HEIGHT / 2);
});

test("a reader who moves on is not pulled back", async ({ page }) => {
  await signedInReader(page);
  const release = await heldFigure(page);
  await page.goto(`${LESSON}#café-culture`);
  await expect.poll(() => topOf(page)).toBe(LANDING);
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => topOf(page)).toBeLessThan(LANDING - 400);
  await release();
  expect(await topOf(page)).toBeLessThan(LANDING - 400);
});

test("a reader who scrolled while the lesson was loading stays where they are", async ({ page }) => {
  await signedInReader(page);
  let answer = (): void => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**/api${LESSON}`, async (route) => {
    await held;
    await route.fulfill({ json: PAYLOAD });
  });
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto(`${LESSON}#café-culture`);
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
  const before = await scrollY(page);
  answer();
  await expect(page.locator(".reader-outline")).toContainText("Café culture");
  expect(await scrollY(page)).toBe(before);
});

test("a heading inside a closed section is opened and landed on", async ({ page }) => {
  await signedInReader(page);
  await page.goto(`${LESSON}#folded-away`);
  const folded = page.locator("#folded-away");
  await expect(folded).toBeVisible();
  await expect.poll(() => folded.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(LANDING);
});

for (const fragment of ["#no-such-heading", "#%zz"]) {
  test(`a fragment that names no heading (${fragment}) leaves the lesson at the top`, async ({ page }) => {
    await signedInReader(page);
    await page.goto(`${LESSON}${fragment}`);
    await expect(page.locator(".reader-outline")).toContainText("Café culture");
    expect(await scrollY(page)).toBe(0);
    await expect(page.locator("[data-private-status]")).toHaveText("");
  });
}

test("a public lesson still lands by the browser's own jump", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto("/synapse/learn/smoke/structures/arrays#insertion");
  const target = page.locator("#insertion");
  await expect.poll(() => target.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(LANDING);
});

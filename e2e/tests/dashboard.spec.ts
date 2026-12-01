// `test` comes from ./fixtures: it fails a spec on any uncaught page error, so a boot
// failure names itself instead of surfacing as "element(s) not found".
import { expect, test } from "./fixtures";

/**
 * The Dashboard at `/`: the reader sidebar's browse face beside one wide column holding the tour,
 * the book search box and the sortable book table — and the sidebar's two ways out of a lesson, one to the
 * dashboard and one back to the book tree. Anonymous and content-agnostic: every title it types
 * is read off the page first.
 */

/** The first lesson in the sitemap — content-agnostic, so this never pins a slug that moves. */
async function firstLessonPath(request: { get: (u: string) => Promise<{ text: () => Promise<string> }> }) {
  const xml = await (await request.get("/sitemap.xml")).text();
  const match = xml.match(/<loc>[^<]*(\/synapse\/[^<]+)<\/loc>/);
  if (!match) throw new Error("no lesson in the sitemap — is the content root mounted?");
  return match[1];
}

test("the dashboard is the reader shell: sidebar, tour and book table", async ({ page }) => {
  await page.goto("/");
  const rail = page.locator(".reader-layout > .reader-sidebar");
  await expect(rail.locator(".reader-sidebar__inner")).toHaveAttribute("data-view", "browse");
  // There is no book here, so there is no book tree to flip back to.
  await expect(rail.locator(".reader-sidebar__book-view")).toHaveCount(0);
  await expect(rail.locator('a.reader-sidebar__home[href="/"]')).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#syn-tour")).toBeVisible();
  await expect(page.locator("#library-grid .lib-row").first()).toBeVisible();
  // No right rail: the main column is the page's only other column.
  await expect(page.locator(".reader-aside")).toHaveCount(0);
});

test("the search box keeps only the books its query describes", async ({ page }) => {
  await page.goto("/");
  const cards = page.locator("#library-grid [data-book-terms]");
  const total = await cards.count();
  expect(total).toBeGreaterThan(0);
  const visible = page.locator("#library-grid [data-book-terms]:visible");
  const search = page.locator("#lib-search");
  const empty = page.locator("#lib-search-empty");

  // A book's own title finds it, in any case.
  const title = (await cards.first().locator(".lib-row__name").innerText()).trim();
  await search.fill(title.toUpperCase());
  await expect(visible.filter({ hasText: title }).first()).toBeVisible();
  await expect(empty).toBeHidden();

  // A query no book answers hides them all, and the page says so.
  await search.fill("zzqx-no-such-book");
  await expect(visible).toHaveCount(0);
  await expect(empty).toBeVisible();
  // A category band with nothing left in it goes too, rather than standing as an empty heading.
  await expect(page.locator("#library-grid .lib-group:visible")).toHaveCount(0);

  // Escape clears the box and brings every book back.
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(visible).toHaveCount(total);
  await expect(empty).toBeHidden();
});

test("a column label sorts the table, flips it, restores the authored bands, and is remembered", async ({ page }) => {
  await page.goto("/");
  const names = page.locator("#library-grid .lib-row:visible .lib-row__name");
  const authored = (await names.allInnerTexts()).map((name) => name.trim());
  const byTitle = page.locator('#library-grid [data-sort-key="title"]');
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  const aToZ = [...authored].sort((a, b) => collator.compare(a, b));

  await byTitle.click();
  await expect(byTitle).toHaveAttribute("data-dir", "asc");
  await expect(names).toHaveText(aToZ);
  // A sorted table is one list: no band heading stands over rows it no longer holds.
  await expect(page.locator("#library-grid .lib-group:visible")).toHaveCount(0);

  // The choice outlives a reload.
  await page.reload();
  await expect(byTitle).toHaveAttribute("data-dir", "asc");
  await expect(names).toHaveText(aToZ);

  await byTitle.click();
  await expect(byTitle).toHaveAttribute("data-dir", "desc");
  await expect(names).toHaveText([...aToZ].reverse());

  await byTitle.click();
  await expect(byTitle).not.toHaveAttribute("data-dir");
  await expect(names).toHaveText(authored);
  // Clearing the sort is remembered too: the next visit opens in the authored order.
  await page.reload();
  await expect(names).toHaveText(authored);
});

test("from a lesson, Back to Main then Your Dashboard opens the dashboard", async ({ page, request }) => {
  await page.goto(await firstLessonPath(request));
  const rail = page.locator(".reader-layout > .reader-sidebar");
  await rail.locator('[data-sidebar-view="browse"]').click();
  await expect(rail.locator(".reader-sidebar__inner")).toHaveAttribute("data-view", "browse");

  await rail.locator('.reader-sidebar__browse a.reader-sidebar__home[href="/"]').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("#library-grid")).toBeVisible();
});

test("the current book's row flips back to its tree without leaving the lesson", async ({ page, request }) => {
  const lesson = await firstLessonPath(request);
  await page.goto(lesson);
  const rail = page.locator(".reader-layout > .reader-sidebar");
  const inner = rail.locator(".reader-sidebar__inner");
  await rail.locator('[data-sidebar-view="browse"]').click();
  await expect(inner).toHaveAttribute("data-view", "browse");

  await rail.locator('.reader-sidebar__book--active[data-sidebar-view="book"]').click();
  await expect(inner).toHaveAttribute("data-view", "book");
  await expect(page).toHaveURL(new RegExp(`${lesson}$`));
});

test("at phone width the dashboard never scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.locator("#library-grid .lib-row").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

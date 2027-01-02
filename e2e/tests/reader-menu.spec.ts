// `test` comes from ./fixtures: it fails a spec on any uncaught page error, so a boot
// failure names itself instead of surfacing as "element(s) not found".
import { expect, test } from "./fixtures";

/**
 * The reader menu: one round button at a lesson's bottom-right that opens Browse, Search Book
 * and Themes & Settings, and — while it is open — the vertical scrubber down the right edge.
 *
 * The arrays lesson is the subject because it has sections (h2 + h3) and runs several screens,
 * so the scrubber has ticks to step between and a page to move through. It also mentions the
 * word "satellite", as the Java satellite lesson does, which is what lets Search Book prove its
 * scope: the same word, two books, one of them left out.
 */
const LESSON = "/synapse/learn/smoke/structures/arrays";

async function openMenu(page: import("@playwright/test").Page) {
  await page.goto(LESSON);
  const fab = page.locator(".reader-menu-fab");
  await expect(fab, "the chrome island never mounted the menu").toBeVisible();
  await fab.click();
  await expect(fab).toHaveAttribute("aria-expanded", "true");
  return fab;
}

test("the menu opens three rows and the scrubber, and Escape takes both away", async ({ page }) => {
  const fab = await openMenu(page);

  const rows = page.locator(".reader-menu [role=menuitem]");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Browse");
  await expect(rows.nth(1)).toContainText("Search Book");
  await expect(rows.nth(2)).toContainText("Themes & Settings");
  await expect(rows.nth(0), "opening focuses the first row").toBeFocused();

  const scrub = page.locator(".reader-scrub");
  await expect(scrub).toBeVisible();
  await expect(scrub).toHaveAttribute("role", "slider");
  // One tick per section the page shows: Indexing, Insertion, Shifting (h3), Trade-offs.
  await expect(scrub.locator(".reader-scrub__tick")).toHaveCount(4);
  await expect(scrub.locator(".reader-scrub__tick--l3")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(page.locator(".reader-menu-pop")).toHaveCount(0);
  await expect(scrub).toHaveCount(0);
  await expect(fab).toHaveAttribute("aria-expanded", "false");
  await expect(fab, "dismissing returns focus to the button").toBeFocused();
});

test("Browse opens the book drawer and closes the menu", async ({ page }) => {
  await openMenu(page);
  await page.locator(".reader-menu [role=menuitem]", { hasText: "Browse" }).click();

  const drawer = page.locator(".reader-nav-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".reader-nav-drawer__title")).toHaveText("Browse");
  await expect(drawer.locator(".reader-sidebar__link--active")).toBeVisible();
  await expect(page.locator(".reader-menu-pop")).toHaveCount(0);
});

test("Search Book searches this book only, and the chip widens it to every book", async ({ page }) => {
  await openMenu(page);
  await page.locator(".reader-menu [role=menuitem]", { hasText: "Search Book" }).click();

  await expect(page.locator(".cmdk__scope-label")).toHaveText("In: Smoke Book");
  const input = page.locator(".cmdk__input");
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("placeholder", "Search this book…");
  await input.fill("satellite");

  // `toHaveText` retries, which is what waits out the debounce and the full-text round trip.
  const results = page.locator(".cmdk__result");
  await expect(results.first().locator("mark")).toHaveText(/satellite/i);
  const scoped = await results.evaluateAll((rows) => rows.map((a) => a.getAttribute("href") ?? ""));
  expect(scoped.length).toBeGreaterThan(0);
  expect(scoped.every((href) => href.startsWith("/synapse/learn/smoke/")), scoped.join(", ")).toBe(true);

  // Lifting the scope keeps the query and lets the Java satellite in.
  await page.locator(".cmdk__scope-clear").click();
  await expect(page.locator(".cmdk__scope")).toHaveCount(0);
  await expect(input).toHaveValue("satellite");
  await expect(page.locator('.cmdk__result[href*="/java/"]').first()).toBeVisible();
});

test("settings switch the theme, the type, the leading and the width, and the header toggle agrees", async ({ page }) => {
  await openMenu(page);
  await page.locator(".reader-menu [role=menuitem]", { hasText: "Themes & Settings" }).click();
  await expect(page.locator(".reader-settings__title")).toHaveText("Themes & Settings");

  await page.locator(".reader-settings__opt", { hasText: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.locator("[data-theme-toggle]")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".reader-settings__opt", { hasText: /^Light$/ }).click();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(page.locator("[data-theme-toggle]")).toHaveAttribute("aria-pressed", "false");

  // The size is a slider over 14–26px: End takes it to the largest, and the page follows.
  const html = page.locator("html");
  const prose = page.locator(".synapse-prose").first();
  const readout = (slider: import("@playwright/test").Locator) =>
    page.locator(".reader-settings__group", { has: slider }).locator(".reader-settings__value");
  const size = page.getByRole("slider", { name: "Size", exact: true });
  await expect(size).toHaveValue("18");
  await size.focus();
  await page.keyboard.press("End");
  await expect(html).toHaveAttribute("data-reader-size", "26");
  await expect(size).toHaveAttribute("aria-valuetext", "26 pixels");
  await expect(readout(size)).toHaveText("26px");
  await expect(prose).toHaveCSS("font-size", "26px");
  await page.keyboard.press("ArrowLeft");
  await expect(html).toHaveAttribute("data-reader-size", "25");

  // Each family is a cell drawn in its own face; picking one sets the lesson body's face.
  const literata = page.locator(".reader-settings__opt", { hasText: "Literata" });
  await expect(literata).toHaveCSS("font-family", /^"?Literata"?,/);
  await literata.click();
  await expect(html).toHaveAttribute("data-reader-family", "literata");
  await expect(literata).toHaveAttribute("aria-pressed", "true");
  await expect(prose).toHaveCSS("font-family", /^"?Literata"?,/);
  await expect(page.locator("link#reader-font-literata")).toHaveCount(1);

  // Leading and width are sliders too: 1.30–2.20 and 32–72rem.
  const leading = page.getByRole("slider", { name: "Leading", exact: true });
  await expect(leading).toHaveValue("1.7");
  await leading.focus();
  await page.keyboard.press("End");
  await expect(html).toHaveAttribute("data-reader-leading", "2.2");
  await expect(readout(leading)).toHaveText("2.20");
  await expect(prose).toHaveCSS("line-height", "55px"); // 25px × 2.2

  const width = page.getByRole("slider", { name: "Width", exact: true });
  await expect(width).toHaveValue("46");
  await width.focus();
  await page.keyboard.press("Home");
  await expect(html).toHaveAttribute("data-reader-width", "32");
  await expect(readout(width)).toHaveText("512px");
  await expect(page.locator(".lesson").first()).toHaveCSS("max-width", "512px");

  await page.locator(".reader-settings__reset").click();
  await expect(html).toHaveAttribute("data-reader-size", "18");
  await expect(html).toHaveAttribute("data-reader-family", "noto-sans");
  await expect(html).toHaveAttribute("data-reader-leading", "1.7");
  await expect(html).toHaveAttribute("data-reader-width", "46");
  await expect(size).toHaveValue("18");
  await expect(leading).toHaveValue("1.7");
  await expect(width).toHaveValue("46");

  // Escape steps back to the menu before it closes the menu.
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader-menu [role=menuitem]")).toHaveCount(3);
  await expect(page.locator(".reader-menu [role=menuitem]", { hasText: "Themes & Settings" })).toBeFocused();
});

test("the Scrolling setting is instant by default, opts into smooth, and survives a reload", async ({ page }) => {
  const html = page.locator("html");
  const behaviour = (): Promise<string> =>
    page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
  const openSettings = async (): Promise<void> => {
    await openMenu(page);
    await page.locator(".reader-menu [role=menuitem]", { hasText: "Themes & Settings" }).click();
  };

  await openSettings();
  await expect(html).toHaveAttribute("data-reader-scroll", "instant");
  expect(await behaviour()).toBe("auto");
  await expect(page.locator(".reader-settings__opt", { hasText: "Instant" })).toHaveAttribute("aria-pressed", "true");

  await page.locator(".reader-settings__opt", { hasText: "Smooth" }).click();
  await expect(html).toHaveAttribute("data-reader-scroll", "smooth");
  expect(await behaviour()).toBe("smooth");
  await expect(page.locator(".reader-settings__opt", { hasText: "Smooth" })).toHaveAttribute("aria-pressed", "true");

  // The choice is stored, so the next page load applies it before the menu is ever opened.
  await page.reload();
  await expect(html).toHaveAttribute("data-reader-scroll", "smooth");

  await openSettings();
  await page.locator(".reader-settings__reset").click();
  await expect(html).toHaveAttribute("data-reader-scroll", "instant");
  expect(await behaviour()).toBe("auto");
});

test("the scrubber steps from section to section and follows a drag", async ({ page }) => {
  await openMenu(page);
  const scrub = page.locator(".reader-scrub");
  await expect(scrub).toHaveAttribute("aria-valuenow", "0");
  await expect(scrub).toHaveAttribute("aria-valuetext", "Start of the lesson");

  await scrub.focus();
  await page.keyboard.press("ArrowDown");
  await expect(scrub).toHaveAttribute("aria-valuetext", "Indexing");
  // The jump lands the heading just under the fixed header, where a jump from the outline does.
  const top = await page.locator("h2#indexing").evaluate((el) => el.getBoundingClientRect().top);
  expect(Math.round(top)).toBe(80);
  await page.keyboard.press("ArrowDown");
  await expect(scrub).toHaveAttribute("aria-valuetext", "Insertion");
  await page.keyboard.press("End");
  await expect(scrub).toHaveAttribute("aria-valuenow", "100");
  await page.keyboard.press("Home");
  await expect(scrub).toHaveAttribute("aria-valuenow", "0");

  // A drag moves the page AT ONCE, even for a reader who chose smooth scrolling — a drag that
  // animated would trail the pointer instead of following it.
  const thumb = await scrub.locator(".reader-scrub__thumb").boundingBox();
  const track = await scrub.locator(".reader-scrub__track").boundingBox();
  if (!thumb || !track) throw new Error("the scrubber has no box");
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(thumb.x + thumb.width / 2, track.y + track.height * 0.6, { steps: 5 });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(page.locator(".reader-scrub__bubble")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(".reader-scrub__bubble")).toBeHidden();
});

test("the scrubber re-measures its sections when a setting reflows the page", async ({ page }) => {
  await openMenu(page);
  const ticks = page.locator(".reader-scrub__tick");
  const before = await ticks.evaluateAll((els) => els.map((el) => (el as HTMLElement).style.top));

  await page.locator(".reader-menu [role=menuitem]", { hasText: "Themes & Settings" }).click();
  // Size, not width: at this viewport the column is already narrower than any width cap, so a
  // width change would reflow nothing. A larger face always does.
  await page.getByRole("slider", { name: "Size", exact: true }).focus();
  await page.keyboard.press("End");

  await expect
    .poll(() => ticks.evaluateAll((els) => els.map((el) => (el as HTMLElement).style.top)))
    .not.toEqual(before);
});

test.describe("the Pointer setting", () => {
  const ring = (page: import("@playwright/test").Page) => page.locator(".ring-pointer");
  const cursorOf = (target: import("@playwright/test").Locator): Promise<string> =>
    target.evaluate((el) => getComputedStyle(el).cursor);
  const openSettings = async (page: import("@playwright/test").Page): Promise<void> => {
    await openMenu(page);
    await page.locator(".reader-menu [role=menuitem]", { hasText: "Themes & Settings" }).click();
  };
  const option = (page: import("@playwright/test").Page, name: string) =>
    page.getByRole("group", { name: "Pointer" }).getByRole("button", { name, exact: true });

  test("is the system cursor until Ring is chosen, and Reset brings it back", async ({ page }) => {
    await openSettings(page);
    await expect(option(page, "Normal")).toHaveAttribute("aria-pressed", "true");
    await expect(ring(page)).toHaveCount(0);

    await option(page, "Ring").click();
    await expect(option(page, "Ring")).toHaveAttribute("aria-pressed", "true");
    await option(page, "Normal").hover();
    await expect(ring(page)).toBeAttached();
    await expect(ring(page)).toHaveClass(/ring-pointer--over/);
    expect(await cursorOf(option(page, "Normal"))).toBe("none");

    await page.locator(".reader-settings__reset").click();
    await expect(ring(page)).toHaveCount(0);
    await expect(option(page, "Normal")).toHaveAttribute("aria-pressed", "true");
    expect(await cursorOf(option(page, "Normal"))).toBe("pointer");
  });

  test("the ring follows the mouse, fills over a control, and leaves text fields their I-beam", async ({ page }) => {
    await openSettings(page);
    await option(page, "Ring").click();

    // Stored, and drawn on the next page before the menu is ever opened — but not before the mouse
    // has said where it is, so a page never starts with no pointer at all.
    await page.reload();
    const html = page.locator("html");
    await expect(ring(page)).toBeAttached();

    const title = page.locator("h1").first();
    await title.hover();
    await expect(html).toHaveAttribute("data-ring-pointer", "on");
    await expect(ring(page)).not.toHaveClass(/ring-pointer--over/);
    expect(await cursorOf(title)).toBe("none");
    const box = await title.boundingBox();
    const dot = await page.locator(".ring-pointer__dot").boundingBox();
    if (!box || !dot) throw new Error("the title or the ring has no box");
    expect(Math.abs(dot.x + dot.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(dot.y + dot.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(1);

    const search = page.locator(".header__search");
    await search.hover();
    await expect(ring(page)).toHaveClass(/ring-pointer--over/);

    // The ring takes no clicks of its own: the button under it opens the palette.
    await search.click();
    const input = page.locator(".cmdk__input");
    await input.hover();
    await expect(html).not.toHaveAttribute("data-ring-pointer", "on");
    await expect(ring(page)).toBeHidden();
    expect(await cursorOf(input)).toBe("text");
  });

  test("the ring covers the pages that have no settings of their own", async ({ page }) => {
    await openSettings(page);
    await option(page, "Ring").click();
    await page.goto("/");
    await page.locator(".header__brand").hover();
    await expect(page.locator("html")).toHaveAttribute("data-ring-pointer", "on");
    await expect(ring(page)).toHaveClass(/ring-pointer--over/);
  });
});

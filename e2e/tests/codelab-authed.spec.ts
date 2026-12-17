// `/code` SIGNED IN — the lab itself, behind the gate. The anonymous half (the wall, and no
// Monaco for a caller who cannot use it) is codelab.spec.ts.
//
// GATED (set E2E_AUTH=1) and run against a Keycloak-ALLOWLISTED origin: the dev server on :5373.
// `dev-tools/e2e-auth` sets it up; the default `dev-tools/e2e` run skips this file. The instance
// does not enforce the submit allowlist, so `tester` passes the gate as any signed-in account does.
//
// One test presses Run: a Python program reading stdin, the smallest real round trip through
// `/api/run` and go-judge that proves Input reaches the program and Output shows what it printed.
import { expect, test } from "./fixtures";

const USER = process.env.E2E_KC_USER ?? "tester";
const PASS = process.env.E2E_KC_PASS ?? "tester";
const LAB = "/code";

const editorLines = (page: import("@playwright/test").Page) =>
  page.locator("[data-codelab-editor] .view-lines");

test.describe("signed-in /code — the lab behind the gate", () => {
  test.skip(
    !process.env.E2E_AUTH,
    "set E2E_AUTH=1 with Keycloak up and E2E_BASE_URL a realm-allowlisted origin (e.g. http://localhost:5373)",
  );

  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.locator(".account-chip__signin").click();
    await page.locator("#username").fill(USER);
    await page.locator("#password").fill(PASS);
    await page.locator("#kc-login").click();
    await expect(page.locator(".account-chip__user")).toHaveText(`@${USER}`, { timeout: 30_000 });
    // Each test starts from the starters, not from what the previous test left behind.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith("code-lab")) localStorage.removeItem(key);
    });
  });

  test("the lab opens on the editor beside Input over Output", async ({ page }) => {
    await page.goto(LAB);

    await expect(page.locator(".lab-pane--l")).toBeVisible();
    await expect(page.locator(".clab__io")).toBeVisible();
    await expect(page.locator(".clab-io--in")).toBeVisible();
    await expect(page.locator(".clab-io--out")).toBeVisible();

    await expect(editorLines(page)).toContainText('print(greet("World"))', { timeout: 30_000 });
    await expect(page.locator(".clab-tab--on")).toContainText("Code 1");
    await expect(page.locator("[data-codelab-empty]")).toContainText("Ready to Run");
    await expect(page.locator("#clab-stdin")).toHaveAttribute("placeholder", "Enter input...");
  });

  test("the language menu offers every runnable language and swaps the starter", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });

    await page.locator(".clab-lang").click();
    const items = page.locator(".clab-menu__item");
    await expect(items).toHaveCount(11);
    await expect(page.locator(".clab-menu__item--on")).toContainText("Python");

    await items.filter({ hasText: /^Go$/ }).click();
    await expect(page.locator(".clab-lang")).toContainText("Go");
    await expect(editorLines(page)).toContainText("package main");
  });

  test("+ opens a second tab, and the first keeps its program", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });

    await page.locator(".clab-tabs__add").click();
    await expect(page.locator(".clab-tab")).toHaveCount(2);
    await expect(page.locator(".clab-tab--on")).toContainText("Code 2");

    await page.locator(".clab-tab__name", { hasText: "Code 1" }).click();
    await expect(editorLines(page)).toContainText('print(greet("World"))');
  });

  test("the settings popover changes the editor's font size live", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });

    await page.locator('button[aria-label="Editor settings"]').click();
    const range = page.locator(".clab-set__range");
    await range.fill("20");
    await expect(page.locator(".clab-set__px")).toHaveText("20px");
    await expect
      .poll(() => editorLines(page).evaluate((node) => getComputedStyle(node).fontSize))
      .toBe("20px");
  });

  test("a share link reopens the same program", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });

    await editorLines(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("\nshared = 7");
    // By keyboard: on the dev server Astro's toolbar sits over the status line and takes the
    // pointer, and a status-line action must be reachable without one anyway.
    await page.locator('button[aria-label="Copy a share link"]').press("Enter");
    await expect(page.locator(".lab-toast")).toBeVisible();
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url).toContain("/code#s=");

    // A REAL load in a second tab. The reader's edited tab is saved, so it stays, and the shared
    // program opens BESIDE it: two tabs, and the toast is the only thing that says the link did it.
    await page.close();
    const fresh = await context.newPage();
    await fresh.goto(url);
    await expect(fresh.locator(".lab-toast")).toHaveText("Opened a shared program.", { timeout: 30_000 });
    await expect(fresh.locator(".clab-tab")).toHaveCount(2);
    await expect(editorLines(fresh)).toContainText("shared = 7");
    // The fragment is spent once opened, so a reload cannot clobber later edits.
    await expect.poll(() => fresh.evaluate(() => location.hash)).toBe("");

    // Pasted into the lab already open, the link changes only the fragment, which loads nothing.
    await fresh.evaluate((hash) => (location.hash = hash), new URL(url).hash);
    await expect(fresh.locator(".clab-tab")).toHaveCount(3);
    await expect.poll(() => fresh.evaluate(() => location.hash)).toBe("");
  });

  test("the input help shows an example in the tab's own language", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });
    const help = page.locator("[data-codelab-input-help]");

    await page.locator('button[aria-label="How to read input"]').click();
    await expect(help).toContainText("name = input()");
    // Nothing of it may hang outside the pane, which clips.
    const pane = (await page.locator(".clab__io").boundingBox())!;
    const box = (await help.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.y + box.height).toBeLessThanOrEqual(pane.y + pane.height);
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);

    await page.locator(".clab-lang").click();
    await page.locator(".clab-menu__item").filter({ hasText: /^Java$/ }).click();
    await page.locator('button[aria-label="How to read input"]').click();
    await expect(help).toContainText("new Scanner(System.in)");
  });

  test("Run hands Input to the program and shows what it printed", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });

    await editorLines(page).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Delete");
    await page.keyboard.type("name = input()\nprint('hi ' + name)");
    await page.locator("#clab-stdin").fill("lab");

    await page.locator(".clab-run").click();
    const output = page.locator("[data-codelab-output]");
    await expect(output.locator('[data-codelab-status="Accepted"]')).toBeVisible({ timeout: 60_000 });
    await expect(output).toContainText("hi lab");
  });

  test("uncommenting the starter's input block echoes the Input box", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("Read the Input box", { timeout: 30_000 });

    // The block is the starter's last two lines, above the file's final newline. `Control`, not
    // `ControlOrMeta`: Monaco picks its keymap from the user agent, and Playwright's Desktop
    // Chrome says Windows on every host.
    await editorLines(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Control+/");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Control+/");
    await page.locator("#clab-stdin").fill("Hello from Input");

    await page.locator(".clab-run").click();
    const output = page.locator("[data-codelab-output]");
    await expect(output.locator('[data-codelab-status="Accepted"]')).toBeVisible({ timeout: 60_000 });
    await expect(output).toContainText("You typed: Hello from Input");
  });

  test("a type, a variable and a method each have a colour of their own", async ({ page }) => {
    await page.goto(LAB);
    await page.locator(".clab-lang").click();
    await page.locator(".clab-menu__item").filter({ hasText: /^Java$/ }).click();
    await expect(editorLines(page)).toContainText("public class Main", { timeout: 30_000 });

    const colourOf = (word: string) =>
      editorLines(page)
        .locator("span > span", { hasText: new RegExp(`^\\s*${word}\\s*$`) })
        .first()
        .evaluate((span) => getComputedStyle(span).color);
    // Polled: the grammar loads after the text is on screen.
    await expect.poll(async () => new Set(await Promise.all(["String", "args", "println", "public"].map(colourOf))).size).toBe(4);
  });

  test("SQL shows each result as a table, on a pane with no Input", async ({ page }) => {
    await page.goto(LAB);
    await expect(page.locator(".clab-io--in")).toBeVisible();
    await page.locator("#clab-stdin").fill("kept");
    await page.locator(".clab-lang").click();
    await page.locator(".clab-menu__item").filter({ hasText: /^SQL$/ }).click();
    await expect(editorLines(page)).toContainText("CREATE TABLE author", { timeout: 30_000 });
    await expect(page.locator(".clab-io--in")).toHaveCount(0);

    await page.locator(".clab-run").click();
    const tables = page.locator("[data-codelab-output] table");
    await expect(tables).toHaveCount(2, { timeout: 60_000 });
    await expect(tables.first().locator("th")).toHaveText(["id", "name", "born"]);
    await expect(tables.first().locator("tbody tr")).toHaveCount(3);
    await expect(tables.first().locator(".sql-result__null")).toHaveText("NULL");
    const download = page.waitForEvent("download");
    await page.locator('button[aria-label="Download output"]').click();
    expect((await download).suggestedFilename()).toBe("output.csv");

    // A bad statement after a good one: the table stays, and the error names the reader's line.
    await editorLines(page).click();
    await page.keyboard.press("Control+A");
    await page.keyboard.insertText("SELECT 1 AS one;\nSELEC 2;");
    await page.locator(".clab-run").click();
    await expect(page.locator(".clab-out__stream--err")).toContainText("near line 2", { timeout: 60_000 });
    await expect(tables).toHaveCount(1);

    // The Input box is back, with its text, for a language that reads it.
    await page.locator(".clab-lang").click();
    await page.locator(".clab-menu__item").filter({ hasText: /^Python$/ }).click();
    await expect(page.locator("#clab-stdin")).toHaveValue("kept");
  });

  test("a SQL block in a lesson shows its result as a table too", async ({ page }) => {
    await page.goto("/synapse/learn/smoke/structures/arrays");
    const block = page.locator(".runnable").first();
    await block.scrollIntoViewIfNeeded();
    await block.locator(".runnable__run").click();
    const table = block.locator("[data-sql-result] table");
    await expect(table.locator("th")).toHaveText(["position", "value"], { timeout: 60_000 });
    await expect(table.locator("td")).toHaveText(["0", "first", "1", "NULL"]);
  });

  /** Replace the whole buffer. `insertText`, so Monaco adds no indentation of its own. */
  const replaceCode = async (page: import("@playwright/test").Page, code: string) => {
    await editorLines(page).click();
    await page.keyboard.press("Control+A");
    await page.keyboard.insertText(code);
  };
  const said = (page: import("@playwright/test").Page) => page.locator(".monaco-editor-overlaymessage .message");
  const pickLanguage = async (page: import("@playwright/test").Page, label: string) => {
    await page.locator(".clab-lang").click();
    await page.locator(".clab-menu__item").filter({ hasText: new RegExp(`^${label}$`) }).click();
  };

  test("Format lays the program out, says so when there is nothing to do, and undoes in one step", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });
    const button = page.locator('button[aria-label="Format document"]');

    await replaceCode(page, "def f(a,b):\n  return a+b");
    await button.click();
    await expect(editorLines(page)).toContainText("def f(a, b):", { timeout: 30_000 });
    await expect(editorLines(page)).toContainText(/\s{4}return\sa\s\+\sb/);
    await expect(said(page)).toHaveText("Formatted.");

    await button.click();
    await expect(said(page)).toHaveText("Already formatted.");

    await page.keyboard.press("Control+Z");
    await expect(editorLines(page)).toContainText("def f(a,b):");

    // The command a reader would look for: F1, by name.
    await page.keyboard.press("F1");
    await page.keyboard.type("Format Document");
    await page.keyboard.press("Enter");
    await expect(editorLines(page)).toContainText("def f(a, b):");
  });

  test("a program that does not parse is left alone, with the line it fails on", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });
    await pickLanguage(page, "Go");
    await replaceCode(page, "package main\n\nfunc main() {\n\tx := )\n}");
    await page.keyboard.press("Shift+Alt+F");
    await expect(said(page)).toContainText("Not formatted. Line 4: expected", { timeout: 30_000 });
    await expect(editorLines(page)).toContainText("x := )");
    await expect(page.locator("[data-codelab-editor] .squiggly-error")).toHaveCount(1);
  });

  test("Rust and Scala are formatted by the sandbox", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });
    await pickLanguage(page, "Rust");
    await replaceCode(page, 'fn main(){let x=5;println!("{}",x);}');
    await page.locator('button[aria-label="Format document"]').click();
    await expect(editorLines(page)).toContainText("let x = 5;", { timeout: 30_000 });

    await pickLanguage(page, "Scala");
    await replaceCode(page, "@main def go()=\n  println( 5 )");
    await page.locator('button[aria-label="Format document"]').click();
    await expect(editorLines(page)).toContainText("println(5)", { timeout: 30_000 });
  });

  test("a sandbox formatter's error underlines the token it is about, not the line", async ({ page }) => {
    await page.goto(LAB);
    await expect(editorLines(page)).toContainText("greet", { timeout: 30_000 });
    const squiggle = page.locator("[data-codelab-editor] .squiggly-error");
    /** One character of the editor's monospace face, the unit a token-wide squiggle is measured in. */
    const charWidth = await page
      .locator("[data-codelab-editor] .view-line span span")
      .first()
      .evaluate((el) => el.getBoundingClientRect().width / Math.max(el.textContent?.length ?? 1, 1));

    // rustfmt names a line and a column.
    await pickLanguage(page, "Rust");
    await replaceCode(page, "fn main() { let total = ; }");
    await page.keyboard.press("Shift+Alt+F");
    await expect(said(page)).toContainText("Not formatted. Line 1: expected expression, found `;`", { timeout: 30_000 });
    await expect(squiggle).toHaveCount(1);
    expect((await squiggle.boundingBox())!.width).toBeLessThan(charWidth * 1.5);

    // scalafmt names only a line, and marks the column with a caret under its echo of it.
    await page.locator(".clab-tabs__add").click();
    await pickLanguage(page, "Scala");
    await replaceCode(page, "object Main {\n  def total(= 1\n}");
    await page.keyboard.press("Shift+Alt+F");
    await expect(said(page)).toContainText("Not formatted. Line 2:", { timeout: 30_000 });
    await expect(squiggle).toHaveCount(1);
    expect((await squiggle.boundingBox())!.width).toBeLessThan(charWidth * 1.5);
  });

  test("a lesson's editor formats too", async ({ page }) => {
    await page.goto("/synapse/learn/smoke/structures/arrays");
    const block = page.locator(".runnable").first();
    await block.scrollIntoViewIfNeeded();
    await expect(block.locator(".view-lines")).toContainText("CREATE TABLE", { timeout: 30_000 });
    await block.locator('button[aria-label="Format document"]').click();
    await expect(said(page)).toHaveText("Formatted.", { timeout: 30_000 });
    await expect(block.locator(".view-lines")).toContainText(/INSERT\sINTO\s{4}cell/);
  });
});

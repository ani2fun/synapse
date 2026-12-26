// "Visualise" on a lesson's listing, SIGNED IN: the button opens the code on screen in `/viz`, in a
// new tab, already tracing. What only a browser can prove: that the tab arrives with the program,
// that it runs once and never on a reload, and that the reader's own draft is left alone. That a
// signed-out reader is offered no such button is vizlab.spec.ts.
//
// GATED like the other `-authed` specs (E2E_AUTH=1, a realm-allowlisted origin). The default lesson
// is the fixture's, whose last tab is Java without a `main`; E2E_VIZ_LESSON names another lesson
// whose first Python group ends in a language the tracer does not follow. `/api/run` is answered
// here, so no sandbox is needed.
import { expect, test } from "./fixtures";

const USER = process.env.E2E_KC_USER ?? "tester";
const PASS = process.env.E2E_KC_PASS ?? "tester";
const LESSON = process.env.E2E_VIZ_LESSON ?? "/synapse/learn/smoke/intro";

const DRAFT = { key: "viz-lab-draft:python", source: "mine = 1\n" };

test.describe("signed-in Visualise on a listing", () => {
  test.skip(!process.env.E2E_AUTH, "set E2E_AUTH=1 with Keycloak up and a realm-allowlisted origin");

  test("opens the listing in the lab, traces it once, and keeps off the reader's draft", async ({ page, context }) => {
    const runs: string[] = [];
    const step = { line: 1, event: "line", out: 0, frames: [{ fn: "<module>", locals: { total: 6 } }], heap: {} };
    const trace = { lang: "python", truncated: false, steps: [step, { ...step, event: "return" }] };
    await context.route("**/api/run", async (route) => {
      runs.push((route.request().postDataJSON() as { source: string }).source);
      const stdout = `__SYNAPSE_HEAP_BEGIN__${JSON.stringify(trace)}__SYNAPSE_HEAP_END__`;
      await route.fulfill({ json: { status: "Accepted", stdout, stderr: "", compileOutput: "" } });
    });

    await page.goto("/");
    await page.locator(".account-chip__signin").click();
    await page.locator("#username").fill(USER);
    await page.locator("#password").fill(PASS);
    await page.locator("#kc-login").click();
    await expect(page.locator(".account-chip__user")).toHaveText(`@${USER}`, { timeout: 30_000 });
    await page.goto(LESSON);
    await page.evaluate(({ key, source }) => localStorage.setItem(key, source), DRAFT);

    const group = page.locator('div.fence-group[data-langs^="python,java"]').first();
    const visualise = group.locator(".fence-group__viz");
    await expect(visualise).toBeVisible({ timeout: 30_000 });
    await group.locator(".fence-group__tab").last().click();
    await expect(visualise).toHaveCount(0);
    await group.locator(".fence-group__tab").first().click();
    const code = (await group.locator('pre[data-language="python"]').textContent())!.split("\n")[0]!;

    const [lab] = await Promise.all([context.waitForEvent("page"), visualise.click()]);
    const lines = lab.locator(".lab-pane--r .view-lines");
    await expect(lines).toContainText(code, { timeout: 30_000 });
    // Traced without being asked, on the lens that needs no structure named.
    await expect(lab.locator(".transport__label")).toHaveText("1 / 2", { timeout: 30_000 });
    await expect(lab.locator(".viz-lens__tab--on")).toHaveText("Frames & objects");
    expect(runs).toHaveLength(1);

    // An edit lives in the address: it survives a reload, which does not spend a second run.
    await lines.locator(".view-line").first().click();
    await lab.keyboard.press("ControlOrMeta+End");
    await lab.keyboard.type("\nkept = 42");
    await lab.waitForTimeout(1_200); // past the 800ms draft debounce
    await lab.reload();
    await expect(lines).toContainText("kept = 42", { timeout: 30_000 });
    await expect(lab.locator(".vlab__select option")).toHaveCount(17, { timeout: 30_000 });
    expect(runs).toHaveLength(1);

    // And the lab, opened on its own, still holds what the reader left there.
    await lab.goto("/viz");
    await expect(lines).toContainText("mine = 1", { timeout: 30_000 });
  });
});

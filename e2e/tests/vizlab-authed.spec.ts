// `/viz` SIGNED IN — the lab itself, behind the gate. The anonymous half (the wall, and no wasm
// for a caller who cannot use it) is vizlab.spec.ts.
//
// GATED (set E2E_AUTH=1) and run against a Keycloak-ALLOWLISTED origin: the dev server on :5373.
// `dev-tools/e2e-auth` sets it up; the default `dev-tools/e2e` run skips this file. The instance
// does not enforce the submit allowlist, so `tester` passes the gate as any signed-in account does.
//
// What this suite can prove is the SHAPE: the two panes, an editable workbench, the structure
// picker fed by the wasm's own vocabulary, and the export control. Nothing here runs real code: the
// one test that presses Run and Trace answers `/api/run` itself.
//
// The picker is the load-bearing assertion. It renders EMPTY until the wasm bundle lands and
// hands over `viz_structures()`, so a populated one proves three things at once: the lazy loader
// ran, the bundle booted, and the panel provider is installed.
import { expect, test } from "./fixtures";

const USER = process.env.E2E_KC_USER ?? "tester";
const PASS = process.env.E2E_KC_PASS ?? "tester";
const LAB = "/viz";

test.describe("signed-in /viz — the lab behind the gate", () => {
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
  });

  test("the lab opens on two panes with an editable workbench", async ({ page }) => {
    await page.goto(LAB);

    await expect(page.locator(".lab-pane--l")).toBeVisible();
    await expect(page.locator(".lab-pane--r")).toBeVisible();
    await expect(page.locator(".lab-split")).toBeVisible();

    // Monaco is lazy; the starter is what proves it arrived with the right buffer.
    await expect(page.locator(".lab-pane--r .view-lines")).toContainText("arr = [5, 2, 8, 1, 9, 3]", {
      timeout: 30_000,
    });

    // A playground has no authored source to protect, so there is no Edit gate.
    await expect(page.locator(".lab-pane--r .runnable__bar")).not.toContainText("Edit");
    await expect(page.locator(".runnable__run")).toBeEnabled();
  });

  test("the structure picker is fed by the crate's own vocabulary", async ({ page }) => {
    await page.goto(LAB);
    const picker = page.locator(".vlab__select");
    // Populated only once the wasm has booted and installed the panel provider.
    await expect(picker.locator("option")).toHaveCount(17, { timeout: 30_000 });
    await expect(picker).toHaveValue("array");
    await expect(picker.locator("option", { hasText: "union-find" })).toHaveCount(1);
  });

  test("the canvas states what to do before anything is traced", async ({ page }) => {
    await page.goto(LAB);
    await expect(page.locator(".viz-panel__empty")).toContainText("Nothing traced yet", {
      timeout: 30_000,
    });
    // The stdin box is the page's, shared by Run and Trace — it exists before any trace does.
    await expect(page.locator(".vlab__stdin-input")).toBeVisible();
  });

  test("everything that reads the run sits under the editor, not under the canvas", async ({ page }) => {
    await page.goto(LAB);
    // The console is the wasm's SECOND mount. Its presence in the right pane is what proves the
    // page asked for it — an untraced console renders nothing, so only the host is assertable.
    const host = page.locator(".lab-pane--r [data-vizlab-console]");
    await expect(host).toHaveCount(1);
    // Order within the pane: editor, then console, then stdin. A reader stepping through a trace
    // reads down from the line they are on.
    const order = await page.locator(".lab-pane--r > *").evaluateAll((nodes) =>
      nodes.map((node) => node.className),
    );
    expect(order).toEqual(["vlab__bench", "vlab__console", "vlab__stdin"]);
    await expect(page.locator(".lab-pane--l [data-vizlab-console]")).toHaveCount(0);
  });

  test("the d2 export refuses to copy a figure that does not exist yet", async ({ page }) => {
    await page.goto(LAB);
    await expect(page.locator(".vlab__select option")).toHaveCount(17, { timeout: 30_000 });

    await page.locator(".vlab__export-btn").click();
    await expect(page.locator(".vlab__export-menu")).toBeVisible();
    await page.locator(".vlab__export-menu button", { hasText: "Copy this step" }).click();

    // An export with nothing traced must say so rather than putting an empty fence on the
    // clipboard — a silent copy is indistinguishable from a broken button.
    await expect(page.locator(".lab-toast")).toContainText("Trace something first");
  });

  test("what the reader types survives a reload", async ({ page }) => {
    await page.goto(LAB);
    const lines = page.locator(".lab-pane--r .view-lines");
    await expect(lines).toContainText("arr = [5, 2, 8, 1, 9, 3]", { timeout: 30_000 });

    // Typing ALONE, with nothing else on the page changing: the buffer is a ref, so a save that
    // waited for the page to re-render would wait forever and this would come back as the starter.
    await lines.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("\nkept = 42");
    await page.waitForTimeout(1_200); // past the 800ms draft debounce

    await page.reload();
    await expect(page.locator(".lab-pane--r .view-lines")).toContainText("kept = 42", { timeout: 30_000 });
  });

  test("one output at a time, arriving with the step in whichever lens is on screen", async ({ page }) => {
    // A canned run: `arr` is made, sorted, printed. Nothing is printed until the last step, and the
    // structure lens merges the last two (one line, one drawing), so the lenses count 3 and 4.
    const at = (line: number, items: number[] | null, out: number, event = "line") => ({
      line,
      event,
      out,
      frames: [{ fn: "<module>", locals: items == null ? {} : { arr: { ref: "o1" } } }],
      heap: items == null ? {} : { o1: { type: "list", items } },
    });
    const trace = {
      lang: "python",
      truncated: false,
      steps: [at(1, null, 0), at(2, [9, 3], 0), at(7, [3, 9], 0), at(7, [3, 9], 7, "return")],
    };
    await page.route("**/api/run", async (route) => {
      const traced = (route.request().postDataJSON() as { source: string }).source.includes("SYNAPSE_HEAP");
      const heap = `__SYNAPSE_HEAP_BEGIN__${JSON.stringify(trace)}__SYNAPSE_HEAP_END__`;
      await route.fulfill({
        json: { status: "Accepted", stdout: `[3, 9]\n${traced ? heap : ""}`, stderr: "", compileOutput: "" },
      });
    });
    await page.goto(LAB);
    await expect(page.locator(".vlab__select option")).toHaveCount(17, { timeout: 30_000 });
    const ran = page.locator(".runnable__out");
    const stepped = page.locator(".viz-console__output");
    const position = page.locator(".transport__label");

    await page.locator(".runnable__run").click();
    await expect(ran).toContainText("[3, 9]");

    // Tracing puts the Run's answer away: beside a story that has not reached it, it is a spoiler.
    await page.locator(".vlab__trace").click();
    await expect(stepped).toContainText("(nothing printed yet)");
    await expect(ran).toBeHidden();
    await expect(position).toHaveText("1 / 3");

    await page.keyboard.press("ArrowRight");
    await expect(position).toHaveText("2 / 3");
    await expect(stepped).toContainText("(nothing printed yet)");

    // The other lens opens at the same moment, and the keys now drive it.
    await page.locator(".viz-lens__tab", { hasText: "Frames & objects" }).click();
    await expect(position).toHaveText("2 / 4");
    await page.keyboard.press("ArrowRight");
    await expect(position).toHaveText("3 / 4");
    await expect(stepped).toContainText("(nothing printed yet)");
    await page.keyboard.press("ArrowRight");
    await expect(stepped).toContainText("[3, 9]");

    await page.locator(".viz-lens__tab", { hasText: "Structure" }).click();
    await expect(position).toHaveText("3 / 3");
    await expect(stepped).toContainText("[3, 9]");

    await page.locator(".runnable__run").click();
    await expect(ran).toBeVisible();
    await expect(stepped).toBeHidden();
  });
});

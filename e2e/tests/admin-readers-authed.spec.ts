import { expect, test } from "./fixtures";

/**
 * `/admin` → Content repositories → Readers. The panel opens below the whole table, so with a
 * screenful of repositories it used to open out of view and the button looked dead.
 *
 * The session is real; the admin flag and the registry are stubbed, so the spec needs no admin
 * account and writes nothing. Like every `-authed` spec it is manual: CI has no Keycloak.
 */
const READER = process.env.E2E_KC_USER ?? "tester";
const READER_PASS = process.env.E2E_KC_PASS ?? "tester";

const source = (id: string, order: number, visibility: string) => ({
  id,
  repo: `ani2fun/${id}`,
  branch: "main",
  grouping: "",
  order,
  enabled: true,
  visibility,
  lastSha: "0123456789abcdef0123456789abcdef01234567",
  lastSyncedAt: "2026-12-15T10:06:00Z",
  lastError: null,
});

test.describe("admin — a private repository's reader list", () => {
  test.skip(
    !process.env.E2E_AUTH,
    "set E2E_AUTH=1 with Keycloak up and E2E_BASE_URL a realm-allowlisted origin (e.g. http://localhost:5373)",
  );

  test("Readers brings the list into view, ready for a name", async ({ page }) => {
    await page.route("**/api/me", async (route) => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      return route.fulfill({ response, json: { ...(await response.json()), admin: true } });
    });
    for (const list of ["allowlist", "content-editors", "listeners", "content-warnings"])
      await page.route(`**/api/admin/${list}`, (route) => route.fulfill({ json: [] }));
    await page.route("**/api/admin/content-sources", (route) =>
      route.fulfill({
        json: [
          source("secret-guide", 1, "private"),
          ...Array.from({ length: 12 }, (_, i) => source(`public-guide-${i}`, i + 2, "public")),
        ],
      }),
    );
    await page.route("**/api/admin/content-sources/secret-guide/readers", (route) => route.fulfill({ json: [] }));

    await page.goto("/");
    await page.locator(".account-chip__signin").click();
    await page.locator("#username").fill(READER);
    await page.locator("#password").fill(READER_PASS);
    await page.locator("#kc-login").click();
    await expect(page.locator(".account-chip__user")).toHaveText(`@${READER}`, { timeout: 30_000 });

    await page.goto("/admin");
    await page.getByRole("button", { name: "Readers" }).click();

    const heading = page.getByRole("heading", { name: /Readers of ani2fun\/secret-guide/ });
    await expect(heading).toBeInViewport({ ratio: 1 });
    const name = page.getByPlaceholder("username (their sign-in name)");
    await expect(name).toBeInViewport({ ratio: 1 });
    await expect(name).toBeFocused();
  });
});

import { expect, test } from "@playwright/test";

test("the landing page tells its story in drawings and one photograph of Lagos at night", async ({
  page,
}) => {
  await page.goto("/");
  // The only photograph is Third Mainland Bridge, credited as its licence asks.
  await expect(page.locator("main img")).toHaveCount(1);
  await expect(page.locator("main img")).toHaveAttribute("alt", /Third Mainland Bridge/);
  await expect(page.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  await expect(page.getByRole("img", { name: /globe of dots over Nigeria/ })).toBeVisible();
  // Log in goes to the workspace; the sign-in page sends people back there.
  await expect(page.getByRole("link", { name: "Log in", exact: true }).first()).toHaveAttribute(
    "href",
    "/app",
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Give it the authority. Go to bed." }),
  ).toBeVisible();
  // The header links to real pages, not to anchors on this one.
  for (const path of ["/product", "/developers", "/pricing", "/security"]) {
    await expect(page.locator(`header a[href="${path}"]`).first()).toBeVisible();
  }
});

test("every page the header and footer link to exists", async ({ request }) => {
  for (const path of [
    "/product",
    "/developers",
    "/pricing",
    "/security",
    "/about",
    "/contact",
    "/terms",
    "/privacy",
    "/status",
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
  }
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("nothing plays by itself, and every scene shows in full", async ({ page }) => {
    await page.goto("/");
    // The globe draws one still frame instead of moving.
    await expect(page.locator(".dot-globe-canvas")).toHaveAttribute("data-motion", "still");
    const how = page.locator("#how");
    await how.scrollIntoViewIfNeeded();
    // The first business shows every payment at once, ending with its summary.
    await expect(how.getByRole("tab", { selected: true })).toContainText("restaurant");
    await expect(how.locator(".feed-row--blocked")).toHaveCount(1);
    await expect(how.locator(".player-summary")).toContainText("₦195,000");
    // It stays on that business until someone picks another.
    await page.waitForTimeout(2000);
    await expect(how.getByRole("tab", { selected: true })).toContainText("restaurant");
    await how.getByRole("tab").nth(1).click();
    await expect(how.getByRole("tab", { selected: true })).not.toContainText("restaurant");
  });
});

test("no page can be framed by another site (clickjacking)", async ({ request }) => {
  for (const path of ["/", "/sign-in"]) {
    const res = await request.get(path);
    expect(res.headers()["x-frame-options"]).toBe("DENY");
    expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
});

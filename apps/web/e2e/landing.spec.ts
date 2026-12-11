import { expect, test } from "@playwright/test";

test("the landing page tells its story in SVG, with no photographs", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main img")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /comes to rest on Lagos/ })).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Give your agents the authority to spend. Keep the authority to say why.",
    }),
  ).toBeVisible();
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("every illustration shows its last frame", async ({ page }) => {
    await page.goto("/");
    // The globe never turns: it stays on the resting frame the server drew.
    await expect(page.locator(".globe")).toHaveAttribute("data-phase", "rest");
    const failover = page.locator(".failover");
    await failover.scrollIntoViewIfNeeded();
    await expect(failover).toHaveAttribute("data-playing", "true");
    await expect(failover.locator(".failover-receipt")).toHaveCSS("opacity", "1");
    await expect(failover.locator(".switch")).not.toHaveCSS("transform", "none");
  });
});

test("no page can be framed by another site (clickjacking)", async ({ request }) => {
  for (const path of ["/", "/sign-in"]) {
    const res = await request.get(path);
    expect(res.headers()["x-frame-options"]).toBe("DENY");
    expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
});

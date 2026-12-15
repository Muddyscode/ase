import { expect, test } from "@playwright/test";

test("the landing page tells its story in drawings, with no photographs", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main img")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /globe of dots over Lagos/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Log in", exact: true }).first()).toHaveAttribute(
    "href",
    "/sign-in",
  );
  await expect(
    page.getByRole("heading", {
      name: "Give your agents the authority to spend. Keep the authority to say why.",
    }),
  ).toBeVisible();
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("nothing plays by itself, and every scene shows its last frame", async ({ page }) => {
    await page.goto("/");
    // The globe draws one still frame instead of turning.
    await expect(page.locator(".dot-globe-canvas")).toHaveAttribute("data-motion", "still");
    const film = page.locator("#how");
    await film.scrollIntoViewIfNeeded();
    await expect(film.locator(".m-granted")).toHaveCSS("opacity", "1");
    // The walkthrough stays on its first chapter until someone picks another.
    await page.waitForTimeout(1500);
    await expect(film.locator(".film-chapter[data-active]")).toContainText("Grant a mandate once");
    await film.getByRole("button", { name: /Every payment explains itself/ }).click();
    await expect(film.locator(".verify")).toHaveCSS("opacity", "1");
  });
});

test("no page can be framed by another site (clickjacking)", async ({ request }) => {
  for (const path of ["/", "/sign-in"]) {
    const res = await request.get(path);
    expect(res.headers()["x-frame-options"]).toBe("DENY");
    expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
});

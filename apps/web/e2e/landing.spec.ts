import { expect, test } from "@playwright/test";

test("the landing page tells its story in drawings, with no photographs", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main img")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /Third Mainland Bridge/ })).toBeAttached();
  // The nav is frosted: the build must keep the unprefixed property.
  await expect(page.locator(".nav-bar")).toHaveCSS("backdrop-filter", /blur\(16px\)/);
  // The way in is there on a phone too.
  await expect(page.locator("header").getByRole("link", { name: /Get.*access/ })).toBeVisible();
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

test("the sitemap lists real pages, and the site has an icon and a share picture", async ({
  page,
  request,
}) => {
  const map = await (await request.get("/sitemap.xml")).text();
  const paths = [...map.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1] ?? "").pathname);
  expect(paths.length).toBeGreaterThan(5);
  for (const path of paths) expect((await request.get(path)).status(), path).toBe(200);
  expect(await (await request.get("/robots.txt")).text()).toContain("Disallow: /app");
  await page.goto("/");
  for (const selector of ['link[rel="icon"]', 'meta[property="og:image"]']) {
    const el = page.locator(selector).first();
    const url = (await el.getAttribute("href")) ?? (await el.getAttribute("content")) ?? "";
    const { pathname, search } = new URL(url, page.url());
    expect((await request.get(`${pathname}${search}`)).status(), selector).toBe(200);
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

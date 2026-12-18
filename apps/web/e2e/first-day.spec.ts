import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * The first day home (screen 63, unit 52). "First light" finished onboarding
 * as a household but has no key, payee, limits or payment yet, so its owner
 * gets the steps instead of the usual home. Ledgerline, which has payments,
 * keeps its home (home.spec.ts).
 */

interface Seeded {
  readonly firstDayOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("before the first payment, the owner sees what is left to do", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().firstDayOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");

  await expect(
    page.getByRole("heading", { level: 1, name: "A few things before the first payment." }),
  ).toBeVisible();
  await expect(page.getByText("First light · first day")).toBeVisible();
  await expect(page.getByRole("img", { name: "0 of 3 steps done" })).toBeVisible();

  const steps = page.getByRole("list", { name: "Before the first payment" }).getByRole("listitem");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toContainText("Make a key for your agent");
  await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
  await expect(steps.nth(0).getByRole("link", { name: "Make a key" })).toHaveAttribute(
    "href",
    "/app/developers",
  );
  await expect(steps.nth(1).getByRole("link", { name: "Add a payee" })).toHaveAttribute(
    "href",
    "/app/payees",
  );
  await expect(steps.nth(2).getByRole("link", { name: "Set limits" })).toHaveAttribute(
    "href",
    "/app/mandates",
  );
  // A household may have no one else, so inviting is optional and not counted.
  await expect(steps.nth(3)).toContainText("Optional");
  await expect(page.getByRole("heading", { name: "Then ask your agent to pay" })).toBeVisible();
});

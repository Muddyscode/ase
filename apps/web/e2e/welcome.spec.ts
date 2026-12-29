import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * The welcome (screen 19), then onboarding, screens 39 to 45, as far as the last step. The
 * shared workspace never presses Finish setup, so the other specs see the
 * state they expect; a workspace of its own goes all the way.
 */

interface Seeded {
  readonly userId: string;
  readonly ownerId: string;
  readonly newcomerOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("the owner picks who Àṣẹ works for, and the answers survive a reload", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().ownerId), url: E2E.webUrl }]);
  await page.goto("/welcome");

  // Screen 19 first: the welcome names the five steps ahead.
  await expect(page.getByRole("heading", { name: "Welcome to Àṣẹ" })).toBeVisible();
  await expect(page.getByRole("list").filter({ hasText: "Who approves payments" })).toBeVisible();
  await expect(
    page.getByRole("list").filter({ hasText: "Who approves payments" }).getByRole("listitem"),
  ).toHaveCount(5);
  await page.getByRole("button", { name: "Set up your workspace" }).click();

  await expect(page.getByRole("heading", { name: "Who is Àṣẹ working for?" })).toBeVisible();
  const go = page.getByRole("button", { name: "Continue" });
  await expect(go).toBeDisabled();

  await page.locator("label.wl-big-choice", { hasText: "A founder" }).click();
  await expect(page.getByRole("radio", { name: /A founder/ })).toBeChecked();
  await go.click();

  await expect(page.getByRole("heading", { name: "Tell us about the company" })).toBeVisible();

  // Continue with nothing filled in: the problems show inline, by the field.
  await go.click();
  await expect(page.getByRole("alert").first()).toBeVisible();

  await page.getByLabel("Company name").fill("Ìlú Labs");
  const preview = page.getByRole("complementary", { name: "Your workspace so far" });
  await expect(preview.getByText("Ìlú Labs")).toBeVisible();

  // Coming back mid-way skips the welcome.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tell us about the company" })).toBeVisible();
  await expect(page.getByLabel("Company name")).toHaveValue("Ìlú Labs");

  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "Who is Àṣẹ working for?" })).toBeVisible();
});

test("a new owner is sent to setup, and the limits typed become the agent's rules", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().newcomerOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("button", { name: "Set up your workspace" }).click();
  await page.locator("label.wl-big-choice", { hasText: "A business" }).click();
  const go = page.getByRole("button", { name: "Continue" });
  await go.click();

  await page.getByLabel("Business name").fill("Bola Kitchens");
  await page.getByLabel("Industry").fill("Restaurants");
  await page.locator("#q-payers label", { hasText: "One" }).click();
  await page.locator("#q-suppliers label", { hasText: "Under 10" }).click();
  await page.locator("#q-spendBand label", { hasText: "Under ₦1 million" }).click();
  await go.click();

  // What the business pays for is already picked.
  await expect(page.getByRole("checkbox", { name: "Suppliers" })).toBeChecked();
  await go.click();

  await page.locator("label.wl-big-choice", { hasText: "Pay within my limits" }).click();
  await page.getByLabel("Most for one payment").fill("40000");
  await page.getByLabel("Daily cap").fill("150000");
  await page.getByLabel(/Quiet hours/).fill("late");
  await go.click();
  await expect(page.getByText("Write two times, like 22:00 to 07:00.")).toBeVisible();
  await page.getByLabel(/Quiet hours/).fill("23:00 to 05:00");
  await go.click();

  await page.getByLabel(/Approvers decide above/).fill("25000");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { name: "Your workspace is ready" })).toBeVisible();
  await expect(page.getByText(/^Your limits are on\./)).toBeVisible();

  await page.goto("/app/rules");
  await expect(
    page.getByText("₦150,000.00 each day · up to ₦40,000.00 a payment · asks above ₦25,000.00"),
  ).toBeVisible();

  // A sandbox's practice money can be filled back up; a second press adds nothing.
  await page.goto("/app/settings");
  const refill = page.getByRole("button", { name: "Refill the sandbox" });
  await refill.click();
  await expect(page.getByRole("status")).toContainText("The balance is");
  await refill.click();
  await expect(page.getByRole("status")).toContainText("Nothing to add.");
});

test("an approver who opens onboarding goes to the dashboard", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/app(?:\/[^?]*)?$/);
});

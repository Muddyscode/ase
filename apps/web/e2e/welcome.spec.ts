import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * The welcome (screen 19), then onboarding, screens 39 to 45, as far as the last step. It never presses
 * Finish setup, so the seeded workspace stays not set up and the other specs
 * see the state they expect.
 */

interface Seeded {
  readonly userId: string;
  readonly ownerId: string;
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

test("an approver who opens onboarding goes to the dashboard", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/app(?:\/[^?]*)?$/);
});

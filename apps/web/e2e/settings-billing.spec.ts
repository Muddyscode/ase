import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Settings (screen 31) and plan and invoices (screen 51), unit 42. The e2e
 * server gives a third workspace, "Settings trial", that nobody has set up,
 * so renaming it and choosing who it's for touch no other test.
 */

interface Seeded {
  readonly userId: string;
  readonly settingsOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner renames the workspace and chooses who it's for", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().settingsOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();

  const name = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save the name" }) });
  await name.getByLabel("Workspace name").fill("  Settings   trial two ");
  await name.getByRole("button", { name: "Save the name" }).click();
  await expect(page.getByRole("status")).toContainText("Renamed to Settings trial two.");

  const audience = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save who it's for" }) });
  await audience.getByRole("radio", { name: /^A founder/ }).check();
  await audience.getByRole("button", { name: "Save who it's for" }).click();
  await expect(page.locator(".st-facts").first()).toContainText("A founder");
});

test("an empty name is pointed out and nothing is saved", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().settingsOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/settings");
  const name = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save the name" }) });
  await name.getByLabel("Workspace name").fill("   ");
  await name.getByRole("button", { name: "Save the name" }).click();
  await expect(name.getByLabel("Workspace name")).toHaveAttribute("aria-invalid", "true");
  await expect(name.getByRole("alert")).toContainText("1 to 80 characters");
});

test("an owner sees the plan and that there are no invoices yet", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().settingsOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/settings");
  await page.getByRole("link", { name: /Plan and invoices/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Plan and invoices" })).toBeVisible();
  await expect(page.getByText("Each month")).toBeVisible();
  await expect(page.getByText("No invoices yet.")).toBeVisible();
});

test("an approver reads settings but can't change the workspace or see invoices", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/settings");
  await expect(page.getByText("Only owners change the workspace.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save the name" })).toHaveCount(0);
  await expect(page.getByText("You approve up to")).toBeVisible();
  await expect(page.getByRole("link", { name: /Plan and invoices/ })).toHaveCount(0);

  await page.goto("/app/billing");
  await expect(
    page.getByText("Owners and finance viewers see the plan and invoices."),
  ).toBeVisible();
});

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Rules (unit 41): the ladder (screen 50) and each agent's rule set
 * (screens 25, 26). Changes are made in Ledgerline, so the E2E workspace's
 * held payments keep the rules they were held under.
 */

interface Seeded {
  readonly userId: string;
  readonly founderOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner raises the ladder and it saves as a new version", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/rules");
  await expect(page.getByRole("heading", { name: "Who says yes, and when." })).toBeVisible();

  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save the ladder" }) });
  await form.getByLabel("One approver decides up to").fill("6,000,000");
  await form.getByRole("button", { name: "Save the ladder" }).click();

  await expect(page.getByRole("status")).toContainText("Saved as version");
  await expect(page.locator(".rl-ladder")).toContainText("Above ₦6,000,000.00");
});

test("a hold outside 24 to 168 hours is pointed out on its field", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/rules");

  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save the ladder" }) });
  await form.getByLabel("Hold new bank details for").fill("12");
  await form.getByRole("button", { name: "Save the ladder" }).click();

  await expect(form.getByLabel("Hold new bank details for")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(form.getByRole("alert")).toContainText("24 to 168 hours");
});

test("an owner changes an agent's rules and the old version stays", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/rules");
  await page.getByRole("link").filter({ hasText: "Rider payouts" }).click();
  await expect(page.getByRole("heading", { name: "Ops agent" })).toBeVisible();

  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save a new version" }) });
  await form.getByLabel("What the agent is for").fill("Rider payouts and fuel");
  await form.getByRole("button", { name: "Save a new version" }).click();

  await expect(page.getByRole("status")).toContainText("Saved as version");
  await expect(page.getByRole("heading", { name: /\d+ versions/ })).toBeVisible();
  await expect(page.locator(".lede")).toContainText("Rider payouts and fuel.");
});

test("a person-approves amount above the payment cap is refused", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/rules");
  await page.getByRole("link").filter({ hasText: "Cloud and AI tools" }).click();

  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save a new version" }) });
  await form.getByLabel("A person approves above").fill("999");
  await form.getByRole("button", { name: "Save a new version" }).click();

  await expect(form.getByLabel("A person approves above")).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("A person approves above")).toHaveValue("999");
});

test("an approver reads the rules but can't change them", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/rules");
  await expect(page.locator(".rl-ladder")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save the ladder" })).toHaveCount(0);

  await page.getByRole("link").filter({ hasText: "Keep our infrastructure paid" }).click();
  await expect(page.getByText("Only owners change an agent's rules.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save a new version" })).toHaveCount(0);
});

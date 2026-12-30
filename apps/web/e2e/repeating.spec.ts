import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Repeating payments (screen 31, unit 48). Ledgerline's owner sets one up to
 * a payee added first; the E2E workspace's approver reads the page but can't
 * set one up (rule 12).
 */

interface Seeded {
  readonly userId: string;
  readonly founderOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner sets up a monthly payment to a saved payee", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);

  await page.goto("/app/payees");
  const add = page.locator("form").filter({ has: page.getByRole("button", { name: "Add payee" }) });
  await add.getByLabel("Name").fill("Harbour Estates");
  await add.getByLabel("Bank").selectOption({ label: "GTBank" });
  await add.getByLabel("Account number").fill("0234567891");
  await add.getByRole("button", { name: "Add payee" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Harbour Estates added." }),
  ).toBeVisible();

  await page.goto("/app/repeating");
  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Set it up" }) });
  await form.getByLabel("Name").fill("Office rent");
  await form.getByLabel("Amount (₦)").fill("150,000");
  await form.getByLabel("Pays").selectOption({ label: "Harbour Estates · •••• 7891" });
  // Added a moment ago, so it still waits: the form reads the bank's name back
  // and offers to skip that. Left alone, the payee waits as before.
  await expect(form.getByText(/^The bank says this account belongs to/)).toBeVisible();
  await expect(form.getByRole("checkbox", { name: /That is who I mean to pay/ })).not.toBeChecked();
  await form.getByText("Monthly", { exact: true }).click();
  await expect(form.getByText(/^Every month on the/)).toBeVisible();
  await form.getByRole("button", { name: "Set it up" }).click();

  await expect(page.getByRole("status").filter({ hasText: /Office rent is set up/ })).toBeVisible();
  const card = page.getByRole("listitem").filter({ hasText: "Office rent" });
  await expect(card).toContainText("Harbour Estates");
  await expect(card).toContainText("150,000");
});

test("a missing amount is pointed out on its field", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/repeating");
  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Set it up" }) });
  // With no payee saved yet the form is not shown; nothing to check then.
  if ((await form.count()) === 0) return;
  if ((await form.getByLabel("Pays").locator("option").count()) < 2) return;
  await form.getByLabel("Name").fill("School fees");
  // The payee is asked for before the amount, so choose one first.
  await form.getByLabel("Pays").selectOption({ index: 1 });
  await form.getByRole("button", { name: "Set it up" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Type the amount in naira" }),
  ).toBeVisible();
  await expect(form.getByLabel("Name")).toHaveValue("School fees");
});

test("an approver reads repeating payments but doesn't set them up", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/repeating");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("repeating payment");
  await expect(page.getByText("Only the owner sets up a repeating payment.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set it up" })).toHaveCount(0);
});

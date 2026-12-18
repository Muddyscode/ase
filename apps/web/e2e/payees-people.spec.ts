import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Payees and people (unit 40). The e2e API's bank check names every account
 * "SANDBOX ACCOUNT". Ledgerline's owner manages; the E2E workspace's
 * approver may not manage payees (rule 5).
 */

interface Seeded {
  readonly userId: string;
  readonly founderOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner adds a payee and sees the bank's name for the account", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/payees");

  const add = page.locator("form").filter({ has: page.getByRole("button", { name: "Add payee" }) });
  await add.getByLabel("Name").fill("Adaeze Prints");
  await add.getByLabel("Bank").selectOption({ label: "GTBank" });
  await add.getByLabel("Account number").fill("0123 456 789");
  await add.getByRole("button", { name: "Add payee" }).click();

  const saved = page.getByRole("status").filter({ hasText: "Adaeze Prints added." });
  await expect(saved).toContainText("SANDBOX ACCOUNT");
  const card = page.getByRole("listitem").filter({ hasText: "Adaeze Prints" });
  await expect(card).toContainText("•••• 6789");
  await expect(card).toContainText("GTBank");
});

test("a bad account number is pointed out on its field", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/payees");

  const add = page.locator("form").filter({ has: page.getByRole("button", { name: "Add payee" }) });
  await add.getByLabel("Name").fill("Short Number Ltd");
  await add.getByLabel("Bank").selectOption({ label: "Access Bank" });
  await add.getByLabel("Account number").fill("12345");
  await add.getByRole("button", { name: "Add payee" }).click();

  await expect(add.getByLabel("Account number")).toHaveAttribute("aria-invalid", "true");
  await expect(add.getByLabel("Name")).toHaveValue("Short Number Ltd");
});

test("an approver is told who manages payees", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/payees");
  await expect(page.getByText("Only owners and payers manage payees.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Payees" })).toHaveCount(0);
});

test("an owner makes an invitation link, then revokes it", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/people");
  await expect(page.getByText("You", { exact: true })).toBeVisible();

  const invite = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Make invitation link" }) });
  await invite.getByLabel("Email", { exact: true }).fill("kemi@example.com");
  await invite.getByLabel("Role", { exact: true }).selectOption({ label: "Payer" });
  await invite.getByRole("button", { name: "Make invitation link" }).click();

  const ready = page.getByRole("status").filter({ hasText: "Invitation ready for" });
  await expect(ready).toContainText("kemi@example.com");
  await expect(ready.locator("code")).toContainText("/invite#");

  const revoke = page.getByRole("button", { name: "Revoke the invitation for kemi@example.com" });
  await expect(revoke).toBeVisible();
  await revoke.click();
  await expect(revoke).toHaveCount(0);
});

test("an invitation link opened signed out asks the person to sign in", async ({ page }) => {
  await page.goto(`/invite#${"t".repeat(43)}`);
  await expect(page.getByRole("heading", { name: "You're invited to a workspace" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to accept" })).toHaveAttribute(
    "href",
    "/sign-in?next=/invite",
  );
  // The token leaves the address bar.
  await expect(page).toHaveURL(/\/invite$/);
});

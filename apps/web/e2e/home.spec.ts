import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * The founder's home (screen 46, unit 38). The e2e server seeds a second
 * workspace, Ledgerline, that finished onboarding as a founder; the first
 * workspace is not set up, so its people still get the inbox.
 */

interface Seeded {
  readonly userId: string;
  readonly founderOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("a founder's home shows the month, where things stand and the dollar bills", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");

  await expect(page.getByRole("heading", { level: 1 })).toContainText("paid this month");
  await expect(page.getByText(/^Ledgerline · /)).toBeVisible();
  await expect(
    page.getByRole("img", { name: /waiting for an answer|Nothing in play/ }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Waiting for you" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Dollar bills this month" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Receipts" }).last()).toHaveAttribute(
    "href",
    "/app/receipts",
  );
});

test("a workspace that is not set up still opens on the inbox", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/waiting for you/);
  await expect(page.getByRole("heading", { name: "Dollar bills this month" })).toHaveCount(0);
});

test("a founder types a balance and sees how long it lasts", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");

  await expect(page.getByRole("heading", { name: "Runway" })).toBeVisible();
  await page.getByRole("textbox", { name: "Balance in the bank" }).fill("abc");
  await page.getByRole("button", { name: "Save balance" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "as a number" })).toBeVisible();

  await page.getByRole("textbox", { name: "Balance in the bank" }).fill("1,500,000");
  await page.getByRole("button", { name: "Save balance" }).click();
  await expect(page.getByText(/Balance saved/)).toBeVisible();
  await expect(page.getByText("₦1,500,000.00")).toBeVisible();
  await expect(page.getByText(/^Typed by you on /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Type a new balance" })).toBeVisible();
});

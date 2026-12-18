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

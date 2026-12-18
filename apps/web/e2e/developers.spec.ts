import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Developers (unit 43): keys, a key's detail and webhooks. The e2e API seeds
 * one key request that àṣẹ already approved for the E2E workspace, and its
 * owner has an email, so they can ask for more. Webhook addresses are never
 * resolved there, and nothing is ever called.
 */

interface Seeded {
  readonly userId: string;
  readonly ownerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner asks for a key and sees the request waiting", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().ownerId), url: E2E.webUrl }]);
  await page.goto("/app/developers/keys");

  await page.getByLabel("What will the agent do with it?").fill("Read receipts for the books");
  await page.getByRole("button", { name: "Ask for a key" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Asked." })).toBeVisible();
  const requests = page.getByRole("region", { name: "Requests" });
  const asked = requests.getByRole("listitem").filter({ hasText: "Read receipts for the books" });
  await expect(asked).toContainText("Waiting for àṣẹ");
});

test("an owner makes the approved key, sees it once, then replaces it and stops it", async ({
  page,
  context,
}) => {
  await context.addCookies([{ ...sessionCookie(seeded().ownerId), url: E2E.webUrl }]);
  await page.goto("/app/developers");
  await page.getByRole("link", { name: /approved\. Make the key now/ }).click();

  const ready = page.getByRole("region", { name: "Approved, ready to make" });
  await ready.getByLabel("Which agent holds it?").selectOption({ label: "Infra agent" });
  await ready.getByLabel("One payment, at most").fill("50,000");
  await ready.getByRole("button", { name: "Make the key" }).click();

  const made = page.getByRole("status").filter({ hasText: "Your new key" });
  await expect(made).toContainText("only time it shows");
  await expect(made.locator("code").first()).toHaveText(/^ase_sk_/);

  await page.getByRole("link", { name: "open the key" }).click();
  await expect(page.getByText("Held by Infra agent. In use.")).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: "50,000" })).toBeVisible();

  await page.getByRole("button", { name: "Make a new key" }).click();
  await page.getByRole("button", { name: "Make the new key" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The new key" })).toBeVisible();
  await expect(page.getByText("The old key stopped working just now.")).toBeVisible();

  await page.getByRole("link", { name: "Open the new key" }).click();
  await expect(page.getByText("Held by Infra agent. In use.")).toBeVisible();
  await page.getByRole("button", { name: "Stop this key" }).click();
  await page.getByRole("button", { name: "Stop the key" }).click();
  await expect(page.getByText(/Held by Infra agent\. Stopped/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop this key" })).toHaveCount(0);
});

test("an owner adds a webhook address, sees its secret once, and turns it off", async ({
  page,
  context,
}) => {
  const url = "https://hooks.example.com/ase";
  await context.addCookies([{ ...sessionCookie(seeded().ownerId), url: E2E.webUrl }]);
  await page.goto("/app/developers/webhooks");

  await page.getByRole("textbox", { name: "Address" }).fill(url);
  await page.getByRole("button", { name: "Add the address" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `Signing secret for ${url}` }),
  ).toBeVisible();

  const card = page.getByRole("listitem").filter({ hasText: url });
  await expect(card).toContainText("Every change");
  await expect(card).toContainText("On");
  await expect(card).toContainText("No calls yet.");

  await card.getByRole("button", { name: `Turn off ${url}` }).click();
  await card.getByRole("button", { name: "Turn it off" }).click();
  await expect(card).toContainText("Turned off by a person");
  await expect(card.getByRole("button", { name: `Turn off ${url}` })).toHaveCount(0);
});

test("an approver is told keys belong to owners and developers", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/developers");
  await expect(page.getByText("Only owners and developers work with keys.")).toBeVisible();
});

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

interface Seeded {
  readonly userId: string;
  readonly approveId: string;
  readonly rejectId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("no session: the dashboard sends you to sign in", async ({ page }) => {
  await page.goto("/app");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fapp$/);
  await expect(page.getByRole("heading", { name: "Sign in to approve" })).toBeVisible();
});

test("a forged session: the API refuses it, and the page goes back to sign in", async ({
  page,
  context,
}) => {
  const { userId } = seeded();
  const real = sessionCookie(userId);
  // Same shape, wrong signature: proxy.ts lets it through (it only checks
  // that a session exists), and the API is the one that says no.
  const json = JSON.parse(Buffer.from(real.value.slice(7), "base64url").toString()) as {
    access_token: string;
  };
  json.access_token = `${json.access_token.slice(0, -4)}AAAA`;
  await context.addCookies([
    {
      name: real.name,
      value: `base64-${Buffer.from(JSON.stringify(json)).toString("base64url")}`,
      url: E2E.webUrl,
    },
  ]);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/sign-in\?problem=session$/);
});

test("inbox, tap one, tap two: the seal closes and the intent is approved", async ({
  page,
  context,
}) => {
  const { userId, approveId } = seeded();
  await context.addCookies([{ ...sessionCookie(userId), url: E2E.webUrl }]);

  await page.goto("/app");
  await expect(
    page.getByRole("heading", { name: "2 requests are waiting for you." }),
  ).toBeVisible();

  // Tap one: open the card.
  await page.getByRole("button", { name: /\$150\.00/ }).click();
  await expect(page.getByText("Pay the Vercel invoice for December")).toBeVisible();

  // Tap two: the seal.
  await page.getByRole("button", { name: "Grant àṣẹ for $150.00" }).click();
  await expect(page.getByText("Àṣẹ granted.")).toBeVisible();
  await expect(page.locator(".decision--granted .seal")).toHaveAttribute("data-state", "closed");

  // The list catches up, and the record says approved, by a person.
  await expect(page.getByRole("heading", { name: "1 request is waiting for you." })).toBeVisible();
  await page.goto(`/app/intents/${approveId}`);
  await expect(page.locator(".detail-status")).toHaveText("Approved");
  await expect(page.getByText(/Approved by a person/)).toBeVisible();
});

test("reject needs a reason, and the record keeps it", async ({ page, context }) => {
  const { userId, rejectId } = seeded();
  await context.addCookies([{ ...sessionCookie(userId), url: E2E.webUrl }]);

  await page.goto("/app");
  await page.getByRole("button", { name: /\$125\.00/ }).click();
  await page.getByRole("button", { name: "Reject with a reason" }).click();
  const submit = page.getByRole("button", { name: "Reject", exact: true });
  await expect(submit).toBeDisabled();
  await page.getByLabel("Why not? The agent will read this.").fill("We already have enough seats.");
  await submit.click();
  await expect(page.getByText("Rejected. The agent has been told why.")).toBeVisible();

  await page.goto(`/app/intents/${rejectId}`);
  await expect(page.locator(".detail-status")).toHaveText("Rejected");
  await expect(page.locator(".quote")).toHaveText("We already have enough seats.");
  await expect(page.getByText("Nothing is waiting for you.")).toHaveCount(0);
});

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * The app bar on every /app page (unit 39): the agent's state and the pause
 * dialog (screen 61), Ctrl K search (screen 62) and notifications (screen
 * 60). The e2e server gives Ledgerline's owner one unread notice.
 */

interface Seeded {
  readonly userId: string;
  readonly founderOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner pauses the agent for an hour and resumes it", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");

  await page.getByRole("button", { name: "Agent working" }).click();
  const dialog = page.getByRole("dialog", { name: "Pause the agent" });
  await expect(dialog).toBeVisible();
  await dialog.getByText("For 1 hour").click();
  await dialog.getByRole("button", { name: "Pause the agent" }).click();
  await expect(dialog).toBeHidden();

  const chip = page.getByRole("button", { name: /^Paused until \d\d:\d\d/ });
  await expect(chip).toBeVisible();
  await chip.click();
  const resume = page.getByRole("dialog", { name: "Resume the agent?" });
  await resume.getByRole("button", { name: "Resume now" }).click();
  await expect(page.getByRole("button", { name: "Agent working" })).toBeVisible();
});

test("people who can't pause see the agent's state but no button", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app");
  await expect(page.getByRole("status").filter({ hasText: "Agent working" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Agent working" })).toHaveCount(0);
});

test("Ctrl K opens search and Enter goes to the page", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.keyboard.press("Control+k");
  const box = page.getByRole("combobox", { name: "Search pages, actions and payments" });
  await expect(box).toBeFocused();
  await box.fill("rece");
  await expect(page.getByRole("option", { name: /Receipts/ })).toBeVisible();
  await box.press("Enter");
  await expect(page).toHaveURL(/\/app\/receipts$/);
});

test("the bell counts new notices and the page marks them read", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().founderOwnerId), url: E2E.webUrl }]);
  await page.goto("/app");

  await page.getByRole("link", { name: "Notifications, 1 new" }).click();
  await expect(page).toHaveURL(/\/app\/notifications$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("1 new notice.");
  await expect(page.getByText("Your agent paid 3 bills today")).toBeVisible();

  await page.getByRole("button", { name: "Mark all as read" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're up to date.");
  await expect(page.getByRole("link", { name: "Notifications", exact: true })).toBeVisible();

  const news = page.getByRole("switch", { name: "Product news" });
  await expect(news).toHaveAttribute("aria-checked", "false");
  await news.click();
  await expect(news).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(page.getByRole("switch", { name: "Product news" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

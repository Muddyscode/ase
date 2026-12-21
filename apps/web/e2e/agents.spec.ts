import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Agents (screen 27, unit 50). The settings workspace's owner disconnects its
 * one agent; the E2E workspace's approver reads the list but has no button.
 * Every seeded agent holds one key and has made no requests.
 */

interface Seeded {
  readonly userId: string;
  readonly settingsOwnerId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

test("an owner sees what the agent may use, then disconnects it", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().settingsOwnerId), url: E2E.webUrl }]);
  await page.goto("/app/agents");
  await expect(page.getByRole("heading", { level: 1, name: "1 agent connected." })).toBeVisible();

  const card = page.getByRole("listitem").filter({ hasText: "Ops agent" }).first();
  await expect(card).toContainText("Connected");
  await expect(card).toContainText("No requests in the last 30 days.");
  await expect(card).toContainText("1 live key.");
  const uses = card.getByRole("list", { name: "What it may use" });
  await expect(uses.getByRole("link", { name: /Cloud and AI tools/ })).toBeVisible();
  await expect(uses.getByRole("link", { name: /Rider payouts/ })).toBeVisible();

  await card.getByRole("button", { name: "Disconnect" }).click();
  const confirm = card.getByRole("group", { name: "Disconnect Ops agent" });
  await expect(confirm).toContainText("This can't be undone");
  await confirm.getByRole("button", { name: "Disconnect Ops agent" }).click();
  await expect(card.getByRole("status")).toHaveText("Ops agent is disconnected.");

  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "0 of 1 agents connected." }),
  ).toBeVisible();
  const after = page.getByRole("listitem").filter({ hasText: "Ops agent" }).first();
  await expect(after).toContainText("Disconnected");
  await expect(after).toContainText("No live keys.");
  await expect(after.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
});

test("an approver reads the agents but can't disconnect one", async ({ page, context }) => {
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto("/app/agents");
  await expect(page.getByRole("listitem").filter({ hasText: "Infra agent" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Dashboard" }).getByRole("link", { name: "Agents" }),
  ).toBeVisible();
});

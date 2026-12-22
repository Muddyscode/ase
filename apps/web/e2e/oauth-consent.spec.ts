import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./env";
import { sessionCookie } from "./session";

/**
 * Screen 28 (ADR 0019 (a), unit 62): an app asks to connect an agent, the
 * sandbox's owner sees what it can and can't do, sets its limits, and
 * answers. Both answers send the browser back to the app.
 */

interface Seeded {
  readonly oauthOwnerId: string;
  readonly userId: string;
}

const seeded = (): Seeded => JSON.parse(readFileSync(E2E.stateFile, "utf8")) as Seeded;

/** The app's own address on this computer; nothing listens, so the test answers. */
const CALLBACK = "http://127.0.0.1:3199/callback";

/** What an MCP client does before the person sees anything: register, then authorize. */
async function startConnecting(): Promise<string> {
  const reg = await fetch(`${E2E.apiUrl}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test connector", redirect_uris: [CALLBACK] }),
  });
  expect(reg.status).toBe(201);
  const { client_id } = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "e2e-state",
    resource: `${E2E.apiUrl}/mcp`,
  });
  const res = await fetch(`${E2E.apiUrl}/oauth/authorize?${q.toString()}`, { redirect: "manual" });
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get("location") ?? "");
  expect(to.pathname).toBe("/oauth/consent");
  return to.searchParams.get("request") ?? "";
}

async function catchCallback(page: Page): Promise<() => URL | null> {
  let reached: URL | null = null;
  await page.route(`${CALLBACK}**`, async (route) => {
    reached = new URL(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>Back in the app</p>" });
  });
  return () => reached;
}

test("the owner reads what the app may do, sets limits and allows it", async ({
  page,
  context,
}) => {
  const requestId = await startConnecting();
  await context.addCookies([{ ...sessionCookie(seeded().oauthOwnerId), url: E2E.webUrl }]);
  const reached = await catchCallback(page);
  await page.goto(`/oauth/consent?request=${requestId}`);

  await expect(
    page.getByRole("heading", { level: 1, name: "Test connector wants to pay from Àṣẹ" }),
  ).toBeVisible();
  await expect(page.getByText("127.0.0.1:3199")).toBeVisible();
  await expect(page.getByRole("note")).toContainText("That is this computer");
  const can = page.getByRole("list", { name: "It can", exact: true });
  await expect(can).toContainText("Ask to pay, within the limits below");
  await expect(page.getByRole("list", { name: "It can never" })).toContainText("Approve a payment");
  await expect(page.getByRole("radio", { name: /Sandbox: Ada/ })).toBeChecked();

  // One payment above the month's budget is stopped here, before the API.
  await page.getByLabel("Monthly budget").fill("200");
  await page.getByLabel("Most per payment").fill("250");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "One payment can't be more than the month's budget." }),
  ).toBeVisible();

  await page.getByLabel("Most per payment").fill("40");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connected" })).toBeVisible();
  await expect.poll(() => reached()?.searchParams.get("state") ?? null).toBe("e2e-state");
  expect(reached()?.searchParams.get("code")).toMatch(/^ase_cd_/);

  // The new agent is on the agents screen, named after the app.
  await page.unroute(`${CALLBACK}**`);
  await page.goto("/app/agents");
  await expect(
    page.getByRole("listitem").filter({ hasText: "Test connector" }).first(),
  ).toBeVisible();

  // The request is used: opening it again says so.
  await page.goto(`/oauth/consent?request=${requestId}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "This request is not waiting any more" }),
  ).toBeVisible();
});

test("saying no sends the app back with a refusal and connects nothing", async ({
  page,
  context,
}) => {
  const requestId = await startConnecting();
  await context.addCookies([{ ...sessionCookie(seeded().oauthOwnerId), url: E2E.webUrl }]);
  const reached = await catchCallback(page);
  await page.goto(`/oauth/consent?request=${requestId}`);
  await page.getByRole("button", { name: "Don't allow" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Not connected" })).toBeVisible();
  await expect.poll(() => reached()?.searchParams.get("error") ?? null).toBe("access_denied");
});

test("someone who owns no workspace can only say no", async ({ page, context }) => {
  const requestId = await startConnecting();
  await context.addCookies([{ ...sessionCookie(seeded().userId), url: E2E.webUrl }]);
  await page.goto(`/oauth/consent?request=${requestId}`);
  await expect(page.getByText("You don't own a workspace yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Don't allow" })).toBeEnabled();
});

test("signed out, the person signs in and comes back to the same request", async ({ page }) => {
  const requestId = await startConnecting();
  await page.goto(`/oauth/consent?request=${requestId}`);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toBe(`/oauth/consent?request=${requestId}`);
});

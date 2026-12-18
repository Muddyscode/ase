import { expect, test } from "@playwright/test";

test("an unknown address shows one line and a way home", async ({ page }) => {
  const res = await page.goto("/no-such-page-here");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  await expect(page.getByText("There is nothing at this address.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute(
    "href",
    "/",
  );
});

test("sign-up asks four things and keeps what was typed when one is missing", async ({ page }) => {
  await page.goto("/sign-up?utm_source=LinkedIn");
  await expect(page.getByRole("heading", { name: "Start with Àṣẹ" })).toBeVisible();
  // The first source is kept, cleaned, with the answers.
  await expect(page.locator('input[name="source"]')).toHaveValue("linkedin");

  await page.getByLabel("Your name").fill("Ada Obi");
  await page.getByLabel("Work email").fill("ada@example.com");
  await page.getByRole("radio", { name: "A founder" }).check();
  await page.getByRole("button", { name: "Create my account" }).click();

  await expect(
    page.getByRole("alert").filter({ hasText: "what an agent should pay for" }),
  ).toBeVisible();
  await expect(page.getByLabel("What should an agent pay for?")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Your name")).toHaveValue("Ada Obi");
  await expect(page.getByLabel("Work email")).toHaveValue("ada@example.com");
  await expect(page.getByRole("radio", { name: "A founder" })).toBeChecked();
});

test("sign-in and sign-up point to each other, and the landing page sends new people to sign-up", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute(
    "href",
    "/sign-up",
  );
  await page.goto("/sign-up");
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await page.goto("/");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Get sandbox access" }).first(),
  ).toHaveAttribute("href", "/sign-up");
});

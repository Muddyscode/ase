import { expect, test } from "@playwright/test";

test.describe("request API access (screen 52)", () => {
  test("anyone can ask, and gets a receipt", async ({ page }) => {
    await page.goto("/developers");
    await page.getByRole("link", { name: "Request API access" }).first().click();
    await expect(page).toHaveURL(/\/developers\/request$/);
    await expect(page.getByRole("heading", { name: "Request API access." })).toBeVisible();

    const form = page.locator("form.rq-form");
    await form.getByLabel("Your name").fill("Bisi Ade");
    await form.getByLabel("Work email").fill("bisi@example.com");
    await form.getByLabel("What are you building?").fill("A dispatch agent that pays riders.");
    await form.getByRole("button", { name: "Request API access" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Name the agent or framework" }),
    ).toBeVisible();

    await form.getByLabel("Which agent or framework?").fill("LangGraph");
    await form.getByRole("radio", { name: "1,000 to 10,000" }).check();
    await form.getByLabel("Callback address (optional)").fill("http://bisi.example.com");
    await form.getByRole("button", { name: "Request API access" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "starts with https://" })).toBeVisible();

    await form.getByLabel("Callback address (optional)").fill("https://bisi.example.com/ase");
    await form.getByRole("button", { name: "Request API access" }).click();
    const done = page.getByRole("status").filter({ hasText: "Your request is in." });
    await expect(done).toBeVisible();
    await expect(done).toContainText("bisi@example.com");
  });
});

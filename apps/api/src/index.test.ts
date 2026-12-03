import { describe, expect, it } from "vitest";
import app from "./index.js";

describe("Vercel entry", () => {
  it("serves the health route through the mounted app", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 for an unknown route", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
  });
});

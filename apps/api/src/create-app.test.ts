import { healthResponse } from "@ase/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "./create-app.js";

describe("GET /health", () => {
  it("returns 200 and { ok: true }", async () => {
    const res = await createApp().request("/health");

    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    expect(healthResponse.parse(body)).toEqual({ ok: true });
  });

  it("returns 404 for unknown routes", async () => {
    const res = await createApp().request("/nope");
    expect(res.status).toBe(404);
  });
});

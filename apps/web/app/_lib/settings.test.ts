import { describe, expect, it } from "vitest";
import { IDEMPOTENCY_KEY, readConfig, safeNext, siteOrigin } from "./settings";

describe("safeNext: only paths inside the dashboard", () => {
  it.each([
    [null, "/app"],
    ["/app", "/app"],
    ["/app/intents/1", "/app/intents/1"],
    ["/app?x=1", "/app?x=1"],
    ["/invite", "/invite"],
  ])("%s -> %s", (raw, out) => {
    expect(safeNext(raw)).toBe(out);
  });

  it.each([
    "https://evil.example/app",
    "//evil.example/app",
    "/app//evil.example",
    "/apple",
    "/",
    "/sign-in",
    "/app\\..\\x",
    "javascript:alert(1)",
    "/invite/x",
    "/invite?next=//evil.example",
    "/invited",
  ])("refuses %s", (raw) => {
    expect(safeNext(raw)).toBe("/app");
  });
});

describe("readConfig", () => {
  it("needs all three values, and trims a trailing slash from the API URL", () => {
    expect(readConfig({})).toBeNull();
    expect(
      readConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
        ASE_API_URL: "http://localhost:3001/",
      }),
    ).toEqual({
      supabaseUrl: "https://x.supabase.co",
      supabaseKey: "sb_publishable_x",
      apiUrl: "http://localhost:3001",
    });
  });

  it("reads the names Vercel holds for ase-web, ahead of the NEXT_PUBLIC_ ones", () => {
    expect(
      readConfig({
        SUPABASE_URL: "https://hosted.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_hosted",
        NEXT_PUBLIC_SUPABASE_URL: "https://local.supabase.co",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_local",
        ASE_API_URL: "https://ase-api.vercel.app",
      }),
    ).toEqual({
      supabaseUrl: "https://hosted.supabase.co",
      supabaseKey: "sb_publishable_hosted",
      apiUrl: "https://ase-api.vercel.app",
    });
  });

  it("falls back to the NEXT_PUBLIC_ name when the other is blank", () => {
    expect(
      readConfig({
        SUPABASE_URL: " ",
        NEXT_PUBLIC_SUPABASE_URL: "https://local.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
        ASE_API_URL: "http://localhost:3001",
      })?.supabaseUrl,
    ).toBe("https://local.supabase.co");
  });
});

describe("IDEMPOTENCY_KEY matches the API's rule", () => {
  it("accepts a UUID and refuses short or odd keys", () => {
    expect(IDEMPOTENCY_KEY.test("3f2b8c1e-0000-4000-8000-000000000000")).toBe(true);
    expect(IDEMPOTENCY_KEY.test("short")).toBe(false);
    expect(IDEMPOTENCY_KEY.test("has space in it")).toBe(false);
  });
});

describe("siteOrigin: where a magic link returns to", () => {
  it("prefers ASE_SITE_URL, without a trailing slash", () => {
    expect(siteOrigin("http://evil.example", { ASE_SITE_URL: "https://ase.example/" })).toBe(
      "https://ase.example",
    );
  });

  it("never trusts the request's host in production", () => {
    expect(siteOrigin("https://evil.example", { NODE_ENV: "production" })).toBeNull();
    expect(siteOrigin("http://localhost:3000", { NODE_ENV: "development" })).toBe(
      "http://localhost:3000",
    );
  });
});

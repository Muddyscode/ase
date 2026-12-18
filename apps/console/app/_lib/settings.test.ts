import { describe, expect, it } from "vitest";
import {
  consoleOrigin,
  publicSite,
  readConfig,
  safeNext,
  sessionIdFrom,
  totpCode,
} from "./settings";

describe("readConfig", () => {
  it("needs all three values", () => {
    expect(readConfig({ SUPABASE_URL: "https://x.supabase.co" })).toBeNull();
    expect(
      readConfig({
        SUPABASE_URL: "https://x.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
        ASE_API_URL: "https://api.example.com//",
      }),
    ).toEqual({
      supabaseUrl: "https://x.supabase.co",
      supabaseKey: "sb_publishable_x",
      apiUrl: "https://api.example.com",
    });
  });
});

describe("consoleOrigin", () => {
  it("prefers ASE_CONSOLE_URL and refuses a guessed host in production", () => {
    expect(consoleOrigin("http://localhost:3100", { ASE_CONSOLE_URL: "https://c.example/" })).toBe(
      "https://c.example",
    );
    expect(consoleOrigin("http://localhost:3100", { NODE_ENV: "development" })).toBe(
      "http://localhost:3100",
    );
    expect(consoleOrigin("https://evil.example", { NODE_ENV: "production" })).toBeNull();
  });
});

describe("safeNext", () => {
  it.each([
    [null, "/"],
    ["", "/"],
    ["/requests", "/requests"],
    ["/people?x=1", "/people?x=1"],
    ["https://evil.example", "/"],
    ["//evil.example", "/"],
    ["/\\evil.example", "/"],
    ["/sign-in/code", "/"],
    ["/auth/callback", "/"],
    ["/signing", "/signing"],
  ])("%s goes to %s", (raw, want) => {
    expect(safeNext(raw)).toBe(want);
  });
});

describe("sessionIdFrom", () => {
  it("takes only a uuid", () => {
    expect(sessionIdFrom(undefined)).toBeNull();
    expect(sessionIdFrom("nope")).toBeNull();
    expect(sessionIdFrom("0F8FAD5B-D9CB-469F-A165-70867728950E")).toBe(
      "0f8fad5b-d9cb-469f-a165-70867728950e",
    );
  });
});

describe("totpCode", () => {
  it("takes six digits, spaces allowed", () => {
    expect(totpCode("123 456")).toBe("123456");
    expect(totpCode("12345")).toBeNull();
    expect(totpCode("12345a")).toBeNull();
    expect(totpCode("1234567")).toBeNull();
  });
});

describe("publicSite", () => {
  it("takes only an https origin", () => {
    expect(publicSite({ ASE_SITE_URL: "https://ase.example/" })).toBe("https://ase.example");
    expect(publicSite({ ASE_SITE_URL: "https://ase.example/a/b" })).toBe("https://ase.example");
    expect(publicSite({})).toBeNull();
    expect(publicSite({ ASE_SITE_URL: "  " })).toBeNull();
    expect(publicSite({ ASE_SITE_URL: "http://ase.example" })).toBeNull();
    expect(publicSite({ ASE_SITE_URL: "javascript:alert(1)" })).toBeNull();
    expect(publicSite({ ASE_SITE_URL: "https://u:p@ase.example" })).toBeNull();
    expect(publicSite({ ASE_SITE_URL: "not a url" })).toBeNull();
  });
});

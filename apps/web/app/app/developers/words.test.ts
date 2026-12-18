import { describe, expect, it } from "vitest";
import { cleanUrl, isEvent, isScope, managesWebhooks, seesKeys } from "./words";

describe("developer words", () => {
  it("keeps only public https addresses with a host name", () => {
    expect(cleanUrl("  https://hooks.example.com/ase ")).toBe("https://hooks.example.com/ase");
    expect(cleanUrl("http://hooks.example.com")).toBeNull();
    expect(cleanUrl("https://localhost/x")).toBeNull();
    expect(cleanUrl("not a url")).toBeNull();
    expect(cleanUrl("")).toBeNull();
  });

  it("knows the scopes and events the API knows", () => {
    expect(isScope("receipts:read")).toBe(true);
    expect(isScope("payees:create")).toBe(false);
    expect(isEvent("intent.settled")).toBe(true);
    expect(isEvent("intent.paid")).toBe(false);
  });

  it("lets owners and developers see keys, and developers manage webhooks only in a sandbox", () => {
    expect(seesKeys("owner")).toBe(true);
    expect(seesKeys("developer")).toBe(true);
    expect(seesKeys("approver")).toBe(false);
    expect(managesWebhooks("owner", "live")).toBe(true);
    expect(managesWebhooks("developer", "live")).toBe(false);
    expect(managesWebhooks("developer", "sandbox")).toBe(true);
    expect(managesWebhooks("finance_viewer", "sandbox")).toBe(false);
  });
});

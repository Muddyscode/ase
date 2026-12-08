import { describe, expect, it } from "vitest";
import { instant } from "../time/instant";
import {
  authoriseCharge,
  type CardForAuthorisation,
  type ChargeRequest,
} from "./card-authorisation";

const NOW = instant(1_800_000_000_000);
const card: CardForAuthorisation = {
  status: "active",
  kind: "single_use",
  merchant: "vercel.com",
  limitMinor: 2_000n,
  expiresAt: instant(NOW + 30 * 60_000),
};
const charge: ChargeRequest = { merchant: "vercel.com", amountMinor: 2_000n, currency: "USD" };
const ctx = { now: NOW, priorApprovals: 0, mandateRevoked: false };

describe("authoriseCharge", () => {
  it("approves the exact merchant at or under the limit, once", () => {
    expect(authoriseCharge(card, charge, ctx)).toEqual({ outcome: "approve" });
    expect(authoriseCharge(card, { ...charge, merchant: "Vercel.com." }, ctx).outcome).toBe(
      "approve",
    );
    expect(authoriseCharge(card, { ...charge, amountMinor: 1n }, ctx).outcome).toBe("approve");
  });

  it.each([
    ["a frozen card", { ...card, status: "frozen" as const }, charge, ctx, "card_not_active"],
    ["a closed card", { ...card, status: "closed" as const }, charge, ctx, "card_not_active"],
    ["after expiry", card, charge, { ...ctx, now: instant(card.expiresAt + 1) }, "card_expired"],
    ["a revoked mandate", card, charge, { ...ctx, mandateRevoked: true }, "mandate_revoked"],
    [
      "a recurring card",
      { ...card, kind: "recurring" as const },
      charge,
      ctx,
      "recurring_not_supported",
    ],
    ["another merchant", card, { ...charge, merchant: "evil.com" }, ctx, "wrong_merchant"],
    [
      "a lookalike merchant",
      card,
      { ...charge, merchant: "vercel.com.evil.com" },
      ctx,
      "wrong_merchant",
    ],
    ["one cent over", card, { ...charge, amountMinor: 2_001n }, ctx, "over_limit"],
    ["zero", card, { ...charge, amountMinor: 0n }, ctx, "bad_amount"],
    ["naira", card, { ...charge, currency: "NGN" }, ctx, "bad_amount"],
    ["a second charge", card, charge, { ...ctx, priorApprovals: 1 }, "already_used"],
  ])("declines %s", (_name, c, ch, cx, reason) => {
    expect(authoriseCharge(c, ch, cx)).toEqual({ outcome: "decline", reason });
  });
});

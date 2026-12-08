import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Money } from "../money/money";
import {
  UnbalancedPostingError,
  assertPostingBalanced,
  cardIssuedPosting,
  holdPosting,
  payoutPosting,
  releasePosting,
  topUpPosting,
  type Posting,
} from "./funding";

const ngn = (minor: bigint) => Money.of(minor, "NGN");
const usd = (minor: bigint) => Money.of(minor, "USD");

const sumBy = (p: Posting, kind: string, currency: string): bigint =>
  p
    .filter((l) => l.kind === kind && l.amount.currency === currency)
    .reduce((s, l) => s + l.amount.minor, 0n);

describe("execution postings", () => {
  it("funds $20.00 at N1,600 exactly as ADR 0002's example", () => {
    const p = cardIssuedPosting(ngn(3_200_000n), usd(2_000n));
    expect(p.map((l) => [l.kind, l.amount.currency, l.amount.minor])).toEqual([
      ["hold", "NGN", -3_200_000n],
      ["fx_clearing", "NGN", 3_200_000n],
      ["fx_clearing", "USD", -2_000n],
      ["issuer_float", "USD", 2_000n],
    ]);
  });

  it("every posting sums to zero per currency, for any amount", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (kobo, cents) => {
          for (const p of [
            holdPosting(ngn(kobo)),
            releasePosting(ngn(kobo)),
            payoutPosting(ngn(kobo)),
            topUpPosting(ngn(kobo)),
            cardIssuedPosting(ngn(kobo), usd(cents)),
          ]) {
            for (const currency of ["NGN", "USD"]) {
              expect(
                p
                  .filter((l) => l.amount.currency === currency)
                  .reduce((s, l) => s + l.amount.minor, 0n),
              ).toBe(0n);
            }
          }
        },
      ),
    );
  });

  it("hold then release leaves the wallet where it started", () => {
    const x = ngn(500_000n);
    const both = [...holdPosting(x), ...releasePosting(x)];
    expect(sumBy(both, "wallet", "NGN")).toBe(0n);
    expect(sumBy(both, "hold", "NGN")).toBe(0n);
  });

  it("refuses wrong currencies, zero and negatives", () => {
    expect(() => holdPosting(usd(1n))).toThrow(UnbalancedPostingError);
    expect(() => holdPosting(ngn(0n))).toThrow(UnbalancedPostingError);
    expect(() => payoutPosting(ngn(-1n))).toThrow(UnbalancedPostingError);
    expect(() => cardIssuedPosting(ngn(1n), ngn(1n))).toThrow(UnbalancedPostingError);
  });

  it("assertPostingBalanced catches an unbalanced or one-legged posting", () => {
    expect(() => assertPostingBalanced([{ kind: "wallet", amount: ngn(1n) }])).toThrow(
      UnbalancedPostingError,
    );
    expect(() =>
      assertPostingBalanced([
        { kind: "wallet", amount: ngn(-1n) },
        { kind: "hold", amount: ngn(2n) },
      ]),
    ).toThrow(UnbalancedPostingError);
  });
});

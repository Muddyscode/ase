import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sellMinorFor } from "../fx/fx";
import { Money } from "../money/money";
import { UnbalancedPostingError, cardIssuedPosting, holdPosting, type Posting } from "./funding";
import {
  PAYOUT_FEE_RESERVE,
  capturePosting,
  feePosting,
  nairaForCents,
  payoutReversedPosting,
  refundNaira,
  refundPosting,
  voidPosting,
  type CardQuote,
} from "./settlement";

const ngn = (minor: bigint) => Money.of(minor, "NGN");
const usd = (minor: bigint) => Money.of(minor, "USD");

/** N1,600.00 per dollar, as ADR 0002's example. */
const RATE = 160_000_000_000n;
const quoteFor = (cents: bigint, rateMicro = RATE): CardQuote => ({
  sell: ngn(sellMinorFor(cents, rateMicro)),
  buy: usd(cents),
  rateMicro,
});

const sumBy = (postings: readonly Posting[], kind: string, currency: string): bigint =>
  postings
    .flat()
    .filter((l) => l.kind === kind && l.amount.currency === currency)
    .reduce((s, l) => s + l.amount.minor, 0n);

const legs = (p: Posting) => p.map((l) => [l.kind, l.amount.currency, l.amount.minor]);

/** The postings of a card's life up to issue: funding, then conversion. */
const issued = (q: CardQuote): Posting[] => [holdPosting(q.sell), cardIssuedPosting(q.sell, q.buy)];

describe("card settlement postings", () => {
  it("a full capture of $20.00 sends all of it out and nothing back", () => {
    const q = quoteFor(2_000n);
    expect(legs(capturePosting(q, usd(2_000n)))).toEqual([
      ["issuer_float", "USD", -2_000n],
      ["external", "USD", 2_000n],
    ]);
  });

  it("a partial capture returns the unused dollars as naira at the locked rate", () => {
    const q = quoteFor(2_000n); // N32,000.00
    // $15.00 costs N24,000.00 at N1,600; N8,000.00 comes back.
    expect(legs(capturePosting(q, usd(1_500n)))).toEqual([
      ["issuer_float", "USD", -2_000n],
      ["external", "USD", 1_500n],
      ["fx_clearing", "USD", 500n],
      ["fx_clearing", "NGN", -800_000n],
      ["wallet", "NGN", 800_000n],
    ]);
  });

  it("a void returns the whole naira, exactly", () => {
    const q = quoteFor(2_001n, 153_846_153_847n);
    expect(sumBy([voidPosting(q)], "wallet", "NGN")).toBe(q.sell.minor);
  });

  it("refuses a capture above the card's dollars", () => {
    expect(() => capturePosting(quoteFor(2_000n), usd(2_001n))).toThrow(UnbalancedPostingError);
  });

  it("refunds round down, so they never return more than the capture cost", () => {
    const q = quoteFor(333n, 153_846_153_847n);
    expect(refundNaira(q, 1n)).toBeLessThanOrEqual(nairaForCents(q, 1n));
  });

  it("for any quote, capture, and refund: balanced, and the wallet never gets more than it paid", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 9n }), // cents on the card
        fc.bigInt({ min: 1n, max: 10n ** 13n }), // rate_micro
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        (cents, rateMicro, c, r) => {
          const q = quoteFor(cents, rateMicro);
          const captured = (c % cents) + 1n; // 1 .. cents
          const refunded = r % (captured + 1n); // 0 .. captured
          const life: Posting[] = [...issued(q), capturePosting(q, usd(captured))];
          if (refunded > 0n) life.push(refundPosting(q, usd(refunded)));
          // Every posting sums to zero per currency (assertPostingBalanced ran);
          // the wallet paid at least what the captured-minus-refunded dollars cost.
          const walletChange = -sumBy(life, "wallet", "NGN");
          expect(walletChange).toBeGreaterThanOrEqual(0n);
          expect(walletChange).toBeLessThanOrEqual(q.sell.minor);
          // Nothing stays on the card's float, and the hold is empty.
          expect(sumBy(life, "issuer_float", "USD")).toBe(0n);
          expect(sumBy(life, "hold", "NGN")).toBe(0n);
          // The merchant has exactly what was captured less what was refunded.
          expect(sumBy(life, "external", "USD")).toBe(captured - refunded);
          // The business pays exactly what a quote for the captured dollars would have cost.
          if (refunded === 0n) expect(walletChange).toBe(nairaForCents(q, captured));
        },
      ),
    );
  });

  it("issue then void leaves every account where it started", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        fc.bigInt({ min: 1n, max: 10n ** 13n }),
        (cents, rateMicro) => {
          const q = quoteFor(cents, rateMicro);
          const life = [...issued(q), voidPosting(q)];
          for (const kind of ["wallet", "hold", "fx_clearing", "issuer_float", "external"]) {
            for (const currency of ["NGN", "USD"]) expect(sumBy(life, kind, currency)).toBe(0n);
          }
        },
      ),
    );
  });
});

describe("payout fees and reversals", () => {
  it("the observed N35.00 fee: N35.00 to fees, N65.00 back to the wallet", () => {
    expect(legs(feePosting(PAYOUT_FEE_RESERVE, ngn(35_00n)))).toEqual([
      ["hold", "NGN", -100_00n],
      ["fees", "NGN", 35_00n],
      ["wallet", "NGN", 65_00n],
    ]);
  });

  it("no fee releases the whole reserve; a fee above it takes the rest from the wallet", () => {
    expect(legs(feePosting(PAYOUT_FEE_RESERVE, ngn(0n)))).toEqual([
      ["hold", "NGN", -100_00n],
      ["wallet", "NGN", 100_00n],
    ]);
    expect(legs(feePosting(PAYOUT_FEE_RESERVE, ngn(150_00n)))).toEqual([
      ["hold", "NGN", -100_00n],
      ["fees", "NGN", 150_00n],
      ["wallet", "NGN", -50_00n],
    ]);
  });

  it("a reversal returns the amount to the wallet", () => {
    expect(legs(payoutReversedPosting(ngn(25_000_00n)))).toEqual([
      ["external", "NGN", -25_000_00n],
      ["wallet", "NGN", 25_000_00n],
    ]);
  });

  it("refuses a negative fee", () => {
    expect(() => feePosting(PAYOUT_FEE_RESERVE, ngn(-1n))).toThrow(UnbalancedPostingError);
  });
});

/**
 * The `fx_rate` check (ADR 0008, section 2.6). Like the anomaly checks it can
 * only pass or ask for review, never block, so it can never loosen a decision.
 */
import { rateDecimal, type FxQuote, type RateProblem } from "../fx/fx";
import { toDecimalString } from "../money/decimal";
import type { CheckDetails, CheckOutcome } from "./hard-rules";
import type { Outcome } from "./outcome";

export type FxCheckCode = "fx_rate_unavailable" | "fx_rate_moved";

/** Why there is no usable rate: the provider's answer, or none at all. */
export type FxUnavailableReason = RateProblem | "timeout" | "error" | "out_of_range" | "not_quoted";

export type FxCheckInput =
  /** Transfers and bills are in naira. */
  | { readonly kind: "not_needed" }
  /** The hard rules already block. */
  | { readonly kind: "skipped" }
  | { readonly kind: "quoted"; readonly quote: FxQuote }
  | { readonly kind: "unavailable"; readonly reason: FxUnavailableReason }
  | {
      readonly kind: "moved";
      readonly referenceRateMicro: bigint;
      readonly quote: FxQuote;
      readonly toleranceBps: number;
    };

export interface FxRateCheck {
  readonly rule: "fx_rate";
  readonly outcome: CheckOutcome;
  readonly code: FxCheckCode | null;
  readonly message: string;
  readonly details: CheckDetails;
}

const ngn = (q: FxQuote): string => `${toDecimalString(q.sell)} NGN`;

const make = (
  outcome: CheckOutcome,
  code: FxCheckCode | null,
  message: string,
  details: CheckDetails,
): FxRateCheck =>
  Object.freeze({ rule: "fx_rate", outcome, code, message, details: Object.freeze(details) });

export function fxRateCheck(input: FxCheckInput): FxRateCheck {
  switch (input.kind) {
    case "not_needed":
      return make("pass", null, "No exchange needed: this payment is in naira.", {
        needed: false,
      });
    case "skipped":
      return make("pass", null, "Not checked: the hard rules already block this payment.", {
        checked: false,
      });
    case "quoted":
      return make(
        "pass",
        null,
        `At ${rateDecimal(input.quote.rateMicro)} NGN per dollar this costs ${ngn(input.quote)}.`,
        {
          rate_micro: input.quote.rateMicro.toString(),
          sell_minor: input.quote.sell.minor.toString(),
          source: input.quote.source,
        },
      );
    case "unavailable":
      return make(
        "review",
        "fx_rate_unavailable",
        "No usable exchange rate right now, so a person decides.",
        { reason: input.reason },
      );
    case "moved":
      return make(
        "review",
        "fx_rate_moved",
        `The exchange rate moved more than ${input.toleranceBps} basis points since the first quote; it now costs ${ngn(input.quote)}, so a person decides.`,
        {
          reference_rate_micro: input.referenceRateMicro.toString(),
          rate_micro: input.quote.rateMicro.toString(),
          sell_minor: input.quote.sell.minor.toString(),
          tolerance_bps: input.toleranceBps,
        },
      );
  }
}

export const fxOutcome = (check: FxRateCheck): Outcome =>
  check.outcome === "pass" ? "approve" : check.outcome;

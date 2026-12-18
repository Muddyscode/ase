import type { v1 } from "@ase/contracts";
import { formatAmount, formatWhen } from "../../_lib/wire";
import { dayWords, shownTerms, standing } from "../repeating/words";
import { leftUntil, stageOf } from "./format";
import { Row, stageWords } from "./Parts";

/** A payment waiting for this person: what it is for and how long is left. */
export function ApprovalRow({ item, nowMs }: { item: v1.ApprovalItem; nowMs: number }) {
  const step = item.step === 2 ? "Second answer · " : "";
  return (
    <Row
      href={`/app/intents/${item.intentId}`}
      stage="waiting"
      title={item.merchant ?? item.task}
      detail={`${step}${item.agentName} · ${leftUntil(item.expiresAt, nowMs)}`}
      amount={formatAmount(item.amount)}
      {...nairaSub(item)}
    />
  );
}

/** Any payment, with where it stands in words. */
export function PaymentRow({ item }: { item: v1.PaymentItem }) {
  const stage = stageOf(item.status);
  return (
    <Row
      href={`/app/intents/${item.intentId}`}
      stage={stage}
      title={item.merchant ?? item.task}
      detail={`${stageWords(stage)} · ${formatWhen(item.createdAt)}`}
      amount={formatAmount(item.amount)}
      {...nairaSub(item)}
    />
  );
}

/** A person or business this workspace pays, and whether an agent can pay them yet. */
export function PayeeRow({ item, nowMs }: { item: v1.PayeeItem; nowMs: number }) {
  const held = item.holdUntil !== null && Date.parse(item.holdUntil) > nowMs;
  const cooling = Date.parse(item.activeFrom) > nowMs;
  const state = held
    ? `New bank details on hold until ${formatWhen(item.holdUntil ?? "")}`
    : cooling
      ? `Can be paid from ${formatWhen(item.activeFrom)}`
      : "Ready to pay";
  return (
    <Row
      stage={held || cooling ? "waiting" : "paid"}
      title={item.name}
      detail={`Account ending ${item.accountLast4} · ${state}`}
    />
  );
}

/** A repeating payment: when it next pays, or why it doesn't (rule 14). */
export function RepeatingRow({ item }: { item: v1.RepeatingItem }) {
  const terms = shownTerms(item);
  const where = standing(item);
  const stage =
    where.tone === "blocked" ? "attention" : where.tone === "wait" ? "waiting" : "moving";
  const when =
    item.status === "active" && item.next !== null
      ? `Next ${dayWords(item.next.dueOn)}`
      : where.words;
  return (
    <Row
      href="/app/repeating"
      stage={stage}
      title={item.name}
      detail={`${when} · ${item.payee?.name ?? "payee no longer listed"}`}
      {...repeatingMoney(item, terms)}
    />
  );
}

/** What the next date pays; for a bill that varies, its limit underneath (rule 5). */
function repeatingMoney(
  item: v1.RepeatingItem,
  terms: v1.RepeatingTermsWire | null,
): { amount?: string; sub?: string } {
  if (terms === null) return {};
  const amount = formatAmount(
    item.status === "active" && item.next !== null ? item.next.amount : terms.amount,
  );
  return terms.upTo === null ? { amount } : { amount, sub: `up to ${formatAmount(terms.upTo)}` };
}

/** A dollar payment also shows what it is worth in naira, and whether that price is fixed. */
function nairaSub(item: {
  amount: v1.PaymentItem["amount"];
  nairaValue: v1.PaymentItem["nairaValue"];
  priceLocked: boolean;
}): { sub?: string } {
  if (item.amount.currency !== "USD" || item.nairaValue === null) return {};
  const value = formatAmount(item.nairaValue);
  return { sub: item.priceLocked ? `${value} locked` : `about ${value}` };
}

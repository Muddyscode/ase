import type { v1 } from "@ase/contracts";
import { formatAmount, formatWhen } from "../../_lib/wire";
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

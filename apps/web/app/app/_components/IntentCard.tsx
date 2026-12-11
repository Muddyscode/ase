"use client";

import type { InboxItem } from "@ase/contracts";
import Link from "next/link";
import { useState } from "react";
import { formatAmount, formatWhen, timeLeft } from "../../_lib/wire";
import { DecisionPanel } from "./DecisionPanel";

/** Tap one opens the card; the seal inside it is tap two. */
export function IntentCard({
  item,
  nowMs,
  onSettled,
}: {
  item: InboxItem;
  nowMs: number;
  onSettled: (item: InboxItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const amount = formatAmount(item.amount);
  const payee = item.merchant ?? (item.rail === "transfer" ? "a saved payee" : "a biller");
  const held = item.decision?.checks.filter((c) => c.outcome !== "pass") ?? [];
  const panelId = `intent-${item.id}`;

  return (
    <li className="intent" data-open={open}>
      <button
        type="button"
        className="intent-head"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="intent-amount">{amount}</span>
        <span className="intent-who">
          {item.agentName} wants to pay {payee}
        </span>
        <span className="intent-left">{timeLeft(item.createdAt, nowMs)}</span>
      </button>
      {open && (
        <div id={panelId} className="intent-body">
          <dl className="facts">
            <dt>Task</dt>
            <dd>{item.task}</dd>
            <dt>Why the agent asked</dt>
            <dd>{item.reason}</dd>
            {item.fx !== null && (
              <>
                <dt>In naira</dt>
                <dd>
                  {formatAmount(item.fx.sell)} at ₦
                  {item.fx.rate.replace(/0+$/, "").replace(/\.$/, "")}/$
                </dd>
              </>
            )}
            <dt>Asked</dt>
            <dd>{formatWhen(item.createdAt)}</dd>
          </dl>
          {held.length > 0 && (
            <ul className="held">
              {held.map((c) => (
                <li key={c.rule}>{c.message}</li>
              ))}
            </ul>
          )}
          <DecisionPanel intentId={item.id} amount={amount} onSettled={() => onSettled(item)} />
          <Link className="intent-more" href={`/app/intents/${item.id}`}>
            Full record
          </Link>
        </div>
      )}
    </li>
  );
}

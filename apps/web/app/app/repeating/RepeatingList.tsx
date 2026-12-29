"use client";

import type { v1 } from "@ase/contracts";
import Link from "next/link";
import { useState, useTransition } from "react";
import { CheckIcon, PauseIcon, PlayIcon, RepeatIcon } from "../../_components/Icons";
import { formatAmount } from "../../_lib/wire";
import { moveRepeating, type MoveResult } from "./actions";
import {
  amountWords,
  canAnswer,
  canControl,
  canPassLimit,
  dayWords,
  declineWords,
  limitListWords,
  limitPassed,
  endsWords,
  scheduleWords,
  shownTerms,
  standing,
} from "./words";

type Role = v1.Membership["role"];

/**
 * Each repeating payment as a card: what it pays, when, where it stands, and
 * the steps this person may take. Stopping asks once more, because a stopped
 * one never pays again; everything else is one press and can be undone.
 */
export function RepeatingList({
  items,
  userId,
  role,
}: {
  items: readonly v1.RepeatingItem[];
  userId: string;
  role: Role;
}) {
  return (
    <ul className="mg-list rp-list">
      {items.map((item, i) => (
        <Card key={item.id} item={item} userId={userId} role={role} index={i} />
      ))}
    </ul>
  );
}

function Card({
  item,
  userId,
  role,
  index,
}: {
  item: v1.RepeatingItem;
  userId: string;
  role: Role;
  index: number;
}) {
  const terms = shownTerms(item);
  const where = standing(item);
  const answer = canAnswer(item, userId, role);
  const control = canControl(item, role);
  const changing = item.current !== null && item.pending !== null;

  return (
    <li
      className={`mg-card rp-card rp-card--${where.tone}`}
      style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
    >
      <div className="mg-card-main">
        <span className={`mg-avatar rp-mark rp-mark--${item.status}`} aria-hidden="true">
          <RepeatIcon />
        </span>
        <div className="mg-card-words">
          <p className="mg-card-title">{item.name}</p>
          {terms !== null && (
            <p className="muted">
              <span className="mg-money">{amountWords(terms)}</span> to{" "}
              {item.payee?.name ?? "a payee no longer listed"}
            </p>
          )}
          {terms !== null && (
            <p className="rp-when">
              {scheduleWords(terms)} · {endsWords(terms.ends)}
            </p>
          )}
          {item.next !== null && item.status === "active" && (
            <p className="mg-readback">
              Next: <strong>{dayWords(item.next.dueOn)}</strong>, {formatAmount(item.next.amount)}
              {item.paidCount > 0 && ` · ${item.paidCount} paid so far`}
            </p>
          )}
          {item.limitCheck !== null && item.status === "active" && (
            <LimitNotice item={item} check={item.limitCheck} canPass={canPassLimit(item, role)} />
          )}
          {changing && item.pending !== null && (
            <p className="mg-readback rp-change">
              Change waiting: {amountWords(item.pending)},{" "}
              {scheduleWords(item.pending).toLowerCase()}. The current terms keep running until it
              is approved.
            </p>
          )}
        </div>
        <span className={`mg-chip mg-chip--${where.tone}`} title={where.detail}>
          <span className="mg-chip-dot" aria-hidden="true" />
          {where.words}
        </span>
      </div>
      {(answer || control) && <Steps item={item} answer={answer} control={control} />}
    </li>
  );
}

type LimitCheck = NonNullable<v1.RepeatingItem["limitCheck"]>;

/**
 * Unit 61: a hard limit would stop the next date. Three days ahead it warns;
 * on the day the date waits for an owner for 72 hours, then is declined.
 * An owner's yes passes these limits for this one date and asks once more,
 * because it lets money go past a limit the workspace set.
 */
function LimitNotice({
  item,
  check,
  canPass,
}: {
  item: v1.RepeatingItem;
  check: LimitCheck;
  canPass: boolean;
}) {
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<MoveResult | null>(null);
  const limits = limitListWords(check.limits);
  const day = dayWords(check.dueOn);
  const amount = item.next !== null && item.next.dueOn === check.dueOn ? item.next.amount : null;

  if (limitPassed(check)) {
    return (
      <p className="mg-readback rp-limit rp-limit--passed" role="status">
        <CheckIcon className="rp-limit-icon" />
        An owner approved the {day} payment past {limits.toLowerCase()}. It goes out on its date.
      </p>
    );
  }

  const held = check.state === "held";
  const pass = () =>
    start(async () => {
      const r = await moveRepeating(item.id, "pass");
      setResult(r);
      if (r.ok) setAsking(false);
    });

  return (
    <div className={`rp-limit rp-limit--${check.state}`}>
      <p className="mg-readback">
        {held ? (
          <>
            {limits} stops the {day} payment. It waits for an owner
            {check.declinesAt !== null && (
              <>
                {" "}
                until <strong>{declineWords(check.declinesAt)}</strong>, then is declined
              </>
            )}
            .
          </>
        ) : (
          <>
            {limits} would stop the {day} payment. Raise the limit, or an owner can approve this
            date.
          </>
        )}
      </p>
      {canPass && !asking && (
        <button
          type="button"
          className="link-button rp-limit-step"
          onClick={() => {
            setResult(null);
            setAsking(true);
          }}
        >
          Approve this date past the limit
        </button>
      )}
      {canPass && asking && (
        <div className="mg-confirm rp-limit-confirm" role="group" aria-label={`Approve ${day}`}>
          <p>
            Pay {amount !== null ? <strong>{formatAmount(amount)}</strong> : "this payment"} on{" "}
            {day} past {limits.toLowerCase()}? Your yes covers this date and this amount only, and
            the receipt records it. A payee that isn&apos;t allowed or still in its waiting period
            still stops it.
          </p>
          <div className="mg-actions">
            <button
              type="button"
              className="button button--primary"
              disabled={pending}
              aria-busy={pending}
              onClick={pass}
            >
              <span className="button-label">
                <span>{pending ? "Approving" : "Approve this date"}</span>
                <span aria-hidden="true">{pending ? "Approving" : "Approve this date"}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setAsking(false)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {!canPass && held && <p className="muted rp-limit-who">An owner can approve this date.</p>}
      {result?.ok === false && (
        <p className="form-error mg-card-error" role="alert">
          {result.message}
        </p>
      )}
    </div>
  );
}

type Step = "approve" | "decline" | "pause" | "resume" | "stop" | "confirm";

const DOING: Record<Step, string> = {
  approve: "Approving",
  decline: "Declining",
  pause: "Pausing",
  resume: "Resuming",
  stop: "Stopping",
  confirm: "Resuming",
};

function Steps({
  item,
  answer,
  control,
}: {
  item: v1.RepeatingItem;
  answer: boolean;
  control: boolean;
}) {
  const [pending, start] = useTransition();
  const [doing, setDoing] = useState<Step | null>(null);
  const [asking, setAsking] = useState<"stop" | "confirm" | null>(null);
  const [result, setResult] = useState<MoveResult | null>(null);

  const run = (step: Step) => {
    setDoing(step);
    start(async () => {
      const r = await moveRepeating(item.id, step);
      setResult(r);
      if (r.ok) setAsking(null);
    });
  };
  const busy = (step: Step) => pending && doing === step;
  const label = (step: Step, words: string) => (busy(step) ? DOING[step] : words);

  if (asking !== null) {
    const stopping = asking === "stop";
    return (
      <div
        className="mg-card-form mg-confirm"
        role="group"
        aria-label={stopping ? `Stop ${item.name}` : `Resume ${item.name}`}
      >
        {stopping ? (
          <p>
            Stop {item.name}? It won&apos;t pay again, and it can&apos;t be started again. Payments
            already sent stay sent.
          </p>
        ) : (
          <p>
            {item.payee?.name ?? "The payee"} has new bank details. Check them on{" "}
            <Link href="/app/payees">Payees</Link> first: the next payment goes to the new account.
          </p>
        )}
        <div className="mg-actions">
          <button
            type="button"
            className={`button ${stopping ? "button--danger" : "button--primary"}`}
            disabled={pending}
            aria-busy={busy(asking)}
            onClick={() => run(asking)}
          >
            <span className="button-label">
              <span>{label(asking, stopping ? "Stop it" : "They're right, resume")}</span>
              <span aria-hidden="true">
                {label(asking, stopping ? "Stop it" : "They're right, resume")}
              </span>
            </span>
          </button>
          <button type="button" className="link-button" onClick={() => setAsking(null)}>
            {stopping ? "Keep it" : "Not yet"}
          </button>
        </div>
        {result?.ok === false && (
          <p className="form-error mg-card-error" role="alert">
            {result.message}
          </p>
        )}
      </div>
    );
  }

  const paused = item.status === "paused";
  const bankChange = paused && item.pauseReason === "bank_change";

  return (
    <div className="mg-card-actions rp-steps">
      {answer && (
        <>
          <button
            type="button"
            className="button button--primary rp-step"
            disabled={pending}
            aria-busy={busy("approve")}
            onClick={() => run("approve")}
          >
            {label("approve", "Approve")}
          </button>
          <button
            type="button"
            className="link-button"
            disabled={pending}
            aria-busy={busy("decline")}
            onClick={() => run("decline")}
          >
            {label("decline", "Decline")}
          </button>
        </>
      )}
      {control && !paused && (
        <button
          type="button"
          className="link-button rp-icon-step"
          disabled={pending}
          aria-busy={busy("pause")}
          onClick={() => run("pause")}
        >
          <PauseIcon className="rp-step-icon" />
          {label("pause", "Pause")}
        </button>
      )}
      {control && paused && (
        <button
          type="button"
          className="link-button rp-icon-step"
          disabled={pending}
          aria-busy={busy(bankChange ? "confirm" : "resume")}
          onClick={() => {
            setResult(null);
            if (bankChange) setAsking("confirm");
            else run("resume");
          }}
        >
          <PlayIcon className="rp-step-icon" />
          {bankChange ? "Check new details" : label("resume", "Resume")}
        </button>
      )}
      {control && (
        <button
          type="button"
          className="link-button mg-danger-link"
          disabled={pending}
          onClick={() => {
            setResult(null);
            setAsking("stop");
          }}
        >
          Stop
        </button>
      )}
      {result?.ok === false && (
        <p className="form-error mg-card-error rp-error" role="alert">
          {result.message}
        </p>
      )}
    </div>
  );
}

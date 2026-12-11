"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Seal } from "../../_components/Seal";
import { approveIntent, rejectIntent, type DecisionResult } from "../actions";

type View =
  | { kind: "idle" }
  | { kind: "granted" }
  | { kind: "refused"; message: string; retry: boolean; shake: number }
  | { kind: "rejecting" }
  | { kind: "rejected" };

/** How long the closed seal stays before the page moves on. */
export const SETTLE_MS = 1_200;

function newKey(): string {
  return crypto.randomUUID();
}

/**
 * Tap two. The seal closes only when the API says "approved"; until then the
 * ring stays open. A refusal shakes the seal and says why in words.
 */
export function DecisionPanel({
  intentId,
  amount,
  onSettled,
}: {
  intentId: string;
  amount: string;
  /** Called once the API has accepted the decision; defaults to refreshing the page. */
  onSettled?: () => void;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  // One key per decision, kept across a retry so a lost answer cannot act twice.
  const approveKey = useRef<string | null>(null);
  const rejectKey = useRef<string | null>(null);
  const shakes = useRef(0);

  const settle = (out: DecisionResult, done: View, key: { current: string | null }) => {
    if (out.ok) {
      key.current = null;
      setView(done);
      if (onSettled !== undefined) onSettled();
      // Let the seal close, then let the page catch up.
      else setTimeout(() => router.refresh(), SETTLE_MS);
      return;
    }
    if (!out.retry) key.current = null;
    // A refusal can change what is shown (a new price, a new status): fetch it.
    if (!out.retry) router.refresh();
    shakes.current += 1;
    setView({ kind: "refused", message: out.message, retry: out.retry, shake: shakes.current });
  };

  const approve = () => {
    approveKey.current ??= newKey();
    const key = approveKey.current;
    startTransition(async () =>
      settle(await approveIntent(intentId, key), { kind: "granted" }, approveKey),
    );
  };

  const reject = (event: React.FormEvent) => {
    event.preventDefault();
    rejectKey.current ??= newKey();
    const key = rejectKey.current;
    startTransition(async () =>
      settle(await rejectIntent(intentId, key, reason), { kind: "rejected" }, rejectKey),
    );
  };

  if (view.kind === "granted") {
    return (
      <div className="decision decision--granted" role="status">
        <Seal closed className="decision-seal" />
        <p className="granted">Àṣẹ granted.</p>
      </div>
    );
  }
  if (view.kind === "rejected") {
    return (
      <p className="decision-note" role="status">
        Rejected. The agent has been told why.
      </p>
    );
  }

  if (view.kind === "rejecting") {
    return (
      <form className="decision decision--reject" onSubmit={reject}>
        <label htmlFor={`reason-${intentId}`}>Why not? The agent will read this.</label>
        <textarea
          id={`reason-${intentId}`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={3}
          required
        />
        <div className="decision-row">
          <button
            type="submit"
            className="button button--primary"
            disabled={pending || reason.trim() === ""}
          >
            <span className="button-label">{pending ? "Rejecting" : "Reject"}</span>
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => setView({ kind: "idle" })}
            disabled={pending}
          >
            <span className="button-label">Back</span>
          </button>
        </div>
      </form>
    );
  }

  const refused = view.kind === "refused" ? view : null;
  return (
    <div className="decision">
      <button
        type="button"
        className="seal-button"
        onClick={approve}
        disabled={pending}
        aria-busy={pending}
        data-state={refused !== null && !refused.retry ? "declined" : "open"}
        key={refused?.shake ?? 0}
      >
        <Seal closed={false} className="decision-seal" />
        <span>{pending ? "Sealing" : `Grant àṣẹ for ${amount}`}</span>
      </button>
      {refused !== null && (
        <p className="form-error" role="alert">
          {refused.message}
          {refused.retry ? " Tap the seal again to retry; it cannot pay twice." : ""}
        </p>
      )}
      <button
        type="button"
        className="link-button"
        onClick={() => setView({ kind: "rejecting" })}
        disabled={pending}
      >
        Reject with a reason
      </button>
    </div>
  );
}

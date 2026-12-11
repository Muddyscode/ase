"use client";

import { useState, useTransition } from "react";
import { Seal } from "../../_components/Seal";
import { verifyChain } from "../actions";

type Shown = { holds: boolean; text: string } | null;

/** Recomputes every hash and signature in the workspace's receipt chain, on the API. */
export function VerifyButton() {
  const [shown, setShown] = useState<Shown>(null);
  const [pending, start] = useTransition();

  const run = () =>
    start(async () => {
      const r = await verifyChain();
      if (!r.ok) return setShown({ holds: false, text: r.message });
      setShown(
        r.holds
          ? {
              holds: true,
              text: `The chain holds: ${r.entries ?? 0} entries, every hash and signature checked.`,
            }
          : { holds: false, text: `The chain breaks. ${r.problem ?? ""}` },
      );
    });

  return (
    <div className="verify">
      <button type="button" className="button button--primary" onClick={run} disabled={pending}>
        <span className="button-label">{pending ? "Checking" : "Check every receipt"}</span>
      </button>
      {shown !== null && (
        <p className="verify-result" role="status" data-holds={shown.holds}>
          <Seal closed={shown.holds} className="verify-seal" />
          {shown.text}
        </p>
      )}
    </div>
  );
}

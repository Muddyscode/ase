"use client";

import { useState, useTransition } from "react";
import { Seal } from "../../../_components/Seal";
import { verifySeal } from "./actions";
import type { SealWords } from "./receipt";

/** Checks this one receipt again, on the API, and says what it found. */
export function VerifySeal({ intentId }: { intentId: string }) {
  const [shown, setShown] = useState<SealWords | null>(null);
  const [pending, start] = useTransition();

  const run = () =>
    start(async () => {
      setShown(null);
      setShown(await verifySeal(intentId));
    });

  return (
    <>
      <button
        type="button"
        className="rc-action rc-action--primary"
        onClick={run}
        disabled={pending}
        aria-busy={pending}
      >
        <Seal closed={shown?.holds === true} className="rc-action-seal" hairline />
        {pending ? "Checking" : "Verify seal"}
      </button>
      {shown !== null && (
        <p className="rc-verdict" role="status" data-holds={shown.holds}>
          {shown.text}
        </p>
      )}
    </>
  );
}

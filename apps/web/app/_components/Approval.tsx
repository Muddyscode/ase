"use client";

import { useState } from "react";
import { DEMO_RATE } from "../_lib/demo";
import { formatMinor, formatRate, nairaFor } from "../_lib/money";
import { ActionButton } from "./Button";
import approveInTraffic from "../_photos/approve-in-traffic.jpg";
import { Photo } from "./Photo";
import { Seal } from "./Seal";

type State = "waiting" | "approved" | "declined";

const CENTS = 12_000n;

/** The one-tap approval an agent sends when it goes above the mandate's limit. */
export function Approval() {
  const [state, setState] = useState<State>("waiting");

  return (
    <section className="section" id="approvals">
      <div className="wrap stack stack--center">
        <h2>Only the exceptions come back to you.</h2>
        <p className="lede">
          Above your limit, the agent asks first. You answer in one tap, from wherever you are.
        </p>
      </div>
      <div className="wrap approval-grid">
        <Photo
          src={approveInTraffic}
          alt="Morning traffic in Lagos. A man in the back of a car reads a request on his phone at 07:41."
          sizes="(min-width: 900px) 50vw, 100vw"
          className="approval-photo"
        />
        <div className="approval" data-state={state}>
          <div className="approval-head">
            <Seal closed={state === "approved"} className="approval-seal" />
            <span className="approval-from">Growth agent</span>
          </div>
          <p className="approval-ask">
            Wants to pay <strong>Meta Ads</strong>{" "}
            <span className="mono approval-amount">{formatMinor(CENTS, "USD")}</span>
          </p>
          <p className="approval-fx mono">
            {formatMinor(nairaFor(CENTS, DEMO_RATE), "NGN")} at {formatRate(DEMO_RATE)}
          </p>
          <p className="approval-why">
            &ldquo;The Black Friday campaign hit its $100 billing threshold. Without this it pauses
            tonight.&rdquo;
          </p>
          <div className="approval-actions" aria-live="polite">
            {state === "waiting" && (
              <>
                <ActionButton
                  variant="secondary"
                  arrow={false}
                  onClick={() => setState("declined")}
                >
                  Decline
                </ActionButton>
                <ActionButton arrow={false} onClick={() => setState("approved")}>
                  Approve
                </ActionButton>
              </>
            )}
            {state !== "waiting" && (
              <>
                <p className="approval-result">
                  {state === "approved"
                    ? "Approved. The card is issued and the receipt sealed."
                    : "Declined. The agent was told why, and nothing moved."}
                </p>
                <button type="button" className="text-button" onClick={() => setState("waiting")}>
                  Ask again
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

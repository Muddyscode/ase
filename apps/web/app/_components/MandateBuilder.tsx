"use client";

import { useState } from "react";
import { MANDATE_SLOTS, type Slot } from "../_lib/demo";
import { ActionButton } from "./Button";
import morningGrant from "../_photos/morning-grant.jpg";
import { Photo } from "./Photo";
import { Seal } from "./Seal";

type Choice = Record<Slot["key"], number>;

const FIRST: Choice = { agent: 0, limit: 0, period: 0, scope: 0, ask: 0 };

/**
 * A mandate written as one sentence. Tap any underlined part to change it,
 * then grant it. Changing a granted mandate opens the seal again: in the
 * product, every edit is a new version that has to be granted.
 */
export function MandateBuilder() {
  const [choice, setChoice] = useState<Choice>(FIRST);
  const [granted, setGranted] = useState(false);
  const [version, setVersion] = useState(1);

  function cycle(slot: Slot) {
    setChoice((c) => ({ ...c, [slot.key]: (c[slot.key] + 1) % slot.options.length }));
    if (granted) {
      setGranted(false);
      setVersion((v) => v + 1);
    }
  }

  function chip(key: Slot["key"]) {
    const slot = MANDATE_SLOTS.find((s) => s.key === key);
    if (slot === undefined) return null;
    const value = slot.options[choice[key]] ?? "";
    return (
      <button
        type="button"
        className="chip"
        onClick={() => cycle(slot)}
        aria-label={`${slot.label}: ${value}. Change`}
      >
        <span className="chip-value" key={value}>
          {value}
        </span>
      </button>
    );
  }

  return (
    <section className="section shift" id="mandate" data-phase={granted ? "sealed" : "open"}>
      <div className="wrap shift-grid">
        <div className="stack">
          <h2>Grant authority once.</h2>
          <p className="lede">
            Write the mandate the way you would say it. Tap any underlined part to change it.
          </p>
          <div className="paper mandate">
            <p>
              Let {chip("agent")} spend up to {chip("limit")} a {chip("period")} on {chip("scope")}.
              Ask me above {chip("ask")}.
            </p>
          </div>
          <div className="grant-row">
            {granted ? (
              <p className="granted" aria-live="polite">
                Àṣẹ granted.
              </p>
            ) : (
              <ActionButton onClick={() => setGranted(true)}>
                {version === 1 ? "Grant àṣẹ" : `Grant version ${version}`}
              </ActionButton>
            )}
          </div>
        </div>
        <Photo
          src={morningGrant}
          alt="Morning light at a desk. A business owner's thumb rests over a phone, about to confirm."
          sizes="(min-width: 900px) 50vw, 100vw"
          className="shift-art"
        >
          <Seal closed={granted} hairline />
        </Photo>
      </div>
    </section>
  );
}

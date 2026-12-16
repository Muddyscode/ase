"use client";

import { useState } from "react";
import { formatMinor } from "../_lib/money";
import { BUILT_FOR } from "../_lib/stories";

const naira = (kobo: bigint) => formatMinor(kobo, "NGN").replace(/\.00$/, "");

/**
 * Pick a business and what it pays for, and see the mandate Àṣẹ would start
 * you with. These are editable sandbox examples, not advice.
 */
export function BuiltFor() {
  const [biz, setBiz] = useState(0);
  const [spend, setSpend] = useState(0);
  const business = BUILT_FOR[biz] ?? BUILT_FOR[0]!;
  const s = business.spends[spend] ?? business.spends[0]!;

  return (
    <div className="built rise">
      <div className="built-pick">
        <fieldset>
          <legend className="built-legend">I run a</legend>
          <div className="built-chips">
            {BUILT_FOR.map((b, i) => (
              <label key={b.id} className="chip">
                <input
                  type="radio"
                  name="built-business"
                  checked={i === biz}
                  onChange={() => {
                    setBiz(i);
                    setSpend(0);
                  }}
                />
                <span>{b.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="built-legend">and I want an agent to pay for</legend>
          <div className="built-chips">
            {business.spends.map((sp, i) => (
              <label key={sp.id} className="chip">
                <input
                  type="radio"
                  name="built-spend"
                  checked={i === spend}
                  onChange={() => setSpend(i)}
                />
                <span>{sp.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="built-mandate panel" aria-live="polite" key={`${business.id}-${s.id}`}>
        <p className="built-mandate-title">Your starting mandate</p>
        <dl>
          <div>
            <dt>Monthly limit</dt>
            <dd className="mono">{naira(s.monthlyKobo)}</dd>
          </div>
          <div>
            <dt>Asks you first above</dt>
            <dd className="mono">{naira(s.askAboveKobo)}</dd>
          </div>
          <div>
            <dt>Who it can pay</dt>
            <dd>{s.vendors.join(", ")}</dd>
          </div>
          <div>
            <dt>House rule</dt>
            <dd>{s.rule}</dd>
          </div>
        </dl>
        <p className="caption">A sandbox example. You change every number before anything runs.</p>
      </div>
    </div>
  );
}

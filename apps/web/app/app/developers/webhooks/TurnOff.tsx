"use client";

import { useState, useTransition } from "react";
import { disableWebhook, type KeyActionResult } from "../actions";

/** Turning an address off is final: add it again for a new secret. */
export function TurnOff({ id, url }: { id: string; url: string }) {
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<KeyActionResult | null>(null);
  const [pending, start] = useTransition();
  if (!asking) {
    return (
      <div className="mg-card-actions">
        <button
          type="button"
          className="link-button mg-danger-link"
          onClick={() => setAsking(true)}
          aria-label={`Turn off ${url}`}
        >
          Turn off
        </button>
      </div>
    );
  }
  return (
    <div className="mg-card-form mg-confirm" role="group" aria-label={`Turn off ${url}`}>
      <p>
        Turn off this address? àṣẹ stops calling it at once, and nothing waiting is sent. To use it
        again, add it again.
      </p>
      <div className="mg-actions">
        <button
          type="button"
          className="button button--danger"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await disableWebhook(id);
              setResult(r);
              if (r.ok) setAsking(false);
            })
          }
        >
          <span className="button-label">
            <span>{pending ? "Turning off" : "Turn it off"}</span>
            <span aria-hidden="true">{pending ? "Turning off" : "Turn it off"}</span>
          </span>
        </button>
        <button type="button" className="link-button" onClick={() => setAsking(false)}>
          Keep it on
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

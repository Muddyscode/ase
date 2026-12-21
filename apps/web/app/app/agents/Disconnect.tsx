"use client";

import { useState, useTransition } from "react";
import { disconnectAgent, type DisconnectResult } from "./actions";

/**
 * Rule 42 for a whole agent: an owner stops every key it holds in one step.
 * It asks once more, because the agent's next call fails from that moment.
 */
export function Disconnect({
  agentId,
  name,
  connected,
}: {
  agentId: string;
  name: string;
  connected: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<DisconnectResult | null>(null);
  const [pending, start] = useTransition();

  if (result?.ok === true) {
    return (
      <p className="ag-done" role="status">
        {result.name} is disconnected.
      </p>
    );
  }
  // Mounted even once no key is live, so the line above survives the page
  // refreshing after the disconnect.
  if (!connected) return null;

  return (
    <div className="ag-disconnect">
      {!asking ? (
        <button
          type="button"
          className="link-button mg-danger-link"
          onClick={() => {
            setResult(null);
            setAsking(true);
          }}
        >
          Disconnect
        </button>
      ) : (
        <div className="mg-confirm" role="group" aria-label={`Disconnect ${name}`}>
          <p>
            Disconnect {name}? Every key it holds stops at once, so it can&apos;t ask àṣẹ for
            anything. Payments already approved stay as they are. This can&apos;t be undone; to
            connect it again, someone asks for a new key and an owner approves it.
          </p>
          <div className="mg-actions">
            <button
              type="button"
              className="button button--danger"
              disabled={pending}
              aria-busy={pending}
              onClick={() =>
                start(async () => {
                  const r = await disconnectAgent(agentId);
                  setResult(r);
                  if (r.ok) setAsking(false);
                })
              }
            >
              <span className="button-label">
                <span>{pending ? "Disconnecting" : `Disconnect ${name}`}</span>
                <span aria-hidden="true">{pending ? "Disconnecting" : `Disconnect ${name}`}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setAsking(false)}>
              Keep it connected
            </button>
          </div>
        </div>
      )}
      {result?.ok === false && (
        <p className="form-error" role="alert">
          {result.message}
        </p>
      )}
    </div>
  );
}

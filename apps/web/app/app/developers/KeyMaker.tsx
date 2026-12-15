"use client";

import { useState, useTransition } from "react";
import { CopyButton } from "../../_components/CopyButton";
import { makeKey, type KeyResult } from "./actions";

/**
 * Two taps, because a new key stops the old one: "Make a new key", then
 * "Yes, replace it". The key stays on screen until the page is left; it is
 * not kept anywhere else.
 */
export function KeyMaker({
  agentId,
  agentName,
  apiUrl,
}: {
  agentId: string;
  agentName: string;
  apiUrl: string;
}) {
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<KeyResult | null>(null);
  const [pending, start] = useTransition();

  if (result?.ok === true) {
    const check = `curl ${apiUrl}/v1/budget -H "Authorization: Bearer ${result.key}"`;
    return (
      <div className="dev-key" role="status">
        <p className="dev-key-label">
          Your key for {agentName}. Copy it now: it is not shown again.
        </p>
        <div className="dev-code">
          <code className="mono">{result.key}</code>
          <CopyButton text={result.key} />
        </div>
        <p className="dev-key-label">Check it works (Windows cmd):</p>
        <div className="dev-code">
          <code className="mono">{check}</code>
          <CopyButton text={check} />
        </div>
      </div>
    );
  }

  return (
    <div className="dev-actions">
      {result?.ok === false && (
        <p className="dev-error" role="alert">
          {result.message}
        </p>
      )}
      {asking ? (
        <>
          <p className="muted dev-agent-meta">
            Any agent using the current key stops working until you give it the new one.
          </p>
          <div className="dev-buttons">
            <button
              type="button"
              className="button button--primary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  setResult(await makeKey(agentId));
                  setAsking(false);
                })
              }
            >
              {pending ? "Making your key" : "Yes, replace it"}
            </button>
            <button type="button" className="link-button" onClick={() => setAsking(false)}>
              Keep the current key
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="button button--primary" onClick={() => setAsking(true)}>
          Make a new key
        </button>
      )}
    </div>
  );
}

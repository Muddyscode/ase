"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { revokeKey, rotateKey, type KeyActionResult } from "../../actions";
import { SecretOnce } from "../../SecretOnce";

/**
 * Rule 42: owners make a new key or stop this one. Both ask once more, since
 * the agent's calls with the old key fail from that moment.
 */
export function KeyActions({
  keyId,
  agentName,
  checkUrl,
}: {
  keyId: string;
  agentName: string;
  checkUrl: string | null;
}) {
  const [mode, setMode] = useState<"view" | "rotate" | "revoke">("view");
  const [result, setResult] = useState<KeyActionResult | null>(null);
  const [pending, start] = useTransition();
  const run = (job: () => Promise<KeyActionResult>) => {
    setResult(null);
    start(async () => {
      const r = await job();
      setResult(r);
      if (r.ok) setMode("view");
    });
  };

  if (result?.ok === true && result.revealed !== null) {
    const secret = result.revealed.secret;
    return (
      <div className="dv-actions">
        <SecretOnce
          title="The new key"
          secret={secret}
          check={checkUrl === null ? null : `curl ${checkUrl} -H "Authorization: Bearer ${secret}"`}
        />
        <p className="muted">
          The old key stopped working just now.{" "}
          <Link href={`/app/developers/keys/${result.revealed.keyId}`}>Open the new key</Link> once
          it&apos;s copied.
        </p>
      </div>
    );
  }

  return (
    <div className="dv-actions">
      {mode === "view" && (
        <div className="mg-actions">
          <button
            type="button"
            className="button button--secondary"
            onClick={() => {
              setResult(null);
              setMode("rotate");
            }}
          >
            <span className="button-label">
              <span>Make a new key</span>
              <span aria-hidden="true">Make a new key</span>
            </span>
          </button>
          <button
            type="button"
            className="link-button mg-danger-link"
            onClick={() => {
              setResult(null);
              setMode("revoke");
            }}
          >
            Stop this key
          </button>
        </div>
      )}

      {mode === "rotate" && (
        <div className="mg-confirm" role="group" aria-label="Make a new key">
          <p>
            Make a new key for {agentName}? This one stops at once, so put the new key in the agent
            before its next call. What it may do and its limits stay the same.
          </p>
          <div className="mg-actions">
            <button
              type="button"
              className="button button--primary"
              disabled={pending}
              onClick={() => run(() => rotateKey(keyId))}
            >
              <span className="button-label">
                <span>{pending ? "Making it" : "Make the new key"}</span>
                <span aria-hidden="true">{pending ? "Making it" : "Make the new key"}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setMode("view")}>
              Keep this one
            </button>
          </div>
        </div>
      )}

      {mode === "revoke" && (
        <div className="mg-confirm" role="group" aria-label="Stop this key">
          <p>
            Stop this key? {agentName} can&apos;t ask àṣẹ for anything with it again. Payments
            already approved stay as they are. This can&apos;t be undone.
          </p>
          <div className="mg-actions">
            <button
              type="button"
              className="button button--danger"
              disabled={pending}
              onClick={() => run(() => revokeKey(keyId))}
            >
              <span className="button-label">
                <span>{pending ? "Stopping" : "Stop the key"}</span>
                <span aria-hidden="true">{pending ? "Stopping" : "Stop the key"}</span>
              </span>
            </button>
            <button type="button" className="link-button" onClick={() => setMode("view")}>
              Keep it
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

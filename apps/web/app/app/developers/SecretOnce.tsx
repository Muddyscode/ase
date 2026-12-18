"use client";

import { useEffect, useRef } from "react";
import { CopyButton } from "../../_components/CopyButton";

/**
 * A key or a signing secret, shown this once. àṣẹ keeps only a hash of it,
 * so nobody can show it again: the words say so before the code.
 */
export function SecretOnce({
  title,
  secret,
  check,
}: {
  title: string;
  secret: string;
  check?: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    <div className="dv-secret" role="status" tabIndex={-1} ref={box}>
      <p className="dv-secret-title">{title}</p>
      <p className="muted dv-secret-says">
        Copy it now and keep it somewhere safe. This is the only time it shows: àṣẹ keeps a
        fingerprint, not the secret.
      </p>
      <div className="dv-code">
        <code className="mono">{secret}</code>
        <CopyButton text={secret} />
      </div>
      {check !== undefined && check !== null && (
        <>
          <p className="muted dv-secret-says">Check it works:</p>
          <div className="dv-code">
            <code className="mono">{check}</code>
            <CopyButton text={check} />
          </div>
        </>
      )}
    </div>
  );
}

"use client";

import type { v1 } from "@ase/contracts";
import { useState } from "react";
import { BankIcon } from "../../_components/Icons";
import { bankName, payeeStatus } from "./banks";
import { PayeeForm, Saved, type SavedPayee } from "./PayeeForm";

/** The payees, each with its status and a way to give it new bank details. */
export function PayeeList({ items, nowMs }: { items: readonly v1.PayeeItem[]; nowMs: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const [changed, setChanged] = useState<SavedPayee | null>(null);
  return (
    <>
      {changed !== null && <Saved state={changed} changing onDone={() => setChanged(null)} />}
      <ul className="mg-list">
        {items.map((p, i) => {
          const status = payeeStatus(p, nowMs);
          const changing = open === p.id;
          return (
            <li
              key={p.id}
              className={`mg-card${changing ? " is-open" : ""}`}
              style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}
            >
              <div className="mg-card-main">
                <span className="mg-avatar" aria-hidden="true">
                  <BankIcon />
                </span>
                <div className="mg-card-words">
                  <p className="mg-card-title">{p.name}</p>
                  <p className="muted">
                    {bankName(p.bankCode)} <span className="mono">•••• {p.accountLast4}</span>
                  </p>
                  <p className="mg-readback">
                    Bank&apos;s name for the account: <strong>{p.verifiedName}</strong>
                  </p>
                </div>
                <span className={`mg-chip mg-chip--${status.tone}`} title={status.detail}>
                  <span className="mg-chip-dot" aria-hidden="true" />
                  {status.words}
                </span>
              </div>
              {changing ? (
                <div className="mg-card-form">
                  <PayeeForm
                    payee={p}
                    onCancel={() => setOpen(null)}
                    onChanged={(saved) => {
                      setOpen(null);
                      setChanged(saved);
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="link-button mg-card-action"
                  onClick={() => setOpen(p.id)}
                  aria-label={`Change bank details for ${p.name}`}
                >
                  Change bank details
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

"use client";

import type { AdminRequestItem, AdminSandboxItem } from "@ase/contracts";
import { useState, useTransition } from "react";
import { CopyButton } from "../../_components/CopyButton";
import { usdFromMicro } from "../../_lib/admin-format";
import {
  approveRequest,
  changeSandbox,
  rejectRequest,
  setChecks,
  setClaudeLimit,
  setDailyLimit,
  type AdminActionResult,
} from "./actions";

function day(iso: string | null): string {
  if (iso === null) return "never";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Runs one admin action at a time and keeps its answer for the screen. */
function useAction() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<AdminActionResult | null>(null);
  const run = (f: () => Promise<AdminActionResult>) =>
    start(async () => {
      setResult(await f());
    });
  return { pending, result, run, clear: () => setResult(null) };
}

function Failed({ result }: { result: AdminActionResult | null }) {
  if (result === null || result.ok) return null;
  return (
    <p className="admin-error" role="alert">
      {result.message}
    </p>
  );
}

export function ClaudeControls({
  limitText,
  checksEnabled,
}: {
  limitText: string;
  checksEnabled: boolean;
}) {
  const limit = useAction();
  const checks = useAction();
  const [text, setText] = useState(limitText);
  const [confirmOff, setConfirmOff] = useState(false);

  return (
    <div className="admin-controls">
      <form
        className="admin-inline"
        onSubmit={(e) => {
          e.preventDefault();
          limit.run(() => setClaudeLimit(text));
        }}
      >
        <label htmlFor="claude-limit">Monthly limit for sandboxes, in dollars</label>
        <div className="admin-inline-row">
          <span className="admin-prefix">$</span>
          <input
            id="claude-limit"
            inputMode="decimal"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              limit.clear();
            }}
          />
          <button
            type="submit"
            className="button button--secondary admin-button"
            disabled={limit.pending || text.trim() === limitText}
          >
            {limit.pending ? "Saving" : "Save limit"}
          </button>
        </div>
        {limit.result?.ok === true && (
          <p className="muted admin-small" role="status">
            Saved.
          </p>
        )}
        <Failed result={limit.result} />
      </form>

      <div className="admin-inline">
        <p className="admin-label">Claude checks for every sandbox</p>
        {checksEnabled ? (
          confirmOff ? (
            <div className="admin-inline-row">
              <button
                type="button"
                className="button button--primary admin-button"
                disabled={checks.pending}
                onClick={() => checks.run(() => setChecks(false))}
              >
                {checks.pending ? "Turning off" : "Yes, turn them off"}
              </button>
              <button type="button" className="link-button" onClick={() => setConfirmOff(false)}>
                Keep them on
              </button>
            </div>
          ) : (
            <div className="admin-inline-row">
              <span className="admin-pill" data-on="true">
                On
              </span>
              <button type="button" className="link-button" onClick={() => setConfirmOff(true)}>
                Turn off for an emergency
              </button>
            </div>
          )
        ) : (
          <div className="admin-inline-row">
            <span className="admin-pill" data-on="false">
              Off
            </span>
            <button
              type="button"
              className="button button--secondary admin-button"
              disabled={checks.pending}
              onClick={() => checks.run(() => setChecks(true))}
            >
              {checks.pending ? "Turning on" : "Turn checks back on"}
            </button>
          </div>
        )}
        <Failed result={checks.result} />
      </div>
    </div>
  );
}

export function RequestCard({ item }: { item: AdminRequestItem }) {
  const act = useAction();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const approvedNote = act.result?.ok === true ? act.result.note : undefined;

  return (
    <li className="admin-card">
      <div className="admin-card-head">
        <p className="admin-card-title">{item.name}</p>
        <p className="muted admin-small">
          {item.email ?? "no email"}
          {item.company === null ? "" : ` · ${item.company}`} · asked {day(item.createdAt)}
        </p>
      </div>
      <p className="admin-quote">{item.building}</p>

      {item.status !== "pending" && (
        <p className="muted admin-small">
          {item.status === "approved" ? "Approved" : "Rejected"} {day(item.decidedAt)}
          {item.note === null ? "" : `. Note: ${item.note}`}
        </p>
      )}

      {approvedNote !== undefined && (
        <div className="admin-note" role="status">
          <p className="admin-label">
            Approved. Nothing was emailed: send this yourself to {item.email ?? "them"}.
          </p>
          <pre className="mono">{approvedNote}</pre>
          <CopyButton text={approvedNote} />
        </div>
      )}

      {item.status === "pending" && approvedNote === undefined && (
        <div className="admin-card-actions">
          {rejecting ? (
            <form
              className="admin-reject"
              onSubmit={(e) => {
                e.preventDefault();
                act.run(() => rejectRequest(item.id, note));
              }}
            >
              <label htmlFor={`note-${item.id}`}>Private note (only admins see it)</label>
              <textarea
                id={`note-${item.id}`}
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <div className="admin-inline-row">
                <button
                  type="submit"
                  className="button button--secondary admin-button"
                  disabled={act.pending}
                >
                  {act.pending ? "Rejecting" : "Reject"}
                </button>
                <button type="button" className="link-button" onClick={() => setRejecting(false)}>
                  Back
                </button>
              </div>
            </form>
          ) : (
            <div className="admin-inline-row">
              <button
                type="button"
                className="button button--primary admin-button"
                disabled={act.pending}
                onClick={() => act.run(() => approveRequest(item.id, item.name, item.email))}
              >
                {act.pending ? "Making the sandbox" : "Approve"}
              </button>
              <button type="button" className="link-button" onClick={() => setRejecting(true)}>
                Reject
              </button>
            </div>
          )}
          <Failed result={act.result} />
        </div>
      )}
    </li>
  );
}

export function SandboxRow({ item }: { item: AdminSandboxItem }) {
  const act = useAction();
  const [limit, setLimit] = useState(String(item.dailyLimit));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removed = item.status === "removed";

  return (
    <li className="admin-card" data-status={item.status}>
      <div className="admin-card-head">
        <p className="admin-card-title">
          {item.ownerEmail ?? item.name}{" "}
          <span className="admin-pill" data-on={item.status === "active"}>
            {item.status === "active" ? "Active" : item.status === "paused" ? "Paused" : "Removed"}
          </span>
        </p>
        <p className="muted admin-small">
          Made {day(item.createdAt)} · last activity {day(item.lastActivityAt)}
        </p>
      </div>
      <dl className="admin-facts">
        <div>
          <dt>Today</dt>
          <dd>
            {item.intentsToday} of {item.dailyLimit}
          </dd>
        </div>
        <div>
          <dt>This month</dt>
          <dd>{item.intentsMonth} requests</dd>
        </div>
        <div>
          <dt>Claude checks</dt>
          <dd>{item.claudeCallsMonth}</dd>
        </div>
        <div>
          <dt>Claude cost</dt>
          <dd>{usdFromMicro(item.costMonthMicroUsd)}</dd>
        </div>
      </dl>

      {!removed && (
        <div className="admin-card-actions">
          <form
            className="admin-inline-row"
            onSubmit={(e) => {
              e.preventDefault();
              act.run(() => setDailyLimit(item.workspaceId, limit));
            }}
          >
            <label htmlFor={`limit-${item.workspaceId}`} className="admin-label">
              Daily limit
            </label>
            <input
              id={`limit-${item.workspaceId}`}
              className="admin-number"
              inputMode="numeric"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
            <button
              type="submit"
              className="button button--secondary admin-button"
              disabled={act.pending || limit.trim() === String(item.dailyLimit)}
            >
              Save
            </button>
          </form>
          <div className="admin-inline-row">
            {item.status === "active" ? (
              <button
                type="button"
                className="button button--secondary admin-button"
                disabled={act.pending}
                onClick={() => act.run(() => changeSandbox(item.workspaceId, "pause"))}
              >
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="button button--secondary admin-button"
                disabled={act.pending}
                onClick={() => act.run(() => changeSandbox(item.workspaceId, "resume"))}
              >
                Resume
              </button>
            )}
            {confirmRemove ? (
              <>
                <button
                  type="button"
                  className="button button--primary admin-button"
                  disabled={act.pending}
                  onClick={() => act.run(() => changeSandbox(item.workspaceId, "remove"))}
                >
                  Yes, remove access
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setConfirmRemove(false)}
                >
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" className="link-button" onClick={() => setConfirmRemove(true)}>
                Remove access
              </button>
            )}
          </div>
          {confirmRemove && (
            <p className="muted admin-small">
              Removing pauses the sandbox and takes this person out of it. Their receipts stay.
            </p>
          )}
          <Failed result={act.result} />
        </div>
      )}
    </li>
  );
}

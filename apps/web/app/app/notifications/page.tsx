import type { v1 } from "@ase/contracts";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowIcon, BellIcon, CheckIcon, CloseIcon, RepeatIcon } from "../../_components/Icons";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { Problem } from "../_components/Problem";
import { markAllRead } from "../_shell/actions";
import { ago } from "../_shell/format";
import { Preferences } from "./Preferences";
import "./notifications.css";

export const metadata = { title: "Notifications · àṣẹ" };

/** Screen 60: this person's notices, newest first, and what reaches them. */
export default async function NotificationsPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const id = current.workspace.id;
  const [list, prefs] = await Promise.all([
    workspaceApi.notifications(id),
    workspaceApi.preferences(id),
  ]);
  if (!list.ok) return <Problem result={list} />;
  const { items, unread } = list.value;
  const nowMs = Date.now();

  return (
    <div className="nt">
      <header className="nt-head">
        <h1 className="dash-title">
          {unread === 0
            ? "You're up to date."
            : `${unread} new ${unread === 1 ? "notice" : "notices"}.`}
        </h1>
        {unread > 0 && (
          <form action={markAllRead}>
            <button type="submit" className="link-button nt-mark">
              <CheckIcon />
              Mark all as read
            </button>
          </form>
        )}
      </header>

      {items.length === 0 ? (
        <div className="nt-empty">
          <BellIcon className="nt-empty-icon" />
          <p>No notices yet. Approvals, problems and summaries will show here.</p>
        </div>
      ) : (
        <ol className="nt-list">
          {items.map((n, i) => (
            <li
              key={n.id}
              className={`nt-item${n.readAt === null ? " is-unread" : ""}`}
              style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}
            >
              <KindMark kind={n.kind} />
              <div className="nt-words">
                <p className="nt-title">
                  {n.readAt === null && <span className="nt-dot" aria-label="Unread" />}
                  {n.title}
                </p>
                <p className="muted">{n.body}</p>
                <time className="nt-time" dateTime={n.createdAt}>
                  {ago(n.createdAt, nowMs)}
                </time>
              </div>
              {n.intentId !== null && (
                // Rule 31: a notice opens the app; the app asks for sign-in as usual.
                <Link
                  href={`/app/intents/${n.intentId}`}
                  className="nt-open"
                  aria-label={`Open the payment: ${n.title}`}
                >
                  <ArrowIcon />
                </Link>
              )}
            </li>
          ))}
        </ol>
      )}

      {prefs.ok && <Preferences initial={prefs.value} />}
    </div>
  );
}

function KindMark({ kind }: { kind: v1.NotificationItem["kind"] }) {
  const tone =
    kind === "payment_problem"
      ? "blocked"
      : kind === "approval_waiting" || kind === "repeating_payment" || kind === "supplier_bill"
        ? "wait"
        : "paid";
  return (
    <span className={`nt-kind nt-kind--${tone}`} aria-hidden="true">
      {kind === "payment_problem" ? (
        <CloseIcon />
      ) : kind === "approval_waiting" || kind === "supplier_bill" ? (
        <BellIcon />
      ) : kind === "repeating_payment" ? (
        <RepeatIcon />
      ) : (
        <CheckIcon />
      )}
    </span>
  );
}

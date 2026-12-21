import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { BellIcon } from "../_components/Icons";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Wordmark } from "../_components/Wordmark";
import { accountApi, currentWorkspace, workspaceApi } from "../_lib/member-api";
import type { SearchItem } from "./_shell/format";
import { PauseControl } from "./_shell/PauseControl";
import { Search } from "./_shell/Search";
import "./dashboard.css";
import "./_shell/shell.css";

export const metadata = { title: "àṣẹ", robots: { index: false, follow: false } };

/** What search finds before anyone types: the pages, then what you can do. */
function fixedSearch(
  isOwner: boolean,
  isOperator: boolean,
  managesPayees: boolean,
  seesBilling: boolean,
  seesAgents: boolean,
): SearchItem[] {
  const page = (id: string, title: string, detail: string, href: string, words = "") => ({
    id,
    group: "Pages" as const,
    title,
    detail,
    words,
    href,
    action: null,
  });
  const items: SearchItem[] = [
    page("home", "Home", "What needs you today", "/app", "inbox approvals"),
    page("receipts", "Receipts", "Every payment the agent made", "/app/receipts", "paid history"),
    page(
      "repeating",
      "Repeating payments",
      "Rent, fees and salaries on their own dates",
      "/app/repeating",
      "standing order schedule monthly weekly rent salary fees",
    ),
    page("notifications", "Notifications", "Notices and what reaches you", "/app/notifications"),
    page(
      "rules",
      "Rules",
      "Who approves, and what agents may spend",
      "/app/rules",
      "ladder mandate limit budget night",
    ),
    page("people", "People", "Who is in this workspace", "/app/people", "team invite role member"),
    page("developers", "Developers", "Keys and the agent's access", "/app/developers", "api key"),
    page(
      "settings",
      "Settings",
      "Your workspace and your account",
      "/app/settings",
      "name account email sign out",
    ),
  ];
  if (managesPayees) {
    items.splice(
      2,
      0,
      page("payees", "Payees", "Who you pay, checked with the bank", "/app/payees", "bank account"),
    );
  }
  if (seesAgents) {
    items.splice(
      items.findIndex((i) => i.id === "rules"),
      0,
      page(
        "agents",
        "Agents",
        "Connected agents and what each may use",
        "/app/agents",
        "agent connected disconnect key",
      ),
    );
  }
  if (seesBilling) {
    items.push(
      page("billing", "Plan and invoices", "What àṣẹ costs", "/app/billing", "price invoice fee"),
    );
  }
  if (isOperator) items.push(page("admin", "Admin", "Operator tools", "/app/admin"));
  if (isOwner) {
    items.push({
      id: "pause",
      group: "Actions",
      title: "Pause the agent",
      detail: "Stop new payments for a while",
      words: "stop resume halt",
      href: null,
      action: "pause",
    });
  }
  return items;
}

/**
 * Every dashboard page. Asks the API who the person is first (which also
 * counts them as signed in for the console): no workspace sends them to ask
 * for sandbox access, and the Admin link shows only for operators. Hiding
 * a link or the pause button is not the protection: the API checks every
 * call, and only owners can pause (rule 20).
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const r = await accountApi.get();
  if (!r.ok && r.status === 401) redirect("/sign-in?problem=session");
  const account = r.ok ? r.value : null;
  if (account !== null && account.membership === null && !account.operator) redirect("/access");
  const member = account === null || account.membership !== null;
  const operator = account?.operator === true;

  const current = await currentWorkspace();
  const isOwner = current?.role === "owner";
  // Rule 5: owners and payers manage payees. The API enforces it.
  const managesPayees = isOwner || current?.role === "payer";
  // Rule 5 again: owners and finance viewers see the plan and invoices.
  const seesBilling = isOwner || current?.role === "finance_viewer";
  // Screen 27: everyone but developers, who see agents through their keys.
  const seesAgents = current !== null && current.role !== "developer";
  // One notice is enough: the answer carries the unread count.
  const notices =
    current === null ? null : await workspaceApi.notifications(current.workspace.id, 1);
  const unread = notices?.ok === true ? notices.value.unread : 0;

  return (
    <div className="dash">
      <header className="dash-nav">
        <Link href="/app" className="nav-home" aria-label="àṣẹ home">
          <Wordmark />
        </Link>
        <nav aria-label="Dashboard">
          {member && <Link href="/app">Home</Link>}
          {member && <Link href="/app/receipts">Receipts</Link>}
          {member && current?.role !== "developer" && <Link href="/app/repeating">Repeating</Link>}
          {managesPayees && <Link href="/app/payees">Payees</Link>}
          {seesAgents && <Link href="/app/agents">Agents</Link>}
          {member && <Link href="/app/rules">Rules</Link>}
          {member && <Link href="/app/people">People</Link>}
          {member && <Link href="/app/developers">Developers</Link>}
          {member && <Link href="/app/settings">Settings</Link>}
          {operator && <Link href="/app/admin">Admin</Link>}
        </nav>
        <div className="dash-nav-end">
          {current !== null && (
            <PauseControl
              initial={current.workspace.pause}
              canPause={isOwner}
              // The server's clock, so the words match the first paint.
              nowMs={Date.now()}
            />
          )}
          {member && (
            <Search
              fixed={fixedSearch(isOwner, operator, managesPayees, seesBilling, seesAgents)}
            />
          )}
          {current !== null && (
            <Link
              href="/app/notifications"
              className={`sh-bell${unread > 0 ? " has-unread" : ""}`}
              aria-label={unread > 0 ? `Notifications, ${unread} new` : "Notifications"}
            >
              <BellIcon />
              {unread > 0 && (
                <span className="sh-badge" aria-hidden="true">
                  {unread > 9 ? "9+" : unread}
                </span>
              )}
            </Link>
          )}
          <ThemeToggle />
          <form action="/auth/sign-out" method="post">
            <button type="submit" className="link-button">
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main className="dash-main">{children}</main>
    </div>
  );
}

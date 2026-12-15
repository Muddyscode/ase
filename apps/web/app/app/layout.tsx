import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Wordmark } from "../_components/Wordmark";
import { accountApi } from "../_lib/member-api";
import "./dashboard.css";

export const metadata = { title: "Inbox · àṣẹ", robots: { index: false, follow: false } };

/**
 * Every dashboard page. Asks the API who the person is first (which also
 * counts them as signed in for the console): no workspace sends them to ask
 * for sandbox access, and the Admin link shows only for operators. Hiding
 * the link is not the protection: the API checks every admin call.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const r = await accountApi.get();
  if (!r.ok && r.status === 401) redirect("/sign-in?problem=session");
  const account = r.ok ? r.value : null;
  if (account !== null && account.membership === null && !account.operator) redirect("/access");
  const member = account === null || account.membership !== null;

  return (
    <div className="dash">
      <header className="dash-nav">
        <Link href="/app" className="nav-home" aria-label="àṣẹ inbox">
          <Wordmark />
        </Link>
        <nav aria-label="Dashboard">
          {member && <Link href="/app">Inbox</Link>}
          {member && <Link href="/app/receipts">Receipts</Link>}
          {member && <Link href="/app/developers">Developers</Link>}
          {account?.operator === true && <Link href="/app/admin">Admin</Link>}
        </nav>
        <div className="dash-nav-end">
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

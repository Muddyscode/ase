import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Wordmark } from "../_components/Wordmark";
import "./dashboard.css";

export const metadata = { title: "Inbox · àṣẹ", robots: { index: false, follow: false } };

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <div className="dash">
      <header className="dash-nav">
        <Link href="/app" className="nav-home" aria-label="àṣẹ inbox">
          <Wordmark />
        </Link>
        <nav aria-label="Dashboard">
          <Link href="/app">Inbox</Link>
          <Link href="/app/receipts">Receipts</Link>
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

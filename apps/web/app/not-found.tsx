import Link from "next/link";
import { Wordmark } from "./_components/Wordmark";
import "./not-found.css";

export const metadata = { title: "Not found", robots: { index: false, follow: false } };

/**
 * Screen 12: one line and a way home. The console shows the same words
 * (rule 48), so neither page says anything about what is or isn't there.
 */
export default function NotFound() {
  return (
    <main className="nf">
      <Link href="/" className="nf-home" aria-label="àṣẹ home">
        <Wordmark />
      </Link>
      <div className="nf-body">
        <svg className="nf-seal" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="nf-ring" cx="50" cy="50" r="38" pathLength={100} />
          <circle className="nf-dot" cx="50" cy="50" r="7" />
        </svg>
        <h1>Not found</h1>
        <p>There is nothing at this address.</p>
        <Link href="/" className="nf-link">
          Go to the home page
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" />
          </svg>
        </Link>
      </div>
    </main>
  );
}

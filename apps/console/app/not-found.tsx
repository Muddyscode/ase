import type { Metadata } from "next";
import { connection } from "next/server";
import { Wordmark } from "./_components/Wordmark";
import { publicSite } from "./_lib/settings";
import "./not-found.css";

export const metadata: Metadata = { title: { absolute: "Not found" } };

/**
 * Screen 12. A wrong address and a person who is not an operator see this
 * same page (rule 48), and it matches the public site's Not found, so it
 * says nothing about what is here. The way home goes to the public site
 * (ASE_SITE_URL); with none set, the page shows no link at all, because
 * the console's own "/" would show its sign-in.
 */
export default async function NotFound() {
  await connection();
  const home = publicSite();
  return (
    <main className="nf">
      {home === null ? (
        <span className="nf-home">
          <Wordmark />
        </span>
      ) : (
        <a href={home} className="nf-home" aria-label="àṣẹ home" rel="noreferrer">
          <Wordmark />
        </a>
      )}
      <div className="nf-body">
        <svg className="nf-seal" viewBox="0 0 100 100" aria-hidden="true">
          <circle className="nf-ring" cx="50" cy="50" r="38" pathLength={100} />
          <circle className="nf-dot" cx="50" cy="50" r="7" />
        </svg>
        <h1>Not found</h1>
        <p>There is nothing at this address.</p>
        {home !== null && (
          <a href={home} className="nf-link" rel="noreferrer">
            Go to the home page
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" />
            </svg>
          </a>
        )}
      </div>
    </main>
  );
}

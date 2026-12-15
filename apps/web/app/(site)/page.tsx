import { Approval } from "../_components/Approval";
import { Button } from "../_components/Button";
import { DevTabs } from "../_components/DevTabs";
import { Failover } from "../_components/Failover";
import { Globe } from "../_components/Globe";
import { Footer } from "../_components/Footer";
import { MandateBuilder } from "../_components/MandateBuilder";
import { Receipts } from "../_components/Receipts";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Wordmark } from "../_components/Wordmark";
import { NIGHT_OF_DECLINES } from "../_lib/demo";
import { formatMinor } from "../_lib/money";

/** Three staggered rows of the same night, so the wall reads as hours, not a list. */
const ROWS = [0, 4, 8].map((start) => [
  ...NIGHT_OF_DECLINES.slice(start),
  ...NIGHT_OF_DECLINES.slice(0, start),
]);

const NAV = [
  { label: "Mandates", href: "#mandate" },
  { label: "Receipts", href: "#receipts" },
  { label: "Developers", href: "#developers" },
  { label: "Docs", href: "/docs" },
];

export default function Home() {
  return (
    <>
      <header className="wrap nav">
        <a href="#top" className="nav-home" aria-label="àṣẹ, back to top">
          <Wordmark />
        </a>
        <nav className="nav-links" aria-label="Sections">
          {NAV.map((n) => (
            <a key={n.href} href={n.href}>
              {n.label}
            </a>
          ))}
        </nav>
        <ThemeToggle />
      </header>

      <main id="top">
        <section className="section hero">
          <div className="wrap stack stack--center">
            <h1>Your agents can do everything except pay.</h1>
            <p className="lede">
              Àṣẹ lets a business hand spending to its AI agents. Grant authority once, for a
              purpose and within limits, and every payment explains itself.
            </p>
            <div className="actions">
              <Button href="#mandate">See how it works</Button>
              <Button href="#developers" variant="secondary">
                For developers
              </Button>
            </div>
          </div>

          <Globe />

          <div className="wall" aria-label="A night of declined Naira card payments" role="img">
            {ROWS.map((row, i) => (
              <div className="wall-row" key={i} aria-hidden="true">
                {row.map((d) => (
                  <div className="notice" key={`${d.time}-${d.merchant}`}>
                    <span className="mono notice-time">{d.time}</span>
                    <span className="notice-merchant">{d.merchant}</span>
                    <span className="mono notice-amount">{formatMinor(d.cents, "USD")}</span>
                    <span className="notice-reason">{d.reason}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        <MandateBuilder />

        <Approval />

        <section className="section" id="receipts">
          <div className="wrap stack">
            <h2>Every payment explains itself.</h2>
            <p className="lede">
              Cards abroad, transfers at home, bills before the lights go out. Open any receipt to
              see who asked, why, and which rule allowed it.
            </p>
          </div>
          <Receipts />
          <Failover />
        </section>

        <section className="section" id="developers">
          <div className="wrap dev-grid">
            <div className="stack">
              <h2>Connect an agent in minutes.</h2>
              <p className="lede">
                One MCP server or one REST call. The agent states its task, and gets a clear yes, no
                or wait, with the reason, fast enough to finish its work.
              </p>
              <p className="dev-note">
                Sandbox only: every card is a mock and no real money moves.
              </p>
              <Button href="/docs" variant="secondary">
                Read the docs
              </Button>
            </div>
            <DevTabs />
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}

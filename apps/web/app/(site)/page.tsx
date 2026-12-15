import { Button } from "../_components/Button";
import { DevTabs } from "../_components/DevTabs";
import { DotGlobe } from "../_components/DotGlobe";
import { Footer } from "../_components/Footer";
import { ProductFilm } from "../_components/ProductFilm";
import { Receipts } from "../_components/Receipts";
import { ThemeToggle } from "../_components/ThemeToggle";
import { UseCases } from "../_components/UseCases";
import { Wordmark } from "../_components/Wordmark";
import { NIGHT_OF_DECLINES } from "../_lib/demo";
import { formatMinor } from "../_lib/money";

/** Three staggered rows of the same night, so the wall reads as hours, not a list. */
const ROWS = [0, 4, 8].map((start) => [
  ...NIGHT_OF_DECLINES.slice(start),
  ...NIGHT_OF_DECLINES.slice(0, start),
]);

const STATS = [
  { n: "8", label: "checks before a kobo moves" },
  { n: "3", label: "rails: dollar cards, transfers, bills" },
  { n: "1", label: "seal on every receipt, chained" },
  { n: "0", label: "OTPs at 2am" },
];

const NAV = [
  { label: "How it works", href: "#how" },
  { label: "Use cases", href: "#uses" },
  { label: "Receipts", href: "#receipts" },
  { label: "Developers", href: "#developers" },
  { label: "Docs", href: "/docs" },
];

export default function Home() {
  return (
    <>
      <header className="nav-bar">
        <div className="wrap nav">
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
          <div className="nav-end">
            <ThemeToggle />
            <a href="/sign-in" className="nav-login">
              Log in
            </a>
            <a href="/sign-in" className="button button--primary button--small nav-cta">
              <span className="button-label">Get sandbox access</span>
            </a>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="hero-sky" aria-hidden="true" />
          <div className="wrap stack stack--center hero-copy">
            <a href="/sign-in" className="hero-pill">
              <span className="hero-pill-dot" aria-hidden="true" />
              The sandbox is open. Mock cards, no real money.
              <span className="hero-pill-go">Log in</span>
            </a>
            <h1>Your agents can do everything except pay.</h1>
            <p className="lede">
              Àṣẹ lets a Nigerian business hand spending to its AI agents. Grant authority once, for
              a purpose and within limits, and every payment explains itself.
            </p>
            <div className="actions">
              <Button href="/sign-in">Get sandbox access</Button>
              <Button href="#how" variant="secondary">
                Watch how it works
              </Button>
            </div>
          </div>

          <DotGlobe />

          <ul className="wrap stats">
            {STATS.map((s) => (
              <li key={s.label}>
                <span className="mono stat-n">{s.n}</span>
                <span className="stat-label">{s.label}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="section problem" aria-labelledby="problem-title">
          <div className="wrap stack">
            <span className="eyebrow">The problem</span>
            <h2 id="problem-title">Last night, one Naira card was declined twelve times.</h2>
            <p className="lede">
              Agents can write the code, run the ads and order the stock. Then the card asks for an
              OTP on a phone that is asleep, and the work stops until morning.
            </p>
          </div>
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

        <ProductFilm />

        <UseCases />

        <section className="section" id="receipts">
          <div className="wrap stack">
            <span className="eyebrow">Receipts</span>
            <h2>Every payment explains itself.</h2>
            <p className="lede">
              Cards abroad, transfers at home, bills before the lights go out. Open any receipt to
              see who asked, why, and which rule allowed it.
            </p>
          </div>
          <Receipts />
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

import { Approval } from "../_components/Approval";
import { Button } from "../_components/Button";
import { DevTabs } from "../_components/DevTabs";
import { Footer } from "../_components/Footer";
import { MandateBuilder } from "../_components/MandateBuilder";
import { Receipts } from "../_components/Receipts";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Photo } from "../_components/Photo";
import { Wordmark } from "../_components/Wordmark";
import marketNext from "../_photos/market-next.jpg";
import nightDesk from "../_photos/night-desk.jpg";
import prepaidMeter from "../_photos/prepaid-meter.jpg";
import riderAtGate from "../_photos/rider-at-gate.jpg";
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

          <Photo
            src={nightDesk}
            alt="A dark office at 3am. A phone lies face down beside a closed laptop under one desk lamp."
            sizes="100vw"
            className="photo--band hero-photo"
            priority
          />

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
          <div className="rails-photos">
            <Photo
              src={riderAtGate}
              alt="Dusk at a residential gate. A dispatch rider hands a parcel to a smiling customer."
              sizes="(min-width: 900px) 50vw, 100vw"
              className="rails-photo"
            />
            <Photo
              src={prepaidMeter}
              alt="A prepaid electricity meter on the wall of a house at sunset."
              sizes="(min-width: 900px) 50vw, 100vw"
              className="rails-photo"
            />
          </div>
        </section>

        <section className="section" id="developers">
          <div className="wrap dev-grid">
            <div className="stack">
              <h2>Connect an agent in minutes.</h2>
              <p className="lede">
                One MCP server or one REST call. The agent states its task, and gets a clear yes, no
                or wait, with the reason, fast enough to finish its work.
              </p>
              <p className="dev-note">In development. This is the shape the API will have.</p>
            </div>
            <DevTabs />
          </div>
        </section>

        <section className="section" id="customers">
          <div className="wrap stack stack--center">
            <h2>Customers coming soon.</h2>
            <p className="lede">
              Àṣẹ starts with businesses and the developers who build for them. Traders, families
              and freelancers are next.
            </p>
          </div>
          <Photo
            src={marketNext}
            alt="A busy market in the morning. A trader stands among her goods, reading her phone."
            sizes="100vw"
            className="photo--band customers-photo"
          />
        </section>
      </main>

      <Footer />
    </>
  );
}

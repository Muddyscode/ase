import { Button } from "./_components/Button";
import { CopyButton } from "./_components/CopyButton";
import { ReceiptCarousel } from "./_components/ReceiptCarousel";
import { Shift } from "./_components/Shift";
import { ThemeToggle } from "./_components/ThemeToggle";
import { Wordmark } from "./_components/Wordmark";

const NIGHT: readonly (readonly [string, string, string])[] = [
  ["01:40", "openai.com", "$50.00"],
  ["01:44", "vercel.com", "$20.00"],
  ["01:52", "openai.com", "$50.00"],
  ["02:07", "huggingface.co", "$9.00"],
  ["02:15", "vercel.com", "$20.00"],
  ["02:31", "aws.amazon.com", "$140.00"],
  ["02:46", "openai.com", "$50.00"],
  ["03:02", "vercel.com", "$20.00"],
  ["03:20", "anthropic.com", "$30.00"],
  ["03:38", "github.com", "$4.00"],
  ["03:55", "openai.com", "$50.00"],
  ["04:12", "vercel.com", "$20.00"],
];

/** Three staggered rows of the same night, so the wall reads as hours, not a list. */
const ROWS = [
  NIGHT,
  [...NIGHT.slice(4), ...NIGHT.slice(0, 4)],
  [...NIGHT.slice(8), ...NIGHT.slice(0, 8)],
];

const CODE = `{
  "mcpServers": {
    "ase": {
      "url": "https://ase-api.vercel.app/mcp",
      "headers": { "Authorization": "Bearer \${ASE_AGENT_KEY}" }
    }
  }
}

request_spend({
  amount: "20.00",
  currency: "USD",
  merchant: "vercel.com",
  reason: "Keep the production deploy running."
})`;

export default function Home() {
  return (
    <>
      <header className="wrap nav">
        <a href="#top" className="nav-home" aria-label="àṣẹ, back to top">
          <Wordmark />
        </a>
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
              <Button href="#shift">See how it works</Button>
              <Button href="#developers" variant="secondary">
                For developers
              </Button>
            </div>
          </div>

          <div className="wall" aria-label="Card declined, all night" role="img">
            {ROWS.map((row, i) => (
              <div className="wall-row" key={i} aria-hidden="true">
                {row.map(([time, merchant, amount]) => (
                  <div className="notice" key={`${time}-${merchant}`}>
                    <span className="mono notice-time">{time}</span>
                    <span className="notice-merchant">{merchant}</span>
                    <span className="mono notice-amount">{amount}</span>
                    <span className="notice-status">Declined</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        <Shift />

        <section className="section after">
          <div className="wrap stack">
            <h2>Set the rules once. The work keeps moving.</h2>
            <p className="lede">
              At 3am an agent pays Vercel to keep production up. When an issuer fails mid-payment,
              Àṣẹ routes to another. In the morning, every receipt explains itself.
            </p>
          </div>
          <ReceiptCarousel />
        </section>

        <section className="section" id="developers">
          <div className="wrap dev-grid">
            <div className="stack">
              <h2>Connect an agent in minutes.</h2>
              <p className="lede">
                One MCP server or one REST call. The agent gets a clear yes, no or wait, with the
                reason, fast enough to finish its task.
              </p>
            </div>
            <div className="code">
              <CopyButton text={CODE} />
              <pre>
                <code>{CODE}</code>
              </pre>
            </div>
          </div>
        </section>

        <section className="section close">
          <div className="wrap stack stack--center">
            <h2>Give your agents the authority to spend. Keep the authority to say why.</h2>
            <div className="actions">
              <Button href="https://github.com/Muddyscode/ase" external>
                Follow the build
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="wrap footer">
        <Wordmark />
      </footer>
    </>
  );
}

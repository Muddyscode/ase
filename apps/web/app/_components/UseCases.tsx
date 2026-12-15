import type { CSSProperties } from "react";
import { formatMinor } from "../_lib/money";
import { USE_CASES, type Outcome } from "../_lib/stories";

const LABEL: Record<Outcome, string> = {
  sealed: "Paid",
  waited: "You approved",
  blocked: "Blocked",
};

/** Whole percent of the budget spent, for the bar. */
const percent = (spent: bigint, budget: bigint) => Number((spent * 100n) / budget);

/**
 * Four kinds of Nigerian business, each with its own agent and mandate. The
 * payments light up in turn, like a feed, so the cards feel alive without
 * moving the layout.
 */
export function UseCases() {
  return (
    <section className="section uses" id="uses" aria-labelledby="uses-title">
      <div className="wrap stack">
        <span className="eyebrow">Built for Nigeria</span>
        <h2 id="uses-title">Built for how Nigerian businesses actually pay.</h2>
        <p className="lede">
          Dollar tools at 2am, riders on pickup, prepaid meters before the lights go, diesel before
          the weekend. Each agent spends inside its own mandate, and asks you about the big ones.
        </p>
      </div>
      <div className="wrap uses-grid">
        {USE_CASES.map((u, ci) => (
          <article className="use" key={u.id} style={{ "--card": ci } as CSSProperties}>
            <header className="use-head">
              <span className="use-where">{u.where}</span>
              <h3>{u.who}</h3>
              <p className="use-line">{u.line}</p>
            </header>
            <ul className="use-feed" aria-label={`${u.agent} payments`}>
              {u.payments.map((p, i) => (
                <li
                  className="use-row"
                  key={p.payee}
                  data-outcome={p.outcome}
                  style={{ "--row": i } as CSSProperties}
                >
                  <i className="use-dot" aria-hidden="true" />
                  <span className="use-payee">
                    {p.payee}
                    <span className="use-note">{p.note}</span>
                  </span>
                  <span className="use-amount">
                    <span className="mono">
                      {formatMinor(p.minor, p.currency).replace(/\.00$/, "")}
                    </span>
                    <span className="use-status">{LABEL[p.outcome]}</span>
                  </span>
                </li>
              ))}
            </ul>
            <footer className="use-foot">
              <span>
                {u.agent} this month
                <span className="mono">
                  {" "}
                  {formatMinor(u.spentKobo, "NGN").replace(/\.00$/, "")} of{" "}
                  {formatMinor(u.budgetKobo, "NGN").replace(/\.00$/, "")}
                </span>
              </span>
              <span className="use-bar" aria-hidden="true">
                <span
                  className="use-bar-fill"
                  style={{ "--fill": `${percent(u.spentKobo, u.budgetKobo)}%` } as CSSProperties}
                />
              </span>
            </footer>
          </article>
        ))}
      </div>
    </section>
  );
}

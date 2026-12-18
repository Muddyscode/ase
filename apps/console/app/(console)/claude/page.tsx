import type { Metadata } from "next";
import { consoleApi, isError, requireSession, settle } from "../../_lib/console-api";
import { compact, percentUsed, usd, usdInput } from "../../_lib/format";
import { Submit } from "../../_components/Submit";
import { changeClaude } from "../actions";
import { ActionForm } from "../ActionForm";
import { Problem } from "../Problem";

export const metadata: Metadata = { title: "Claude and limits" };

/**
 * Screen 37. Spend is Àṣẹ's own estimate from token counts. The limit and
 * the switch apply to sandboxes only; live workspaces always reach Claude
 * (migration 0019, app.claude_allowed).
 */
export default async function Claude() {
  const c = settle(await consoleApi(await requireSession()).claude());
  if (isError(c)) {
    return (
      <>
        <h1>Claude and limits</h1>
        <Problem message={c.error} />
      </>
    );
  }
  const used = percentUsed(c.sandboxSpendMonth.minor, c.monthlyLimit.minor);
  return (
    <>
      <h1>Claude and limits</h1>
      <p className="muted">
        What Claude cost this month, estimated from token counts. The limit and the switch apply to
        sandboxes only; live workspaces always reach Claude.
      </p>
      <div className="tiles">
        <div className="tile">
          <div className="label">Sandboxes this month</div>
          <div className="value money">{usd(c.sandboxSpendMonth.minor)}</div>
          <div className="bar" role="img" aria-label={`${used}% of the monthly limit`}>
            <span style={{ width: `${used}%` }} />
          </div>
          <div className="muted">of {usd(c.monthlyLimit.minor)}</div>
        </div>
        <div className="tile">
          <div className="label">Everyone this month</div>
          <div className="value money">{usd(c.spendMonth.minor)}</div>
        </div>
        <div className="tile">
          <div className="label">Calls today, this month</div>
          <div className="value">
            {compact(c.callsToday)}, {compact(c.callsMonth)}
          </div>
        </div>
        <div className="tile">
          <div className="label">Tokens this month, in and out</div>
          <div className="value">
            {compact(c.inputTokensMonth)}, {compact(c.outputTokensMonth)}
          </div>
        </div>
      </div>

      <h2>Monthly limit for sandboxes</h2>
      <ActionForm action={changeClaude} className="inline">
        <input type="hidden" name="step" value="limit" />
        <input
          name="monthlyLimit"
          type="text"
          inputMode="decimal"
          defaultValue={usdInput(c.monthlyLimit.minor)}
          aria-label="Monthly limit in US dollars"
        />
        <Submit className="small">Save limit</Submit>
      </ActionForm>

      <h2>Claude for sandboxes</h2>
      <p className="muted">
        {c.checksEnabled
          ? "On. Sandboxes reach Claude until their spend this month reaches the limit."
          : "Off. Sandboxes do not reach Claude. Live workspaces still do."}
      </p>
      <ActionForm action={changeClaude}>
        <Submit
          className={c.checksEnabled ? "small" : "primary small"}
          name="step"
          value={c.checksEnabled ? "checks-off" : "checks-on"}
        >
          {c.checksEnabled ? "Turn off" : "Turn on"}
        </Submit>
      </ActionForm>
    </>
  );
}

import type { Metadata } from "next";
import { Button } from "../../_components/Button";
import { ConnectPanel } from "../../_components/ConnectPanel";
import { DevTabs } from "../../_components/DevTabs";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = {
  title: "Developers",
  description: "Connect an agent to Àṣẹ over MCP or REST in the sandbox.",
};

const TOOLS = [
  ["request_spend", "Ask to pay a saved payee by transfer or bill, with the task and the reason."],
  [
    "get_intent_status",
    "Read where a request stands: decided, waiting for a person, sent, settled.",
  ],
  [
    "pay_checkout",
    "Pay a merchant's registered checkout with an approved single-use card. The agent never sees the number.",
  ],
  ["list_payees", "The saved payees this mandate allows, last four digits only."],
  ["check_budget", "What is left this period, what is waiting, and the lines that ask a person."],
  ["get_receipt", "The signed receipt for a settled payment."],
] as const;

export default function DevelopersPage() {
  return (
    <InnerPage
      path="/developers"
      title="Connect an agent in minutes."
      lede="One MCP server or one REST call. Your agent states its task and gets a clear yes, no or wait, with the reason, fast enough to finish its work."
    >
      <section className="section section--tight">
        <div className="wrap">
          <ConnectPanel />
        </div>
      </section>

      <section className="section section--tight">
        <div className="wrap dev-grid">
          <div className="stack rise">
            <h2>Quick start</h2>
            <ol className="plain-steps">
              <li>Request API access. A person reads it, and you get a sandbox.</li>
              <li>Make an agent key on the Developers page in your dashboard. It is shown once.</li>
              <li>Add the Àṣẹ MCP server to your client with that key, as in the config here.</li>
              <li>Save a payee, then ask your agent to pay it.</li>
            </ol>
            <div className="dev-actions">
              <Button href="/developers/request">Request API access</Button>
              <Button href="/docs" variant="secondary">
                Read the API reference
              </Button>
            </div>
          </div>
          <DevTabs />
        </div>
      </section>

      <Block title="The six tools">
        <dl className="tool-list">
          {TOOLS.map(([name, what]) => (
            <div key={name}>
              <dt className="mono">{name}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </Block>

      <Block title="Keys and retries">
        <p>
          Agent keys are secret and scoped to one agent and its mandate. Every request carries a
          requestRef: retry with the same one after a timeout and it can never pay twice. A blocked
          request stays blocked; the agent is told to tell you why, not to rephrase and try again.
        </p>
        <p>
          There are two ways to connect. The hosted connector uses one sign-in (OAuth): you pick the
          workspace and its limits, and no key is copied anywhere. The local MCP server shown here
          uses an agent key.
        </p>
      </Block>
    </InnerPage>
  );
}

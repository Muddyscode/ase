import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";
import { RailsLine } from "../../_components/RailsLine";

export const metadata: Metadata = {
  title: "Security",
  description: "How Àṣẹ keeps an agent's spending inside the mandate.",
};

export default function SecurityPage() {
  return (
    <InnerPage
      path="/security"
      title="The agent asks. The mandate decides."
      lede="Àṣẹ is built so that a confused or compromised agent still cannot pay outside the lines you set."
    >
      <section className="section section--tight">
        <div className="wrap rise">
          <RailsLine />
        </div>
      </section>
      <Block title="Eight checks on every payment">
        <p>
          The agent&rsquo;s key is active; the mandate is active; the amount is under the
          single-payment cap and inside the period budget; the payee is allowed; it is not a burst
          of repeats; it is inside the hours you set; and anything over your line waits for you. A
          payment that fails a check is blocked and stays blocked.
        </p>
      </Block>
      <Block title="Saved payees only">
        <p>
          Transfers and bills go only to payees you saved, and a new payee waits through a
          cooling-off period before it can be paid. An agent cannot add a payee or change an account
          number.
        </p>
      </Block>
      <Block title="Receipts you can check">
        <p>
          Every payment&rsquo;s receipt is sealed and chained to the one before it, so a receipt
          that was changed or removed shows.
        </p>
      </Block>
      <Block title="Keys and sign-in">
        <p>
          People sign in by email. Agent keys are shown once and stored only as hashes. Making a new
          key replaces the old one. Every admin action is checked by the API, not only hidden in the
          interface.
        </p>
      </Block>
    </InnerPage>
  );
}

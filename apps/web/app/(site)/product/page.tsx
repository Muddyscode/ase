import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";
import { NightTimeline } from "../../_components/NightTimeline";
import { RailsLine } from "../../_components/RailsLine";
import { ReceiptNotification } from "../../_components/ReceiptNotification";
import { ScenarioPlayer } from "../../_components/ScenarioPlayer";

export const metadata: Metadata = {
  title: "Product",
  description:
    "Mandates, approvals, receipts and rails: how Àṣẹ lets an agent pay a business's bills.",
};

export default function ProductPage() {
  return (
    <InnerPage
      path="/product"
      title="An agent that pays inside the lines you draw."
      lede="You write the mandate once. The agent pays what fits, asks you about what doesn't, and every payment leaves a receipt you can check."
    >
      <section className="section section--tight">
        <div className="wrap">
          <ScenarioPlayer />
        </div>
      </section>

      <Block title="Mandates">
        <p>
          A mandate is the authority you give one agent: what it is for, a monthly budget, a cap on
          any single payment, who it may pay, the hours it may pay in, and the amount above which it
          must ask you first. Every number is yours to set, and you can pause it at any time.
        </p>
      </Block>

      <Block title="Approvals">
        <p>
          When a payment is over your line, the agent waits and you get one clear request: who, how
          much, and why. Approve or reject it from your inbox. If nobody answers in 24 hours it
          expires, and the agent is told to ask again rather than try another way.
        </p>
      </Block>

      <section className="section section--tight">
        <div className="wrap receipts-grid">
          <div className="stack rise">
            <h2>Receipts</h2>
            <p className="lede">
              Every payment gets a receipt that shows the agent&rsquo;s reason and every check it
              passed. Receipts are sealed and chained, so a changed or missing one shows.
            </p>
          </div>
          <ReceiptNotification />
        </div>
      </section>

      <section className="section section--tight">
        <div className="wrap stack rise">
          <h2>Rails</h2>
          <RailsLine />
        </div>
      </section>

      <section className="section section--tight">
        <div className="wrap stack rise">
          <h2>The same night, twice.</h2>
        </div>
        <div className="wrap">
          <NightTimeline />
        </div>
      </section>
    </InnerPage>
  );
}

import type { Metadata } from "next";
import { Button } from "../../_components/Button";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = { title: "Pricing", description: "The Àṣẹ sandbox is free." };

export default function PricingPage() {
  return (
    <InnerPage
      path="/pricing"
      title="The sandbox is free."
      lede="Build and test with mock money for as long as you like. Live payments, and their prices, come later."
    >
      <section className="section section--tight">
        <div className="wrap price-grid rise">
          <div className="price panel">
            <p className="price-name">Sandbox</p>
            <p className="price-amount">Free</p>
            <ul>
              <li>Mandates, approvals and sealed receipts</li>
              <li>The MCP server and the REST API</li>
              <li>Transfers and bills with mock money</li>
              <li>Fair-use limits while the sandbox is in preview</li>
            </ul>
            <Button href="/sign-in">Get sandbox access</Button>
          </div>
          <div className="price panel price--next">
            <p className="price-name">Live</p>
            <p className="price-amount">Coming later</p>
            <ul>
              <li>A monthly plan for each business</li>
              <li>A small flat fee per payment, shown before you turn it on</li>
              <li>No percentage of your payments</li>
            </ul>
            <p className="caption">
              The plan and the fee are proposals. Nothing live is charged today.
            </p>
          </div>
        </div>
      </section>
      <Block title="Why a flat fee">
        <p>
          A diesel order and a toll cost the same to check against a mandate, so they should cost
          the same to run. A flat fee per payment keeps a ₦600,000 diesel order from costing more
          than a ₦2,000 toll for no reason.
        </p>
      </Block>
    </InnerPage>
  );
}

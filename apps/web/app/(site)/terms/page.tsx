import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = { title: "Terms", description: "Terms for the Àṣẹ sandbox." };

export default function TermsPage() {
  return (
    <InnerPage
      path="/terms"
      title="Sandbox terms"
      lede="Short and plain, because the sandbox moves no real money."
      close={false}
    >
      <Block title="What the sandbox is">
        <p>
          The Àṣẹ sandbox is a preview for testing. Every payment in it uses mock money, and nothing
          in it is a bank account, a deposit or a payment service.
        </p>
      </Block>
      <Block title="What we ask of you">
        <p>
          Use it to build and test. Do not use real account details you are not allowed to share,
          try to break other people&rsquo;s sandboxes, or use it for anything unlawful. We may pause
          or close a sandbox to keep the service safe.
        </p>
      </Block>
      <Block title="No promises yet">
        <p>
          The sandbox is offered as it is, and it may change or stop. Live payments will come with
          full terms before anyone can turn them on.
        </p>
      </Block>
    </InnerPage>
  );
}

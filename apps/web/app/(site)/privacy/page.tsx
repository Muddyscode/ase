import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What the Àṣẹ sandbox keeps about you.",
};

export default function PrivacyPage() {
  return (
    <InnerPage
      path="/privacy"
      title="Privacy"
      lede="What the sandbox keeps, and why."
      close={false}
    >
      <Block title="What we keep">
        <p>
          Your email address, to sign you in and to tell you when your sandbox is approved. What you
          create in the sandbox: mandates, saved payees, agents, requests and receipts. Basic
          records of sign-ins and admin actions, to keep the service safe.
        </p>
      </Block>
      <Block title="What we don&rsquo;t do">
        <p>
          We do not sell your data or use it for advertising. Agent keys are stored only as hashes.
          Saved payees show only their last four digits to an agent.
        </p>
      </Block>
      <Block title="Your choices">
        <p>
          You can ask us to delete your sandbox and its data by opening an issue from the Contact
          page.
        </p>
      </Block>
    </InnerPage>
  );
}

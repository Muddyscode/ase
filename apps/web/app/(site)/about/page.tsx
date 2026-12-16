import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = { title: "About", description: "Why Àṣẹ exists." };

export default function AboutPage() {
  return (
    <InnerPage
      path="/about"
      title="Authority, given on purpose."
      lede="Àṣẹ is Yoruba for authority: the power to make things happen, and “so be it.”"
    >
      <Block title="Why we are building it">
        <p>
          Nigerian businesses already run on people paying bills at odd hours: diesel at midnight,
          the meter before the power goes, riders the moment they deliver. Agents can now do that
          work. What they lack is authority that is clear, limited and easy to take back.
        </p>
        <p>
          Àṣẹ gives an agent exactly that, and keeps a record of every time it was used. It is being
          built in the open, in Nigeria.
        </p>
      </Block>
    </InnerPage>
  );
}

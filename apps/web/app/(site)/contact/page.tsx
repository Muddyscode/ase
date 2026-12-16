import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";

export const metadata: Metadata = { title: "Contact", description: "How to reach the Àṣẹ team." };

const ISSUES = "https://github.com/Muddyscode/ase/issues";

export default function ContactPage() {
  return (
    <InnerPage
      path="/contact"
      title="Talk to us."
      lede="Questions about the sandbox, a bug, or a business you want Àṣẹ to work for."
      close={false}
    >
      <Block title="During the sandbox">
        <p>
          Open an issue on{" "}
          <a href={ISSUES} target="_blank" rel="noopener noreferrer">
            the Àṣẹ repository
          </a>
          . Please never post keys, account numbers or anything private there.
        </p>
      </Block>
    </InnerPage>
  );
}

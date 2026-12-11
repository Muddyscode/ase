import { VerifyButton } from "../_components/VerifyButton";

export const metadata = { title: "Receipts · àṣẹ" };

export default function ReceiptsPage() {
  return (
    <section className="receipts-page">
      <h1 className="dash-title">Receipts</h1>
      <p className="muted">
        Every finished intent is sealed into one chain: each receipt carries the hash of the one
        before it and a signature. Change any line anywhere and the check below names where.
      </p>
      <VerifyButton />
    </section>
  );
}

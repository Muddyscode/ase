"use client";

import { InvoiceIcon, PrintIcon } from "../../../_components/Icons";

/**
 * Print, or save as a PDF from the same dialog: the browser makes the file,
 * so nothing about the payment goes to another server (unit 58). Print CSS
 * shows only the receipt card.
 */
export function PrintReceipt() {
  function print(event: React.MouseEvent<HTMLButtonElement>) {
    const card = event.currentTarget.closest<HTMLElement>("[data-receipt]");
    if (card === null) return;
    card.dataset.printing = "";
    const done = () => {
      delete card.dataset.printing;
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    window.print();
  }

  return (
    <>
      <button type="button" className="rc-action" onClick={print}>
        <PrintIcon className="rc-action-icon" />
        Print
      </button>
      <button
        type="button"
        className="rc-action"
        onClick={print}
        title="Choose Save as PDF in the print dialog"
      >
        <InvoiceIcon className="rc-action-icon" />
        Save as PDF
      </button>
    </>
  );
}

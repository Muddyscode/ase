"use client";

import { PrintIcon } from "../../_components/Icons";

/**
 * Rule 37: an invoice can be printed or saved as a PDF. The browser's own
 * print dialog does both ("Save as PDF"), so nothing is made on a server.
 * Only the invoice this button sits in is printed; print CSS hides the rest.
 */
export function PrintInvoice({ month }: { month: string }) {
  function print(event: React.MouseEvent<HTMLButtonElement>) {
    const invoice = event.currentTarget.closest("details");
    if (invoice === null) return;
    invoice.open = true;
    invoice.dataset.printing = "";
    const done = () => {
      delete invoice.dataset.printing;
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    window.print();
  }

  return (
    <button type="button" className="st-print" onClick={print}>
      <PrintIcon className="st-print-icon" />
      Print or save as PDF
      <span className="sh-hidden">, {month}</span>
    </button>
  );
}

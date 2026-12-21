# Unit 58: Receipt detail (screen 24)

One payment's receipt at `/app/receipts/{id}`, built against Figma frame 5:1362.

## What it shows

- The seal as a stamp, the receipt number, the state.
- Payee and amount (with the naira value for a dollar payment).
- Paid by, For, Approved by, Prepared by, Rail, Paid.
- The eight checks the rules ran, from the rules' own decision, in the engine's order.
- The seal line: the newest hash, shortened, and the chain entry it links to.
- Print, Save as PDF and Verify seal.

## Changes outside the page

- `GET /v1/payments/{id}` now returns `receipt.seq`: the receipt's place in the
  workspace chain. Added to `ReceiptSummary`, the contract and the wire. No
  database change.
- `workspaceApi.payment` and `workspaceApi.verifyReceipt` in the web app.
- The intent page links to the receipt.

## Assumptions to check

1. **Receipt number** is `AS-{YYMM}-{place}`: the month the payment was asked
   for, in Lagos time, and its chain place padded to four digits. Figma shows
   `AS-2612-0431` but does not say what the parts mean.
2. **Times are in Lagos time, shown as WAT.** The workspace response has no
   time zone yet.
3. **Print and Save as PDF both open the browser's print dialog.** The browser
   makes the PDF, so the payment never goes to a PDF server. Figma says
   "Download PDF"; the button says "Save as PDF" because that is what happens.
4. **Approved by shows name and time, not "passkey".** The answers record has
   no sign-in method yet.
5. **"Chained to entry N"** names the chain entry before this receipt, which
   may belong to another payment, rather than another receipt's number.
6. **Developers get a plain message**, as the API refuses them payment detail.

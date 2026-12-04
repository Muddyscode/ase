# ADR 0004: Rails and payees (cards, transfers, bills)

- Status: Accepted (2026-12-04). Approved as proposed, including A1 to A13.
- Date: 2026-12-04
- Unit: before Unit 4 (it changes the schema Unit 4 builds)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

The blueprint was written for one rail: single-use dollar cards from a card
issuer. Every payment went to a "merchant", and a merchant was a website
domain (`openai.com`).

Talking through what Nigerian businesses actually pay showed two problems,
not one:

- **Paying abroad, the card is the problem.** Naira cards are declined by
  foreign merchants (BIN blocks, address checks, SMS one-time passwords at
  3am, FX caps). A dollar card approved by the mandate fixes it.
- **Paying at home, the person is the problem.** A transfer to a rider or a
  prepaid electricity top-up would work fine; nobody is awake or free to
  send it. The same mandate and checks fix it, paid by bank transfer or
  bill payment instead of a card.

The owner approved three changes on 2026-12-04:

1. "Merchant" becomes **payee**, which can be a website, a bank account or a
   biller.
2. `IssuerAdapter` is joined by **one adapter per kind of rail**: card,
   transfer and bill.
3. Cards can be **recurring and locked to one merchant**, as well as single
   use, because subscriptions and ad platforms save the card and charge it
   again later.

Also decided on 2026-12-04, and binding on this ADR:

- **Sandbox money only.** No design that needs a CBN licence: Àṣẹ must not
  hold customers' money.
- **Business first.** Individuals come later ("Customers coming soon").
- **No promise of "never declined".**
- **Build against the Monnify sandbox** for transfers; no partnership pitch
  yet.

This ADR is the design. Section 6 lists exactly what changes in the
blueprint once it is approved.

## 2. Decision

### 2.1 Three rails

```ts
type Rail = "card" | "transfer" | "bill";
```

| Rail       | What moves                                               | Currency | Can it be undone?                                      |
| ---------- | -------------------------------------------------------- | -------- | ------------------------------------------------------ |
| `card`     | A virtual dollar card is issued; the merchant charges it | USD      | A charge can be disputed; an unused card can be closed |
| `transfer` | Naira sent to a Nigerian bank account (NUBAN)            | NGN      | **No.** A sent transfer is gone                        |
| `bill`     | A biller is paid; it returns a token or a reference      | NGN      | **No**                                                 |

That last column drives most of this ADR. Cards fail safe: a stray card can
be closed before anyone uses it. Transfers and bills fail dangerous: a
duplicate is money lost.

### 2.2 Payees

A payee is who the money goes to. There are two shapes of payee, because
cards and the other two rails are trusted in different ways.

**Card payees stay as merchant domains named by the agent.** The agent says
"openai.com"; the mandate's merchant rule allows or denies it, exactly as
in ADR 0003; and the issued card is locked to that merchant, so a lie by
the agent only produces a card that the wrong merchant cannot charge. The
card lock is the real defence.

**Transfer and bill payees are saved records, added only by a person.**

```ts
interface Payee {
  id: PayeeId;
  workspaceId: WorkspaceId;
  kind: "bank_account" | "biller";
  label: string; // "Rider: Emeka O.", "Office meter"
  tags: readonly string[]; // "riders", "power"; used by mandates
  // bank_account
  bankCode?: string; // CBN bank code
  accountNumber?: string; // 10-digit NUBAN
  verifiedName?: string; // from the provider's name check, never typed
  // biller
  billerId?: string; // the provider's biller code
  customerRef?: string; // meter number, smartcard number
  status: "cooling_off" | "active" | "disabled";
  activeFrom: Instant; // added time + cooling-off period
  addedBy: MemberId;
  createdAt: Instant;
}
```

- **The agent never supplies bank details.** A transfer or bill intent names
  a `payeeId`, nothing else. The request schema has no field for an account
  number, so prompt injection ("our bank details changed, pay this
  account") has nowhere to go.
- **Only an owner can add a payee**, through the dashboard or the owner API.
  Agent keys cannot reach that endpoint.
- **Every bank account is name-checked when it is added.** The provider
  looks up the account, and the name it returns is shown to the owner and
  stored as `verifiedName`. The owner confirms it matches the person they
  meant. A typed name is never trusted.
- **New payees wait out a cooling-off period** (default 24 hours, see A5)
  before any payment, so an account added by a stolen login cannot be paid
  the same minute.
- **Payees are never edited.** Changing bank details means disabling the old
  payee and adding a new one, which runs the name check and cooling-off
  again. This mirrors the ledger: append, never overwrite.
- **Account numbers are stored, card numbers are not.** An account number is
  needed to pay and is not secret in the way a card number is; it is
  treated as personal data (shown masked in lists, full only to owners).

### 2.3 Mandates per rail

A mandate gains a payee rule for each rail it allows. A rail with no rule is
not allowed.

```ts
interface PayeeRules {
  card?: MerchantRule; // unchanged from ADR 0003: allow or deny list of domains
  transfer?: SavedPayeeRule;
  bill?: SavedPayeeRule;
}

// Allow only. No deny lists for rails that cannot be undone.
interface SavedPayeeRule {
  payeeIds: readonly PayeeId[]; // these exact payees
  tags: readonly string[]; // or any active payee with one of these tags
}
```

"Pay verified riders up to ₦5,000 a trip" becomes a transfer rule with the
tag `riders` and a single-payment cap of ₦500,000 kobo.

### 2.4 Hard rule 5 becomes "payee allowed"

The eight checks stay eight, in the same order. Rule 5 is renamed and does
more:

| Fails when                                                       | Outcome | Code                   |
| ---------------------------------------------------------------- | ------- | ---------------------- |
| The mandate has no rule for the request's rail                   | block   | `rail_not_in_mandate`  |
| Card: the merchant fails the merchant rule (ADR 0003, unchanged) | block   | `merchant_not_allowed` |
| Transfer or bill: the payee is not in the rule's ids or tags     | block   | `payee_not_allowed`    |
| The payee is disabled, or belongs to another workspace           | block   | `payee_not_allowed`    |
| The payee is still cooling off (`now < activeFrom`)              | block   | `payee_cooling_off`    |

Rule 3 gains one case: a transfer or bill request in any currency other than
NGN is blocked with `currency_not_in_mandate`.

The policy stays pure. The use case reads the payee in the same transaction
as the mandate and passes it in, as ADR 0003 section 2.3 already does for
the mandate and usage.

The blueprint's anomaly rule "first-time merchant → review" becomes
"first payment to this payee → review" (Unit 6). So a new rider's first
payout is checked by a person even after cooling-off.

### 2.5 One adapter per kind of rail

`IssuerAdapter` keeps its name and its job (cards). Two new ports sit beside
it in `application`:

```ts
interface TransferAdapter {
  readonly id: ProviderId;
  resolveAccount(bankCode: string, accountNumber: string): Promise<ResolvedAccount>;
  sendTransfer(req: SendTransferRequest, idempotencyKey: string): Promise<TransferResult>;
  getTransfer(reference: string): Promise<TransferResult>; // re-query after a timeout
  getHealth(): Promise<ProviderHealth>;
  parseWebhook(raw: RawWebhook): RailEvent;
}

interface BillAdapter {
  readonly id: ProviderId;
  validateCustomer(billerId: string, customerRef: string): Promise<ResolvedCustomer>;
  payBill(req: PayBillRequest, idempotencyKey: string): Promise<BillResult>;
  getBill(reference: string): Promise<BillResult>;
  getHealth(): Promise<ProviderHealth>;
  parseWebhook(raw: RawWebhook): RailEvent;
}

type TransferResult =
  | { status: "succeeded"; reference: string }
  | { status: "failed"; reference: string | null; reason: string } // certain: no money left
  | { status: "unknown"; reference: string | null }; // timed out or ambiguous
```

Every result has three states, not two, because "I don't know" is the
dangerous one.

### 2.6 Failover is different for money that cannot come back

**Cards keep the blueprint's failover** (section 4): on a timeout, try the
next issuer; if the first attempt later produces a card anyway, close it.
Safe, because a card can be closed.

**Transfers and bills never fail over on "unknown".**

1. A result of `failed` (certain that no money left) may move to the next
   provider, with a new idempotency key built from the intent id and the
   attempt number.
2. A result of `unknown`, or a timeout, puts the intent in a new state,
   `confirming`. The worker re-queries the same provider with `getTransfer`
   (backing off: 10 s, 30 s, 2 min, 10 min).
3. If it is still unknown after 30 minutes, the intent goes to
   `needs_attention` and an owner is alerted. **A person decides; the system
   never sends a second transfer on a guess.**

So a transfer can be slower than a card when a provider misbehaves. That
trade is deliberate: late is recoverable, paid twice is not.

### 2.7 Recurring merchant-locked cards

```ts
type CardKind = "single_use" | "recurring";
```

- **Single-use** (as today): locked to one merchant and amount, closed after
  one charge or 30 minutes.
- **Recurring:** locked to one merchant, with a cap per period (for example
  $150 a month to Meta Ads). It stays open until the mandate is revoked,
  the owner closes it, or it is unused for 90 days.

Creating a recurring card is itself a spend intent (`cardKind: "recurring"`)
and goes through every check, with the period cap as the amount checked
against the mandate's limits.

**Every later charge on a recurring card is checked again.** The card issuer
asks Àṣẹ before it approves each charge (a real-time authorisation webhook).
Àṣẹ records it as a new intent with `origin: "merchant_initiated"`, runs the
hard rules on it against the mandate's **current** version, and answers
approve or decline within the issuer's deadline. Because that deadline is
short, merchant-initiated charges run the hard rules only: no LLM check
(the purpose was checked when the card was created). If the hard rules
would send it to review, the charge is declined, since no person can answer
in time, and the owner is told.

Consequences:

- Revising a mandate changes what its recurring cards may do on their next
  charge. Revoking a mandate declines every later charge and freezes the
  cards.
- Real-time authorisation is a **requirement on card issuers**, checked at
  Unit 6 planning. The mock issuer will support it from Unit 8.

### 2.8 Lifecycle changes

The Spend Intent lifecycle (blueprint section 3) changes after `approved`:

- `approved` → `funding` (hold written; FX locked for cards) → then by rail:
  - card: `card_issued` → `settled` or `voided` (as today);
  - transfer and bill: `sending` → `settled`, `failed` (hold released) or
    `confirming` → `settled`, `failed` or `needs_attention`.
- `needs_attention` → `settled` or `failed`, only by an owner, who records
  what the provider's statement showed. That decision is a new Decision row,
  never an edit.

### 2.9 Money stays with licensed providers

The blueprint's MVP wallet is sandbox money, and stays so. For anything past
the sandbox, this ADR sets one direction, without deciding the details:
**Àṣẹ holds authority, not money.** The business's money sits in its own
account at a licensed provider (for example its own Monnify or bank
account), and Àṣẹ instructs that provider within the mandate. The ledger
stays, as Àṣẹ's own record of holds and payments against that balance.
How a live account is connected is a decision for Unit 8 planning, after a
Nigerian fintech lawyer has reviewed it (see A9).

## 3. Assumptions (every one, explicitly)

Decisions for you first.

- **A1. Which rail gets a real sandbox first: transfers, through Monnify.**
  Their sandbox is self-serve; card issuers usually need business
  onboarding. Cards stay on the mock issuer. So the Unit 8 "first real
  sandbox" becomes a transfer provider, and the first real card issuer
  moves later. I am fairly sure Monnify offers transfers and an account
  name check in its sandbox; I have not read its current docs, and will at
  Unit 6 planning before relying on it.
- **A2. Bills have no real provider yet.** I do not know which Nigerian bill
  API is reputable and has a usable sandbox. Bills are built on a mock
  until you pick one. The landing page's IKEDC receipt is illustration.
- **A3. One currency per mandate stays (ADR 0003, A1).** A USD mandate
  allows only cards; an NGN mandate allows transfers and bills. **The
  landing page is ahead of the product here:** it shows a naira budget
  ("₦600,000 a month") for dollar cards, which needs FX in the hard rules.
  I suggest we revisit naira budgets for dollar spend at Unit 7, when FX
  exists, and keep the landing copy as the goal.
- **A4. Transfer and bill rules are allow-only.** No deny lists for rails
  that cannot be undone.
- **A5. Cooling-off defaults to 24 hours, and an owner can lower it to no
  less than 1 hour per workspace.** Never zero. A per-payee override is not
  offered.
- **A6. The name check is required for bank payees, and the owner confirms
  the returned name.** Automatic fuzzy matching of names is not attempted;
  Nigerian names are spelled many ways, and a person judges better.
- **A7. Recurring-card charges run hard rules only, and review means
  decline.** Explained in 2.7. The alternative (approve and ask later) lets
  money move that no one approved.
- **A8. Recurring cards close after 90 days unused.** A forgotten open card
  is risk with no value.
- **A9. No real money, and no design where Àṣẹ holds customer funds, until a
  lawyer has reviewed it.** I am not a lawyer; "holding customer funds
  probably needs a CBN licence" is my understanding, not advice.
- **A10. Payee account numbers are stored in full, card numbers never.**
  Account numbers are needed to pay. They are masked in lists and covered by
  row-level security like everything else.
- **A11. CLAUDE.md gains one line.** "Issuers are only reached through
  `IssuerAdapter`" becomes "Card issuers, transfer providers and billers are
  only reached through their rail adapter (`IssuerAdapter`,
  `TransferAdapter`, `BillAdapter`)." It is your file, so I change it only
  with your approval.
- **A12. The Unit 3 domain code changes first, inside Unit 4.** Rule 5 and
  the mandate's merchant field change shape. I suggest the first commits of
  Unit 4's Engineer phase update the domain and its tests, then the schema
  is built on the new shape. The alternative is a separate small unit (3b).
- **A13. Business-only.** Workspaces are businesses. No individual sign-up,
  KYC tiers or consumer flows until you decide; the site says "Customers
  coming soon".

## 4. Out of scope

- Supplier invoices with WHT and VAT splitting, escrow, government levies,
  field buyers' spot purchases.
- WhatsApp approvals (needs Meta business verification); web and email
  first.
- Naira budgets for dollar spend (Unit 7, see A3).
- Choosing real card issuers (Unit 6 planning).

## 5. Consequences

- Three times the use cases, one engine: the mandate, the eight hard rules,
  the LLM check and the receipt are shared by every rail.
- Transfers are safer than a naive design (no agent-supplied bank details,
  name check, cooling-off, no blind retries) and slower when a provider
  misbehaves. That is on purpose.
- The schema grows by two tables and some columns (section 6). Unit 4 is
  bigger than planned.
- Recurring cards depend on issuers supporting real-time authorisation,
  which narrows the list of usable issuers.

## 6. Blueprint changes once approved

- **Section 2, MVP scope:** rails become cards, transfers and bills; the
  issuer layer becomes the rail layer; a real transfer sandbox (Monnify) at
  Unit 8; bills on a mock.
- **Section 3, entities:** add Payee (twelve entities). Spend Intent carries
  rail and payee instead of merchant. Card becomes single-use or recurring.
  Lifecycle as in 2.8. Anomaly "first-time merchant" becomes "first payment
  to this payee".
- **Section 3, edge cases:** add "transfer outcome unknown" (2.6) and
  "recurring charge needs review" (2.7).
- **Section 4:** ports gain `TransferAdapter` and `BillAdapter`; failover
  rules per rail.
- **Section 5, tables:**
  - new `payees` (columns as in 2.2; unique (workspace_id, bank_code,
    account_number) among active payees);
  - new `card_authorisations` (id, card_id, intent_id, amount_minor,
    currency, outcome, decided_at);
  - `spend_intents`: `merchant` becomes `rail`, `merchant` (cards only) and
    `payee_id` (transfers and bills only), with a check that exactly the
    right one is set; adds `origin`;
  - `cards`: adds `kind`, `merchant`, `period_cap_minor`, `mandate_id`; the
    partial unique index applies to single-use cards only;
  - `mandates`: `merchant_rules jsonb` becomes `payee_rules jsonb`;
  - `issuer_attempts` becomes `rail_attempts` with a `rail` column;
  - `workspaces`: adds `payee_cooling_off_minutes`.
- **Section 5, API:** `POST /v1/payees` and `GET /v1/payees` (owner),
  `POST /v1/payees/:id/disable`; `POST /v1/intents` takes `rail` and either
  `merchant` or `payeeId`; a webhook for card authorisations.
- **Section 5, MCP:** `request_spend` takes a rail; a new `list_payees`
  tool, read-only.
- **Section 7, plan:** Unit 8 becomes "Rail adapters: mock card issuer with
  real-time authorisation, mock biller, Monnify transfer sandbox, router,
  failover rules per rail, breaker"; its done-when adds "0 duplicate
  transfers across 1,000 chaos runs with injected timeouts".

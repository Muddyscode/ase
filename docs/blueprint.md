# Àṣẹ — Product & Technical Blueprint

Source of truth for building Àṣẹ (`ase` in code). If code, an ADR or a brief disagrees with this file, stop and ask.

## 1. Story and positioning

**Àṣẹ lets a business hand spending to its AI agents, the last kind of work nobody could safely delegate.**

Agents can already research, write, code and book. They stop at the checkout, because handing over the company card means handing over everything.

Àṣẹ is the Yoruba word for authority: the power to make things happen, and "so be it." You grant an agent àṣẹ to spend, for a purpose, within limits. Àṣẹ then:

- checks every purchase against that purpose;
- pays through whichever rail is working today;
- seals a receipt an auditor can follow.

**Positioning line:** Give your agents the authority to spend. Keep the authority to say why.

### The launch story

1. **Before: the founder is the bottleneck.**
   - It's 1:40am. Six agents finished their work hours ago, and all of them are waiting on one person.
   - They need the OpenAI key renewed, Vercel topped up, a dataset paid for.
   - The founder tries one card, then another. Declined. One issuer shut down last month without warning.
   - Every dollar bill in the company waits for one human with one card.
2. **The shift: authority, granted once.**
   - The founder writes one mandate: "Keep our infrastructure paid. Up to $400 a month. Ask me above $100."
   - A seal closes. Àṣẹ granted.
3. **After: the agents pay, and every payment explains itself.**
   - At 3am an agent asks to pay Vercel $20 "to keep the production deploy running."
   - Àṣẹ checks the reason against the mandate, converts naira to dollars, issues a single-use card, and seals the receipt.
   - When a card issuer goes down mid-payment, Àṣẹ routes to another, and the agent never notices.
   - In the morning the founder reads a calm trail of sealed receipts: what, why, who allowed it, at what rate.

The transformation is the hero: from "I am the only one who can pay" to "I set the rules once, and the work keeps moving."

### Why now, and why here

- Agents are crossing from advising to acting, and paying is the next step. The global players (Ramp, Mercury, Visa, Mastercard) are building for US companies first.
- Nigerian businesses face a harder version of the problem. Dollar spending rails have changed repeatedly since 2022, and card issuers have shut down without warning. A single rail is a single point of failure.
- At home the problem is different: the transfer to a rider or the prepaid electricity top-up would work fine, but nobody is awake or free to send it.
- Àṣẹ treats the rails as replaceable and the authority as permanent. One mandate, one set of checks and one receipt cover three rails: dollar cards abroad, bank transfers at home, and bill payments (ADR 0004).
- **Business first.** Individuals come later; the site says "Customers coming soon".

## 2. PRD

**The MVP ships one complete loop per rail:** a mandate, an agent asking to spend, an intent decision, the payment (a naira-to-dollar card on the healthiest issuer, a bank transfer to a saved payee, or a bill payment), and a sealed receipt. Everything else waits.

**Sandbox money only.** Àṣẹ holds authority, not money: no design that needs Àṣẹ to hold customers' funds (and so a CBN licence). Live money waits for a Nigerian fintech lawyer's review (ADR 0004, section 2.9).

### Problem

- Agents can't pay without being handed the company card, and a card has no idea why it's being used.
- Nigerian businesses depend on dollar rails that change or vanish without notice.
- When money does move, nobody can later reconstruct why. The reason lives in a chat log, the rate on a bank statement, the invoice in an inbox.

### First users

| Who | What they need |
| --- | --- |
| Founder or finance lead at a Nigerian startup or agency | Set rules once, approve only the exceptions, close the books without chasing anyone |
| Developer wiring up agents | One MCP server or REST call so any agent can request spend in minutes |
| The agent itself | A clear yes, no or wait, with the reason, fast enough to finish its task |

### Goals for the MVP

1. An agent connected over MCP or REST can request, receive and use a single-use card in under 3 seconds when the request is auto-approved (mock issuer).
2. Every request ends in exactly one sealed receipt, including blocked ones.
3. If the chosen issuer fails, the payment completes on another issuer with no duplicate card or double charge.
4. A human sees and resolves an approval from the dashboard in two taps.

### Non-goals for the MVP

- Holding real customer money or moving real funds. Mock and sandbox rails only.
- Our own card issuing, BIN sponsorship or a licence.
- Multi-currency beyond NGN and USD.
- Mobile apps. The dashboard is responsive web.

### MVP scope

- **Workspace and members:** owner and approver roles.
- **Wallet:** naira balance, funded by a mock Paystack or Monnify top-up, recorded in a double-entry ledger.
- **Agents and mandates:** purpose, budgets, payee rules per rail, approval threshold.
- **Payees:** bank accounts and billers, added only by an owner, name-checked, with a cooling-off period before the first payment.
- **Spend intents and the intent engine:**
  - hard rules;
  - intent match (LLM, can only make a decision stricter);
  - anomaly checks;
  - FX checks.
- **FX:** quote with expiry, locked on approval.
- **Rail layer** (ADR 0004):
  - `IssuerAdapter` (cards), `TransferAdapter` (bank transfers), `BillAdapter` (bills);
  - a mock for each rail with controllable failures; the mock issuer supports real-time authorisation for recurring cards;
  - a router with health scores and a circuit breaker; failover rules differ per rail (transfers and bills never retry on an unknown outcome);
  - a real transfer sandbox (Monnify) planned at Unit 6 and built at Unit 8; bills stay on a mock until a provider is chosen; real card issuers later.
- **Receipts:** sealed, hash-chained, exportable as PDF and CSV.
- **Interfaces:** REST API, MCP server, dashboard.

### Success metrics

- p95 decision time:
  - under 800 ms for decisions made on hard rules only;
  - under 2.5 s when the intent check runs.
- 0 duplicate cards across 1,000 simulated failover runs.
- 100% of receipts verify against the hash chain.
- Five founders or finance leads see the demo and describe it back in their own words.

## 3. Domain model

**Twelve entities, one central rule:** money only moves after a Spend Intent is approved, and every Spend Intent ends in exactly one Receipt.

### Entities

| Entity | What it is | Key rules |
| --- | --- | --- |
| Workspace | One business using Àṣẹ | Owns everything below. Data never crosses workspaces |
| Member | A human in the workspace | Role is owner or approver. Only owners change mandates |
| Wallet | The workspace's naira balance | The balance is never stored. It's derived from ledger entries |
| Ledger entry | One line of money moving | Every movement is lines that sum to zero per currency (double entry) |
| Agent | Software allowed to ask for money | Has its own API key. Can be paused instantly |
| Mandate | The authority given to an agent | Holds a purpose in words, a budget per period, a payee rule for each rail it allows, and an approval threshold. Edits create a new version, never an overwrite |
| Payee | A bank account or biller money can go to | Added only by an owner. Bank accounts are name-checked. Cooling-off before first use. Never edited: new details mean a new payee |
| Spend Intent | One request to pay | Carries rail, amount, payee (a merchant domain for cards, a saved payee id otherwise), task and reason. Origin is the agent, or the merchant for a recurring card charge. Immutable once submitted |
| Decision | The engine's verdict on an intent | approve, review or block, with every rule that fired and why |
| FX quote | A naira-to-dollar price with an expiry | Locked on approval. Expires after 60 s if unused |
| Card | A virtual dollar card from an issuer | Single-use (locked to one merchant and amount, closed after one charge or 30 min) or recurring (locked to one merchant with a cap per period; every charge is checked again) |
| Receipt | The sealed record of what happened | Links intent, decision, approver, FX, card, charge and invoice. Hashed and chained to the previous receipt |

### Vocabulary

- **Entity:** has an identity that persists over time.
- **Value object:** defined only by its values, like `Money(2000n, "USD")`.
- **Aggregate:** a cluster that changes as one unit, through one entry point.
  - Spend Intent is an aggregate root: its Decision, FX lock and Card change only through it.
- **Invariant:** a rule that must always hold.
- **Minor units:** money stored as whole numbers of kobo and cents. ₦1,500.50 is stored as `150050n`.

### Spend Intent lifecycle

- `submitted` → `evaluating` → one of:
  - `blocked` (final);
  - `awaiting_approval`;
  - `approved`.
- `awaiting_approval` → one of:
  - `approved`;
  - `rejected` (final);
  - `expired` after 24 h (final).
- `approved` → `funding` (wallet debited into a hold; FX locked for cards) → then by rail:
  - card: `card_issued` → `settled` (charged within the locked amount) or `voided` (unused or expired; the hold is released);
  - transfer and bill: `sending` → `settled`, `failed` (hold released) or `confirming` (outcome unknown; re-query the same provider) → `settled`, `failed` or `needs_attention`;
  - `needs_attention` → `settled` or `failed`, only by an owner, recorded as a new Decision.

Every final state writes the Receipt. A refund later creates new ledger entries linked to the same Receipt. It never edits old ones.

### Business rules the engine enforces

1. **Hard rules**, run in this order (cheapest first):
   1. agent active;
   2. mandate active;
   3. amount within the single-payment cap;
   4. period budget not exceeded;
   5. payee allowed (rail in the mandate; merchant rule for cards; saved payee, active and past cooling-off, for transfers and bills);
   6. velocity (maximum requests per hour);
   7. time window.
2. **Intent match:** does the stated task and reason serve the mandate's purpose?
   - The LLM (Claude) returns `consistent`, `unclear` or `inconsistent`, with a short reason.
   - `unclear` turns approve into review.
   - `inconsistent` turns approve into block.
   - It can never turn a block into an approval.
   - A timeout means review.
3. **Anomaly** → review if any of these hold:
   - the amount is more than 2× this merchant's median for this agent;
   - it's a duplicate (same merchant and amount within 10 min);
   - it's the first payment to this payee or merchant.
4. **FX guard:** if the rate moves more than the workspace's tolerance (default 2%) between quote and charge → review.
5. **Threshold:** anything above the mandate's approval threshold → review.

**The outcome is the strictest result of all checks:** block beats review, and review beats approve.

### Edge cases

- **Issuer fails during card creation:**
  - Retry on the next healthy issuer.
  - The failed attempt can never produce a live card.
- **Merchant charges more than the card:**
  - The issuer declines it.
  - We log a receipt event and notify the agent.
- **Merchant charges less:** settle at the actual amount and release the rest of the hold.
- **Transfer or bill outcome unknown** (timeout or ambiguous reply): never send again on a guess. Re-query the same provider; after 30 min, an owner decides.
- **Recurring card charge would need review:** decline it (no person can answer within the issuer's deadline) and tell the owner.
- **Wallet too low:**
  - Block with `insufficient_funds`.
  - Suggest a top-up.
- **Approver absent:** the intent expires after 24 h, and no money moves.

## 4. Architecture

**One API, one core, replaceable rails.** The core never knows which issuer, FX source or funding rail is in use.

### Layers, top to bottom

- **Entry points:**
  - AI agents, through the MCP server;
  - developers, through the REST API;
  - humans, through the dashboard (Next.js).
- **Àṣẹ API:** handles auth, rate limits, idempotency keys and validation.
- **Core (domain and use cases):**
  - the intent engine;
  - the ledger;
  - the receipt sealer.
- **Adapters:**
  - rail router (card issuers, transfer providers, billers);
  - FX provider;
  - funding rails (Paystack, Monnify);
  - LLM checker (Claude).
- **Rails and storage:**
  - card issuers, transfer providers and billers: mocks first, a real transfer sandbox (Monnify) at Unit 8;
  - Supabase Postgres, which also holds the outbox and the job queue.

### Stack (approved)

- **Monorepo:** pnpm workspaces and Turborepo, TypeScript strict.
- **API:** Hono on Node, on Vercel.
- **Dashboard:** Next.js App Router, on Vercel.
- **MCP server:** a thin package exposing `request_spend`, `list_payees`, `check_budget`, `get_intent_status` and `get_receipt`. It calls the REST API underneath.
- **Database:** Supabase Postgres, using the hosted dev project (no Docker), with SQL migrations in the repo.
- **Jobs:** a Postgres-backed queue, plus a transactional outbox for issuer calls and webhooks.
- **Validation:** Zod schemas in `contracts`.
- **LLM:** Claude, behind the `IntentChecker` port.

### Clean architecture layers

| Layer | Holds | May import |
| --- | --- | --- |
| `domain` | Entities, value objects (`Money`, `Mandate`), invariants, decision policy | Nothing internal. Pure TS, no I/O |
| `application` | Use cases (`SubmitSpendIntent`, `ApproveIntent`, `IssueCard`, `SendTransfer`, `PayBill`) and ports (`IssuerAdapter`, `TransferAdapter`, `BillAdapter`, `FxProvider`, `IntentChecker`, `Clock`) | `domain` |
| `adapters` | Mock and real issuers, transfer providers and billers, FX, Claude checker, Postgres repositories | `application`, `domain` |
| `contracts` | Zod wire schemas | Nothing internal |
| `apps/*` | API, MCP, dashboard and worker. Wires adapters into use cases | Everything |

### IssuerAdapter port

```ts
interface IssuerAdapter {
  readonly id: IssuerId;
  createCard(req: CreateCardRequest, idempotencyKey: string): Promise<IssuedCard>;
  freezeCard(cardRef: string): Promise<void>;
  closeCard(cardRef: string): Promise<void>;
  getHealth(): Promise<IssuerHealth>;
  parseWebhook(raw: RawWebhook): IssuerEvent;
}
```

`TransferAdapter` and `BillAdapter` are in ADR 0004, section 2.5. Every result has three states: succeeded, failed (certain), unknown.

### Routing and failover

**Cards** follow the rules below. **Transfers and bills** fail over only on a certain failure; on an unknown outcome they re-query the same provider and, after 30 min, go to an owner (ADR 0004, section 2.6).

1. **Ranking:** the router ranks healthy issuers by a weighted score.

   | Signal | Weight |
   | --- | --- |
   | Success rate over the last 50 calls | 0.5 |
   | p95 latency | 0.2 |
   | Funded balance headroom | 0.2 |
   | Workspace preference | 0.1 |

2. **Calling:** it calls the top issuer with an idempotency key built from the intent id and the attempt number.
3. **Failing over:**
   - A timeout (4 s) or a retryable error fails that attempt, and the router moves to the next issuer.
   - If the failed attempt later succeeds anyway, that card is closed immediately.
4. **Circuit breaker:**
   - 5 failures in 60 s opens the breaker for 30 s.
   - Then one trial call decides whether it closes.

### Data flow for one payment

1. The agent calls `request_spend` (MCP) or `POST /v1/intents` (REST), with an `Idempotency-Key`.
2. The API authenticates the agent, validates the request, and runs `SubmitSpendIntent` in one transaction: it saves the intent and evaluates the hard rules.
3. The intent check (Claude), anomaly checks and FX checks run. The strictest result is saved as the Decision.
4. If approved, one transaction:
   - locks the FX quote;
   - writes the ledger hold;
   - enqueues `issue_card` in the outbox.
5. The worker pays through the router: issues the card, sends the transfer or pays the bill. The agent receives the result or polls for it.
6. Issuer webhooks are verified, normalised by their adapter, matched to the intent, and then settle or void the hold.
7. The final state triggers the receipt sealer: canonical JSON, then SHA-256, chained to the previous receipt hash.

## 5. Database, API and performance

**Seventeen tables** (`intent_checks` added in Unit 6, ADR 0007; `intent_failures` in Unit 8, ADR 0009):

- all scoped by `workspace_id`, with row-level security;
- money stored as `bigint` minor units;
- financial rows append-only.

### Tables

| Table | Key columns | Constraints and indexes |
| --- | --- | --- |
| `workspaces` | id, name, fx_tolerance_bps, payee_cooling_off_minutes, created_at | cooling-off at least 60 |
| `members` | id, workspace_id, user_id, role | unique (workspace_id, user_id); role in (owner, approver) |
| `ledger_accounts` | id, workspace_id, kind, currency | kind in (wallet, hold, issuer_float, fx_clearing, fees, external); one of each kind and currency per workspace. `external` is the other side of money in and out (ADR 0009) |
| `ledger_entries` | id, workspace_id, txn_id, account_id, amount_minor, currency, created_at | each txn_id sums to 0 per currency (deferred trigger); index (account_id, created_at) |
| `agents` | id, workspace_id, name, status, api_key_hash, key_prefix | unique key_prefix; status in (active, paused) |
| `mandates` | id, agent_id, version, purpose, period, budget_minor, single_cap_minor, approval_threshold_minor, payee_rules jsonb, active_from | unique (agent_id, version); one active per agent |
| `payees` | id, workspace_id, kind, label, tags, bank_code, account_number, verified_name, biller_id, customer_ref, status, active_from, added_by, created_at | kind in (bank_account, biller); unique (workspace_id, bank_code, account_number) among non-disabled; never updated except status |
| `spend_intents` | id, workspace_id, agent_id, mandate_id, idempotency_key, rail, origin, amount_minor, currency, merchant, payee_id, task, reason, status, created_at | unique (agent_id, idempotency_key); merchant set only for cards, payee_id only for transfers and bills; index (workspace_id, status, created_at desc) |
| `decisions` | id, intent_id, outcome, checks jsonb, decided_by, decided_at | human overrides added as new rows |
| `fx_quotes` | id, intent_id, rate_micro, sell_minor, buy_minor, source, rate_as_of, expires_at, locked_at | 60 s from created_at; sell_minor = ceil(buy_minor x rate_micro / 10^8); card intents only; at most one locked per intent (ADR 0008) |
| `rail_attempts` | id, intent_id, rail, provider_id, attempt_no, idempotency_key, status, provider_ref, error, latency_ms | unique (intent_id, attempt_no); status in (succeeded, failed, unknown); at most one succeeded per intent; a transfer or bill attempt is refused while one is unknown (ADR 0009) |
| `cards` | id, intent_id, mandate_id, issuer_id, issuer_card_ref, last4, kind, merchant, limit_minor, period_cap_minor, status, expires_at | kind in (single_use, recurring); partial unique (intent_id) where kind = 'single_use' and status = 'active' |
| `card_authorisations` | id, card_id, intent_id, amount_minor, currency, outcome, decided_at | one per issuer authorisation request; append-only |
| `receipts` | id, workspace_id, intent_id, seq, body jsonb, hash, prev_hash | unique (workspace_id, seq); append-only |
| `outbox` | id, kind, payload jsonb, status, run_after, attempts | index (status, run_after); one execute_intent per intent, written by a trigger on every move to approved; claimed with a lease (ADR 0009) |
| `intent_failures` | id, workspace_id, intent_id, code, message, created_at | why an intent failed or needs a person; one per intent; append-only (ADR 0009) |
| `intent_checks` | id, workspace_id, question_hash, verdict, reason, model, created_at | the 24-hour intent-check cache; verdict in (consistent, unclear, inconsistent); index (workspace_id, question_hash, created_at desc); append-only |

**Card numbers:** full card numbers are never stored. We keep the issuer's reference and the last 4 digits only.

### REST API (v1)

| Method and path | Who | Does |
| --- | --- | --- |
| `POST /v1/intents` | agent | Submit a spend intent: `rail`, then `merchant` (cards) or `payeeId` (transfers, bills). Never bank details. Requires `Idempotency-Key` |
| `GET /v1/intents/:id` | agent, member | Status, decision reasons, card when issued |
| `GET /v1/budget` | agent | Remaining budget for its mandate period |
| `POST /v1/intents/:id/approve` | approver | Approve a held intent |
| `POST /v1/intents/:id/reject` | approver | Reject with a reason |
| `GET /v1/receipts/:id` | member | Sealed receipt with verification hash |
| `GET /v1/receipts/verify` | member | Re-check the whole hash chain |
| `POST /v1/agents`, `PATCH /v1/agents/:id` | owner | Create, pause, rotate key |
| `POST /v1/agents/:id/mandates` | owner | New mandate version |
| `POST /v1/payees`, `GET /v1/payees` | owner | Add a payee (name check, then cooling-off), list payees |
| `POST /v1/payees/:id/disable` | owner | Disable a payee. Payees are never edited |
| `POST /v1/wallet/topups` | owner | Start a top-up on a funding rail |
| `POST /v1/webhooks/:rail/:provider` | rails | Verified issuer, transfer, bill and funding webhooks, including real-time card authorisations |

- **Errors** always have the shape `{ error: { code, message, details } }`.
- **Lists** use cursor pagination.

### MCP tools

`request_spend` (takes a rail), `list_payees` (read-only), `check_budget`, `get_intent_status`, `get_receipt`. Each tool's description tells the agent to state its task and reason honestly, because the reason is checked.

### Caching

Balances and budgets are never cached. They are read with a row lock inside the transaction.

| What | Where | TTL | Why safe |
| --- | --- | --- | --- |
| Active mandate per agent | In-process LRU, keyed by agent + version | 60 s, busted on new version | Versioned |
| Agent key lookup | In-process LRU by key prefix | 5 min, busted on pause or rotate | Pause is also checked in the transaction |
| FX quote | Database row | 60 s expiry | The lock is the source of truth |
| Issuer health | In-process, from `issuer_attempts` | 10 s | Affects routing order only |
| Intent-check result | Database, keyed by hash of (mandate version, rail, payee, normalised reason) | 24 h | Same question, same answer |

### Performance plan

- **Hard rules** run on one row-locked read, with a target under 50 ms before the LLM.
- **Period spend:** a running total per agent and period, updated in the same transaction as the ledger holds.
- **LLM:**
  - skipped when the hard rules already block;
  - cached;
  - given a 1.5 s timeout, and a timeout means review.
- **Database connections:** the Supabase pooler, in transaction mode.
- **Dashboard:**
  - server components;
  - Realtime for the approval inbox only.

## 6. Design language

**Àṣẹ is quiet indigo and bone paper until a decision happens. Then one vermilion seal lands.**

### Symbol: the underdot

- **Wordmark:** `àṣẹ` in lowercase Geist Sans, with the two underdots in seal vermilion.
- **The seal:** an open ring with a gap at the top, which is authority not yet given.
  - On approval the ring closes and the underdot drops into its centre.
  - This one animation is used for the logo, the approval moment, the loading state and the receipt stamp.
- **Motifs:** the ring (authority), the dot (a decision), the torn receipt edge (the record). Nothing else decorative.

### Colour

| Token | Hex | Use |
| --- | --- | --- |
| Adire indigo | `#0D1230` | Base background |
| Night indigo | `#161D45` | Raised surfaces |
| Bone | `#EEE7D8` | Text on indigo; mandates and receipts printed on bone |
| Ash | `#8B91AB` | Secondary text, rules |
| Seal vermilion | `#D7391F` | Decisions only |
| Brass | `#B98A3E` | Money amounts and FX rates |
| Settled green | `#5E9C76` | Settled state only |

**Rule:** vermilion never decorates.

### Type

Two families only (owner decision, 2026-12-03; replaces Instrument Serif for display):

- **Headings and interface:** Geist Sans. Titles 72px at most, body 18px. The bigger the type, the tighter the letter-spacing.
- **Records:** Geist Mono, for amounts, rates and hashes.

### Emotion, motion, sound

- **Contrast:** screens are almost monochrome, so the seal is felt.
- **Silence:** while the engine evaluates, the ring rotates slowly with no text.
- **Approval in 3 beats:**
  1. the ring closes (240 ms);
  2. the dot drops (120 ms, with a slight overshoot);
  3. the receipt slides up (320 ms).
- **Block:** one short shake of the open ring.
- **Sound:** off by default. When on, there's one soft stamp on approval.
- **Planned delight:**
  - the budget meter fills like ink soaking into cloth;
  - a failover shows a rail switching tracks;
  - a verified chain draws its links one by one;
  - empty states show the open ring with one honest line.
- **Icons:** SVG only, 1.5 px stroke, no emoji.

### Illustration (owner decision, 2026-12-05; replaces photography)

No photographs. Illustrations in the spirit of Stripe's: mostly SVG, animated,
with micro-interactions (ADR 0006, section 3).

- **SVG first**, drawn in the palette above. Vermilion still appears only at
  the decision moment.
- **Round things move.** A globe turns slowly and comes to rest on a point
  (Lagos), then draws the path a payment takes. The ring rotates while
  waiting and closes on a decision.
- **Micro-interactions answer the visitor:** hover, focus and scroll reveal
  the next step of the story, never decoration for its own sake.
- **Reduce motion:** with it on, each illustration shows its final, still
  frame.
- **Light:** inline SVG with CSS or small JS. No video files, and no heavy
  animation library unless a measurement justifies it.
- The swap from photographs happens in Unit 12.

### Dashboard screens

| Screen | Purpose | Key components |
| --- | --- | --- |
| Inbox | Approve or reject in two taps | `IntentCard`, `SealButton`, `ReasonDiff` |
| Agents | Create, pause, rotate keys | `AgentRow`, `KeyReveal` |
| Mandate | Authority as a decree on bone | `MandateEditor`, `PayeeRules`, `BudgetMeter` |
| Payees | Who money may go to | `PayeeRow`, `NameCheck`, `CoolingOffBadge` |
| Intent detail | The story of one payment | `DecisionTimeline`, `FxLock`, `IssuerTrail` |
| Receipts | Search, export, verify | `ReceiptPaper`, `ChainVerifier` |
| Wallet | Balance, top-ups, ledger | `LedgerTable`, `TopUpSheet` |
| Rails | Issuer, transfer and biller health, failovers | `RailHealthStrip`, `BreakerBadge` |

### Landing page

1. **Before:** "Your agents can do everything except pay." Below it, declined-card notices stacked through the night.
2. **The shift:** a mandate types itself on bone, the ring closes, and the line reads "Àṣẹ granted."
3. **After:** sealed receipts at 3am, with one showing a failover. "Set the rules once. The work keeps moving."
4. **For developers:** a 6-line MCP config and one `request_spend` call.
5. **Close:** "Give your agents the authority to spend. Keep the authority to say why."

## 7. Implementation plan

**Thirteen units, one at a time** (Unit 12 split in two, ADR 0013). Each unit goes through Architect, Engineer, Reviewer and Optimizer, and is done when CI is green.

| # | Unit | Done when |
| --- | --- | --- |
| 1 | Repo skeleton, tooling, CI | Typecheck, lint and test pass locally and in CI |
| 2 | `Money` and ledger in `domain` | Property tests prove every transaction sums to zero per currency |
| 3 | Mandate and hard-rule policy | 30+ table-driven tests across all rules |
| 4 | Payees and rail rules in `domain` (ADR 0004), then database schema, migrations, RLS | Migrations apply on `ase-dev`; RLS tests pass |
| 5 | `SubmitSpendIntent` and REST endpoint | Same idempotency key twice returns the same intent |
| 6 | Intent checker (Claude) and decision merge | The LLM can't loosen a decision. Real-issuer planning starts here |
| 7 | FX quote and lock | Expired quotes rejected; tolerance triggers review |
| 8 | Rail adapters: mock card issuer with real-time authorisation, mock biller, Monnify transfer sandbox, router, failover rules per rail, breaker | 1,000 chaos runs with 0 duplicate live cards and 0 duplicate transfers, with injected timeouts |
| 9 | Webhooks, settlement, voids | Replayed webhooks change nothing |
| 10 | Receipt sealer and chain verifier | Any tampering fails verification |
| 11 | MCP server | Claude Desktop pays the mock Vercel end to end |
| 12 | Sign-in, inbox, intent detail, receipts, held-intent expiry, landing | Two-tap approval with the seal animation |
| 13 | Owner's controls: agents, mandates, payees, wallet, rails | An owner sets up an agent and its mandate without the seed |

**Every unit ends with:**

- `docs/build-log/unit-NN.md`;
- a report;
- an offer of a brag video and the design or build of it saying what we just built, it must be interesting, we will be open about failures and successes and what we learned and what is new, you know, make it engaging.

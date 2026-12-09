# ADR 0009: Rail execution, the router, the breaker and the chaos proof

- Status: Accepted (2026-12-08). Q1 to Q4 answered as recommended.
- Unit: 8
- Builds on: ADR 0002 (ledger), ADR 0004 (rails, three-state results,
  failover per rail), ADR 0005 (schema, `rail_attempts`, `cards`,
  `outbox`), ADR 0007 section 8 (Monnify questions), ADR 0008 (locked
  quote)

## 1. Context

Units 5 to 7 end at a decision. An approved intent today goes nowhere: no
hold is written, no card is issued, no money moves. Unit 8 builds the part
after `approved`:

- a **mock card issuer** that asks Àṣẹ before it approves each charge
  (real-time authorisation);
- a **mock biller**;
- a **Monnify transfer adapter** against their sandbox;
- a **router** that ranks providers, **fails over per rail**, and stops
  calling a sick provider (**the breaker**).

Done when: **1,000 chaos runs with 0 duplicate live cards and 0 duplicate
transfers, with injected timeouts.**

What exists:

- `rail_attempts` (three states `succeeded | failed | unknown`; only an
  `unknown` row may be resolved, once), `cards` (no column for a full card
  number; at most one active single-use card per intent, by a unique
  index), `card_authorisations` (append-only), `outbox` (pending, done,
  dead; `run_after`, `attempts`).
- Ledger accounts `wallet | hold | issuer_float | fx_clearing | fees`, the
  deferred sum-to-zero trigger, append-only entries. **No code writes a
  ledger entry yet**, and no workspace has accounts.
- Intent transitions `approved -> funding -> card_issued | sending |
failed`, `sending -> settled | failed | confirming`, `confirming ->
settled | failed | needs_attention`.
- ADR 0004, 2.6: cards fail over on a timeout and close a late card;
  transfers and bills fail over **only on a certain failure**, and on
  "unknown" re-query the same provider (10 s, 30 s, 2 min, 10 min), then
  after 30 minutes a person decides.

**What I could not do.** Monnify's documentation is still unread. I added
`developers.monnify.com` and `docs.monnify.com` to the `ase` environment's
allowed hosts (that change was approved), but the fetch itself was then
refused by this session's permission checks, and I did not try to get
round that. So **nothing in this ADR is a claim about Monnify's API**.
Section 2.8 lists what the adapter needs to know, and Q1 asks how you want
to get it.

## 2. Decision

### 2.1 Words

- **Execution:** everything after `approved`: funding, calling a provider,
  recording what happened.
- **Attempt:** one call to one provider for one intent, numbered from 1.
  Its idempotency key is `<intent id>:<attempt no>` (blueprint).
- **Provider truth:** what the provider actually did, which can differ from
  what we heard. The mocks keep it, so the chaos test can count duplicates
  where they matter: at the provider, not in our tables.
- **Duplicate live card:** two cards for one intent that are both active at
  the issuers once everything has settled down.
- **Duplicate transfer:** two transfers for one intent that the provider
  executed (or still might).

### 2.2 The one rule that makes duplicates impossible

**Write down that we are about to call, then call, then write down what
came back.** Before any provider call, a committed `rail_attempts` row
with status `unknown` exists for it. If the worker dies mid-call, the next
worker finds that `unknown` row, and an `unknown` row is never answered by
calling again with a new attempt. It is answered by **asking** (re-query
by our reference), or, for cards only, by moving on and closing anything
that turns up late.

So:

| Rail           | Last attempt is `unknown`                                                                                                                  | Last attempt `failed` (certain)     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| Card           | Ask the issuer by the attempt's key. Still nothing after the 4 s deadline: move to the next issuer; any card that later appears is closed. | Next issuer, next attempt number.   |
| Transfer, bill | Ask the same provider by our reference (10 s, 30 s, 2 min, 10 min). Never a new attempt. After 30 min: `needs_attention`.                  | Next provider, next attempt number. |

The database backs this:

- A new attempt for a transfer or bill cannot be inserted while an earlier
  attempt of the same intent is `unknown` or `succeeded` (a trigger, 2.9).
- At most one `succeeded` attempt per intent (a partial unique index).
- At most one active single-use card per intent (exists since 0006).

### 2.3 How approved work reaches the worker: a transactional outbox

- **A trigger on `spend_intents`:** when status becomes `approved`, it
  inserts an `execute_intent` outbox row **in the same transaction**. Unit
  7's lesson was that a rule must hold on every path to an outcome; a
  trigger covers the auto-approve path, the relock path and any approval
  path built later, without each remembering to enqueue.
- **Claiming jobs:** the outbox is per workspace under RLS, but a worker
  serves every workspace. A security-definer function
  `app.claim_jobs(n, lease)` picks due `pending` rows with
  `for update skip locked`, pushes `run_after` forward by the lease (30 s)
  and adds one to `attempts`, and returns `(id, workspace_id, kind,
payload)`. The worker then works inside that workspace as `ase_app`, with
  RLS on, as everything else does. A job whose worker dies is simply
  claimed again when its lease runs out; every step below is safe to run
  twice.
- **Finishing a job** sets it `done`; after 8 tries it is `dead` and the
  intent goes to `needs_attention` (or `failed` with the hold released, if
  no attempt was ever made).

### 2.4 Funding: the hold, in the ledger, at the moment of execution

`execute_intent` first moves the intent `approved -> funding` and writes a
hold in one transaction:

1. **Lock the workspace row** (`select ... for no key update` on
   `workspaces`), so two fundings in one workspace cannot both spend the
   same balance. `ase_app` can update `workspaces`, so it may take this
   lock; it cannot lock `ledger_accounts`, which are append-only.
2. **Read the wallet balance** (sum of entries).
3. **Card:** the amount is the **locked quote's** naira `sell` (ADR 0008).
   No locked quote means `failed` (`fx_not_locked`); this should be
   impossible and is there so it can never fund at a guessed rate.
   **Transfer, bill:** the intent's naira amount.
4. **Too little:** `funding -> failed`, reason `insufficient_funds`, no
   entry written.
5. **Enough:** post `wallet -X, hold +X` (NGN) and continue.

Later postings, each in the same transaction as the status change it
belongs to:

| Event                               | Entries                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| Card issued                         | `hold -₦X, fx_clearing +₦X, fx_clearing -$Y, issuer_float +$Y` (ADR 0002's example) |
| Card: every issuer failed           | `hold -₦X, wallet +₦X` (release)                                                    |
| Transfer or bill succeeded          | `hold -₦X, external +₦X` (money left to the payee)                                  |
| Transfer or bill failed for certain | `hold -₦X, wallet +₦X` (release)                                                    |
| `confirming` or `needs_attention`   | nothing: **the hold stays until we know**                                           |

Card settlement, refunds and voids, which turn `issuer_float` into spent
money, are Unit 9 ("webhooks, settlement, voids").

**A new account kind, `external`** (ADR 0002, section 4 left this open):
the other side of money entering or leaving the workspace's balance. The
dev seed and tests top up a wallet with `external -X, wallet +X`. It is
sandbox data, labelled so.

**Àṣẹ still holds no money.** `wallet` and `hold` are Àṣẹ's record of a
balance that lives at a licensed provider (ADR 0004, 2.9). In the sandbox
the transfers leave Àṣẹ's own Monnify **sandbox** account, with sandbox
money. How a business's own live account is connected stays a decision for
after a lawyer's review (ADR 0004, A9), not this unit.

**Why the hold is written here and not at approval:** approval happens in
the request path, which Unit 7 measured to the millisecond; funding is the
first moment the money is actually committed, and the place
`insufficient_funds` can be decided under a lock against a true balance.

### 2.5 Cards: the issuer port and the mock issuer

The blueprint's `IssuerAdapter`, with one change and one addition:

```ts
interface IssuerAdapter {
  readonly id: ProviderId;
  createCard(req: CreateCardRequest, idempotencyKey: string): Promise<CardResult>;
  findCard(idempotencyKey: string): Promise<CardResult>; // new: "did that work?"
  freezeCard(cardRef: string): Promise<void>;
  closeCard(cardRef: string): Promise<void>;
  getHealth(): Promise<ProviderHealth>;
  parseWebhook(raw: RawWebhook): IssuerEvent; // used from Unit 9
}

type CardResult =
  | { status: "issued"; cardRef: string; last4: string; expiresAt: Instant }
  | { status: "failed"; retryable: boolean; reason: string }
  | { status: "unknown" };
```

- **Three states, like transfers** (the blueprint's `Promise<IssuedCard>`
  had two). A timeout is `unknown`, never `failed`.
- **`findCard`** is what makes a card timeout answerable before webhooks
  exist. A real issuer must offer a lookup by our key (or a webhook that
  carries it); that joins the card-issuer requirements list.
- `CreateCardRequest`: intent id, merchant (the payee's domain), limit in
  cents, `single_use`, expiry 30 minutes, currency `USD`. Never a full
  card number back: the port returns `last4` only.

**The card flow,** for attempt n on the issuer ranked first:

1. Insert attempt n (`unknown`), commit.
2. `createCard(req, key)` with a 4 s deadline (Timer port, as Unit 6 and 7).
3. `issued`: in one transaction, resolve the attempt, insert the card,
   `funding -> card_issued`, post the FX entries. If the unique live-card
   index refuses the insert (another attempt already produced the live
   card), this card is surplus: queue `close_card`, record it closed when
   the issuer confirms.
4. `failed`, `unknown` after the deadline, or a breaker that is open: next
   issuer, attempt n+1. An `unknown` attempt also queues
   `sweep_card_attempt` (after 1 min and 10 min): `findCard`, and close
   whatever it finds that is not the live card.
5. No issuer left: release the hold, `funding -> failed`
   (`no_issuer_available`).

**The mock issuer** keeps provider truth (every card it ever created, by
key, and whether it is active), honours idempotency keys exactly as a good
issuer would (the same key returns the same card), and takes a scripted
**fault plan** per call: answer, delay, time out before acting, **act then
time out** (the nasty one: a card exists and we were not told), retryable
error, certain error.

**Real-time authorisation.** The mock issuer exposes `charge(cardRef,
merchant, amountCents)`. Before approving, it calls an
`authoriseCardCharge` use case in Àṣẹ through a port, with a 2 s deadline;
no answer in time means **decline** (fail closed). Àṣẹ approves only when
all of these hold, and records every answer in `card_authorisations`:

- the card is active and not expired;
- the merchant matches the card's merchant exactly;
- the amount is at most the card's limit;
- a single-use card has no earlier approved charge;
- the mandate behind it is not revoked.

Approving a charge does not post to the ledger in this unit (capture and
settlement are Unit 9); it is a recorded answer. A single-use card is
frozen right after its approved charge (queued `freeze_card`).

**Recurring cards** (ADR 0004, 2.7: the founders' software-bills card) need
intents to carry a card kind and a period cap, which they do not today.
See Q4.

### 2.6 The router and the breaker

**Ranking** (blueprint weights), computed in `domain` as whole basis
points so it is exact and testable:

| Signal                      | Weight | Score from 0 to 10,000                                                                            |
| --------------------------- | ------ | ------------------------------------------------------------------------------------------------- |
| Success rate, last 50 calls | 0.5    | succeeded / (succeeded + failed + unknown)                                                        |
| p95 latency, last 50 calls  | 0.2    | 10,000 at 0 ms down to 0 at the 4 s deadline or slower                                            |
| Funded headroom             | 0.2    | 10,000 when headroom is at least 10 times the amount, falling linearly to 0 at exactly the amount |
| Workspace preference        | 0.1    | 10,000 for the preferred provider, else 0                                                         |

- A provider whose headroom is below the amount, or whose breaker is open,
  is not ranked at all. Ties go to the provider id, alphabetically, so the
  order is deterministic.
- A provider with fewer than 50 calls is scored on what it has; with none,
  it gets 10,000 on success and latency (a new provider is tried).
- **Where the numbers come from:** the last 50 `rail_attempts` per provider
  across all workspaces, through a security-definer function that returns
  only counts and a p95, never rows. No new table.
- **Preference:** no workspace setting exists; every provider gets 0 until
  the dashboard adds one (Unit 12).

**The breaker** (blueprint: 5 failures in 60 s opens it for 30 s, then one
trial call):

- A pure state machine in `domain`: `closed -> open` on the fifth failure
  within 60 s; `open -> half_open` once 30 s have passed; in `half_open`
  exactly **one** caller gets the trial; its success closes, its failure
  re-opens for another 30 s.
- **Stored in Postgres, not in memory**, because serverless instances come
  and go: a small global table `app.rail_breakers` (one row per provider),
  read and changed only through security-definer functions under a row
  lock, so two workers cannot both take the single trial call.
- **What counts as a failure:** `failed` with `retryable` true, and
  `unknown`. A certain failure about the request itself (bad account) is
  the request's fault, not the provider's, and does not count.

**Per rail:** cards use rank, call, and fail over. Transfers and bills use
rank only to choose the **first** provider, and fail over only on a certain
failure (2.2).

### 2.7 Bills: the mock biller

Same shape as ADR 0004's `BillAdapter`: `validateCustomer`, `payBill`,
`getBill`, three-state results, provider truth and fault plans like the
mock issuer. There is no real biller (ADR 0004, A2).

### 2.8 Transfers: the Monnify adapter, and what it must know

`TransferAdapter` (ADR 0004, 2.5) with two implementations:

- **`mockTransferProvider`**, with provider truth and fault plans. **It is
  the one the 1,000 chaos runs use.** Its "unknown" behaviour copies the
  worst real case: the money moved, and we were not told.
- **`monnifyTransferProvider`**, the first real sandbox. It is reached only
  through the port, holds its keys in `.env` and Vercel, and is tested by
  (a) contract tests against recorded sandbox responses and (b) a manual
  smoke script that sends one sandbox transfer to a test payee, which you
  run with your own keys.

What the adapter needs from Monnify's documentation (ADR 0007, section 8),
**none of it verified yet:**

1. Sandbox and live base URLs, and which hosts the network must allow.
2. How to authenticate, and how long a token lives (the adapter caches it).
3. The account-name lookup, for `resolveAccount` (payee `verified_name`).
4. The single-transfer call: amount format (naira decimal or kobo),
   reference rules (length, characters), source account.
5. **Whether a repeated reference is refused.** If it is, a duplicate is
   impossible on Monnify's side too; if not, our "never call twice while
   unknown" rule is the only guard, and the adapter must also look up by
   reference before any first call that might be a repeat.
6. Status lookup by our reference, and the full list of statuses. The
   adapter maps each to `succeeded`, `failed` (certain) or `unknown`. **Any
   status I cannot prove is final maps to `unknown`**, so a strange answer
   can only make us slower, never pay twice.
7. Whether an OTP or approval step exists in sandbox, and whether it can
   be switched off.
8. Webhook events and signature (Unit 9).
9. Limits and fees.

Keys (names fixed once the docs are read; values only in `.env` and
Vercel, never in chat or git): an API key, a secret key, a contract code
and the source account, plus the base URL. `.env.example` gets
placeholders.

### 2.9 Migration 0013

- `ledger_accounts.kind` gains `external`.
- `rail_attempts`: a partial unique index, one `succeeded` per intent; a
  trigger refusing a new transfer or bill attempt while an earlier one of
  the same intent is `unknown` or `succeeded`, and refusing an attempt for
  a provider id that does not match the intent's rail.
- `intent_failures (intent_id unique, code, message, created_at)`,
  append-only: why an intent ended `failed` or `needs_attention`
  (`insufficient_funds`, `no_issuer_available`, `fx_not_locked`,
  `provider_failed`, `unconfirmed_after_thirty_minutes` (named `unconfirmed_after_30_min` until Unit 9, when the database check on codes, letters and underscores only, was found to refuse it), `job_dead`).
- The `approved` outbox trigger (2.3) and `app.claim_jobs`.
- `app.rail_breakers` and its functions; `app.provider_stats`.
- Ledger accounts per workspace are created on first use by a
  security-definer function (one of each kind and currency it needs).
- Grants: `ase_app` select and insert only, plus column updates already
  listed; the new `app` functions are the only way into the global tables.

### 2.10 The worker

- `executeIntent`, `confirmTransfer`, `sweepCardAttempt`, `closeCard`,
  `freezeCard`: use cases in `application`, each safe to run twice.
- `runWorker(n)`: claim up to n jobs and run them. A local loop,
  `pnpm --filter @ase/worker dev`, for development (one process, light on
  your machine).
- **Hosted trigger: Q2.** I checked Vercel's docs for Cron Jobs; the pages
  I found show configuration, not the Hobby plan's limit on frequency, so I
  am not sure how often a cron can run on your plan.

### 2.11 The chaos test (the done-when)

One run:

1. A random seed picks a rail, 1 to 3 providers, an amount, a wallet
   balance (sometimes too low), and a fault plan for every provider call
   (answer, slow, time out before acting, act then time out, retryable or
   certain error) and every status lookup.
2. **Worker crashes** are injected at fixed points: after the attempt row
   commits, after the provider answers but before we record it, and after
   recording but before the job is marked done. The crashed job is claimed
   again later.
3. **Two workers** sometimes claim the same intent at once (a lease that
   ran out while the first was still working).
4. The fake clock advances until there is nothing left to do (every job
   done or dead, every intent in a final state or `needs_attention`).

After every run, these must hold, or the run fails and prints its seed:

- **At most one active card per intent across all mock issuers**, and it
  is the one in our `cards` table. **(0 duplicate live cards.)**
- **At most one executed transfer or bill per intent across all mock
  providers. (0 duplicate transfers.)**
- **Money safety:** if a provider executed a transfer, the intent is never
  `failed` and its hold was never released. If no provider executed it and
  the intent is `failed`, the hold was released exactly once.
- Every ledger transaction sums to zero; the wallet plus hold plus
  external balance matches the run's starting balance.
- Every `rail_attempts` row is final, except under `needs_attention`.

**Where it runs:** 1,000 seeded runs against the in-memory store in normal
CI (seconds), and 100 runs against real Postgres in the existing race job,
so `skip locked`, the triggers and the unique indexes are the ones being
tested. **To prove the test can fail** (Unit 7's lesson), the Engineer
phase breaks the rule in 2.2 on purpose once and records that the chaos
test finds a duplicate, with the seed.

### 2.12 Layers

- `domain`: ranking, breaker state machine, authorisation rules, funding
  amounts and postings. Pure, property-tested.
- `application`: the ports (`IssuerAdapter`, `TransferAdapter`,
  `BillAdapter`, `RailHealthStore`, `JobQueue`), the use cases in 2.10.
- `adapters`: the three mocks, Monnify, Postgres stores.
- `apps/worker` (new): wiring and the loop. `apps/api` changes only in its
  dev seed (wallet top-up) and wire format (intent statuses after
  `approved`).

## 3. Alternatives considered

- **Call the provider in the API request, right after approval.** Fewer
  moving parts, but a slow issuer would hold an agent's request open, and
  a crash between "provider said yes" and "we wrote it down" would lose
  the card. The outbox makes every step repeatable.
- **Keep breaker state in memory.** Simple, but each serverless instance
  would have its own breaker, so five instances would send five times the
  traffic to a sick provider. Postgres costs one small round trip per
  call.
- **Retry a timed-out transfer with the same reference.** Safe only if the
  provider is proven to refuse duplicate references. Until the docs say so,
  we ask, never resend.
- **Write the hold at approval.** Rejected in 2.4.

## 4. Assumptions (every one, explicitly)

- **A1.** Pre-recording an attempt as `unknown` before the call reuses the
  existing three states; no fourth "started" state is needed, because
  "started, outcome not known" is exactly what `unknown` means.
- **A2.** The card timeout is 4 s (blueprint). Authorisation answers have
  a 2 s deadline and fail closed (decline).
- **A3.** `findCard` is added to `IssuerAdapter`. A real issuer without a
  lookup by our key, or a webhook carrying it, would not be acceptable.
- **A4.** Funding happens in the worker, not at approval (2.4), and
  `insufficient_funds` is decided there, under a workspace lock.
- **A5.** A new ledger account kind `external` is the other side of money
  in and out. Top-ups in this unit are sandbox data from the seed and
  tests only; real top-ups (Paystack, Monnify funding) are not built.
- **A6.** One transfer provider exists (Monnify), so for transfers
  "failover on certain failure" has nowhere to go and the intent fails
  with the hold released. The mock provides more for the chaos runs.
- **A7.** A status I cannot prove is final maps to `unknown` (2.8).
- **A8.** Router stats are global across workspaces, returned only as
  counts and a p95, so no workspace sees another's rows.
- **A9.** The breaker counts retryable failures and unknowns only.
- **A10.** The outbox lease is 30 s, longer than the 4 s card deadline plus
  the database work; a job is tried at most 8 times.
- **A11.** Card settlement, refunds, voids and every webhook route are Unit 9. This unit's authorisation is called in-process by the mock issuer.
- **A12.** The chaos runs use the mocks, not the Monnify sandbox: 1,000
  runs of injected faults against a real sandbox would be slow, rate
  limited and could not inject "money moved, answer lost". The sandbox gets
  contract tests and one manual smoke transfer.
- **A13.** Money in the sandbox flow leaves Àṣẹ's own Monnify sandbox
  account. That is sandbox money and not a design for live funds.
- **A14.** A new `apps/worker` package; no new dependency beyond what the
  repo already has, apart from anything Monnify's docs make necessary
  (none expected: plain `fetch`).

## 5. What is not in this unit

Webhook routes, settlement, captures and voids (Unit 9); receipts (Unit
10); the MCP server (Unit 11); an approval button and a preference setting
(Unit 12); a real card issuer; a real biller; live money.

## 6. Questions for you

- **Q1. Monnify's documentation.** I can only design the adapter's shape
  until it is read. Either (a) allow web fetches to `developers.monnify.com`
  for this session when the permission prompt appears (the host is already
  on the allowlist; the fetch itself was refused), or (b) open the docs
  yourself and point me at the single-transfer, status and authentication
  pages. Also, when you are ready: create the Monnify sandbox account and
  put its keys in `.env` and Vercel yourself. **Recommended: (a)**, before
  the Engineer phase starts the Monnify adapter; everything else in this
  ADR can be built first.
- **Q2. Where the worker runs when hosted.** (a) A Vercel Cron calling a
  protected `/internal/worker` route, plus a kick right after an approval;
  (b) a free external scheduler hitting that route; (c) local and CI only in
  this unit, hosting decided at Unit 9. **Recommended: (c)**, because the
  done-when is the chaos test, and I would rather check your Vercel plan's
  cron limits than guess them.
- **Q3. `insufficient_funds` at funding only, or also as a hard rule at
  decision time?** Recommended: **funding only in this unit** (the true,
  locked balance), with the decision-time rule added when the dashboard
  shows balances.
- **Q4. Recurring cards (the founders' software-bills card).** Real-time
  authorisation is built for any card, but issuing a recurring card needs
  intents to carry a card kind and period cap. (a) Add that in this unit;
  (b) do it in Unit 9 with settlement, since a recurring card is mostly
  about many charges over time. **Recommended: (b).**

## 7. Consequences

- An approved intent finally does something, and every step of it can be
  run twice safely.
- Duplicates are prevented by an ordering rule, backed by database
  constraints, and proven by a test that counts at the provider.
- Transfers can be slow when a provider misbehaves, by design.
- One more app to run locally (the worker), one at a time with the API.

## Amendments during the Engineer phase (2026-12-08)

Found by the chaos test and real Postgres. Each changes a detail above,
not the design; listed here for approval rather than edited in place.

1. **Card sweeps run until the card would have expired.** Section 2.5
   step 4 said sweeps at 1 min and 10 min. In 10 of 1,000 chaos runs an
   issuer's lookup went unanswered twice, and a surplus card stayed open.
   Sweeps now run at 1, 10 and 20 minutes and once more at 31 minutes,
   just after the card's 30-minute lifetime. A card still not found by
   then has expired at the issuer; it could never spend, because
   authorisation declines any card we do not hold. The chaos test now
   probes such cards at every step and counts them separately (1 in
   1,000 runs).
2. **The worker gives up only once the intent is safe.** If putting the
   intent somewhere safe fails (the store is down), the job is not marked
   dead; it runs again when its lease ends.
3. **The wallet lock is `FOR NO KEY UPDATE`.** It serialises funding as
   section 2.4 needs, without blocking every insert whose foreign key
   points at the workspace row.
4. **Payouts go only to a payee still `active` at send time.** Disabling
   a payee after approval stops the payment (`payee_missing`, hold
   released). Card authorisation counts a mandate as revoked if that
   version or any later one for the agent is revoked: stricter, so it can
   only decline more.
5. **Migration 0014** pins `search_path` on `app.cards_closed_is_final`,
   which Supabase's linter flagged on ase-dev. A test now checks every
   function in the `app` schema.
6. **Bills are exercised by unit tests, not the chaos runs.** They share
   the transfer path (`runPayout`); the chaos runs use a card and a
   transfer per run.
7. **A provider's "not found" for an unknown payout is believed only after
   2 minutes** (`NOT_FOUND_TRUSTED_AFTER_MS`, found in the Reviewer
   phase). A provider can take a moment to record a payment it has
   received, so an early "not found" may be wrong; until 2 minutes have
   passed it is treated as still unknown and asked again. Once believed,
   the payment fails (`provider_failed`, hold released) and is never sent
   to another provider: section 2.5 forbids a new attempt after an
   unknown, and the intent is already `confirming`, which cannot go back
   to `sending`. The 2-minute figure is an assumption to check against
   Monnify's documentation at the adapter step.
8. **Monnify transfers (`packages/adapters/src/rails/monnify.ts`).**
   Monnify's docs refuse automated reads, so the adapter is built on what
   the sandbox did on 2026-12-08, each case kept as a test:
   - Login: `POST /api/v1/auth/login`, Basic auth, a bearer token for
     3,599 s. A rejected token is renewed once.
   - Send: `POST /api/v2/disbursements/single`. Amounts are naira with kobo
     as decimals, written from the exact `bigint`, never a float.
     `destinationAccountName` is required (D01), so payees' verified names
     are used.
   - **A reused reference is refused (D05).** That is a third wall against
     paying twice, after the code and the schema. The adapter reads D05 as
     unknown, never failed: an earlier send got through.
   - Status: `GET /api/v2/disbursements/single/summary?reference=`. Only
     `SUCCESS` is success and only `FAILED` and `REVERSED` are failure.
     Every other status (`PENDING`, `PENDING_AUTHORIZATION`, anything new)
     is unknown and keeps being asked. Not found is HTTP 404, D02, which
     amendment 7's 2-minute rule governs.
   - Name enquiry is `GET /api/v2/disbursements/account/validate` (v1 is
     retired). It did not resolve the sandbox accounts tried.
   - The worker uses Monnify for transfers only when all four `MONNIFY_*`
     values are set, never beside a mock (failover to a mock could "pay"),
     and refuses any host but `sandbox.monnify.com`.

   **Open, for the owner:**
   - **Two-factor approval.** This Monnify account emails an OTP for every
     transfer, and a transfer waits in `PENDING_AUTHORIZATION` until it is
     entered. Today such a transfer is held, asked about, and after 30
     minutes goes to a person, with the money still held. That is safe, but
     nothing completes on its own.
   - **Fees.** The sandbox charged N35.00 per transfer from the wallet. The
     ledger does not record it yet (planned for settlement, Unit 9).
   - **Whose account.** The sandbox wallet is Àṣẹ's. In production, Àṣẹ
     must not hold customers' funds (CLAUDE.md), so each business pays
     from an account in its own name. That decision belongs in Unit 9's
     ADR.

# ADR 0010: Webhooks, settlement and voids

- Status: Accepted (2026-12-08). Q1, Q3, Q4, Q5, Q6 and Q7 as recommended:
  recurring cards move to a Unit 9b, and the deploy fix comes first. Q2:
  (b), there is no domain yet, so Vercel's login protection now covers
  preview deployments only, and production (`ase-api.vercel.app`) is
  public. Every webhook is still checked by its signature, and the worker
  tick by its secret.
- Unit: 9
- Builds on: ADR 0002 (ledger, reversals), ADR 0004 (rails, money stays
  with licensed providers), ADR 0008 (locked quote), ADR 0009 (execution,
  outbox, attempts, the Monnify adapter, amendments 7 and 8)

## 1. Context

Unit 8 ends with money on its way: a card is issued, or a transfer is sent
and either settled or still being asked about. Unit 9 finishes each
payment's story:

- **Webhooks:** providers tell us what happened, at
  `POST /v1/webhooks/:rail/:provider` (blueprint, section 5).
- **Settlement:** a card charge is captured, a transfer is confirmed, and
  the ledger records where the money went.
- **Voids:** an unused card's money comes back to the wallet.

Done when (blueprint): **replayed webhooks change nothing.**

Carried into this unit by earlier answers:

- **Recurring cards** (ADR 0009, Q4).
- **Where the worker runs when hosted** (ADR 0009, Q2).
- **Transfer fees** and **whose account pays** (ADR 0009, amendment 8).

What I found while preparing this ADR:

1. **Production `ase-api` has not deployed since Unit 6 began.** The last
   good production deploy is `5496734` (Unit 5's code). Every build since
   `ba6837a`, the first with the Anthropic SDK, has failed inside Vercel's
   own TypeScript compile, which does not use our `tsconfig`: first it
   could not read the SDK's types, then it rejected `parseBreaker`. Two
   fixes for the second (`517a819`, `da9e552`) only brought the first back
   into view. Locally and in CI everything is green; the live API is
   simply still Unit 5. Section 2.0 fixes this first.
2. **Vercel's SSO protection covers every `*.vercel.app` address** of
   `ase-api` (`all_except_custom_domains`). A provider's webhook cannot get
   through it, and neither can a scheduler. See Q2.
3. **The API has no owner or member endpoints yet**, only the agent's
   `POST /v1/intents` and `GET /v1/intents/:id`. Owner actions
   ("resolve needs attention", "approve") still belong to Unit 12.
4. **Supabase ase-dev offers `pg_cron` 1.6.4 and `pg_net`** (available,
   not installed), and Vault is already installed.
5. **Monnify's webhook format is unread.** The docs refuse automated
   reads, and a sandbox webhook cannot reach us until finding 2 is solved.
   Section 2.3 is designed so a misunderstanding of that format cannot
   move money.

## 2. Decision

### 2.0 First: make production deploy again (Q7)

Vercel compiles each TypeScript file of `apps/api` itself, with its own
settings. Our code relies on ours (strict null checks, how packages are
resolved), so its build fails where ours passes. Patching code to suit a
compiler we do not configure would never end.

**Proposal: we build the API, Vercel only runs it.** A `build` script in
`apps/api` bundles `src/index.ts` and the workspace packages into one
JavaScript file with esbuild (a dev dependency of `apps/api`, nothing
global), after our own `tsc` check has passed. Vercel then deploys that
output and compiles no TypeScript. Done when the next production deploy
is `READY` and `GET /health` answers on it. This comes before any Unit 9
code, because webhooks need a live API.

### 2.1 Words

- **Webhook:** an HTTP call from a provider telling us something happened.
- **Event key:** the provider's own id for one event. The same event sent
  twice has the same key.
- **Authorisation:** the issuer asks "may this card pay $X?" before a
  charge. Built in Unit 8; no money is posted.
- **Capture:** the merchant actually takes the money, at most the
  authorised amount. This is when card money is spent.
- **Void:** the card ends with nothing captured; the hold comes back.
- **Refund:** money returns after a capture. It never edits the capture;
  it is new entries (blueprint, section 3).
- **Reversal (transfer):** a transfer the provider confirmed later comes
  back. Again new entries, never an edit.

### 2.2 The rule for this unit: a webhook is a hint, the provider is the truth

A webhook can be faked, replayed, delayed, reordered or misread. So:

- **Transfers and bills:** a webhook never sets a status. It only says
  "ask now". The worker calls `getTransfer` (or `getBill`) by our
  reference, and applies that answer through the same code path as the
  Unit 8 re-query, with all its rules, including amendment 7's 2-minute
  rule for "not found". A webhook that lies, or that we misread, can at
  worst make us ask early.
- **Cards:** an issuer's capture or refund event usually cannot be
  re-queried one by one, so the signed event is the record. It is applied
  only if it matches a card we hold (issuer, card reference, merchant,
  currency) and stays within what that card allows (section 2.5).
  Anything else goes to `needs_attention` with the money held, and posts
  nothing.

### 2.3 Intake: verify, store, answer, then work

`POST /v1/webhooks/:rail/:provider`:

1. **Size:** at most 64 KB, or 413 with nothing stored.
2. **Signature:** the adapter's `verifyWebhook(rawBody, headers)` checks it
   **on the raw bytes, before any parsing**, with a constant-time compare.
   A bad or missing signature returns 401 and stores nothing.
3. **Normalise:** `parseWebhook` turns the body into a `RailEvent`:
   `{ eventKey, kind, reference?, cardRef?, amount?, occurredAt }`. A
   signed body we cannot read is stored as `unreadable` and answered 200
   (so the provider stops retrying), and it raises an alert. It is never
   guessed at.
4. **Store and queue, in one transaction:** insert into `webhook_events`
   (unique on `(provider_id, event_key)`) and, only if that insert is new,
   queue an `apply_webhook` job. **A replay hits the unique key, stores
   nothing and queues nothing.** This is the first wall.
5. **Answer 200** right away; the work happens in the worker, under the
   outbox's lease and retry rules from Unit 8.

**Finding the workspace.** A webhook carries no workspace id. Our
reference (`<intent id>:<attempt no>`) or the card reference leads to it,
through one narrow `security definer` function: given
`(provider_id, reference)`, it returns the workspace id, nothing else.
`ase_app` keeps row-level security for everything else. An event that
matches nothing is stored without a workspace, retried for 1 hour (a
webhook can beat our own commit), then marked `unmatched` and alerted.

### 2.4 The second wall: each effect on money happens once

A new append-only table, `settlement_events`, records every effect a
webhook, a re-query or a sweep has on money, one row per effect:

| kind              | unique on                         | posting                   |
| ----------------- | --------------------------------- | ------------------------- |
| `card_capture`    | `(issuer_id, provider_event_key)` | section 2.5               |
| `card_void`       | `(intent_id)`                     | section 2.5               |
| `card_refund`     | `(issuer_id, provider_event_key)` | section 2.5               |
| `payout_settled`  | `(intent_id)`                     | Unit 8's `payoutPosting`  |
| `payout_failed`   | `(intent_id)`                     | Unit 8's `releasePosting` |
| `payout_fee`      | `(intent_id)`                     | section 2.6               |
| `payout_reversed` | `(intent_id)`                     | section 2.6               |

The row and its ledger entries are written in **one transaction, together
with the status change**, and the row holds the ledger `txn_id`. A
second delivery, a crashed worker running a job again, or a webhook and a
re-query both arriving, all hit the unique key: the transaction rolls
back and the job ends as done. The status transitions already refuse to
run twice (`setStatus(from, to)` only moves from the expected state).
**The webhook table, this table and the status guard are three
independent walls**, each enough on its own for the done-when.

### 2.5 Cards: capture, void and refund

Amounts: the card holds `$Y` on `issuer_float`, bought for `₦X` at the
locked rate (Unit 8: `hold -₦X, fx_clearing +₦X, fx_clearing -$Y,
issuer_float +$Y`).

- **Capture `$C`, with `C <= Y`:** `issuer_float -$C, external +$C`. The
  intent becomes `settled`. If `C < Y`, the unused `$R = Y - C` comes back
  to the wallet **in naira at the same locked rate**:
  `issuer_float -$R, fx_clearing +$R, fx_clearing -₦N, wallet +₦N`, where
  `₦N = ₦X - ceil(C x rate)`, the same rounding the quote used (ADR 0008).
  So the business pays exactly what a quote for `$C` would have cost, and
  the release never exceeds what was held. (Q4.)
- **Capture over the card's limit (`C > Y`):** the issuer should have
  declined it, so this is never expected. Nothing is posted; the intent
  goes to `needs_attention` with the hold kept; an owner decides.
- **Void:** a single-use card that is closed or expired with **no approved
  authorisation** can never be charged, so we void it one minute after
  expiry: the whole `$Y` back as the whole `₦X` (exact, no rounding),
  intent `voided`. Our own sweep does this; an issuer's "card closed"
  event just triggers the same check early.
- **Approved but never captured:** merchants may capture days after
  authorising, even after the card expires. So we keep the hold. After
  **7 days** with no capture, the intent goes to `needs_attention`, and
  an owner decides. (A6.)
- **Refund `$F`** after a capture: `external -$F, issuer_float +$F`, then
  back to naira: `issuer_float -$F, fx_clearing +$F, fx_clearing -₦M,
wallet +₦M`, with `₦M = floor(F x rate)`. Refunds for one card may never
  add up to more than its captures; one that would goes to
  `needs_attention`. The intent stays `settled`; the refund is new
  entries linked to the intent, and the Unit 10 receipt shows both.

`fx_clearing` absorbs the under-a-kobo differences of rounding. It is Àṣẹ's
own account, so the business is never charged for them.

New intent transitions: `card_issued -> needs_attention`, and
`settled -> needs_attention` only for a refund that is over the limit.
`needs_attention` still ends only by an owner, recorded as a new decision.

**Real-time authorisation over HTTP.** Unit 8's authorisation is called
in-process by the mock issuer. Unit 9 adds
`POST /v1/webhooks/card/:issuer/authorise`: signed, answered within 2
seconds (decline if late), each request recorded in `card_authorisations`
with the issuer's request id. **A replayed authorisation returns the
answer already recorded, never a second decision.** The mock issuer calls
this route in an integration test.

### 2.6 Transfers and bills: confirmation, fees and reversals

- **Confirmation:** as section 2.2. A webhook makes the worker ask now.
  Unit 8's re-query timetable (10 s, 30 s, 2 min, 10 min) still runs, so a
  lost webhook only costs speed.
- **Fees** (Q3). Monnify took ₦35.00 per transfer in the sandbox, from
  the wallet. If the ledger ignored it, our wallet balance would drift
  from the provider's. Proposal:
  - at funding, hold **amount + a fee reserve** (₦100.00 per transfer,
    above the observed ₦35.00);
  - at settlement, post the **actual fee from the provider's answer**
    (`fee` in the status reply): `hold -fee, fees +fee`, and release the
    rest of the reserve: `hold -rest, wallet +rest`;
  - a payment that fails releases the whole reserve;
  - if a fee is ever above the reserve, the extra comes from the wallet
    and is flagged.
- **Reversal after success** (`REVERSED` after `SUCCESS`): `external -₦X,
wallet +₦X`. The intent stays `settled`, the reversal is a new
  `settlement_events` row, and it alerts. Whether the fee comes back is
  not known (A8), so the fee stays posted until the provider says
  otherwise.

### 2.7 Monnify webhooks

You turn on webhooks in the Monnify dashboard and point the disbursement
webhook at our URL (Q2 decides the address). Then, in the Engineer phase:

1. capture one real sandbox webhook (stored raw, sandbox data only);
2. build `verifyWebhook` and `parseWebhook` from what arrives, and keep it
   as a test fixture, as we did for the API in Unit 8.

From memory, Monnify signs with a `monnify-signature` header holding an
HMAC-SHA512 of the body made with the secret key. **This is unverified**,
and nothing ships until a captured webhook confirms it (A3). Because a
transfer webhook only triggers a re-query (section 2.2), a wrong parse can
at worst make us ask early or late, never move money.

### 2.8 Running the worker when hosted (Q2)

The worker loop becomes a function that does a bounded amount of work:
claim jobs and run them for at most 25 seconds, then return. It is
called from three places:

1. **On a schedule:** Supabase `pg_cron` every 30 seconds calls the
   protected route `POST /internal/worker/tick` through `pg_net`. The
   route's secret is kept in Supabase Vault and in Vercel's environment,
   never in the repo.
2. **On a webhook:** intake asks the platform to run one tick after it
   answers (Vercel's `waitUntil`).
3. **Locally and in CI:** `pnpm --filter @ase/worker dev`, unchanged.

Every job is already safe to run twice, so two ticks overlapping cost
nothing but a skipped lease. The re-query timetable becomes about 30
seconds at its finest instead of 10; safety does not change, only speed.

**Why not Vercel Schedules:** Vercel has replaced Cron Jobs with
Schedules. Its docs say Hobby schedules must accept a 15-minute jitter
window, too coarse for a payment worker. I could not find the exact
per-plan frequency limits (A9). `pg_cron` is already in the database we
use, so no new vendor.

**Vercel's protection must let the provider and the scheduler in** (Q2):
either a custom domain for the API (protection already leaves custom
domains public), or Vercel's protection bypass secret for the scheduler,
with a custom domain for webhooks.

### 2.9 Migration 0015

- `webhook_events`: id, provider_id, rail, event_key, workspace_id
  (nullable until matched), received_at, signature_ok, state (`queued`,
  `applied`, `unmatched`, `unreadable`), raw body (sandbox only; at most
  64 KB). Unique `(provider_id, event_key)`. The raw body is never updated,
  and only `state` may change, from `queued`.
- `settlement_events`: as section 2.4. Append-only, with workspace row-level
  security.
- `card_authorisations`: add `issuer_request_id`, unique per issuer.
- `ledger_accounts`: no change (`fees` already exists).
- Intent transitions, as section 2.5.
- `pg_cron` and `pg_net` setup is **not** a numbered migration: CI's
  plain Postgres 17 has neither. It goes in `db/ops/` as SQL applied to
  ase-dev only, with the secret read from Vault.

That makes **nineteen tables**.

### 2.10 The proof (done-when)

- **Replay test:** run the payments of 1,000 chaos runs, recording every
  webhook. Then deliver each one between 1 and 5 times, shuffled, some
  concurrently, with crashes before and after commit. Compare against
  delivering each once: **statuses, every ledger balance and every
  `settlement_events` row must be identical.** On memory, PGlite and real
  Postgres, as in Unit 8.
- **The deliberate break:** remove the walls one at a time (the unique
  key on `webhook_events`, then `settlement_events`, then the status
  guard) and show the replay test still holds with any one wall left. With
  all three removed it must find double postings. That proves the test can
  fail.
- **Signatures:** a body changed by one byte, a missing header, a wrong
  secret and a replayed body each produce 401 or "nothing new".
- **Money:** every capture, partial capture, void and refund nets to zero
  per currency, and the wallet never ends up holding more than was taken
  from it.

### 2.11 Layers

- `domain`: settlement postings (capture, partial release, void, refund,
  fee), the rounding rule, `RailEvent` kinds and new transitions. Pure,
  with property tests.
- `application`: `applyWebhook`, `sweepCards`, the bounded
  `tickWorker`, and ports `verifyWebhook` and `parseWebhook` on each
  adapter.
- `adapters`: the mock issuer's capture, refund and close events with
  signatures; the Monnify webhook parser (after capture); Postgres stores.
- `apps/api`: the webhook routes, the authorisation route and
  `/internal/worker/tick`.
- `apps/worker`: unchanged loop, now calling `tickWorker`.

## 3. Alternatives considered

- **Apply the webhook inside the HTTP request.** Rejected: slow providers
  retry when we are slow, and a crash halfway leaves it unclear what ran.
  Storing first and working in the worker is the Unit 8 outbox pattern.
- **Trust the transfer webhook's status.** Rejected: it adds a second
  source of truth that can disagree with the status API. Re-querying keeps
  one.
- **Deduplicate in memory or by timestamp.** Rejected: it does not survive
  a restart, and two instances would not share it.
- **Vercel Schedules for the worker.** Possible on a paid plan; see 2.8
  and A9.
- **An always-on worker host (Fly.io, Railway, Render).** Finest timing,
  but a new vendor and cost. Kept in mind for live money.

## 4. Assumptions (every one, explicitly)

- **A1.** Only the mock issuer exists. Every card event in this unit comes
  from it. A real issuer's event shapes come with a real issuer.
- **A2.** A single-use card has at most one capture. Several captures are
  for recurring cards (Q1).
- **A3.** Monnify's webhook signature header and algorithm are unverified
  (section 2.7). Nothing relies on them until a real webhook is captured.
- **A4.** Monnify retries a webhook that does not get a 2xx answer.
  Unverified; our re-query timetable does not depend on it.
- **A5.** Unused dollars come back to naira at the locked rate, never at a
  new market rate (Q4).
- **A6.** 7 days without a capture after an approved authorisation goes to
  a person. Card networks allow late captures; I do not know the mock's
  future real issuer's limit.
- **A7.** The fee reserve is ₦100.00 per transfer. The only fee observed is
  ₦35.00 for ₦100.00; I do not know Monnify's fee tiers.
- **A8.** Whether Monnify returns the fee on a reversal is unknown. The fee
  stays posted until it says so.
- **A9.** Vercel Schedules' frequency limits per plan are not confirmed
  from the docs. Supabase's `pg_cron` 1.6 accepts schedules in seconds; I
  will confirm with a real schedule on ase-dev before relying on it.
- **A10.** `pg_net` calls out from Supabase to Vercel and nothing else.
  The tick route needs a secret; nothing in the tick body is trusted.
- **A11.** Raw webhook bodies are kept for audit, sandbox data only. For
  live data they would hold account names and numbers. Retention is
  decided before live money.
- **A12.** Owner actions (resolving `needs_attention`) stay in the
  database until Unit 12's dashboard. Nothing in this unit lets an agent
  resolve its own payment.
- **A13.** Àṣẹ still holds no customer money. The sandbox wallet is Àṣẹ's
  own Monnify sandbox account; Q6 sets the direction for live accounts.

## 5. What is not in this unit

Receipts and their seal (Unit 10); the MCP server (Unit 11); the
dashboard, approvals and owner resolution (Unit 12); a real card issuer;
live money; connecting a business's own provider account (Q6 records only
the direction).

## 6. Questions for you

- **Q1. Recurring cards: in this unit or their own?** A recurring card is
  many merchant-initiated charges over time, each checked against the
  mandate within the issuer's 2-second deadline, with a period cap. It
  needs intents with a card kind and period cap, a hard-rule check
  without Claude, and decline-instead-of-review (blueprint, edge cases).
  (a) In Unit 9, which then becomes about twice as big; (b) a Unit 9b
  straight after this one, built on its settlement. **Recommended: (b)**,
  so the replay proof is not mixed with a second large feature.
- **Q2. Where providers reach us.** Webhooks and the scheduler need an
  address outside Vercel's SSO protection. (a) A custom domain for the
  API, such as `api.<your domain>`, which you add in Vercel and your DNS;
  protection already leaves custom domains public. (b) Turn off
  protection for `ase-api` production. (c) Vercel's protection bypass
  secret, which suits the scheduler but not Monnify, since Monnify cannot
  send our header. **Recommended: (a)**, if you own a domain. Which one?
- **Q3. Transfer fees.** (a) The business pays the provider's fee, held
  as a ₦100.00 reserve and settled at the actual amount, as in 2.6; (b)
  Àṣẹ absorbs it (recorded against Àṣẹ, not the business); (c) the
  business pays and Àṣẹ adds a margin. **Recommended: (a)** for now:
  honest and simple; pricing is a later decision.
- **Q4. A partly used card.** The unused part comes back (a) at the locked
  rate, as in 2.5; or (b) at the market rate on the day. **Recommended:
  (a):** the business sees one rate per payment, and Àṣẹ never profits
  from rounding.
- **Q5. Monnify webhooks.** When Q2 gives us an address, turn on the
  disbursement webhook in the Monnify dashboard and point it at
  `https://<address>/v1/webhooks/transfer/monnify`. Also confirm that
  transfer OTP is now off. I will check that with one ₦100.00 sandbox
  transfer, which should settle instead of waiting.
- **Q6. Live accounts (direction only, nothing built).** ADR 0004 says
  Àṣẹ holds authority, not money. For live use I recommend:
  - traders and small businesses: a wallet in the business's own name at
    a licensed provider, topped up by direct debit from their bank;
  - larger businesses: their own provider account and keys.

  Both wait for a Nigerian fintech lawyer's review. Do you agree with
  this direction, so later units do not build against it?

- **Q7. Fixing production deploys (section 2.0).** (a) We bundle the API
  with esbuild and Vercel runs the result, as proposed; (b) keep Vercel's
  compile and change our code and settings until it passes. **Recommended:
  (a):** one build, ours, the same one CI checks. Until this is fixed, the
  live API stays at Unit 5.

## 7. Consequences

- Every payment can now reach a final state with the ledger right, and a
  provider can tell us about it any number of times.
- Three independent walls against double effects, and a test that proves
  each one matters.
- One new piece of infrastructure (a `pg_cron` schedule) in a service we
  already use, and one decision about a domain.
- Payments get slightly slower in the worst case (30 seconds instead of 10
  between re-queries when hosted). Correctness is unchanged.

## 8. Amendments (Engineer phase, 2026-12-09)

What building it changed. Each was found by a test, and each makes the
design stricter or more honest, never looser.

1. **Three walls, not three each time.** Section 7 says each wall is proved
   to matter. The replay proof shows that with all three walls down, 296 of
   300 runs move money wrongly; with all three up, 0 of 500. It does not
   show each wall is enough alone for every effect: **a refund has no status
   move** (a card can be refunded more than once), so only walls 1 and 2
   guard refunds.
2. **A reversal sends the payment to a person** (`settled` ->
   `needs_attention`, reason `payout_reversed`), so the status guard covers
   reversals too. The amount is back in the wallet; the fee stays posted
   (A8). The payee's account may be closed, which a person should see.
3. **A reversal hint waits for an answer.** For a settled payout nothing
   else asks the provider again, so its webhook stays `queued` until the
   provider answers definitely. No answer: the job retries with backoff and,
   after the worker's last try, stays dead where ops can see it.
4. **A refund that arrives before its capture waits**, unapplied, and looks
   again every minute until the capture lands or the card stops waiting
   (voided, or with a person after 7 days). Before, it was dropped.
5. **The payment's card is the open one, or one with an approved charge.**
   Matching on the intent alone let a closed surplus card from a failed
   attempt void a payment whose card still worked (found by the chaos test).
   Money moving on a surplus card now goes to a person.
6. **`settled` -> `needs_attention` is used for a second capture** as well
   as for refunds above the capture and reversals.
7. **The authorisation request id is unique per card**, not per issuer
   (section 2.9 said per issuer). A card belongs to one issuer, so this is
   the same guarantee, and it keeps the index on one table.
8. **Card events do not check the merchant.** The issuer is the record for
   what was captured; the merchant was checked at authorisation.
9. **Refunds post net legs**, as a fresh ledger transaction each, never an
   edit (as ADR 0002 requires).
10. **A fee above the ₦100 reserve** is posted (the extra comes from the
    wallet) and recorded on its settlement row; nothing more flags it yet.
11. **Vercel `waitUntil` after intake is not built.** The 30-second
    heartbeat alone runs the worker. A webhook's effect waits up to one tick.
12. **Failure codes are letters and underscores only**, as the database
    has always required: `no_capture_after_seven_days`, and Unit 8's
    `unconfirmed_after_thirty_minutes` (it had a digit, and on Postgres a
    payout unconfirmed after 30 minutes would have rolled back instead of
    reaching a person). The memory store now enforces the same rule.
13. **Mock event ids are unique across mock instances**, as real ids are;
    otherwise runs sharing one database looked like replays of each other.
14. **The worker wiring is shared**: the API imports `@ase/worker/wiring`,
    so a webhook finds the same rails the worker uses. Mock rails in a
    hosted function keep their state in that instance's memory only.
15. **Monnify webhooks are not yet verified live.** The receiver assumes
    HMAC-SHA512 of the raw body under the secret key, in
    `monnify-signature`. A rejected delivery logs header names and size
    only, so the first real one shows whether the assumption holds.
16. **The `pg_cron` heartbeat is written, not applied**
    (`db/ops/worker-tick.sql`): the hosted API has no database or tick
    secret yet.

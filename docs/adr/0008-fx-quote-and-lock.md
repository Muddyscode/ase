# ADR 0008: FX quote, lock and the tolerance guard

- Status: Accepted (2026-12-07). Q1, Q2 and Q3 answered as recommended.
- Unit: 7
- Builds on: ADR 0002 (money and ledger), ADR 0004 (rails), ADR 0005
  (schema, `fx_quotes`), ADR 0007 (two transactions, decision merge)

## 1. Context

Cards are in dollars; the workspace wallet is in naira. Every card payment
therefore has a naira cost that depends on the exchange rate at the moment
the money is converted. The blueprint says:

- **FX quote:** a naira-to-dollar price with an expiry. Locked on approval.
  Expires after 60 s if unused (section 3).
- **FX guard:** if the rate moves more than the workspace's tolerance
  (default 2%) between quote and charge, a person decides (section 3, rule
  4). The outcome is still the strictest of all checks.
- **Data flow:** the FX checks run with the intent check and the anomaly
  checks; if approved, one transaction locks the quote (section 4).
- **The core never knows which FX source is in use** (section 4): rates
  come through an `FxProvider` port.

Unit 7 is done when **expired quotes are rejected** and **a move beyond
the tolerance triggers review**.

What exists already (migration 0005):

- `fx_quotes (id, workspace_id, intent_id, rate_micro, sell_minor,
buy_minor, expires_at, locked_at, created_at)`. `rate_micro` is kobo per
  dollar times 1,000,000. `sell_minor` is kobo, `buy_minor` is cents.
- A guard trigger: no delete, and the only change ever allowed is setting
  `locked_at` once. A check: `locked_at <= expires_at`.
- `workspaces.fx_tolerance_bps`, 0 to 10,000, default 200 (2%).
- `ase_app` may insert and read quotes, and update only `locked_at`.

Today a card intent is decided entirely in dollars: the mandate, its
budget, cap and threshold are all in USD (ADR 0003 A1, ADR 0004 A3). No
naira figure appears anywhere yet.

## 2. Decision

### 2.1 Words, so the rest reads clearly

- **Rate:** what one dollar costs in naira, from the FX provider, with the
  time it was true (`asOf`).
- **Quote:** our own record that says "this intent's dollars cost this many
  kobo at this rate, until `expires_at`". One row in `fx_quotes`.
- **Lock:** the moment a quote becomes the price we will actually fund the
  card at. Done once, before it expires, and never undone.
- **Reference rate:** the rate of the intent's first quote, the one its
  decision was made on. Later quotes are compared with it.

### 2.2 The arithmetic, all in whole numbers

```text
rate_micro  = kobo per dollar x 1,000,000     (N1,600.00/$ = 160,000,000,000)
sell_minor  = ceil(buy_minor x rate_micro / 100,000,000)          kobo
              buy_minor is cents; 100 cents per dollar x 1,000,000
```

- $20.00 at N1,600.00 = 2,000 x 160,000,000,000 / 100,000,000 =
  3,200,000 kobo = N32,000.00, the example in ADR 0002.
- **Rounding is up, to the next kobo.** The owner pays at most 1 kobo more
  than the exact figure; the card is never under-funded. bigint division
  truncates, so ceil is `(a + b - 1) / b` for positive values.
- **The tolerance test**, with no division:

  ```text
  moved = |new_rate - reference_rate| x 10,000 > tolerance_bps x reference_rate
  ```

  Exactly at the tolerance passes; one micro-kobo beyond it is review. A
  tolerance of 0 means any move at all is review.

All of this is pure `domain` code (`packages/domain/src/fx/`), property
tested: sell is never below the exact value and never more than 1 kobo
above it; the tolerance test agrees with a slow exact-fraction version on
random inputs.

### 2.3 Expiry

- A quote lives **60 seconds** from when it is written (`QUOTE_TTL`).
- **Expired means `now > expires_at`.** At exactly `expires_at` it can
  still be locked; this matches the database check `locked_at <=
expires_at`, so the code and the database draw the line in the same
  place.
- **Locking an expired quote is refused**, twice over: the domain function
  returns `quote_expired` before any write, and if a slow request got past
  it anyway, the database check refuses the update. Nothing is ever locked
  at a stale price.
- Expiry is computed, never stored. A quote that was never locked simply
  stays in the table, unlocked, as the record of what was offered.

### 2.4 The FX provider port, and the mock behind it

```ts
interface FxProvider {
  // One dollar in kobo x 1,000,000, and when that was true.
  rate(deadlineMs: number): Promise<{ rateMicro: bigint; asOf: Instant; source: string }>;
}
```

- **One pair only: USD bought with NGN.** Cards are the only dollar rail
  (ADR 0004). The port can grow a pair argument when a second one exists.
- **Mock adapter** (`adapters/src/fx/mock-fx-provider.ts`): a fixed rate
  from configuration, with test controls to move it, delay it or fail it,
  like the mock issuers will in Unit 8. Its default is N1,600.00 per
  dollar. That number is illustrative sandbox data, not a market rate.
- **Deadline 500 ms.** A slow, failed or nonsense answer (zero, negative,
  older than 60 s, or from the future) is treated as **no rate**. No rate
  means review, never approve: a person decides once a rate is available.
  Failures are logged as one JSON line, `event: "fx_rate_failed"`, as for
  the intent check (ADR 0007, R2).
- **A real provider is out of scope.** Choosing one belongs with the real
  card issuer, which usually sets its own rate.

### 2.5 Where it runs in a request

Only card intents get a quote. Transfers and bills are in naira and need no
FX.

1. **Before transaction 1**, for a card intent, ask the provider for the
   rate (at most 500 ms). This is outside every transaction, so no lock is
   held while we wait (the lesson of ADR 0007, 2.1). A blocked intent wastes
   one rate lookup; with the mock that costs microseconds, and the Optimizer
   measures it.
2. **The transaction that writes the decision** (transaction 1 for a block
   or a cached intent check, transaction 2 after Claude) also writes the
   quote, when there is a rate and the decision is not a block:
   - **Approve:** the quote is inserted **already locked** (`locked_at =
now`) in the same statement. The decision and the lock commit together
     or not at all, which is what "locked on approval" needs.
   - **Review:** the quote is inserted **unlocked**. It shows the person
     what the payment would cost, and it fixes the reference rate. It will
     usually have expired by the time a person looks.
   - **Block:** no quote. Nothing will be paid.
3. **Replays** of the same Idempotency-Key return the stored quote. They
   never ask for a new rate.

### 2.6 The new decision check, `fx_rate`

The merge gains a thirteenth check, after the anomaly checks:

```text
outcome = strictest(hard rules, intent check, anomaly checks, fx_rate)
```

| Situation                               | `fx_rate`                     |
| --------------------------------------- | ----------------------------- |
| Transfer or bill                        | pass, `fx_not_needed`         |
| Hard rules block                        | pass, not checked (as Claude) |
| Card, usable rate                       | pass, with the rate and cost  |
| Card, no usable rate (2.4)              | review, `fx_rate_unavailable` |
| Card, rate moved beyond tolerance (2.7) | review, `fx_rate_moved`       |

Like the anomaly checks, `fx_rate` can only pass or review, never block,
and because the hard rules' outcome is always an input to `strictest`, it
can never loosen a decision. The property test in `merge.test.ts` is
extended to all thirteen checks.

Decisions already stored with twelve checks stay as they are (decisions
are append-only). Readers accept either length.

### 2.7 Re-quoting, and where the tolerance bites

A decision that went to review has a quote that is long expired when a
person finally approves. Approving must then:

1. Ask the provider for a fresh rate.
2. Write a **new quote** for the same intent (an intent may have several
   quotes; at most one is ever locked, 2.8).
3. Compare the new rate with the **reference rate** (the intent's first
   quote) using 2.2:
   - **within tolerance:** lock the new quote; the approval goes ahead;
   - **beyond tolerance, or no rate:** do not lock; the intent stays
     `awaiting_approval` with a new decision row, `fx_rate_moved`, showing
     the old and new naira cost. The person must approve again, at the
     new price.

The same function will guard **recurring card charges** in Unit 8: there
the reference is the rate locked when the card was issued, and a charge
beyond tolerance is declined (blueprint: a recurring charge that would need
review is declined, because no one can answer within the issuer's
deadline).

**What Unit 7 builds of this:** the domain function, an application use
case `relockFxQuote(intentId)` with its store methods, and their tests. It
has no HTTP route yet, because approving is a member's action and members
are not authenticated by the API until the approval flow is built (the
dashboard, Unit 12). This is the main open question for you (Q1).

### 2.8 Migration 0012

- `fx_quotes.source text not null` (1 to 64 characters): which provider
  gave the rate, for the receipt (blueprint: the receipt links the FX).
- `fx_quotes.rate_as_of timestamptz not null`: when the rate was true, as
  distinct from when we quoted it.
- **At most one locked quote per intent:** a partial unique index on
  `(intent_id) where locked_at is not null`. Two racing approvals cannot
  both lock.
- **Quotes belong to card intents only:** a trigger refuses a quote for an
  intent whose rail is not `card`, and refuses one whose `buy_minor` is not
  the intent's amount.
- The guard (0005) already allows only `locked_at` to change, once.

`fx_quotes` is empty on ase-dev, so the two `not null` columns need no
backfill. I will check that before applying.

### 2.9 API

`GET` and `POST /v1/intents` gain one field:

```json
"fx": {
  "rate": "1600.00000000",
  "rate_micro": "160000000000",
  "sell": { "minor": "3200000", "currency": "NGN" },
  "buy":  { "minor": "2000", "currency": "USD" },
  "expires_at": "2026-12-05T10:01:00.000Z",
  "locked_at": "2026-12-05T10:00:00.000Z",
  "source": "mock"
}
```

- `rate` is naira per dollar as an exact decimal string (8 places, no
  float); `rate_micro` is the stored integer. Amounts follow the existing
  `{minor, currency}` shape.
- `fx` is `null` for transfers, bills, blocked card intents, and card
  intents still `evaluating`. When an intent has several quotes, `fx` is
  the locked one, or else the newest.

### 2.10 What does not change

- **No ledger postings in Unit 7.** The quote fixes the price; the money
  moves at funding (Unit 8), which posts the hold and the `fx_clearing`
  legs of ADR 0002 using the locked quote's `sell_minor` and `buy_minor`.
- **Budgets stay in dollars** (A3).
- **Wallet sufficiency** is still Unit 8 (ADR 0006 A8). The quote's
  `sell_minor` is the figure it will check.

## 3. Alternatives considered

- **A client-held quote** (`POST /v1/fx/quotes`, then an intent that
  names the quote id, as some payment APIs do). Rejected: the schema ties
  a quote to an intent, agents should not shop for rates, and it adds a
  second round trip for every card payment.
- **Re-reading the rate in transaction 2 and comparing it with the rate
  read before transaction 1.** Rejected: at most 1.75 s apart, so a 2%
  move almost never happens there, and it doubles provider calls. The
  window that matters is minutes or hours, before a person approves.
- **Comparing every new rate with the workspace's last locked rate.**
  Rejected: a naira that weakens 3% over a week would send every payment
  to review. The tolerance protects one payment's price, not the
  workspace from the market.
- **Storing expiry as a status.** Rejected: it would need a job to flip it
  and a second writable column. Computed expiry cannot be wrong.
- **A separate `fx_locks` table.** Already rejected in ADR 0005 (one more
  join for the same rule).

## 4. Assumptions

- **A1. One pair, USD bought with NGN.** No other currency pair until a
  rail needs one.
- **A2. The mock rate is N1,600.00 per dollar by default**, settable with
  `MOCK_FX_NGN_PER_USD` in `.env` (a placeholder in `.env.example`).
  Illustrative only.
- **A3. Budgets, caps and thresholds stay in dollars for card mandates.**
  ADR 0004 A3 asked to revisit naira budgets for dollar spend at Unit 7.
  I recommend not yet: a naira budget would make the hard rules depend on
  the rate, so the budget check could flip between two requests for the
  same dollars, and the landing page's "N600,000 a month" can be shown as
  an estimate from the dollar budget instead. Your call (Q2).
- **A4. Round the naira cost up to the next kobo.** At most 1 kobo per
  payment, in the owner's disfavour, so a card is never short.
- **A5. The tolerance is symmetric.** A move in the owner's favour beyond
  2% also goes to review: a sudden jump either way more often means a
  broken rate feed than a real market move. The alternative is to review
  only moves that cost the owner more (Q3).
- **A6. Exactly at the tolerance passes; at exactly `expires_at` a quote
  can still be locked.** Both match the database's own checks.
- **A7. No rate means review**, never block and never approve. The same
  rule as a Claude timeout.
- **A8. The rate is fetched once per card request, before transaction 1,
  with a 500 ms deadline.** If the Optimizer shows a real provider would
  be slow, the adapter caches the rate for a few seconds; the core does not
  change.
- **A9. A rate older than 60 s, or dated in the future, is unusable.**
- **A10. An approved card intent has exactly one locked quote; a reviewed
  one has one unlocked quote, and gains more only through re-quoting.** At
  most one per intent is ever locked (database-enforced).
- **A11. The tolerance compares with the intent's first quote**, not the
  previous re-quote. Otherwise many small re-quotes could walk the price
  far from what the decision was made on.
- **A12. `relockFxQuote` is built and tested in `application`, without an
  HTTP route**, until members can approve through the API (Q1).
- **A13. Migration 0012 adds `source` and `rate_as_of`, the one-locked
  index and the card-only trigger.** It is applied to ase-dev through the
  Supabase tool, as before, after you approve this ADR.
- **A14. No new dependencies.**
- **A15. Stored decisions keep their twelve checks**; new ones have
  thirteen. The API returns whatever was stored.

## 5. Questions for you

- **Q1. Where should "tolerance triggers review" be proven?** My
  recommendation: in domain, application and real-Postgres tests of
  `relockFxQuote`, with the HTTP approval route added when members can
  sign in (Unit 12). The alternative is to build a minimal owner approval
  endpoint now, which means member authentication in this unit.
- **Q2. Naira budgets for dollar cards:** keep dollars (recommended, A3),
  or add naira budgets now?
- **Q3. Tolerance in both directions** (recommended, A5), or only when the
  naira cost goes up?

## 6. Consequences

- Every approved card payment carries a locked naira price that funding
  (Unit 8) can rely on, so the hold written then matches what the decision
  saw.
- Card requests make one more call (the rate) and one more insert. The
  Optimizer measures both against the 800 ms and 2.5 s targets.
- Unit 8's recurring-card authorisation reuses the tolerance function
  unchanged.

## 7. Not in this unit

- Funding, holds and the `fx_clearing` ledger postings (Unit 8).
- A real FX source (with the real card issuer).
- The approval route and the dashboard's FX lock view (Unit 12).
- Naira budgets for dollar cards, unless you choose them (Q2).

## 8. Engineer-phase decisions

These came up while building. None changes what was approved; each is a
detail the ADR left open, or a small correction.

1. **API field names are camelCase** (`rateMicro`, `expiresAt`,
   `lockedAt`, `rateAsOf`), not the snake_case sketched in 2.9, to match
   every other field in the response (`payeeId`, `createdAt`).
2. **The quote is written in the transaction that writes the decision**, so
   on the Claude path its `quotedAt` (and `lockedAt`) is a little after the
   intent's `createdAt`. The rate itself is the one read before transaction
   1; `rateAsOf` shows when it was true.
3. **The database checks the arithmetic too** (migration 0012):
   `sell_minor` must equal the rounded-up product of `buy_minor` and
   `rate_micro`, `expires_at` must be exactly 60 s after `created_at`, and
   `rate_as_of` cannot be after `created_at`. The domain does the same sums
   in bigint; the database does them in exact `numeric`.
4. **"Not quoted" is a reason of its own.** An intent stuck in `evaluating`
   and finished on read never had its rate kept, so its `fx_rate` check
   says `not_quoted` (review). It is not logged as a provider failure.
5. **Re-quoting with no usable rate also writes a decision** (as 2.7 says),
   so the history shows each time a person tried to approve and why the
   price could not be fixed.
6. **The real-Postgres race test holds every transaction after it reads the
   quotes**, so ten re-quotes truly overlap. Without that barrier they
   finished one after another and the test passed even with the agent lock
   removed. With it, removing the lock makes the database's one-lock index
   refuse nine of them, and the test fails, as it should.

## 9. Reviewer findings

| #   | Severity         | Finding                                                                                                                                                                                                 | Action                                                                                                                                                                                                         |
| --- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | High (money)     | After a re-quote beyond tolerance, the moved quote was the newest and unexpired, so a second relock within 60 s locked it without anyone accepting the new price. A double-click or a retry was enough. | Fixed. The newest quote must also be within tolerance of the first, unless it is the quote named in `confirmedQuoteId`: the one the person was shown and accepted. Tested in memory and on the Postgres store. |
| R2  | Medium           | Relock called the domain's `lockQuote`, which throws if "now" is before the quote's own time. Two serverless instances' clocks can differ by a few ms: a 500 for a valid approval.                      | Fixed. The lock time is never earlier than the quote's; the database still refuses a lock after expiry. Tested.                                                                                                |
| R3  | Low (fails safe) | A rate dated even 1 ms in the future is unusable. The mock shares our clock, so this never happens now; a real provider with a clock ahead of ours would send every card to a person.                   | Watch item for choosing a real FX source: allow a few seconds of skew there, and record the rate's time as no later than the quote's (the database checks that).                                               |
| R4  | Low              | Relocking with no usable rate writes a decision every time, so repeated clicks while the feed is down add rows.                                                                                         | Kept: each row is a true record of an attempt, and the approval flow (Unit 12) will rate-limit clicks.                                                                                                         |
| R5  | Low              | A replay that finishes a stuck intent ignores the rate it just read and records `not_quoted`.                                                                                                           | Kept: the intent goes to a person either way, and approving re-quotes.                                                                                                                                         |
| R6  | Low              | `quotesFor` orders by `created_at, id`. Two quotes for one intent in the same millisecond would order by a random id, and the "first quote" could be the wrong one.                                     | Kept: the first quote is written by the decision and every later one by a person's approval, so the same millisecond cannot happen in practice.                                                                |
| R7  | Low              | A malformed `MOCK_FX_NGN_PER_USD` stops the API at start-up.                                                                                                                                            | Kept on purpose: a typo must never become a price.                                                                                                                                                             |
| R8  | Nit              | The `until` test helper and the card fixtures are copied between the application test files.                                                                                                            | Kept: two copies; moved to test-support if a third appears.                                                                                                                                                    |

Checked and found sound: every amount is bigint from the provider to the
database (`numeric` only inside the database's own check); no FX path can
loosen a decision (the merge property test covers all thirteen checks and
`withFxCheck` is tested the same way); the failure log carries only the
reason, never request content; quotes are under the same row-level
security as everything else; the database refuses a quote on a naira
payment, a wrong naira cost, a late lock and a second lock.

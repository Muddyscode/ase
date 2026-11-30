# ADR 0002: Money and the ledger (Unit 2)

- Status: Accepted (2026-11-30). Go-ahead given in advance for Unit 2; no
  assumption below contradicts `docs/blueprint.md`.
- Date: 2026-11-30
- Unit: 2 (`Money` and ledger in `domain`)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

Every later unit moves money: holds on approval (Unit 5), FX conversion
(Unit 7), card funding and settlement (Units 8 and 9), refunds. If the basic
arithmetic or the bookkeeping is wrong, nothing above it can be trusted. So
Unit 2 builds the two smallest, most heavily tested pieces first, in
`packages/domain`, with no database and no I/O:

1. **`Money`**: an amount and a currency that can never be a float, never mix
   currencies, and never lose or invent a minor unit.
2. **The ledger**: double-entry bookkeeping where every transaction sums to
   zero per currency, balances are always derived, and history is never
   edited.

Blueprint references: section 3 (Wallet, Ledger entry, minor units, "a refund
creates new ledger entries, it never edits old ones"), section 5
(`ledger_accounts.kind`, `ledger_entries` sums to zero per currency,
append-only), and `CLAUDE.md` section 4 (money is bigint minor units; ledger is
double entry and append-only).

## 2. Decision

### 2.1 Money

```ts
type Currency = "NGN" | "USD";

class Money {
  readonly minor: bigint; // kobo for NGN, cents for USD
  readonly currency: Currency;
}
```

- **Construction** only through `Money.of(minor, currency)`, `Money.zero(currency)`
  and `parseDecimal(text, currency)`. The constructor is private, so every
  `Money` that exists has passed validation.
- **Immutable.** Fields are `readonly` and every instance is frozen. Every
  operation returns a new `Money`.
- **Arithmetic:** `plus`, `minus`, `negate`, `abs`, `times(bigint)`, plus
  comparisons (`equals`, `compare`, `isZero`, `isPositive`, `isNegative`,
  `greaterThan`, `lessThan`). Any operation between two different currencies
  throws `CurrencyMismatchError`. There is no division; splitting is done by
  allocation.
- **Allocation:** `allocate(ratios: bigint[])` and `split(parts: number)`.
  Largest-remainder method: each share is rounded down, then the leftover
  minor units go one each to the shares that lost the most in rounding
  (ties to the earliest). Every part is its exact share rounded down or up,
  never further. The parts always add up exactly to the original. Same
  input, same output, every time. Negative amounts allocate their absolute
  value and negate the parts, so the rule is symmetric.
- **Edges only:** `parseDecimal("1500.50", "NGN")` gives `150050n` kobo, and
  `toDecimalString(money)` gives `"1500.50"`. Both are plain-string
  conversions for the API boundary, done with string and bigint operations
  only. Locale display (`₦1,500.50`) is UI work and is not in `domain`.
- **No floats anywhere.** `Money.of` rejects anything that is not a
  `bigint`. ESLint bans `parseFloat`, `Math.round` / `floor` / `ceil` and
  `toFixed` inside `domain` (A10).

### 2.2 Ledger

```text
Account      { id, workspaceId, kind, currency }
               kind: wallet | hold | issuer_float | fx_clearing | fees
Entry        { accountId, amount: Money }       signed
Transaction  { id, entries, reversalOf? }       entries sum to zero per currency
Ledger       one workspace's accounts and posted transactions (append-only)
```

- **Sign convention:** an entry's amount is signed. Positive means money
  flows into that account, negative means it flows out. A transaction is
  valid only if, for each currency, its entries add up to exactly zero.
- **Cross-currency moves balance through `fx_clearing`.** Example, funding a
  card for an approved $20 intent at a locked rate:

  | Account            | Amount      |
  | ------------------ | ----------- |
  | hold (NGN)         | -₦32,000.00 |
  | fx_clearing (NGN)  | +₦32,000.00 |
  | fx_clearing (USD)  | -$20.00     |
  | issuer_float (USD) | +$20.00     |

  NGN sums to zero, USD sums to zero. The NGN and USD legs are linked only by
  being in the same transaction; the rate lives with the FX quote (Unit 7).

- **Validation when a transaction is posted:**
  1. at least two entries;
  2. no zero-amount entry;
  3. every account exists in this ledger (so it belongs to this workspace);
  4. each entry's currency equals its account's currency;
  5. per-currency sum is zero;
  6. the transaction id has not been posted before.
- **Balances are derived, never stored:** `balanceOf(accountId)` sums that
  account's entries. `trialBalance()` sums every account per currency and is
  always zero for a valid ledger.
- **Append-only:** the ledger has `post` and `reverse`, and no way to edit or
  remove anything. Posted transactions and their entries are frozen, and
  reads return frozen data.
- **Reversals** are new transactions with every entry negated and
  `reversalOf` pointing at the original. A transaction can be reversed at
  most once, and a reversal itself cannot be reversed (to redo a payment,
  post a fresh transaction). A partial refund is not a reversal; it is a
  normal new transaction (later units link it to the receipt).

### 2.3 Errors

Every domain error extends `DomainError` and carries a stable `code` string,
so later units can map it to the API's `{ error: { code, message, details } }`
shape without parsing messages. Codes in this unit:
`currency_mismatch`, `invalid_amount`, `amount_out_of_range`,
`unsupported_currency`, `invalid_decimal`, `invalid_allocation`,
`transaction_too_small`, `zero_entry`, `unknown_account`,
`account_currency_mismatch`, `unbalanced_transaction`,
`duplicate_transaction`, `duplicate_account`, `invalid_account_kind`,
`workspace_mismatch`,
`unknown_transaction`, `already_reversed`, `cannot_reverse_reversal`.

### 2.4 Tests

- **Property-based tests with fast-check:**
  - any generated balanced transaction is accepted, sums to zero per currency,
    and keeps the trial balance at zero after any sequence of postings;
  - any generated unbalanced transaction is rejected;
  - allocation always conserves the total, gives each part within one minor
    unit of its exact share, and is deterministic;
  - `parseDecimal(toDecimalString(m))` gives back `m`;
  - posting then reversing returns every balance to where it was.
- **Plain unit tests for every error code above.**
- New dev dependency in `domain`: `fast-check` (tests only; it is never
  imported from non-test code).

### 2.5 Type-aware linting (ADR 0001, A9)

Turned on in this unit, for TypeScript files in every package:
`typescript-eslint`'s `recommendedTypeChecked` set (which includes
`no-floating-promises`, `no-misused-promises` and the `no-unsafe-*` family),
plus `switch-exhaustiveness-check`. Each package's `eslint.config.js` passes
its own folder so typescript-eslint's project service finds the right
`tsconfig.json`. JavaScript config files stay untyped. The boundary fixture
test keeps using the untyped preset, because its fixtures are virtual files
that are not part of any `tsconfig.json`.

## 3. Assumptions (every one, explicitly)

- **A1.** NGN and USD both use 2 minor-unit digits (kobo, cents). Currencies
  live in one table, so adding a third later is one line, but the blueprint
  says NGN and USD only.
- **A2.** Amounts are limited to the signed 64-bit range
  (`-9223372036854775808` to `9223372036854775807` minor units), because
  Postgres `bigint` (Unit 4) has that range. `Money` rejects anything outside
  it, including results of arithmetic, so an overflow surfaces in `domain`,
  not as a database error halfway through a transaction.
- **A3.** `parseDecimal` is strict: an optional leading `-`, digits, and an
  optional `.` with one or two digits. It rejects more decimal places than
  the currency has (`"1.005"`) instead of rounding. Silent rounding is how
  money gets lost; an API caller sending three decimals is a bug to report,
  not to fix quietly. It also rejects `+`, spaces, thousands separators,
  exponents and an empty string.
- **A4.** `Money` allows negative amounts. Ledger entries are signed, and a
  refund or reversal is a negative movement.
- **A5.** Allocation uses the largest-remainder method, ties to the
  earliest share. (First draft handed leftovers to the earliest shares,
  Fowler-style; a fast-check property found that this can give an extra kobo
  to a share that was already exact, leaving it a full unit above its fair
  share. No money was lost, but it was unfair, so the rule changed.) Ratios
  must be non-negative bigints with a
  positive total; zero ratios are allowed and get nothing (unless all other
  shares are zero, which the positive-total rule forbids).
- **A6.** The ledger enforces balance (sum to zero per currency), not
  sufficiency. It does not stop a wallet going negative. "Wallet too low
  blocks with `insufficient_funds`" is an engine rule (blueprint section 3)
  and belongs to the use case that reads the balance under a row lock
  (Unit 5). `fx_clearing` legitimately swings both ways, so a ledger-wide
  "no negatives" rule would be wrong.
- **A7.** A `Ledger` instance holds one workspace. Accounts carry a
  `workspaceId`, and opening an account from a different workspace throws.
  This mirrors "data never crosses workspaces".
- **A8.** Identifiers (account, transaction, workspace) are branded strings
  passed in by the caller. `domain` never generates ids or reads the clock,
  so it stays deterministic and pure. Timestamps (`created_at`) arrive with
  the database in Unit 4.
- **A9.** The same account may appear more than once in a transaction. Its
  entries simply add up. Zero-amount entries are rejected because they are
  almost always a bug.
- **A10.** ESLint, `domain` only: ban `parseFloat`, `Number.parseFloat`,
  `Math.round`, `Math.floor`, `Math.ceil` and `.toFixed()`. These are the
  usual ways floats sneak into money code.
- **A11.** The in-memory `Ledger` is a domain model and test harness, not the
  production store. In Unit 4 the database enforces the same rules (deferred
  sum-to-zero trigger, append-only), and use cases use these domain functions
  to build transactions before writing them.

## 4. Noted for later (not decided here)

- **Top-up counterpart account.** A wallet top-up brings money in from
  outside. Double entry needs a second account for that, and the blueprint's
  five account kinds have no "external" or "funding clearing" kind. Unit 2
  does not need it, because no flows are built yet. It must be settled before
  the top-up flow, by adding a kind to the blueprint or choosing which
  existing kind plays that role. I will raise it then rather than guess now.

## 5. Consequences

- Money bugs become type errors or thrown errors in `domain`, under property
  tests, before any database or issuer exists.
- Every later unit composes these pieces instead of re-deriving money rules.
- Typed lint makes `lint` slower; the Optimizer measures by how much.

## 6. Revisions from the Reviewer phase

- **`invalid_account_kind`.** `openAccount` rejects a kind outside the
  blueprint's five at runtime, not only at compile time, because from Unit 4
  accounts arrive from database rows the compiler never sees.
- **Decimal input length (A3).** `parseDecimal` refuses input longer than 64
  characters before parsing. The longest valid amount is 21 characters; a
  million-digit string used to cost about 260 ms of CPU before it was
  rejected as out of range.

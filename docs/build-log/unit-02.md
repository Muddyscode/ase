# Unit 2: Money and the ledger

## What was built

- `Money` in `packages/domain`: a `bigint` amount of minor units (kobo,
  cents) plus a currency. Private constructor, frozen instances, every
  operation returns a new value.
  - Mixing currencies throws `currency_mismatch`.
  - Amounts outside the Postgres `bigint` range throw, including results of
    arithmetic, so an overflow can never reach the database.
  - No division. Splitting is `allocate(ratios)` / `split(n)` by the
    largest-remainder method, which never loses or invents a kobo.
  - `parseDecimal("1500.50", "NGN")` and `toDecimalString(money)` for the
    API edge, from strings and bigints only. Three decimals are rejected,
    never rounded.
- The ledger: the blueprint's five account kinds (`wallet`, `hold`,
  `issuer_float`, `fx_clearing`, `fees`), signed entries, and transactions
  that must sum to zero per currency.
  - `post` and `reverse` are the only writes. Nothing can be edited or
    removed; posted data is frozen.
  - Balances are always derived from entries, never stored.
  - A reversal is a new transaction with every entry negated, at most once,
    and a reversal cannot itself be reversed.
- 18 error codes, each a class with a stable `code` for the API to map.
- Type-aware ESLint in every package, and a float ban in `domain`
  (`parseFloat`, `Math.round/floor/ceil`, `.toFixed`).
- Tests: 95 in `domain` (property-based with fast-check, plus one per error
  path) and 13 in `config` proving the float ban fires in `domain` and
  nowhere else.

## What went wrong, and what it taught

1. **The first rounding rule was unfair, and a property test caught it.**
   The plan gave leftover kobo to the earliest shares. fast-check found a
   case where that over-pays a share that was already exact. Example: 5 kobo
   split 1:3 is 1.25 and 3.75; "earliest first" gives 2 and 3, largest
   remainder gives 1 and 4. No money was lost either way, but only one
   answer is fair. **Lesson: example tests check the cases you thought of;
   property tests find the ones you did not.**
2. **Types only protect typed callers.** TypeScript stops
   `kind: "external"` at compile time, but in Unit 4 accounts come from
   database rows the compiler never sees. The review added a runtime check.
   **Lesson: validate at every boundary where data enters from outside the
   type system.**
3. **A parser can be a denial-of-service lever.** A million-digit amount took
   about 260 ms of CPU to reject, because turning text into a `BigInt` gets
   slower faster than the text gets longer. The fix is a length check before
   any parsing: no real amount is longer than 21 characters. **Lesson: reject
   cheap, before you do expensive work on input you do not trust.**
4. **A lint rule needs a test, like any other code.** The float ban had none;
   now it is proven to fire, the same way Unit 1 proved the architecture
   rule.
5. **Measure before blaming the tool.** On the laptop the full check went
   from about 170 s to 857 s after typed lint was turned on. In the cloud
   (16 GB, 4 cores) typed lint is only 2.3 times slower than plain lint and
   adds 8 s. The difference points at memory, not CPU: typed lint holds a
   whole TypeScript program in memory (230 to 320 MB per package), and two
   of those plus `tsc` at once is a lot for 4 GB. That is a hypothesis until
   it is measured on the laptop, so nothing was changed yet.

## Numbers (cloud machine)

- Lint per package, typed vs untyped, best of two:

  | Package     | Typed  | Untyped |
  | ----------- | ------ | ------- |
  | domain      | 1.8 s  | 0.8 s   |
  | application | 0.7 s  | 0.6 s   |
  | adapters    | 0.8 s  | 0.5 s   |
  | contracts   | 1.0 s  | 0.5 s   |
  | ui          | 0.8 s  | 0.6 s   |
  | config      | 3.6 s  | 1.1 s   |
  | api         | 1.5 s  | 0.6 s   |
  | worker      | 1.2 s  | 0.5 s   |
  | mcp         | 1.1 s  | 0.5 s   |
  | web         | 1.8 s  | 0.6 s   |
  | **Total**   | 14.4 s | 6.3 s   |

- Peak memory of one lint: domain 234 MB typed vs 178 MB untyped; web
  318 MB vs 149 MB. `tsc` on the same packages: 148 to 241 MB.
- Full check, nothing cached: 16 s at concurrency 2, 25 s at concurrency 1.
- Domain tests: 95 tests in about 0.4 s.
- In-memory ledger: posting costs about 2 microseconds per transaction;
  `balanceOf` scans every entry, 3.6 ms at 50,000 transactions. Fine for a
  domain model; production balances come from the database in Unit 4.

## One line to post

Àṣẹ can now count money without losing a kobo: integers only, every
transaction sums to zero, history is only ever added to, and a property test
caught my first rounding rule being unfair.

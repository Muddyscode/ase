# ADR 0005: Schema, migrations and row-level security (Unit 4)

- Status: Accepted (2026-12-04). Approved as proposed, including A1 to A12.
- Date: 2026-12-04
- Unit: 4 (payees and rail rules in `domain`, then database schema,
  migrations, RLS)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

Units 2 and 3 built the money, ledger and mandate rules as pure code. Unit 4
gives them a home: Postgres on the hosted Supabase dev project (`ase-dev`),
with the database itself refusing anything the domain would refuse. Two
layers enforcing the same rule is deliberate. Code has bugs; a constraint in
the database catches the bug before it becomes money.

ADR 0004 (accepted today) changed the shape first: payees, three rails,
recurring cards. So Unit 4 starts with the domain, then the schema.

Blueprint references: section 3 (entities, lifecycle), section 5 (fifteen
tables, RLS, append-only), section 7 (done when migrations apply on
`ase-dev` and RLS tests pass). Constraints: no Docker on your machine, 4 GB
RAM, Windows cmd.

## 2. Decision

### 2.1 Order of work

1. **Domain (ADR 0004 in code).** `Rail`, `Payee`, `PayeeRules`; hard rule 5
   becomes "payee allowed" with the new codes (`rail_not_in_mandate`,
   `payee_not_allowed`, `payee_cooling_off`); rule 3 blocks non-NGN transfers
   and bills. The Unit 3 tables of tests are extended, not replaced.
2. **Migrations** (2.3 to 2.7).
3. **RLS and append-only tests** (2.8).
4. **Apply to `ase-dev`** (2.9).

### 2.2 Where things live

```text
db/
  migrations/0001_roles_and_helpers.sql
  migrations/0002_workspaces_members_agents.sql
  migrations/0003_ledger.sql
  migrations/0004_mandates_payees.sql
  migrations/0005_intents_decisions_fx.sql
  migrations/0006_rails_cards_receipts_outbox.sql
packages/db/            new package: the migration runner and DB tests
  src/migrate.ts        applies db/migrations in order
  src/*.test.ts         schema, RLS and append-only tests
```

`packages/db` is tooling, like `config`: it imports no other internal
package, and nothing in `domain`, `application` or `adapters` imports it.
The Postgres repositories (adapters) come in Unit 5, when the first use case
needs them.

### 2.3 Migrations: plain SQL and a small runner of our own

- **Plain SQL files**, applied in filename order, each in one transaction.
- **The runner** (`pnpm db:migrate`, about 100 lines) keeps a
  `schema_migrations` table with each file's name and SHA-256. If a file
  that was already applied has changed, it stops with an error. A mistake is
  fixed by a new migration, never by editing an old one.
- **Driver:** `postgres` (the npm package by porsager): small, no native
  build step. It reads `DATABASE_URL` from `.env`.
- **Why not the Supabase CLI?** It is a large binary, its local mode needs
  Docker, and the runner teaches what a migration tool actually does. We can
  switch later; the SQL files would not change.

### 2.4 Tables

Fifteen tables, exactly the blueprint's section 5 after ADR 0004, plus the
columns ADR 0003 A10 promised for mandates. Everything below is enforced by
the database, not only by code.

**Everywhere:**

- `id uuid primary key default gen_random_uuid()`.
- `workspace_id uuid not null` on every workspace-owned table, with a
  foreign key, and an index that starts with it.
- Money is `bigint` minor units with a `currency text check (currency in
('NGN','USD'))` beside it. No `numeric`, no `float`.
- Times are `timestamptz`.

**Per table, the constraints that matter:**

| Table                 | Constraints beyond the blueprint                                                                                                                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`          | `payee_cooling_off_minutes >= 60`, default 1440; `fx_tolerance_bps` 0 to 10,000                                                                                                                                                                                                                                  |
| `members`             | `user_id` references `auth.users`; role in (owner, approver)                                                                                                                                                                                                                                                     |
| `agents`              | `api_key_hash` only, never the key; `key_prefix` unique                                                                                                                                                                                                                                                          |
| `ledger_accounts`     | kind in (wallet, hold, issuer_float, fx_clearing, fees)                                                                                                                                                                                                                                                          |
| `ledger_entries`      | `amount_minor <> 0`; each `txn_id` sums to zero per currency, checked by a deferred constraint trigger at commit                                                                                                                                                                                                 |
| `mandates`            | adds `currency`, `max_requests_per_hour` (1 to 10,000), `time_window jsonb`, `revoked_at`; `single_cap <= budget`, `threshold <= single_cap`, all amounts positive (threshold may be 0); unique (agent_id, version)                                                                                              |
| `payees`              | kind in (bank_account, biller); bank accounts need a 10-digit `account_number`, a `bank_code` and a `verified_name`; billers need `biller_id` and `customer_ref`; `active_from >= created_at`                                                                                                                    |
| `spend_intents`       | rail in (card, transfer, bill); origin in (agent, merchant_initiated); `amount_minor > 0`; `merchant` set if and only if rail is card, `payee_id` if and only if not; transfers and bills are NGN; adds `request_hash` so Unit 5 can tell a reused key with a different body; unique (agent_id, idempotency_key) |
| `decisions`           | outcome in (approve, review, block)                                                                                                                                                                                                                                                                              |
| `fx_quotes`           | `rate_micro > 0`; amounts positive                                                                                                                                                                                                                                                                               |
| `rail_attempts`       | status in (succeeded, failed, unknown); unique (intent_id, attempt_no)                                                                                                                                                                                                                                           |
| `cards`               | `last4 ~ '^[0-9]{4}$'`; kind in (single_use, recurring); recurring cards need `period_cap_minor`; one active single-use card per intent (partial unique index)                                                                                                                                                   |
| `card_authorisations` | outcome in (approve, decline)                                                                                                                                                                                                                                                                                    |
| `receipts`            | unique (workspace_id, seq); `hash` and `prev_hash` are 64 hex characters                                                                                                                                                                                                                                         |
| `outbox`              | status in (pending, done, dead); index (status, run_after)                                                                                                                                                                                                                                                       |

**Card numbers:** there is no column that could hold one. `last4` is four
digits by constraint.

### 2.5 Append-only, enforced by triggers

Revoking `UPDATE` and `DELETE` from the app roles is not enough: an owner
connection or a future migration could still do it. So each protected table
also has a trigger that raises an error.

| Table                                                                         | Rule                                                                                       |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ledger_entries`, `decisions`, `receipts`, `card_authorisations`, `fx_quotes` | No update, no delete                                                                       |
| `spend_intents`                                                               | Only `status` may change, and only along the lifecycle (a transition table in SQL)         |
| `mandates`                                                                    | Only `revoked_at` may change, once, from null                                              |
| `payees`                                                                      | Only `status` may change: `cooling_off` to `active`, or anything to `disabled`; never back |
| `rail_attempts`                                                               | Only `status`, `provider_ref`, `error`, `latency_ms`, and status only from `unknown`       |
| `cards`                                                                       | Only `status` and `expires_at`                                                             |

A human override of a decision is a new `decisions` row, as the blueprint
says. The `needs_attention` outcome from ADR 0004 is recorded the same way.

### 2.6 Who connects, and as what

Three kinds of caller; none of them bypasses RLS.

| Caller                                                 | Postgres role                                    | Sees                                                      |
| ------------------------------------------------------ | ------------------------------------------------ | --------------------------------------------------------- |
| A person in the dashboard                              | `authenticated` (Supabase Auth)                  | Rows of workspaces they are a member of                   |
| The API and worker (on behalf of an agent or a person) | `ase_app`, a role we create, without `BYPASSRLS` | Rows of the one workspace set for the current transaction |
| Anyone else                                            | `anon`                                           | Nothing                                                   |

- **Agents never connect to the database.** They call the API with their
  key; the API looks up the agent and sets the workspace.
- **The API sets the workspace per transaction:**
  `set local app.workspace_id = '<uuid>'`. Every policy for `ase_app` is
  `workspace_id = app.current_workspace()`. If the code forgets to set it,
  the function returns null and every query sees nothing. Forgetting fails
  closed.
- **Members:** policies use two helper functions, `app.is_member(ws)` and
  `app.is_owner(ws)`, written as `security definer` so that the `members`
  policy does not call itself.
- **Owner-only writes:** inserting mandates and payees, disabling payees,
  pausing agents. Approvers may read everything in the workspace and insert
  approval decisions.
- **`service_role`** (Supabase's bypass key) is not used by the app. It
  stays in `.env` for your own maintenance only.

### 2.7 What the database does not do

- It does not run the hard rules. They stay in `domain`, run by the use case
  in Unit 5 inside one transaction, with the budget read under a row lock.
- It does not keep a running total of period spend yet. Unit 5 decides
  between summing holds with an index and a running-total table, with
  numbers (Optimizer phase).

### 2.8 Tests without Docker: PGlite

- **PGlite** (`@electric-sql/pglite`) is real Postgres compiled to
  WebAssembly, run inside Node as an npm package. No Docker, no server, and it
  should fit in your 4 GB.
- The test harness creates what Supabase normally provides (an `auth`
  schema with `auth.users` and `auth.uid()`, the `authenticated` and `anon`
  roles), then applies every migration, then runs the tests.
- **CI also applies the migrations to a real Postgres 17** (a service
  container on GitHub's machine, not yours), so a PGlite difference cannot
  hide a broken migration.
- **What the tests prove** (the unit's "done when"):
  - a member of workspace A sees none of workspace B, in every table;
  - `ase_app` with no workspace set sees nothing;
  - an approver cannot create mandates or payees;
  - `anon` sees nothing;
  - an unbalanced ledger transaction is rejected at commit;
  - every append-only rule in 2.5 rejects an update and a delete;
  - every check constraint in 2.4 rejects a bad row (a table of cases);
  - re-running the migrations changes nothing, and an edited applied
    migration is refused.

### 2.9 Applying to `ase-dev`

Two ways; the first is yours to learn, the second is how I verify:

1. You run `pnpm db:migrate` in cmd, with `DATABASE_URL` in your `.env`
   (the Supabase "session pooler" connection string).
2. I apply the same files through the Supabase connector in this session,
   then list the tables and run the advisors (security and performance
   checks) to confirm.

## 3. Assumptions (every one, explicitly)

Decisions for you first.

- **A1. I may apply migrations to `ase-dev` through the Supabase connector.**
  It changes a real (dev) database. Say no and I only prepare the files;
  you run `pnpm db:migrate`.
- **A2. Our own migration runner, not the Supabase CLI** (2.3).
- **A3. PGlite for tests, plus a real Postgres in CI** (2.8). I am fairly
  sure PGlite supports roles, `set role` and RLS policies, since it is full
  Postgres; I will prove it in the first Engineer commit. If it cannot, the
  RLS tests run only in CI, and I will tell you.
- **A4. The API connects as `ase_app` with RLS on, not as `service_role`.**
  Slightly more work per query (one `set local`), much smaller blast radius.
- **A5. Agents never get database credentials.** Only the API does.
- **A6. Ids are random UUIDs (v4) from Postgres.** Readable prefixes like
  `rcp_` are for display only, added at the API edge.
- **A7. The lifecycle transitions for `spend_intents` live in SQL as well
  as in code.** Two copies of one table of rules; a test checks they match.
- **A8. Bank account numbers are stored in full** (ADR 0004 A10), and only
  owners can read the full number. Approvers see `bank_code` and the last
  four digits through a view.
- **A9. Fifteen tables as listed; no `period_spend` table yet** (2.7).
- **A10. `packages/db` is a new workspace package** for tooling only. The
  boundaries lint rule gets an entry for it: it may import nothing internal,
  and nothing imports it.
- **A11. New dependencies:** `postgres` and `@electric-sql/pglite` (both
  pinned to versions at least two weeks old, per the release-age rule), in
  `packages/db` only. Nothing global.
- **A12. Postgres 17**, matching what Supabase runs for new projects. I
  believe `ase-dev` is on 17; I will check before applying.

## 4. Out of scope

- Postgres repositories and the `SubmitSpendIntent` transaction: Unit 5.
- Running total of period spend: Unit 5.
- Seed data and a demo workspace: later, with the dashboard.
- Supabase Realtime for the approval inbox: Unit 12.

## 5. Consequences

- Every money rule now has a second guard in the database.
- A forgotten `where workspace_id = ...` can no longer leak another
  business's data; it returns nothing.
- Tests run on your machine without Docker, and CI checks a real Postgres.
- Unit 4 is larger than first planned, because of ADR 0004.

## 6. Changes found during the build

These came out of the Engineer and Reviewer phases. All three were
approved on 2026-12-04.

1. **`fx_quotes.locked_at` may be set once.** Section 2.5 lists `fx_quotes`
   as fully append-only. Locking a quote is a one-time step that happens
   after the quote is created, so the guard allows exactly one change:
   `locked_at` from null to a time no later than `expires_at`. Every other
   column, and any second change, is refused. The alternative is a separate
   append-only `fx_locks` table, which is one more join for the same rule.
2. **Mandate versions arrive in order (migration 0007).** The blueprint says
   "one active mandate per agent", and the active mandate is the highest
   version that is not revoked and has started. A trigger now refuses a
   first version other than 1, any version other than previous + 1, and a
   version that starts before the one it replaces. Revoking the newest
   version leaves the agent with no active mandate; it does not fall back
   to the older one.
3. **The lifecycle table allows `funding` to `settled`, `voided` and
   `failed`.** A card can be issued and used, or the issue can fail, while
   the intent is still `funding`. Unit 5 cross-checks this table against the
   domain lifecycle (A7) and removes any edge the domain does not have.
4. **Applied to ase-dev on 2026-12-04** through the Supabase connector,
   one connector migration per file, each also writing the runner's
   `schema_migrations` row (name and SHA-256), so `pnpm db:migrate` sees
   them as applied. The advisors then led to migration 0008 (pinned
   `search_path`, `auth.uid()` evaluated once per statement) and to the
   runner locking `schema_migrations` away from `anon`, `authenticated`
   and `ase_app`.

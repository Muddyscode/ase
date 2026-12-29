# ADR 0017: Data design for the rebuild

- Status: Accepted (2026-12-16). You took option (a) for all three
  questions in section 4.
- Builds on: ADR 0016 (product rules, accepted), ADR 0002 (money and
  ledger), ADR 0003 (mandates), ADR 0005 (schema, RLS, members), ADR 0015
  (the admin console)
- Next migration: `0020`. Migrations `0001` to `0019` are never edited.

## 1. Context

ADR 0016 set 50 business rules. This ADR turns them into tables, columns,
checks and functions. Nothing here is built yet. After you approve, each
migration below is written with tests on PGlite (the same way Units 1 to 12
were tested) and applied to the live database `ase-dev` only after I ask
you.

Three rules from the repo guide shape everything:

- Money is a whole number of kobo or cents (`bigint`), never a decimal.
- The ledger and every log are append-only (`app.forbid_change()`).
- Row-level security keeps each workspace apart. Who may do what inside a
  workspace (roles, limits, the ladder) is checked in the domain code, and
  the rules that must never break are also enforced by database triggers.

## 2. What I checked before writing this

- **Supabase Auth has authenticator-app codes (TOTP).** After the second
  step, the access token carries `aal: "aal2"`. Source: Supabase docs,
  "Multi-Factor Authentication". The console sign-in can rely on it.
- **The access token lists each sign-in method with its time** (the `amr`
  claim, newest first). So "signed in within the last 15 minutes" (rule 18)
  can be checked on the server from the token, with no extra table.
  Source: Supabase docs, "Multi-Factor Authentication" and "JWT Claims
  Reference".
- **Supabase's own session time limits (time-box and idle timeout) are a
  Pro plan feature.** Source: Supabase docs, "User sessions". So the
  console keeps its own session table to end sessions after 8 hours or 30
  minutes idle (rule 46). This costs nothing extra.
- **The column `workspaces.kind` already exists** (from `0019`) and means
  live or sandbox. The founder / business / household kind needs another
  name. I use `audience` below.

## 3. Migrations

Every new table below gets row-level
security on, a policy for `ase_app` that limits rows to
`app.current_workspace()`, and no grants to `anon` or `authenticated`
unless the line says so.

### 0020 Workspace audience and pausing

Rules 1 to 4 and 20 to 24.

- `workspaces.audience text null`, check `founder | business | household`.
  Null means onboarding is not finished.
- `workspaces.onboarding jsonb not null default '{}'`, the answers from
  screens 39 to 45 (team size, bills, banks). Plain answers only, no money.
- `workspaces.onboarded_at timestamptz null`.
- A trigger lets `audience` change only while the workspace has no settled
  live payment (Q1 a). After that, only an operator can change it, through
  a console function that writes to `admin_actions`.
- New table `pause_events`, append-only: `workspace_id`, `action`
  (`pause | resume`), `until timestamptz null` (null means until resumed),
  `by_user uuid`, `created_at`.
- Function `app.pause_state(workspace_id)` returns whether the workspace is
  paused now and until when, from the newest event.
- The decision engine reads the pause state when it decides: if paused, an
  intent that would be approved by the agent alone becomes "needs a person"
  instead. It never makes anything looser.

### 0021 Roles, limits and invitations

Rules 5 to 10.

- `members.role` gains `payer`, `finance_viewer` and `developer`.
  `owner` and `approver` keep their meaning.
- `members.approval_limit_minor bigint null`, in kobo. Required for an
  approver, empty for every other role (a check enforces both).
- Trigger: the last owner of a workspace cannot be removed or changed to
  another role.
- Trigger: a household has one owner and at most one approver, and no
  other roles.
- New table `invitations`: `workspace_id`, `email` (stored lowercase),
  `role`, `approval_limit_minor`, `token_hash` (the token itself is only
  in the email), `invited_by`, `created_at`, `expires_at` (always
  `created_at + 7 days`, set by a check), `accepted_at`, `revoked_at`.
  Only one open invitation per workspace and email.
- Function `app.accept_invitation(token)` checks the hash, the expiry and
  the signed-in email, then adds the member, in one transaction.

### 0022 The approval ladder

Rules 11 to 13.

- New table `approval_ladders`, versioned and append-only like mandates:
  `workspace_id`, `version`, `single_approver_max_minor` (default
  ₦5,000,000.00 = `500000000` kobo), `night_starts` (default 22:00),
  `night_ends` (default 06:00), `timezone` (default `Africa/Lagos`),
  `bank_change_hold_hours` (default 24), `created_by`, `created_at`.
  The newest version applies. A new workspace gets version 1.
- `mandates` gets `allow_night boolean not null default false`. Mandates
  are versioned, so this rides on the next mandate version. (Migration
  0049 changed the default to true.)
- `payees.details_changed_at timestamptz null`, and a new append-only table
  `payee_detail_changes` with the old and new bank code and last 4 digits
  (never the full old number), who changed it and when.
- Function `app.payee_has_settled(workspace_id, payee_id)` answers "is this
  a new payee?" from settled intents, backed by an index.

### 0023 Approvals and people's payments

Rules 7, 14 to 19, and the payments desk.

- `spend_intents.prepared_by uuid null`. Null means the agent prepared it;
  otherwise it is the person on the desk.
- New table `approvals`, append-only: `intent_id`, `user_id`, `step`
  (1 or 2), `answer` (`approve | decline`), `reason text null`,
  `signed_in_at timestamptz` (from the token's `amr`, kept as proof),
  `created_at`. Unique per intent and person, and per intent and step.
- Trigger checks on every approval row:
  - the person is not the one who prepared the intent (rule 7);
  - the person's role is owner or approver, and their limit covers the
    naira value at the locked FX quote;
  - above the single-approver maximum, step 1 is an owner and step 2 is a
    different person;
  - above ₦5,000,000, `signed_in_at` is within 15 minutes of `created_at`.
- When the last needed step is approved, or any step declines, the final
  outcome is still written to `decisions` as today, with `decided_by` set
  to the person. The existing intent state machine does not change.

### 0024 Uploads

Rules 25 to 29.

- New table `documents`: `workspace_id`, `kind` (`invoice | receipt |
payee_list | bank_statement | business_paper`), `mime` (`application/pdf
| image/png | image/jpeg | text/csv`), `size_bytes` (at most 10 MB),
  `sha256`, `storage_path` (`{workspace_id}/{id}`), `uploaded_by`,
  `extraction_status` (`pending | done | failed | skipped_cap`),
  `suggestion jsonb null`, `reviewed_by uuid null`, `reviewed_at`,
  `created_at`.
- A private storage bucket `documents`. Storage policies allow a member to
  read files under their own workspace's folder, and owners, approvers and
  payers to upload there (Q3 a).
- `claude_calls.purpose text not null default 'intent_check'`, check
  `intent_check | document_read`, so both count toward the $10 cap.

### 0025 Notifications

Rules 30 and 31.

- New table `notification_preferences`: one row per person and workspace,
  with four switches. No row means the defaults from rule 30.
- New table `notifications`: `workspace_id`, `user_id`, `kind`, `title`,
  `body`, `intent_id null`, `created_at`, `read_at`, `emailed_at`. The text
  never contains a sign-in or approve link (rule 31); the app builds plain
  links to its own pages.
- The 18:00 daily summary is a Supabase Cron job that calls a database
  function.

### 0026 Plans and invoices

Rules 32 to 38.

- New table `plans`: `audience` (primary key), `monthly_price_minor`,
  `per_payment_fee_minor`, `currency` (`NGN`), `updated_at`. Seeded with
  the drafts: household ₦0, founder ₦15,000, business ₦45,000, each with
  ₦50 a payment. Changes are written to an append-only `plan_changes`
  table, and only an operator can make them.
- New table `invoices`: `workspace_id`, `period` (the month), `plan_audience`,
  `monthly_price_minor`, `settled_payments` (count), `fees_minor`,
  `total_minor`, `status` (`draft | issued | paid | void`), `external_ref`
  (for Bachs, empty for now), `created_at`. Unique per workspace and month.
- A Supabase Cron job on the 1st of each month makes invoices for live
  workspaces only, counting settled intents of the month before. Sandbox
  workspaces never get one (rule 36).
- The billing provider stays behind a port in `packages/application`, with
  a placeholder adapter that charges nothing (rule 38).

### 0027 API keys and key requests

Rules 39 to 43.

- New table `api_keys`: `workspace_id`, `agent_id`, `key_prefix` (unique),
  `key_hash`, `environment` (`sandbox | live`), `scopes text[]` (only
  `payments:create`, `receipts:read`, `webhooks:manage`; checked),
  `limit_per_payment_minor`, `limit_per_day_minor`,
  `limit_requests_per_minute`, `created_by`, `created_at`, `revoked_at`,
  `rotated_from uuid null`.
- Existing agent keys are copied into `api_keys` with all three scopes, so
  nothing in use breaks. `app.authenticate_agent` reads `api_keys` from
  then on. The old columns on `agents` stay but are no longer read (they
  are never dropped in the same release, so a rollback still works).
- New table `key_requests`: `source` (`public_page | app | onboarding`),
  `workspace_id null` (empty from the public page), `email`, `name`,
  `company`, `use_case`, `environment`, `scopes`, `status`
  (`pending | approved | rejected`), `decided_by`, `decided_at`,
  `created_at`. Only you approve, in the console.

### 0028 Console sessions and the activity log

Rules 24, 44 to 48.

- New table `operator_sessions`: `user_id`, `started_at`, `last_seen_at`,
  `ended_at`, `aal` (must be `aal2`). The console ends a session when
  `started_at` is 8 hours old or `last_seen_at` is 30 minutes old.
- New table `workspace_events`, append-only: `workspace_id`, `actor`
  (a user id, `agent:<id>` or `system`), `action`, `subject`, `details jsonb`,
  `created_at`. Pauses, role changes, invitations, ladder changes, key
  changes and uploads are written here. The app's activity screen reads it.

## 4. Questions for you (you took option (a) for all three)

- **D1. Payments that a person prepares on the desk.** Today every intent
  belongs to an agent and a mandate, and Units 1 to 12 rely on that.
  - (a) Each workspace gets a built-in "Payments desk" agent with its own
    mandate. People's payments go through it and every existing check and
    receipt works unchanged. **My pick.**
  - (b) Allow intents with no agent. This touches the intent, receipt and
    ledger code from Units 1 to 12 and needs their tests rewritten.
- **D2. API keys.**
  - (a) A new `api_keys` table, so one agent can have several keys with
    their own scopes and limits, and rotation keeps the old key until you
    revoke it. **My pick.**
  - (b) Keep one key per agent on the `agents` table and add scope and
    limit columns there.
- **D3. What a pause covers.**
  - (a) The whole workspace: every agent waits for a person. Screen 61
    has one switch. **My pick.**
  - (b) One agent at a time.

## 5. What I assumed (please correct any)

1. The column for the workspace kind is called `audience`, because `kind`
   is already used for live or sandbox.
2. Approver limits are in naira only, even in a founder workspace with
   dollar bills. A dollar payment is compared at its locked FX quote.
3. A household's trusted approver has an approval limit like any approver.
4. Uploaded files are kept as long as the workspace exists. Deleting a
   workspace is a later unit.
5. The tests for storage policies (0024) can only run on Supabase, not on
   PGlite. Everything else is tested on PGlite as before.
6. Notice emails need a sending service. Supabase's built-in mailer is for
   sign-in emails; I will check its limits and, if needed, bring you a
   free option in step 3 before anything sends.
7. The flaky worker test ("finds the last entry deleted") is fixed in its
   own small pull request: the test finds its workspace by the newest
   receipt, which can belong to another test. The fix makes the test use
   the workspace id it created.

## 6. What happens after you approve

I write migrations 0020 to 0028 with tests, one pull request at a time,
and merge each one once its checks pass. None is applied to `ase-dev`
until you say yes. Then step 3 designs the API shapes for these tables.

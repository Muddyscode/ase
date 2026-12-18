# Unit 19: The person's API, group 4.4 (rules: the ladder and mandates)

ADR 0018, section 4.4: the approval ladder and each agent's mandate. No new
migration: 0004, 0007 and 0022 already hold both, versioned and append-only.

## What was built

- **Domain: the ladder** (`policy/ladder.ts`). The settings an owner may
  change (the most one approver may approve alone, the time zone, how long
  new bank details need a person) and their checks: an amount above zero, a
  time zone the runtime knows, a hold of 24 to 168 hours.
- **`GET /v1/ladder`.** Any member. The newest version.
- **`PUT /v1/ladder`.** Owners only. Saves the next version; the old ones
  stay. Bad settings answer `422`.
- **`GET /v1/mandates`.** Owners, approvers, payers and finance viewers.
  Each agent with its current mandate and every version, newest first.
- **`PUT /v1/mandates/{id}`.** Owners only. `{id}` is the current version.
  Saves the next version, starting now (or when the current version starts,
  if that is later). An old id answers `409` with the newest version
  number, a revoked mandate `409`, an unknown id or another workspace's
  `404`, and amounts the domain refuses `422`.
- The database still checks the version order, so two owners saving at once
  can't both win.

## Assumptions to check

1. **The mandate shape in the contract changed.** ADR 0018 drafted it as
   per-payment, per-day and per-month limits. The real mandate (ADR 0003,
   migration 0004) is one period (day, week or month) with a budget, a cap
   per payment and an approval threshold. The contract now matches the real
   model rather than adding a second one.
2. **`PUT /v1/mandates/{id}` takes the current version's id.** Saving
   against an older version is refused, so nobody overwrites a change they
   haven't seen.
3. **Payee rules and the time window carry over unchanged.** Editing them
   comes with payees (4.5), where the screens for them live.
4. **A revoked mandate can't be edited.** Editing it would quietly let the
   agent spend again. An owner sets up a new one instead (later unit).
5. **Night is fixed at 22:00 to 06:00** in the ladder's time zone and read
   only, as migration 0022 has it. Only the time zone changes.
6. **The ladder doesn't loosen a mandate** (rule 12): the agent pays alone
   only under the mandate's threshold. The check that decides who must
   approve a payment is built with approvals (4.5), not here.
7. **Developers can't read mandates.** They see agents and keys, not spending
   rules.
8. **The payments desk's agent** (migration 0028) is listed and editable
   like any other agent.

## Checks

domain 486, application 268, adapters 88, contracts 48, api 163 (rules 6
new). Typecheck, lint and Prettier clean.

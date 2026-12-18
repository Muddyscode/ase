# Unit 22: payees for people (ADR 0018, 4.5)

## What was built

- `GET /v1/payees` for people: the workspace's live bank account payees,
  newest first. Each has its name, bank code, last 4 digits, the name the
  bank's check returned, when its cooling-off ends, and `holdUntil` while a
  bank detail change is on hold. The full account number never comes back.
- `POST /v1/payees`: adds a bank account payee. The bank's name check runs
  first, outside any transaction. No account: 422. The check didn't answer:
  503 and nothing saved. An account that is already a live payee: 409.
  Every new payee starts its cooling-off (migration 0004 sets it).
- `PATCH /v1/payees/{id}`: new bank details. They become a new payee that
  names the one it replaces; migration 0022 disables the old one and
  records the change with the last 4 digits only. The hold runs for the
  newest ladder's `bank_change_hold_hours` from that moment (rule 13). The
  name may change with new details; the old name is kept otherwise.
- Owners and payers only. Approvers, finance viewers and developers are
  refused with 403. Another workspace's payee is 404.
- Agent keys keep their own `GET /v1/payees` (4.1). A request with an agent
  key goes to that route; anything else goes to the people's route. A key
  gets 403 on `POST` and `PATCH`: adding payees is never a key scope
  (rule 41).
- Domain: `payeeLabel`, `bankDetails`, `bankChangeHoldEnds`;
  `MAX_LABEL_LENGTH` is exported. Application: `listWorkspacePayees`,
  `addWorkspacePayee`, `changeWorkspacePayee`, and the `AccountNameCheck`
  port. Adapters: `postgresPayeesStore`. The API wires the name check to
  the first transfer provider the worker uses (the mock in sandbox, Monnify
  with keys).

## Assumptions to check

1. **A name doesn't change on its own.** Payees are never edited
   (ADR 0004; the 0004 guard refuses it), so `PATCH` with only a name
   answers 422. Renaming would need the guard to allow `label` changes, a
   migration. I left it as it is.
2. **Bank account payees only.** `payeeItem` has a bank code, so billers
   (meters, smartcards) aren't listed or added here. They need their own
   fields and a biller lookup.
3. **No remove.** The contract has no way to disable a payee. Easy to add
   as `DELETE /v1/payees/{id}` setting `disabled` when you want it.
4. **The name check uses the first transfer provider.** With no provider,
   the add answers 503.
5. **Contract changes:** `payeeItem` gained `verifiedName` (for the
   read-back), `activeFrom` and `replaces`. The name is now at most 100
   characters, the database's limit, where the contract said 120.
6. **Telling agents from people on one path** uses the key's `ase_`
   prefix (ADR 0006). Sign-in tokens never start with it.

## Found along the way

- **Rule 13 isn't in the payment engine yet.** Nothing makes a person
  approve the first payment to a new payee, a payment at night, or one to a
  payee whose bank details changed within the hold. The database has what
  it needs (`app.payee_has_settled`, `allow_night`, `payee_detail_changes`);
  the engine doesn't ask it. That is the next unit.

## Checks

- domain 500, application 288 (+8), adapters 89 (+1 skipped), contracts 48,
  api 187 (+6 skipped) including 10 new PGlite tests. Typecheck and lint
  clean; prettier clean.

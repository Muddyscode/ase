# Unit 20: The person's API, group 4.5 part 1 (approvals)

ADR 0018, section 4.5: the approvals inbox and answering a held payment.
ADR 0016 rules 7, 8, 11, 18 and 19. No new migration: 0022 holds the
ladder and 0023 the approvals table and its trigger, which checks every
rule again when an answer is written.

## What was built

- **Domain: who may answer** (`policy/approval.ts`). How many yeses a
  payment needs (one inside the ladder, two above it or when its worth is
  unknown), which step comes next, and whether this person may give this
  answer now: not the preparer (rule 7), within their limit (rule 8), the
  owner first above the ladder (rule 11), a sign-in within 15 minutes above
  ₦5,000,000 (rule 18), and nobody answers twice. Limits and the fresh
  sign-in apply to approving only; anyone who may answer can decline.
- **Application** (`approvals/`). `listApprovals` and `answerPayment`. The
  approving half of the old `approveIntent` (mandate still in force, the
  same mandate version, budget) is now `approveHeld`, shared by both. An
  answer and the move it causes are one transaction: if the move fails, the
  answer row is rolled back too.
- **Sign-in time.** The token check now reads `amr` (the newest sign-in
  time) and `iat`. The time is saved on the approval row as proof.
- **`GET /v1/approvals`.** Owners and approvers. Only the payments this
  person can approve now, each with the step they would take, whether they
  must sign in again first, the answers so far and when it expires (24
  hours, rule 15).
- **`POST /v1/approvals/{intentId}`.** `{ "answer", "reason"? }`. Answers
  `200 { intentId, status, step }`: `awaiting_approval` after the owner's
  first yes above the ladder, `approved`, or `rejected`. The preparer, an
  amount above the person's limit, or someone other than the owner going
  first answers `403`; a sign-in older than 15 minutes above ₦5,000,000
  answers `401 fresh_sign_in_required`; answering twice or after a decline
  `409`; budget and mandate problems `422 decision_refused`, as before.
- **The dashboard's older routes** (`/v1/member/intents/{id}/approve` and
  `/reject`) now answer through the same use case. Before, they skipped
  rules 7, 8, 11 and 18 and wrote no approval row.

## Assumptions to check

1. **The inbox shows only what you can approve now.** A payment above your
   limit, one you prepared, or one waiting for the owner's first yes is left
   out of your inbox. The payments list (next unit) shows everything.
2. **Dollar payments in the inbox use the newest quote.** Their price is
   locked only when someone approves, so the inbox shows the newest quote's
   naira value with `priceLocked: false`. Approving locks a fresh price
   first, as before, and the rules are checked against the locked one.
3. **A decline needs no reason** (rule 19). The contract used to require
   one. Without a reason the agent reads "Declined by a person." The older
   dashboard reject route still asks for a reason, so the current web app
   is unchanged.
4. **Without a sign-in time in the token**, the token's issue time is saved
   as proof. That case is refused above ₦5,000,000 anyway.
5. **The Idempotency-Key is optional on the new route.** Answering twice is
   refused anyway; with a key, a retry gets the first answer back. The older
   routes still require one.
6. **Names on answers are left empty for now.** People's names come from
   database update 0031, which isn't on ase-dev yet. The app can match the
   user ids against `GET /v1/team` meanwhile.

## Found, for the next unit

The payments desk (migration 0028) has a naira mandate (version 1) and a
dollar mandate (version 2). The API treats an agent's newest mandate
version as the one in force, so a naira payment prepared on the desk would
be judged against the dollar mandate. Seeded test agents have the same
shape. `POST /v1/payments` (desk) comes next, and it needs a decision:
either an agent's mandates are kept per currency (the newest version in
each currency is in force), or the desk gets one agent per currency. The
first matches what 0028 already wrote, so that is the plan unless Michael
says otherwise.

## Fixed after the first CI run

The dashboard's end-to-end reject failed: a dollar card payment with no
locked price was treated as above the ladder, so an approver was told the
owner answers first. The 0023 trigger lets anyone answer step 1 when the
size is unknown, and only a decline can pass then (an approve needs the
price). The domain now does the same.

## Checks

domain 492, application 277, adapters 89, contracts 48, api 171 (approvals
8 new, against every migration on PGlite with the 0023 trigger). The web,
worker and MCP apps typecheck. Lint and Prettier clean.

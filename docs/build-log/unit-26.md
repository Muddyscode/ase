# Unit 26: Developers, keys and key requests (ADR 0018, 4.9)

## What was built

- `GET /v1/keys`: this workspace's keys with the agent's name, scopes,
  limits, when each was made, last used and revoked. Never the hash or the
  key. A developer sees sandbox keys only.
- `POST /v1/key-requests`: an owner or developer asks for a key, with a
  purpose, the environment and up to three scopes. It waits for you in the
  console (rule 39).
- `GET /v1/key-requests`: this workspace's requests, newest first, a page
  at a time, with the status (`waiting`, `approved`, `rejected`), your note
  and the key made from it.
- `POST /v1/key-requests/{id}/key` (new): once you approve a request, an
  owner or developer makes the key, naming the agent that holds it and its
  limits. The answer carries the key once (rule 42), with
  `Cache-Control: no-store`. A second call answers 409.
- `POST /v1/keys/{id}/rotate`: a new key with the same agent, scopes and
  limits, shown once. The old key keeps working until it is revoked
  (decision D2 (a) in 0027).
- `POST /v1/keys/{id}/revoke`: revokes at once. Revoking twice answers the
  same key with the first revoke time.
- `POST /v1/public/key-requests`: the public Developers page form. No
  sign-in. Five a hour from one address, then 429 with `Retry-After: 3600`.
  It answers `202 {received: true}` and nothing about the request.
- Agent keys get 403 on all of it.
- Migration `0033_developers.sql` (not applied to ase-dev; needs your
  yes): lets `ase_app` read its workspace's key requests, adds
  `app.workspace_keys()` (keys with agent name and last use) and an index
  for it, a per-address hour count for the public form with
  `app.count_public_request`, and prunes those counts after two hours in
  `app.prune_request_log`.
- Application: `listKeys`, `askForKey`, `listKeyRequests`, `makeKey`,
  `rotateKey`, `revokeKey`, `askFromPublicPage` and their ports. Adapters:
  `postgresDevelopersStore`, `postgresPublicKeyRequests`. Every write goes
  through the 0027 functions, which check the role again.

## The contract and the database disagreed

ADR 0018's `keyRequestBody` carried `agentName` and limits, and said the
console's approve makes the key. But `key_requests` in 0027 (already on
ase-dev) has no agent or limits, and `app.create_key` is for an owner or
developer of the workspace after an operator approves; operators can't
make keys. I followed the database, so the console never sees a key:

- `keyRequestBody` is now `{purpose, environment, scopes}`.
- New `newKeyBody` `{agentId, limitPerPayment, limitPerDay,
limitRequestsPerMinute}` for `POST /v1/key-requests/{id}/key`.
- `keyRequestItem` drops `agentName`, renames `rejectReason` to
  `decisionNote` (0027 keeps a note for approvals too), adds `keyId`, and
  its `source` adds `onboarding`.
- New `publicKeyRequestResponse`, and the types `KeyItem`, `KeysResponse`,
  `NewKeyResponse`, `KeyRequestItem`, `KeyRequestsResponse`.

The other choice is a migration that adds agent and limits to
`key_requests` and lets the console make the key, which would put the
secret in front of the operator. Say if you want that instead.

## Assumptions to check

1. **Only owners rotate.** ADR 0018 says so; 0027 also lets developers.
2. **A developer only asks for and sees sandbox keys** (rule 5).
3. **A request must match the workspace's kind.** 0027 refuses to approve a
   sandbox request into a live workspace, so asking for one answers 409
   instead of waiting forever.
4. **Public-page requests are sandbox, with `payments:create` and
   `receipts:read`.** You name the workspace when you approve it; then an
   owner or developer of that workspace makes the key.
5. **The public limit is 5 an hour per address,** keyed on a SHA-256 of the
   first `x-forwarded-for` address. On Vercel that is the address Vercel
   saw. Behind another proxy it could be written by the caller.
6. **Last used comes from the 30-day request log,** so a key unused for
   longer shows `lastUsedAt: null`.
7. **Rotate takes no Idempotency-Key.** A retried rotate makes another key;
   the old ones keep working until revoked.
8. **A person with no sign-in email can't ask** (0027 needs one). This
   answers 500 today; Supabase email sign-in always has one.

## Checks

- application 306 (+8), contracts 49, api 220 (+11 PGlite tests, 6
  skipped). Typecheck and lint clean; prettier clean.

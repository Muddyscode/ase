# ADR 0011: Receipt sealer and chain verifier

- Status: Accepted (2026-12-09). Q1 to Q5 as recommended: (b), (a), (a),
  (a), (a).
- Unit: 10
- Builds on: ADR 0002 (ledger), ADR 0005 (schema, RLS, the `receipts`
  table of migration 0006), ADR 0009 (outbox, worker), ADR 0010
  (settlement, the worker tick)

## 1. Context

The blueprint makes one promise about the record: **every Spend Intent
ends in exactly one Receipt**, "sealed, hash-chained", and "100% of
receipts verify against the hash chain". A refund later "creates new
ledger entries linked to the same Receipt. It never edits old ones."

Done when (blueprint): **any tampering fails verification.**

What exists today:

1. **A `receipts` table (migration 0006) that nothing writes.** It has
   `seq`, `body jsonb`, `hash`, `prev_hash`, a unique `(workspace_id, seq)`,
   a unique `intent_id`, and the append-only trigger. On ase-dev it holds
   0 rows (checked today), so its shape can still change freely.
2. **How an intent ends today.** Only four outcomes can actually happen
   yet: `blocked` (at submit), and `settled`, `failed`, `voided` (in the
   worker). `rejected` and `expired` exist in the lifecycle but nothing
   moves an intent there until owner actions arrive in Unit 12.
3. **`settled` is not final.** `settled -> needs_attention` is allowed
   (a reversal, a refund above the capture, a second capture), and
   `needs_attention` can end as `settled` or `failed`. Refunds arrive after
   settlement. So the story of a payment can keep growing after it is
   first sealed.
4. **No member or owner endpoints exist yet.** Only the agent's API key
   authenticates. `GET /v1/receipts/verify` in the blueprint is a member
   endpoint.
5. **Postgres has `sha256(bytea)` built in** (version 11 and later; ase-dev
   has it, checked today). The database can recompute a hash itself, with
   no extension.

## 2. Decision

### 2.1 Words

- **Receipt:** the sealed record of one intent's outcome.
- **Addendum:** a later sealed entry about the same intent (a refund, a
  reversal, a resolution). It points at the receipt; it never changes it.
- **Entry:** a receipt or an addendum. The chain is a list of entries.
- **Chain:** each workspace's entries in order `seq = 1, 2, 3, ...`. Each
  entry's hash covers the hash of the one before it, so changing any entry
  breaks every link after it.
- **Seal:** the hash plus a digital signature over it.
- **Verifier:** code that recomputes everything from the stored rows and
  says exactly where the chain breaks, if it does.

### 2.2 Why a hash chain alone is not enough (Q1)

A hash chain catches an edit only if the attacker cannot simply recompute
every later hash. Anyone with write access to the database (a leaked
service key, a careless migration, a bad insider) can rewrite an entry and
then recompute the chain from that point on. The result looks perfectly
valid.

So each entry is also **signed with an Ed25519 key that never touches the
database**. The private key lives only in the API's and worker's
environment (`RECEIPT_SIGNING_KEY`). The public key is published at
`GET /v1/receipts/keys`. Anyone holding the public key can verify a
receipt, and nobody with only database access can forge one.

Each entry stores the `key_id` (the first 16 hex characters of the SHA-256
of the public key), so the key can be rotated later: old entries keep
verifying with old public keys.

### 2.3 What is hashed: store exactly the bytes you hash

The classic trap is hashing a JSON object, then storing it as `jsonb`,
which reorders keys and rewrites numbers. Later the bytes differ and an
honest receipt fails to verify.

So the entry stores **`canonical text`**: the exact bytes that were
hashed. `body jsonb` becomes a column the database generates from it, for
queries only. The hash is never computed from `body`.

The canonical form is a strict subset of JSON (and matches RFC 8785, JCS,
for that subset):

- objects, arrays, strings, `true`, `false`, `null`;
- **no JSON numbers at all.** Every number, including money, is a
  decimal string (`"2500000"`). That avoids every float and formatting
  question;
- keys sorted by UTF-16 code units; no whitespace; strings escaped exactly
  as `JSON.stringify` does;
- text is stored as the agent sent it (no Unicode normalisation), because
  the bytes that are hashed are the bytes that are stored.

The hash:

```
hash = sha256_hex(
  "ase-receipt-v1\n" || workspace_id || "\n" || seq || "\n" ||
  coalesce(prev_hash, "") || "\n" || canonical
)
```

The prefix ("domain separation") means an Àṣẹ receipt hash can never be
mistaken for any other SHA-256 in the system. The workspace id and seq are
inside the hash, so an entry cannot be moved to another place in the chain
or to another workspace.

The signature is Ed25519 over the 64 ASCII characters of `hash`, stored as
base64.

### 2.4 Three walls, again

1. **The domain builds and checks.** A pure function builds the canonical
   text and the hash input; the sealer signs.
2. **The database refuses a broken link.** A new function
   `app.append_receipt(...)` takes a per-workspace advisory lock, reads the
   head, and inserts with `seq = head + 1` and `prev_hash = head hash`. A
   trigger then recomputes `hash` with the built-in `sha256()` and refuses
   the row if it does not match, if `prev_hash` is not the previous
   entry's hash, or if `seq` skips. The append-only trigger stays.
3. **The verifier trusts nothing.** It recomputes every hash and checks
   every signature and link from the rows alone (section 2.7).

The database cannot check Ed25519 signatures (no extension for it on
Supabase), so wall 2 covers the hash and the link, and wall 3 covers the
signature.

### 2.5 When an entry is written (Q2, Q4)

- **A receipt** when an intent first reaches an outcome: `blocked`,
  `rejected`, `expired`, `failed`, `voided`, or `settled`. The receipt is
  written for `settled` even though `settled` can still change, because
  that is the moment the payment did what it was asked to do.
- **An addendum** for anything that happens to the intent afterwards:
  - a refund;
  - a reversal;
  - a move into `needs_attention`, and its resolution into `settled` or
    `failed`;
  - a late capture.
- `needs_attention` alone never gets a receipt: it is a question, not an
  outcome. If it happens before any receipt (for example, a capture over
  the card's dollars), the receipt comes when it is resolved.

**How:** the same pattern as Unit 8's execute jobs. A database trigger on
`spend_intents` status changes, and on new `settlement_events` after a
receipt exists, writes a `seal_receipt` outbox job in the same
transaction. The worker seals it. So:

- no use case can forget to seal: the database remembers for it;
- a sealer crash just retries;
- one job per (intent, reason) by a unique index, so a replay seals once.

The cost: a receipt appears up to one worker tick (30 s hosted) after the
outcome. `GET /v1/intents/:id` shows the outcome at once; the receipt
follows.

An addendum job that finds no receipt yet retries later, so entries for
one intent are always in order.

### 2.6 What a receipt says (version 1)

```
schema        "ase.receipt/1"
kind          "receipt" | "addendum"
workspace_id, seq, sealed_at
intent        id, agent_id, mandate_id and version, rail, origin,
              amount_minor, currency, merchant, task, reason, submitted_at
payee         id, kind, label, then account_last4 or biller_id
              (never a full account number; the customer reference is
              masked to its last 4 characters)
decisions     every decision in order: outcome, check codes, decided_by
              ("engine" or a member id), decided_at, reason
fx            quote id, rate_micro, sell_minor, buy_minor, locked_at, or null
execution     every rail attempt: provider, provider_ref, status;
              for cards: issuer, last4, limit_minor (never the full number)
settlement    every settlement event: kind, amounts, fee, at
ledger        the ledger transaction ids involved
status        the intent's status when sealed
```

An addendum carries `receipt_seq` (the receipt it belongs to), `event`
(what happened) and the same sections for what changed.

Not in a receipt: invoices (nothing collects them yet), the full card
number (never stored), full bank account numbers (owners only, ADR 0005).

### 2.7 The verifier

`verifyChain(entries, publicKeys)` in the domain, pure, with SHA-256 and
the Ed25519 check passed in (the domain imports nothing). It checks, for
every entry:

1. `seq` runs 1, 2, 3, ... with no gap;
2. `prev_hash` equals the previous entry's `hash` (null only for seq 1);
3. `hash` recomputes from the row;
4. the signature verifies with the public key named by `key_id`;
5. the canonical text parses, and its `workspace_id`, `seq`, `kind` and
   `intent.id` match the row's columns;
6. a receipt's intent has only one receipt; an addendum's `receipt_seq`
   points at an earlier receipt for the same intent.

And one check on the whole chain:

7. **completeness:** every intent in an outcome status has a receipt.
   Without this, deleting the last entries (the tail) would leave a
   shorter chain that still links correctly.

It returns `{ok: true, entries, head}` or the first broken `seq` with a
code (`seq_gap`, `link_broken`, `hash_mismatch`, `bad_signature`,
`unknown_key`, `body_mismatch`, `duplicate_receipt`, `orphan_addendum`,
`missing_receipt`) and stops there.

Where it runs in this unit (Q3):

- a use case, `VerifyReceiptChain`;
- a command for you: `pnpm --filter @ase/worker verify-receipts`;
- the agent's API: `GET /v1/receipts/:intentId` (an agent sees receipts
  for its own intents only), returning the entry, its seal and the public
  key id, and `GET /v1/receipts/keys`. Unit 11's `get_receipt` MCP tool
  will call this.

The member `GET /v1/receipts/verify` and PDF/CSV export wait for Unit 12,
when members can sign in.

### 2.8 Migration 0017

On `public.receipts` (empty everywhere):

- add `kind text check (kind in ('receipt', 'addendum'))`;
- add `canonical text not null`; replace `body` with
  `body jsonb generated always as (canonical::jsonb) stored`;
- add `signature text` (base64, 64 bytes) and `key_id text` (16 hex);
- drop `unique (intent_id)`; add a partial unique index on `intent_id`
  where `kind = 'receipt'`;
- add `receipt_seq bigint` for addenda, with a check that it is set only
  for addenda;
- add `app.append_receipt(...)` (security definer, pinned
  `search_path`), and the link-and-hash trigger;
- add the outbox trigger for `seal_receipt` jobs, and its unique index;
- grants: `ase_app` may insert only through `app.append_receipt`, and
  members keep read access (RLS unchanged).

### 2.9 The proof (done-when)

1. **Property test, domain:** build random chains (1 to 50 entries over
   random intents), check that they verify, then apply one random
   tampering and check that verification fails with the right code. The
   tamperings:
   - change one byte anywhere in `canonical`;
   - change `hash`, `prev_hash`, `seq`, `key_id` or `signature`;
   - swap two entries;
   - delete an entry in the middle, or the tail;
   - insert a forged entry;
   - move an entry to another workspace;
   - **rewrite an entry and recompute every later hash** (the attacker
     with database access): it must fail on the signature;
   - re-sign with a different key.

   Thousands of runs, every one must fail. Then the deliberate break, as in
   Units 8 and 9: switch off the signature check, and the "recompute the
   chain" attack must pass, which shows the test can catch it.

2. **Database test (PGlite and real Postgres):** the trigger refuses a bad
   hash, a skipped seq and a wrong `prev_hash`. Then, as the database
   owner, disable the triggers, edit a row, and check that the verifier
   catches it.
3. **End to end:** the chaos and replay runs from Units 8 and 9 also seal.
   After each run, the chain verifies and every finished intent has exactly
   one receipt.

### 2.10 Layers

- `domain/receipt`: the canonical encoder, the body builder, the hash
  input, `verifyChain`. Pure; hashing and signature checks are passed in.
- `application`: `SealReceipt` (worker job), `VerifyReceiptChain`,
  `GetReceipt`; ports `ReceiptStore` and `ReceiptSigner`.
- `adapters`: the Postgres receipt store, the Node Ed25519 signer and
  verifier, and the memory store for tests.
- `apps/worker`: the `seal_receipt` job and the `verify-receipts` command.
  `apps/api`: the two receipt routes.

## 3. Alternatives considered

- **Hash chain only.** Simple, and it is what the blueprint says. Rejected
  as the only wall: someone with database access can recompute it (2.2).
- **HMAC with a secret key instead of a signature.** It stops forgery too,
  but only the holder of the secret can verify, so the receipts cannot be
  "checked by anyone". Ed25519 costs about the same.
- **Hashing `body jsonb` and recanonicalising on read.** Rejected: it
  depends on two encoders agreeing forever (2.3).
- **One global chain instead of one per workspace.** One global lock on
  every payment, and one workspace's export would reveal the others'
  hashes. Rejected.
- **Sealing inline in each use case.** No delay, but every present and
  future path into an outcome must remember to seal. The outbox trigger
  cannot forget.
- **Publishing chain heads to an outside timestamping service**
  (anchoring). It would also prove when a receipt existed. It is worth
  doing before live money, but not needed for the done-when; listed in
  section 5.
- **A Merkle tree.** It helps prove one receipt without the whole chain,
  at much larger scale. A chain is enough for now.

## 4. Assumptions (every one, explicitly)

1. ase-dev's `receipts` table is empty (checked: 0 rows), so 0017 may
   reshape it without moving data.
2. Postgres's built-in `sha256(bytea)` is available on Supabase, PGlite
   and CI's Postgres 16. Checked on ase-dev; to be checked on PGlite in the
   Engineer phase, with a fallback (the trigger skips the hash check, and
   the verifier still does it) if PGlite lacks it.
3. Node's `crypto` supports Ed25519 on the Node version we use (Node 22,
   `.nvmrc`). Supported since Node 12; high confidence.
4. Vercel functions run Node, so the API can sign. The worker tick runs in
   the API, so it signs too.
5. One key for every workspace is enough for the MVP. Rotation is
   supported by `key_id`, but rotating keys is not built in this unit.
6. A missing `RECEIPT_SIGNING_KEY` in production stops the API and worker
   from starting (unlike the mock webhook secret, a random key would
   produce receipts nobody could verify after a restart). Tests and local
   runs make a key per run and say so in the log.
7. A 30-second delay before a receipt exists is acceptable to agents and
   members.
8. Receipts hold the agent's task and reason as written. They may contain
   personal data, and receipts are append-only, so that text cannot be
   erased later. See Q5.
9. A meter number or customer reference is personal data, so a receipt
   shows only its last 4 characters.
10. A receipt's money fields are copies of the ledger, not a second
    ledger. If they disagree, the ledger is right and the verifier does not
    check amounts against it in this unit. (A ledger-versus-receipt
    reconciliation check is listed in section 5.)
11. Completeness (2.7, check 7) is checked against `spend_intents`. An
    attacker who deletes both the intent and its receipts, with triggers
    off, is not caught by this unit. Anchoring (section 5) is the answer to
    that.
12. `rejected` and `expired` receipts are designed and tested, but happen
    only once Unit 12 builds owner actions.
13. Each entry signs the hash only, and the hash covers everything that
    matters, so signing the hash is as strong as signing the whole entry.

## 5. What is not in this unit

- Members' verify endpoint, PDF and CSV export (Unit 12).
- Key rotation tooling.
- Anchoring chain heads outside our systems.
- Reconciling receipt amounts against the ledger.
- Recurring cards' receipts (Unit 9b, per ADR 0010).

## 6. Questions for you

**Q1. How strong should the seal be?**

- (a) Hash chain only, as the blueprint says.
- **(b) Hash chain plus an Ed25519 signature, with a public key anyone can
  use. (Recommended.)** It is the only option where "any tampering fails
  verification" also covers someone who can write to the database.
- (c) Hash chain plus HMAC. Stops forgery, but only we can verify.

**Q2. One receipt per intent, plus addenda for what happens after?**

- **(a) Yes: one receipt at the outcome; refunds, reversals and
  resolutions are signed addenda pointing at it. (Recommended.)** Keeps
  "exactly one receipt" and "never edits old ones" both true.
- (b) Seal only when nothing more can happen. A settled payment may never
  be final, so it might never get a receipt.

**Q3. Where can a receipt be read and checked in this unit?**

- **(a) A verify command for you, the agent's `GET /v1/receipts/:intentId`
  and the public key endpoint; members' screens and exports in Unit 12.
  (Recommended.)**
- (b) Also build member sign-in now, to add `GET /v1/receipts/verify`.
  That pulls a large part of Unit 12 forward.

**Q4. Seal through the outbox (up to 30 s later) or inline?**

- **(a) Outbox job from a database trigger. (Recommended.)** Nothing can
  forget to seal.
- (b) Inline in each use case. Instant, but every path must remember.

**Q5. The agent's task and reason in an append-only receipt.**

- **(a) Store them in the receipt as written, and note the privacy risk
  for the lawyer's review before live money. (Recommended for now:
  sandbox only.)**
- (b) Store only a salted hash in the receipt, and the text in a separate
  table that can be erased. The receipt still proves the text was not
  changed, while the text exists. More work, and better for privacy law
  (NDPA).

## 7. Consequences

- Every outcome ends in a signed, chained entry. The verify command gives
  you a yes or a precise "broken at seq 41: bad_signature".
- One new secret to manage: `RECEIPT_SIGNING_KEY`, in Vercel and your
  local `.env`. Losing it means new receipts need a new key; it does not
  break old receipts, which verify with the public key.
- Each payment gains one more worker job and one more insert, under a
  per-workspace lock. The Optimizer phase measures sealing cost and the
  time to verify 10,000 entries.
- Unit 11's `get_receipt` and Unit 12's receipt screen read what this unit
  writes.

## 8. Amendments (Engineer phase)

Changes made while building, each found by a test. The decisions above
stand; these are the details that moved.

1. **No `app.append_receipt`; a lock function and a trigger instead.**
   The sealer calls `app.lock_receipt_chain(workspace_id)` (a transaction
   advisory lock on the workspace's chain), reads the head itself, and
   inserts as `ase_app` under row-level security. A `BEFORE INSERT`
   trigger, `app.receipts_link()`, then refuses the row unless `seq` is
   head + 1, `prev_hash` is the head's hash, `hash` recomputes with the
   built-in `sha256()`, and an addendum names its intent's receipt. Why:
   the same checks, with no security definer function that writes, so
   row-level security still decides which workspace a row can go into.
   Section 2.8's grant line is replaced by this.
2. **Cards and rail attempts queue seal jobs too, on insert and on a real
   status change.** The chaos test found receipts that went stale: a card
   or attempt added after a receipt changed the intent's facts, and
   nothing queued a job to write the addendum.
3. **Completeness is stricter than "every outcome has a receipt".** The
   verifier now checks that each intent's latest entry matches its facts
   today (`stale_receipt`). The first version missed a deleted last
   addendum: the receipt was still there, so nothing looked missing.
4. **Intents with a seal job still pending are left out of the
   completeness check.** The snapshot is read in one repeatable-read
   transaction, so a job queued but not yet run is not a broken chain;
   it is work not done yet. The next verify after the worker runs
   covers it.
5. **`needs_attention` queues a seal job but is not an outcome.** If facts
   changed while it waited, an addendum may be written; otherwise there
   is nothing to seal.
6. **The hosted API and worker refuse to start without
   `RECEIPT_SIGNING_KEY`** (when `NODE_ENV=production` or `VERCEL=1`).
   Locally and in tests a key is made per process and the worker says so.


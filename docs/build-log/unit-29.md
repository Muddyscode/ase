# Unit 29: Webhooks to agents (ADR 0018, Q2 a)

## What was built

Agents can now be told when a payment moves, instead of asking.

- Migration `0036_webhooks.sql`:
  - `webhook_endpoints`: an https address, the events it wants, the sealed
    signing secret, who added it (a person or a key), and when and why it
    was turned off. At most 10 working addresses per workspace. Once off,
    an address stays off; nothing else on it ever changes.
  - `webhook_deliveries`: one per address, event and payment, ever. A
    trigger on `spend_intents` queues them in the same transaction that
    moves the payment, so none is lost and none is sent twice for one event.
  - Events: `approved`, `blocked`, `awaiting_approval` (as
    `intent.waiting`), `rejected` and `expired` (both `intent.declined`),
    `settled`, `failed`. The steps in between send nothing.
  - Worker functions (security definer, granted to `ase_app` only): claim
    due deliveries with a 30 s lease, mark one delivered, mark one failed.
    Retries after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h: eight
    tries over about two days, then the delivery gives up. An address
    whose last five deliveries all gave up is turned off (`failing`).
  - `app.webhooks_due(now)` for the heartbeat's guard.
- Routes, for a person (screen 54, Developers > Webhooks) and for an agent
  key with `webhooks:manage` on the same paths:
  - `GET /v1/webhook-endpoints`
  - `POST /v1/webhook-endpoints` `{url, events}`: 201 with the secret,
    shown this once. Private or unresolvable address: 422. Ten already: 409. No sealing key set: 503.
  - `POST /v1/webhook-endpoints/{id}/disable`: turning off twice answers
    the same as once.
  - `GET /v1/webhook-endpoints/{id}/deliveries` (paged): state, tries, the
    address's last answer, the next try.
- Sending: every worker tick (`/internal/worker/tick`) sends up to 8 due
  deliveries at once, after the jobs, so a payment settled in that tick is
  announced in it. The local worker loop sends too.
- The request an agent gets:
  - Body: `{id, event, createdAt, intentId, status}` (`v1.webhookPayload`).
  - `Ase-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "t.body")>`.
  - `Ase-Delivery: <delivery id>`, the same on every try.
  - Any 2xx is delivered. Anything else, a redirect, or no answer in 5 s is
    a failure and is tried again.
- `.env.example`: `WEBHOOK_SECRET_KEY`.
- `db/ops/worker-tick.sql`: the heartbeat also calls the API when a webhook
  is due. Not applied to ase-dev.

## Decisions to check (architectural assumptions)

1. **Who manages webhooks.** Owners always; developers only in a sandbox
   workspace (rule 5); keys only with `webhooks:manage`. Approvers, payers
   and finance viewers can't see them.
2. **How the secret is kept.** Signing needs the secret itself, so a hash
   won't do. I seal it with AES-256-GCM using `WEBHOOK_SECRET_KEY`, held by
   the API and worker only, so a copy of the database alone can't forge a
   webhook. Alternatives: Supabase Vault (secrets live in the database,
   opened by a security-definer function), or the plain secret behind RLS
   (simplest, weakest). Changing the key makes saved secrets unreadable;
   there is no rotation yet.
3. **The secret is shown once,** like an API key. There is no "show again"
   and no "roll the secret" yet; to change it, add the address again and
   turn the old one off.
4. **Where sending runs.** On the existing heartbeat: Supabase pg_cron asks
   the API's tick route only when work is due, so nothing runs on a
   schedule on Vercel. Each tick spends at most about 5 s on webhooks.
   Alternative that keeps Vercel out entirely: send from Postgres with
   pg_net and sign with pgcrypto, the secret in Vault. I didn't pick it
   because pg_net follows redirects and can't refuse private addresses,
   and its answers arrive later in a separate table, which makes retries
   harder to get right.
5. **Private addresses.** Refused when added and checked again before every
   send: http, bare IPs, user and password in the address, `localhost`,
   `.internal`, and any name that resolves to a private, loopback,
   link-local (cloud metadata), shared or multicast address. Known gap:
   fetch looks the name up again, so a name switched between the check and
   the send (DNS rebinding) can slip through. Closing it means pinning the
   checked address in the HTTP client.
6. **At least once, not exactly once.** If the agent answers 2xx but the
   database write after it fails, the delivery is sent again. Agents drop
   repeats by `Ase-Delivery`.
7. **No event for `needs_attention`, `voided`, `funding`, `sending` or
   `confirming`.** The contract's six events stay as they were.
8. **Turned-off addresses stay listed,** with why (`by_person`, `by_key`,
   `failing`), so a person can see that Àṣẹ turned one off. Nothing tells
   them by email or notice yet.
9. **Deliveries for a turned-off address** are left pending and never sent,
   and never count as due, so they don't keep the heartbeat calling the API.

## Tests

- db: `webhook-endpoints.test.ts` (14): RLS, the sealed column hidden from
  the app, checks, the 10 cap, only the off switch changes, queueing per
  event and address, claim and lease, retry timing, giving up, turning an
  address off after five.
- application: `webhooks.test.ts` (17): who may manage, secret shown once
  and sealed, refusals, paging, signing the exact body, failures,
  rechecking the address before each send.
- adapters: sealer, signer, address guard and sender (31).
- api: `webhook-endpoints.test.ts` (10), including a signed delivery sent by
  the worker tick and checked with the secret the owner was shown.

## Not done here

- Applying 0031 to 0036 and the new `worker-tick.sql` to ase-dev: waits on
  your yes. `WEBHOOK_SECRET_KEY` must be set on the API (and worker) first.
- A "send a test event" button, secret rotation, and a notice when Àṣẹ
  turns an address off.
- Deleting old deliveries (a retention job, with the other worker jobs).

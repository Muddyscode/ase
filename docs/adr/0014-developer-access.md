# ADR 0014: Developer access (docs, sandbox keys, the hosted heartbeat)

- Status: Accepted for Q1 to Q6 (2026-12-15). Section 2.1 (docs) is built
  on this branch. 2.3 (the heartbeat) is decided and its SQL is updated.
  2.2 (sandbox keys) is decided and waits for its own unit. Section 2.4
  (where things run) is decided: Q7 (a), the API stays on Vercel for now.
- Builds on: ADR 0006 (agent keys), ADR 0010 (the worker tick and its
  `pg_cron` heartbeat), ADR 0012 (the MCP server), ADR 0013 (sign-in and
  the dashboard)

## 1. Context

The landing page now says "Get sandbox access" and "Read the docs". Three
things are missing behind those buttons:

1. **There is no docs page.** You chose `/docs` in the same Next.js app
   (14 Dec).
2. **There is no way to get a key except `pnpm dev:seed`.** That script
   runs on your machine, makes a whole demo workspace, and prints the key
   once. A developer who signs in today gets `403 not_a_member`: nothing
   gives them a workspace (ADR 0013, 2.2).
3. **The hosted worker does not run.** `db/ops/worker-tick.sql` is
   written (ADR 0010, decision 16) but not applied. Until it runs,
   approved intents on `ase-api.vercel.app` never get a card, a transfer
   or a bill paid, and held intents never expire.

What I checked on 15 Dec rather than assumed:

- **ase-api on Vercel** has `APP_DATABASE_URL`, `SUPABASE_URL`,
  `WORKER_TICK_SECRET`, `RECEIPT_SIGNING_KEY` and `MONNIFY_BASE_URL` for
  production and preview. It has **no `ANTHROPIC_API_KEY`**, so every
  intent check fails closed and every request is held for a person
  (`apps/api/src/runtime.ts`). It also has no `MONNIFY_API_KEY`,
  `MONNIFY_SECRET_KEY` or `MONNIFY_WALLET_ACCOUNT_NUMBER`, so hosted
  transfers cannot reach the Monnify sandbox yet.
- **ase-web on Vercel** has no environment variables at all.
- **Supabase ase-dev** has `supabase_vault` 0.3.2 installed. `pg_cron` and
  `pg_net` are **not** installed, and Vault has **no** `worker_tick_secret`.
- **Not checked:** whether `ase-api.vercel.app` answers the internet
  without Vercel's login wall. This session's network cannot reach it. The
  heartbeat's first responses (step 5 in section 4) will show it: `401`
  from our route means it got through; a Vercel login page means it did
  not.

## 2. Decision

### 2.1 Docs at `/docs` (built on this branch)

One page, `apps/web/app/docs/page.tsx`, server-rendered, no new
dependencies, in Direction A's tokens. It says only what is true today:

1. **Get a key.** Today keys come from `pnpm dev:seed` on your own machine
   or from you. The page says so plainly and links to "Get sandbox access"
   until section 2.2 is built.
2. **Connect over MCP.** The real ADR 0012 setup: build once with
   `pnpm --filter @ase/mcp build`, then point Claude Desktop (or
   `claude mcp add`) at `apps/mcp/dist/ase-mcp.js` with `ASE_API_URL` and
   `ASE_AGENT_KEY`. Windows cmd syntax first.
3. **Or call REST.** `POST /v1/intents` with the real body shape
   (`amount.minor` as a string of minor units) and an `Idempotency-Key`.
4. **Read the answer.** The six tools, and every intent status from
   `@ase/contracts` grouped by what the agent should do next.
5. **Rules an agent cannot change.** No bank details, the check only makes
   a decision stricter, retries reuse the same `requestRef`.

The landing page's "Read the docs" and "For developers" links point here.

### 2.2 Sandbox keys (waits for Q1 to Q5)

The business rules I propose, in order:

1. **A sandbox workspace is a playground, never a real business.** It is
   marked `sandbox`, holds only sandbox naira, and can never be switched to
   live money.
2. **Who gets one (Q1).** I recommend an **allowlist of emails you
   approve** for the first weeks, then self-serve. Every intent costs you a
   Claude call on your Anthropic key, and a sandbox is open to anyone who
   can make an email address.
3. **What it starts with (Q2).** One agent named "Sandbox agent", one
   mandate (USD, monthly cap $500, any merchant, approval above $100), a
   wallet credited with ₦2,000,000.00 of sandbox naira at creation, and two
   sample payees (one bank account, one electricity meter) so `transfer`
   and `bill` can be tried. These numbers are mine; change any of them.
4. **The key.** Same format and storage as ADR 0006, A11: shown once,
   only its SHA-256 kept. One live key per agent. "Make a new key"
   replaces the old one at once, and the old key stops working on the next
   request. The person must type the agent's name to confirm, because the
   old key may be running somewhere.
5. **Limits (Q3).** I propose 50 intents a day per sandbox workspace, so
   one runaway agent loop cannot spend your Anthropic credit.
6. **Where it lives.** The dashboard's Developers page: "Create your
   sandbox" (first visit), then the masked key, Copy, and "Make a new key".
   Behind it, two member routes on the API: `POST /v1/member/sandbox` and
   `POST /v1/member/agents/:id/key`. Both are owner-only and idempotent.

**The catch on cards (Q4).** Hosted card payments cannot finish today. The
mock issuer keeps cards in one process's memory (ADR 0012, Q2). On Vercel,
the tick that issues a card and the later `pay_checkout` run in different
invocations, so the card is gone. Transfers and bills are not affected.
Two ways forward:

- **(a) A database-backed mock issuer, sandbox only.** Cards and their
  authorisations live in a table the mock reads and writes. About a day of
  work, and it also unblocks the remote MCP endpoint (ADR 0012, 2.3).
- **(b) Ship keys without hosted cards.** Card intents stop at
  `card_issued`, and the docs say card checkout works only on your machine
  for now.

I recommend (a), built before keys go out, so the first developer's first
call does not fail.

**This overlaps Unit 13** ("an owner sets up an agent and its mandate
without the seed"). Q5 asks whether to fold it into Unit 13 or ship it
first as its own small unit.

### 2.3 The hosted heartbeat (decided: every minute, only when there is work)

Decision (2026-12-15): every minute, as recommended below, plus a guard
added after your rule that nothing should lean on Vercel's free plan.
`db/ops/worker-tick.sql` now asks the database first whether anything is
waiting (a due outbox job, a queued early webhook, or an intent held for
over 24 hours). Only then does it call the API. With no agent activity, the
API is never called, so the heartbeat costs the API host nothing. The
check itself runs inside Supabase, in plain SQL, and was tried on ase-dev.

The analysis that led to the interval:

ADR 0010 chose **every 30 seconds**. The coordinator asked me to propose
something less frequent, because Vercel's Hobby plan caps Fluid Active CPU
(the SoulStay project hit the cap and was paused on 8 Dec, at 4 hours a
month).

What each choice costs in calls (not measured CPU; see A2):

| Every      | Ticks a month | Slowest wait for a held card to be issued |
| ---------- | ------------- | ----------------------------------------- |
| 30 seconds | about 86,400  | about 30 s                                |
| 1 minute   | about 43,200  | about 60 s                                |
| 2 minutes  | about 21,600  | about 2 min                               |

I recommend **1 minute**: half the calls of the current plan, and an agent
already polls `get_intent_status`, so a 60-second wait reads as "still
working", not as a failure. Safety does not change at any interval; only
speed does (ADR 0010, 2.8). If you agree, the only code change is
`'30 seconds'` to `'* * * * *'` in `db/ops/worker-tick.sql`.

### 2.4 Where things run (your rule of 15 Dec)

Your rule: try Supabase first for anything that would run on Vercel; if
Supabase cannot run it, show the alternatives. Where each part stands:

| Part                                             | Today                                             | On Supabase?                                          |
| ------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------- |
| Database, sign-in, Vault                         | Supabase                                          | Already there                                         |
| Heartbeat schedule and the "is there work" check | Supabase (pg_cron)                                | Already there                                         |
| The tick itself (`/internal/worker/tick`)        | ase-api on Vercel, called only when there is work | Possible, as a Supabase Edge Function                 |
| The API (`apps/api`, Hono)                       | ase-api on Vercel                                 | Possible: Hono runs on Deno, which Edge Functions use |
| The website (`apps/web`, Next.js)                | ase-web on Vercel                                 | No: Edge Functions cannot serve a Next.js site        |

Supabase's published Edge Function limits (read 15 Dec, supabase.com docs,
"Edge Functions: Limits"): 2 s of CPU per request (waiting on the database
does not count), 150 s wall clock on the free plan, 256 MB memory, 20 MB
bundle, 100 functions on the free plan. A tick waits mostly on the database
and stops itself at 25 s, so it fits. I did not find the free plan's
monthly invocation allowance on that page, so I am not stating one.

What moving the API would take: the API and its packages run on Node
today (the Postgres driver and the adapters). Edge Functions run Deno, with
npm support. Moving means bundling `apps/api` for Deno and testing each
route there. It is a unit of work of its own, not a setting.

For the website, if Vercel's free plan becomes a problem, the alternatives
are Cloudflare Workers (with OpenNext) or Netlify, both of which run
Next.js on a free tier. Nothing about the website needs to move today:
it serves pages and does not run the heartbeat.

## 3. Questions for you

- **Q1. Who gets sandbox access?** (a) An allowlist you approve
  (recommended), (b) anyone who signs in.
- **Q2. What a new sandbox starts with.** Accept section 2.2, rule 3, or
  change the numbers.
- **Q3. Daily limit.** 50 intents a day per sandbox (recommended), or
  another number.
- **Q4. Hosted cards.** (a) Database-backed mock issuer first
  (recommended), (b) ship keys without hosted cards.
- **Q5. Which unit.** Fold sandbox keys into Unit 13, or a small unit of
  its own before Unit 13.
- **Q6. Heartbeat interval.** 1 minute (recommended), 30 seconds (as ADR
  0010 says), or 2 minutes.
- **Q7. Where the API runs.** (a) Keep ase-api on Vercel for now, called
  only when there is work (recommended for this week: nothing to move, and
  the guard keeps it idle), then move it in its own unit; (b) move the API,
  tick included, to Supabase Edge Functions now, before sandbox keys.

Answers (15 Dec): Q1 (a) allowlist, approved by you in an admin page (see
ADR 0015). Q2 accepted as written. Q3 50 a day. Q4 (a) database-backed mock
issuer first. Q5 its own small unit. Q6 every minute, with the guard in
2.3. Q7 (a): the API stays on Vercel for now.

## 4. What you run yourself

None of these can be done from the repository, because each one is a
secret or a setting in your accounts. Do them in this order.

1. **Merge PR #1** (the sign-in restyle) with "Squash and merge".
2. **ase-api on Vercel:** add `ANTHROPIC_API_KEY` (production and
   preview). Without it every intent is held for a person.
3. **ase-web on Vercel:** add the four website variables, for production
   and preview: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (the website
   also reads the `NEXT_PUBLIC_` names, which Vercel will not mark as
   sensitive), `ASE_API_URL`
   (`https://ase-api.vercel.app`) and `ASE_SITE_URL`
   (`https://ase-web-five.vercel.app`). They are listed in `.env.example`.
   Redeploy afterwards: Vercel reads variables at build time.
4. **Supabase Auth:** Site URL `https://ase-web-five.vercel.app`, and add
   `https://ase-web-five.vercel.app/auth/callback` to the Redirect URLs.
5. **The heartbeat**, in the Supabase SQL editor for ase-dev, in two runs:
   - First, the secret. Use the **same value** as `WORKER_TICK_SECRET` on
     ase-api. Never paste it into git or chat.
     `select vault.create_secret('<the same value>', 'worker_tick_secret');`
   - Then the whole of `db/ops/worker-tick.sql`. It turns on `pg_cron` and
     `pg_net` if they are off (safe if they are already on) and starts the
     schedule.
   - A minute later, check it:
     `select status, start_time, return_message from cron.job_run_details order by start_time desc limit 5;`
     `succeeded` means the schedule ran. The API is called only when there
     is work, so `net._http_response` stays empty until an agent uses Àṣẹ:
     `select status_code, left(content::text, 120), created from net._http_response order by created desc limit 5;`
     `200` with `{"matched":...}` means it works. `401` means the two
     secrets differ. A Vercel login page means `ase-api.vercel.app` is
     behind Vercel's protection (see section 1).
   - To stop it: `select cron.unschedule('ase-worker-tick');`

## 5. Assumptions

- **A1.** Docs describe what is built, not what is planned. Planned things
  are named as planned.
- **A2.** I could not measure a tick's Active CPU. An empty tick is mostly
  waiting on the database, which I believe Vercel does not count as Active
  CPU, but I have not confirmed that in Vercel's docs. After one day on the
  heartbeat, the ase-api Usage page shows the real number; decide the
  interval again from that.
- **A3.** `pg_cron` on ase-dev accepts `'* * * * *'` (standard cron, every
  minute). ADR 0010, A9 confirmed that seconds-based schedules exist in
  `pg_cron` 1.6; standard cron syntax is the older, common form.
- **A4.** Sandbox naira and payee numbers in 2.2 are invented samples.
- **A5.** "Make a new key" replacing the old key at once (no overlap
  window) is my choice. A grace period would let a running agent keep
  working while you swap the key, at the cost of two live keys.

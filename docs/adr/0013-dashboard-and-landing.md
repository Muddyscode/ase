# ADR 0013: Dashboard and landing

- Status: Accepted (2026-12-11). Q1 to Q5 took the recommended answers.
- Unit: 12
- Builds on: ADR 0005 (schema, RLS, `members`), ADR 0006 (section 3,
  illustrations replace photographs), ADR 0008 (FX relock on approval),
  ADR 0011 (receipts and the verifier), ADR 0012 (`ApproveIntent`,
  `pnpm approve`)

## 1. Context

Everything so far has been for agents. A person can only see or decide
anything through the database or the `pnpm approve` command. The blueprint
says Unit 12 is done when there is **two-tap approval with the seal
animation**, and lists eight dashboard screens and a five-part landing page.

What exists today:

- `apps/web` is a Next.js 16 landing prototype. It runs on demo data in
  `app/_lib/demo.ts`. It already has the `Seal` component (the ring that
  closes), an approval card, a mandate builder, draggable receipts, dark and
  light themes, bigint money helpers, and five photographs that must come
  out (ADR 0006, section 3).
- The API has no routes for people. Every route is for agents, rails or
  the worker.
- `ApproveIntent` exists and is tested (Unit 11). There is no
  `RejectIntent`.
- People have no way to sign in. `members.user_id` points at
  `auth.users` (Supabase Auth), but nothing issues or checks a session.
- A held intent waits forever. The domain allows `awaiting_approval` to
  move to `expired`, but no job does it.
- There is no funding rail for top-ups (Paystack or Monnify collections).
  The wallet is filled by the seed.

Eight screens, sign-in, a new set of API routes and a rebuilt landing page
are more than one unit can do well. Section 6, Q1 asks how to split it.

## 2. Decision

### 2.1 What Unit 12 builds (if Q1 is answered as recommended)

**Unit 12, "the person in the loop":**

1. **Sign-in** for members, by email (section 2.2).
2. **Member routes in the API** (section 2.3), all behind a member session.
3. **Inbox**: held intents, newest first. Two taps: tap the card to open
   it, tap the seal to approve. Reject needs a reason.
4. **Intent detail**: the story of one payment. The decision and every
   check, the FX lock, each rail attempt, the card (last 4), settlement.
5. **Receipts**: the signed receipt for an intent, and "verify the chain"
   for the workspace, with the links drawn one by one.
6. **Held intents expire** after 24 hours (Q4).
7. **The landing page**, rebuilt on real structure: the five beats in the
   blueprint, SVG illustrations instead of photographs, reduce-motion
   respected.

**Unit 13, "the owner's controls"** (proposed, its own ADR later):
Agents (create, pause, rotate key), Mandate (new version on bone), Payees
(add with a name check, cooling-off, disable), Wallet (balance and ledger,
read-only until a funding rail exists), Rails (health and breakers).

### 2.2 Sign-in

- **Supabase Auth, email magic link**, on the `ase-dev` project. No
  passwords to store or leak.
- The web app keeps the session in an HTTP-only cookie (the `@supabase/ssr`
  helper). Server components read it and call our API with the user's
  access token as `Authorization: Bearer`.
- **The API checks the token itself.** It verifies the signature against
  the project's published public keys (JWKS), checks expiry, audience and
  issuer, and takes the user id from `sub`. It then looks up the member
  row: no member row, no access. The workspace comes from that row, never
  from the request.
- One person, one workspace for now. A person in two workspaces is not
  handled (assumption A3).
- The browser never talks to the database. The web app only ever talks to
  our API, so every rule stays in one place: "one API" (blueprint 4).

### 2.3 Member routes

All under `/v1/member`, all with `Cache-Control: no-store`, all scoped to
the member's workspace by RLS (`app.current_workspace`) as the agent routes
are.

| Method and path                       | Does                                                   |
| ------------------------------------- | ------------------------------------------------------ |
| `GET /v1/member/me`                   | Who you are, your role, your workspace                 |
| `GET /v1/member/inbox`                | Held intents, newest first, cursor pages               |
| `GET /v1/member/intents/:id`          | Everything about one intent (the detail screen)        |
| `POST /v1/member/intents/:id/approve` | `ApproveIntent`. `Idempotency-Key` required            |
| `POST /v1/member/intents/:id/reject`  | New `RejectIntent`, reason required. `Idempotency-Key` |
| `GET /v1/member/receipts/:intentId`   | The receipt, as agents get it                          |
| `POST /v1/member/receipts/verify`     | Verify this workspace's chain; returns the verdict     |

- **Approve and reject are idempotent.** The same key and body give the
  same answer. A second approve by anyone after the first returns
  "already approved", never a second decision row.
- **Reject** writes a `reject` decision with the person as `decided_by` and
  their reason, and moves the intent to `rejected`. No money moved before
  approval, so there is nothing to release (assumption A6).
- **Approval keeps every Unit 11 check**: approver role, budget, mandate
  unchanged, FX relock for cards.

### 2.4 The two taps

- **Tap 1** opens the card: amount (brass, mono), agent, merchant or payee,
  task, reason, and why it was held (`ReasonDiff`: what the rule expected
  against what was asked).
- **Tap 2** is the seal. It closes in three beats (240 ms ring, 120 ms dot,
  320 ms receipt), which is the blueprint's motion, and vermilion appears
  only here.
- The seal closes **when the API says approved**, not before. While the
  request is in flight the ring turns slowly. If the API refuses (budget,
  mandate changed, price changed), the ring gives one short shake and the
  reason is shown in words.
- With reduce motion, the seal shows its closed frame at once.

### 2.5 New intents in the inbox

The blueprint says Supabase Realtime for the inbox. Realtime reads the
database directly with the user's token, so it would need new RLS policies
keyed on `auth.uid()` beside our `app.current_workspace` ones: a second
way into the data. **Recommended instead: the inbox asks the API every
5 seconds while the tab is visible** (Q3). That is about 720 small requests
an hour per open tab, and it stops when the tab is hidden.

### 2.6 Expiring held intents

A worker job moves `awaiting_approval` intents older than 24 hours to
`expired`, writes the failure reason, and lets the sealer write the receipt
as for any finished intent. The agent sees `expired` through
`get_intent_status`.

### 2.7 The landing page

- The five beats in the blueprint: Before, The shift, After, For
  developers, Close.
- **SVG illustrations**, drawn in the palette: the globe that turns and
  rests on Lagos and draws a payment's path; the ring that closes; the
  receipts at 3am with one failover. Inline SVG and CSS, no video, no
  animation library.
- The five photographs and the `Photo` component are deleted.
- The "For developers" beat shows the real Claude Desktop config from
  Unit 11.
- Reduce motion: every illustration shows its last frame.
- Budget: the landing page's JavaScript under 100 KB gzipped, measured in
  the Optimizer phase.

### 2.8 Tests

- **API:** member auth (no token, bad signature, expired, not a member,
  another workspace's intent), approve and reject (happy path, retry with
  the same key, two people at once, every refusal), inbox paging.
- **Application:** `RejectIntent` and the expiry job.
- **Web:** money formatting and the seal's state machine stay unit tests.
  One Playwright test runs the real flow: sign in with a test session,
  open the inbox, two taps, the seal closes, the intent shows `approved`.
- **CI** gets no new service. The JWT check is tested with a key pair made
  in the test, not with Supabase.

## 3. Alternatives considered

- **Everything in one Unit 12.** Possible, but each screen would get less
  care, and the review would be shallow. Rejected in favour of the split.
- **Next.js server actions write to Postgres directly.** Faster to build,
  but puts a second copy of the rules in the web app. Rejected: one API.
- **Our own email codes or passwords.** More to build and to secure.
  Supabase Auth already owns `auth.users`.
- **Realtime for the inbox.** See 2.5. Can be added later behind the same
  inbox route if polling proves too slow.

## 4. Assumptions (every one, explicitly)

- **A1.** Supabase Auth on `ase-dev` sends magic links with its built-in
  email. I believe (about 80% sure) the built-in sender only delivers to
  members of your Supabase organisation and is limited to a few emails an
  hour. That is enough for you to test; real users need custom SMTP (for
  example Resend), which is not in this unit.
- **A2.** New Supabase projects sign tokens with asymmetric keys and
  publish them at a JWKS address; older ones use a shared secret. I will
  check which `ase-dev` uses before building. If it is the shared secret,
  the API verifies with that secret from `.env` instead.
- **A3.** One person belongs to one workspace. The first member row wins;
  two rows is an error for now.
- **A4.** Both owners and approvers can approve and reject. Only owners
  will manage agents, mandates and payees (Unit 13).
- **A5.** The dashboard needs the API running, so trying it locally means
  two processes: `pnpm demo` (API, worker, mocks) and the web app. That
  bends your "one dev server at a time" rule. To keep memory down, the web
  app runs as a production build (`next build`, then `next start`), which
  uses far less memory than `next dev`; I will measure both and report.
  Deploying the dashboard to Vercel waits until the API's environment
  variables are set there.
- **A6.** No money is held before approval. The hold is placed when the
  approved intent is executed (Unit 8), so a reject or expiry releases
  nothing.
- **A7.** 24 hours is long enough for a person to see a held intent, and
  short enough that an agent is not left waiting overnight twice.
- **A8.** Next.js 16 renamed `middleware.ts` to `proxy.ts`. I am about 80%
  sure and will check the docs before using it.
- **A9.** The landing page stays unpublished until you say so.

## 5. What is not in this unit

- The owner's controls (Unit 13, if Q1 is answered as recommended).
- Top-ups and any real funding rail.
- Custom email (SMTP), invitations for a second member, more than one
  workspace per person.
- Deploying the dashboard publicly.
- Sound on approval (off by default anyway).

## 6. Questions for you

- **Q1. Scope.**
  - **(a) Split: Unit 12 is sign-in, Inbox, Intent detail, Receipts,
    expiry and the landing page. A new Unit 13 is Agents, Mandate, Payees,
    Wallet and Rails. (Recommended.)**
  - (b) All eight screens and the landing page in Unit 12.
  - (c) Unit 12 is the dashboard only; the landing page becomes Unit 13.
- **Q2. Sign-in.**
  - **(a) Supabase Auth, email magic link. (Recommended.)**
  - (b) Supabase Auth, email and password.
  - (c) Supabase Auth with Google sign-in (needs a Google OAuth app).
- **Q3. New intents in the inbox.**
  - **(a) Ask the API every 5 seconds while the tab is visible.
    (Recommended.)**
  - (b) Supabase Realtime, with new RLS policies for signed-in users.
- **Q4. Held intents.**
  - **(a) Expire after 24 hours. (Recommended.)**
  - (b) Expire after 1 hour.
  - (c) Never expire; a person must reject.
- **Q5. Reject.**
  - **(a) A reason is required, and the agent sees it. (Recommended.)**
  - (b) A reason is optional.

## 7. Consequences

- A person can approve or reject from a phone or laptop in two taps, and
  the seal means something: it closes only when the money rules agree.
- A second way in (people) is added to the API, with its own token check.
  It is the most security-sensitive code since the webhooks.
- The landing page tells the real story with no photographs.
- If Q1 is (a), the plan grows from twelve units to thirteen.

## 8. Amendments (Engineer phase)

- **A8 confirmed.** The Next.js 16.4.6 docs installed in the repo say the
  `middleware` file is deprecated and renamed `proxy.ts`.
- **A2 partly answered.** The project's anon key is signed with a shared
  secret (HS256). Which key signs user sessions could not be checked from
  the build machine (its network does not reach `ase-dev`). So the API
  accepts exactly two kinds of token: ES256 or RS256 checked against the
  project's JWKS, and HS256 checked against `SUPABASE_JWT_SECRET`, only
  when that is set. Every other algorithm, including `none`, is refused.

## 9. Amendments (Reviewer and Optimizer phases)

- **Clickjacking.** Approval is two taps, so a page that framed the
  dashboard under a decoy button could trick a person into approving.
  Every page now sends `X-Frame-Options: DENY` and
  `frame-ancestors 'none'`.
- **Session cookies are httpOnly.** The dashboard has no browser Supabase
  client; only the server reads the session, so page scripts cannot.
- **Magic links return only to `ASE_SITE_URL`** when hosted. Outside
  production the request's own host is used, for local work.
- **The JavaScript budget (2.7) is not met, and cannot be by trimming our
  code.** Measured on the production build: every page loads 171 to
  178 KB gzipped. About 171 KB is Next 16 and React 19, shared by every
  page (the sign-in page, with almost no code of its own, is 171.5 KB).
  The landing page's own code is 7 KB. No server library (zod, Supabase,
  jose) reaches the browser. **Owner decision pending:** (a) change the
  budget to "our own code under 25 KB gzipped on top of the framework"
  (recommended), or (b) keep 100 KB, which means serving the landing page
  as static HTML with no React, rewriting its four interactive parts in
  plain JavaScript.

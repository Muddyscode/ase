# ADR 0015: The admin console (sandbox access and Claude spend)

- Status: Accepted (2026-12-15). Your answers are in section 3. Section 5
  is the data and API design built on `feat/sandbox-admin`; section 6
  lists what I assumed while building it.
- Builds on: ADR 0005 (schema, RLS, `members`), ADR 0007 (the intent check
  and its 24-hour cache), ADR 0013 (sign-in, the dashboard), ADR 0014
  (sandbox keys, Q1: access by an allowlist you approve)

## 1. Context

ADR 0014 settled that sandbox access goes only to people you approve,
because every intent can cost a Claude call on your Anthropic key. You
asked for an admin dashboard where those requests arrive, with everything
else an admin needs.

Two things are true of the code today:

- There is no person above a workspace. `members.role` is `owner` or
  `approver`, and both belong to one workspace. An admin sees across all
  workspaces, so it is a new kind of person.
- Claude calls are not counted in money. `intent_checks` keeps each cached
  verdict and the model name, but not tokens, and a call that failed is not
  stored at all. So the console cannot show real Anthropic spend until each
  call is recorded (Q4).

## 2. Business rules

### 2.1 Who is an admin

1. **An admin is an operator of Àṣẹ, not a member of a workspace.** Admins
   are listed in their own table, by sign-in user id. The first row is you,
   added by hand in the SQL editor. There is no screen that makes someone an
   admin, so a bug in the website cannot create one (Q1).
2. **Every admin request is checked on the server.** The API checks the
   signed-in user against that table on every admin route. The website only
   hides the link; hiding it is not the protection.
3. **Every admin action is written down**, who, what, which sandbox and
   when, in an append-only log, the same way `member_actions` works.

### 2.2 Asking for access

4. **A person signs in first, then asks.** The sign-in link proves the
   email address is theirs. A signed-in person with no workspace sees
   "Request sandbox access" instead of the dashboard.
5. **The form asks three things:** their name, what they want to build
   (one or two sentences), and their company (optional). Nothing else.
6. **One open request per person.** Asking twice shows "Your request is
   waiting". After a rejection they can ask again after 30 days (Q6).

### 2.3 The queue

7. **Requests arrive in the console**, oldest first, each with email,
   name, what they want to build, company and when they asked. The console's
   menu shows how many are waiting.
8. **Approve** creates the sandbox exactly as ADR 0014, 2.2, rule 3 says:
   one agent, a $500 monthly cap with approval above $100, ₦2,000,000.00 of
   sandbox naira, two sample payees, 50 intents a day. The person becomes
   its owner. All of it happens at once or not at all, and approving twice
   creates one sandbox.
9. **Reject** takes an optional private note, which only admins see. The
   person sees "Your request was not approved" and the date they can ask
   again.
10. **Telling them.** On their next sign-in, an approved person lands on
    the Developers page, ready to make their key. How they learn that they
    were approved is Q2.

### 2.4 Watching sandboxes

11. **One row per sandbox:** owner's email, created, intents today against
    its daily limit, intents this month, Claude checks and their estimated
    cost this month, last activity, and status (active, paused or
    removed).
12. **Your Claude bill at a glance:** checks today and this month, tokens
    in and out, and the estimated dollars spent this month against the
    monthly limit from rule 15.
    12a. **People at a glance** (added 15 Dec): how many people have signed in
    to the website, how many asked for access, and how many are waiting,
    approved and rejected.

### 2.5 Controls

13. **Pause a sandbox.** Its keys stop working on the next request, with a
    plain "This sandbox is paused" answer. Nothing is deleted. Resume
    undoes it.
14. **Change one sandbox's daily limit**, from 1 to 500 intents (the 500
    ceiling is my pick). Raising it for a serious tester does not raise it
    for everyone.
15. **A monthly limit on Claude spend across all sandboxes** (Q3: $10 a
    month, a setting you change in the console). When the estimated spend
    this month reaches it, new sandbox intents are held for a person
    instead of asking Claude, the same thing that happens today with no
    Anthropic key. Your own live workspace is never counted or held by
    this limit.
16. **Remove access.** Pauses the sandbox and removes the person's
    membership. Their intents and receipts stay, because the receipt chain
    is append-only and a deleted link would break it (ADR 0011).
17. **Turn all Claude checks off**, one switch for every sandbox at once,
    for an emergency. Same effect as rule 15.

## 3. Questions, with your answers (15 Dec)

- **Q1. How admins are listed.** (a) Their own table, rows added by hand
  in the SQL editor (recommended); (b) a list of admin emails in a hosting
  variable.
- **Q2. How an approved person learns it.** (a) No automatic email at
  first: the console shows a ready note with the sign-in address for you
  to send yourself (recommended while requests are few, because it needs no
  new service or secret); (b) Supabase Auth sends them an invite, which
  needs the Supabase service key on the API; (c) an email service such as
  Resend, which needs an account and a key.
- **Q3. The monthly limit on Claude checks** across all sandboxes. Give a
  number. With the 24-hour cache, a repeated question is free.
  **Answer: $10 of Claude spend a month**, changeable in the console.
- **Q4. Record each Claude call** (model, input and output tokens, success
  or failure) so the console shows real spend: (a) yes (recommended,
  because counting checks alone cannot tell a short call from a long one);
  (b) counts only.
- **Q5. Which unit.** (a) Build the console together with sandbox keys, as
  one unit, because approving is what creates a sandbox (recommended);
  Unit 13 (the owner's controls inside a workspace) stays separate and
  comes after. (b) Fold the console into Unit 13.
- **Q6. Asking again after a rejection.** 30 days (my pick), never, or at
  once.

**Answers (15 Dec):** Q1 (a) their own table. Q2 (a) no automatic email:
the console shows a note for you to send. Q3 $10 a month. Q4 (a) record
every call. Q5 (a) one unit with sandbox keys. Q6 30 days. You also
answered ADR 0014, Q7: (a) the API stays on Vercel for now.

## 4. Assumptions

- **A1.** The console is a part of the website at `/app/admin` (changed
  from `/admin` while building: the sign-in return path only allows
  addresses under `/app`, and the console shares the dashboard's menu and
  session checks), reading from
  new admin routes on the API. So it runs wherever ADR 0014, Q7 puts the
  website and the API. It adds no schedule and no background work.
- **A2.** Sandbox and live workspaces never mix. A person approved for a
  sandbox does not gain anything in a live workspace.
- **A3.** The 30-day wait (Q6), the 500 ceiling (rule 14) and the three
  form questions (rule 5) are my choices. Change any of them.
- **A4.** You are the only admin for now. More admins are more rows in the
  same table, with the same powers. Different levels of admin are not
  planned.

## 5. Data and API design (built on `feat/sandbox-admin`)

Business rules came first; this is how they are stored and served.

### 5.1 Migration 0019

| Table or column                 | Holds                                                                                                    | Who can write                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `operators`                     | admin user ids (rule 1)                                                                                  | nobody but you, in the SQL editor |
| `people`                        | everyone who has signed in to the website: user id, email, first and last seen (rule 12a)                | the API, through one function     |
| `access_requests`               | name, what they will build, company, status, note, who decided and when (rules 4 to 9)                   | the API, through functions        |
| `admin_actions`                 | append-only log of every admin action (rule 3)                                                           | the API, through functions        |
| `platform_settings`             | one row: the monthly Claude limit in micro-dollars (default 10,000,000, which is $10) and the off switch | admins, through a function        |
| `claude_calls`                  | every Claude call: workspace, model, input and output tokens, estimated cost, ok or not (rule 12, Q4)    | the API, through one function     |
| `workspaces.kind`               | `live` or `sandbox` (ADR 0014, 2.2, rule 1); existing rows are `live`                                    | set once at creation              |
| `workspaces.sandbox_status`     | `active`, `paused` or `removed` (rules 13, 16); null for live                                            | admins                            |
| `workspaces.daily_intent_limit` | 1 to 500, default 50 for sandboxes (rule 14); null for live                                              | admins                            |
| `agents.key_created_at`         | when the current key was made (ADR 0014, 2.2, rule 4)                                                    | the owner, through the key route  |

The admin views read across every workspace, but the API's database role
has no way round row-level security. So every cross-workspace read and
every admin write is a `security definer` function in the `app` schema
that the API role may call. Each admin function checks the operator table
itself as well, so a bug in the API alone cannot make someone an admin.

### 5.2 Routes

- `GET /v1/account`: who the signed-in person is and what they can do:
  admin or not, their workspace if any, and their access request if any.
  Records them in `people`. Works for people with no workspace.
- `POST /v1/account/access-request`: ask for access (rules 4 to 6).
- `POST /v1/member/agents/:id/key`: owner only. Makes a new key, shows it
  once, and the old key stops working at once (ADR 0014, 2.2, rule 4).
- `GET /v1/admin/overview`: people counts, Claude bill, settings.
- `GET /v1/admin/requests`: the queue, oldest first.
- `POST /v1/admin/requests/:id/approve` and `/reject`.
- `GET /v1/admin/sandboxes`: one row per sandbox (rule 11).
- `POST /v1/admin/sandboxes/:id/pause`, `/resume`, `/limit`, `/remove`.
- `POST /v1/admin/settings`: the Claude limit and the off switch.

### 5.3 Where the limits bite

- **Paused or removed sandbox:** every agent route answers `403` with
  "This sandbox is paused." Nothing is recorded.
- **Daily limit:** `POST /v1/intents` answers `429` once the sandbox has
  made its limit of intents since midnight UTC. A retry of an intent
  already made is still answered, because it is not a new intent.
- **Claude limit or off switch:** the check is not asked; the intent is
  held for a person, exactly as with no Anthropic key. Live workspaces
  are never held by this.

## 6. Assumptions made while building (please check)

- **B1. The Claude cost is an estimate** from tokens times Anthropic's
  list price for `claude-haiku-5-5`: $0.10 per million input tokens and
  $0.50 per million output tokens (Anthropic's model table, cached
  3 Nov 2026; checked 15 Dec). Your Anthropic bill is the true figure. At
  about 400 input and 60 output tokens a check, $10 is roughly 140,000
  checks, so the limit is a guard against a runaway loop, not a tight
  budget.
- **B2. A month is a calendar month in UTC**, which starts at 1 AM in
  Lagos. A day for the daily limit is also UTC.
- **B3. "Signed in" counts people who opened the website signed in since
  this release.** Sign-ins before it are not in the count, because the
  API cannot read Supabase's own user list.
- **B4. The sandbox starts with cards only.** The schema allows one
  currency per mandate, and transfers and bills are in naira while cards
  are in dollars (migration 0004). So the two sample payees in ADR 0014,
  2.2, rule 3 would need a second agent with a naira mandate. I left them
  out; question for you below.
- **B5. The daily limit counts intents, not Claude calls**, and is not
  locked against two requests at the same instant, so it can go over by
  one or two. That is fine for a sandbox guard.
- **B6. Developers do not pay for Claude.** The sandbox is free to them
  and the Claude cost is yours, held by the $10 limit. Charging them is a
  billing feature for later, your decision.
- **B7. Hosted card checkout still waits for the database-backed mock
  issuer** (ADR 0014, Q4 (a)), a separate unit. Until it lands, a sandbox
  card intent stops at `card_issued` on the hosted API.
- **B8. The sandbox mandate's purpose is what the person said they will
  build** (their request, 1 to 500 characters), so Claude's intent check
  has something real to judge against.
- **B9. A new key replaces the old one on the same agent row.** Migration
  0002 left this open ("a new agent row, or an explicit decision then").
  A new row would cut the agent off from its mandates and history, so
  0019 lets only the key columns change, and only through one owner-only
  function. The old key stops working at once. Your call to confirm.
- **B10. Making a key cannot be replayed.** ADR 0014 calls the key route
  idempotent, but a replay would have to store the key to answer again,
  and keys are never stored. A second call makes a second key and the
  first stops working.

- **B11. The sign-in form now makes an account for a new email.** Rule 4
  says a person signs in first, then asks, so a new developer must be able
  to get a sign-in link. This reverses ADR 0013's "the form cannot be used
  to sign up". An account alone opens nothing: with no workspace the person
  only sees the request form. It needs "Allow new users to sign up" on in
  Supabase Auth, which I could not check from here. Your call to confirm.
- **B12. How rule 10 knows it is the first visit.** There is no "seen"
  flag. An owner whose request was approved, and whose agents still carry
  only the key made at approval (made within a minute of it), is sent to
  the Developers page when they open the inbox. Once they make a key, the
  inbox opens as usual.

Open question from building:

- **Q8. Transfers and bills in the sandbox.** (a) Give each sandbox a
  second agent, "Sandbox transfers agent", with a naira mandate and the two
  sample payees, so a developer has two keys; (b) cards only until Unit 13
  lets an owner add agents (what is built now).

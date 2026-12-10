# ADR 0012: The MCP server

- Status: Accepted (2026-12-10). Q1 to Q7 took the recommended answers.
- Unit: 11
- Builds on: ADR 0004 (rails; agents never supply bank details), ADR 0006
  (`POST /v1/intents`, agent keys, idempotency), ADR 0007 (the intent
  check), ADR 0009 (card issuing, the mock issuer, `last4` only), ADR 0010
  (card authorisation and capture webhooks), ADR 0011 (receipts,
  `GET /v1/receipts/:intentId`)

## 1. Context

Unit 11's done-when: **Claude Desktop pays the mock Vercel end to end.**

The blueprint asks for "a thin package exposing `request_spend`,
`list_payees`, `check_budget`, `get_intent_status` and `get_receipt`. It
calls the REST API underneath." Each tool's description tells the agent to
state its task and reason honestly, because the reason is checked.

Looking at what exists, four things are missing before "end to end" can be
true:

1. **The agent can never use its card.** Since ADR 0009 the issuer port
   returns `last4` only and no full card number is stored anywhere. That is
   right, but it means nothing today hands the card to a checkout. Paying
   mock Vercel needs an answer to _how the card reaches the merchant_. This
   is the main decision of this ADR (Q1).
2. **Two REST endpoints are missing:** `GET /v1/budget` and an agent's view
   of payees (`list_payees`). The blueprint lists `GET /v1/payees` for
   owners only.
3. **There is no mock Vercel.** The mock issuer can authorise and capture a
   charge (Units 8 and 9), but only test code plays the merchant.
4. **The mock issuer keeps its cards in memory.** That works in one
   long-running process. On Vercel, the worker tick that issues a card and
   the later charge run in different invocations, so the card would be gone
   (Q2).

What I checked rather than assumed:

- **The MCP TypeScript SDK** (`@modelcontextprotocol/sdk`) is at 1.32.2. It
  accepts Zod `^3.25 || ^4.0` (we use Zod 4) and Node 18 or later (we use
  22). It has `McpServer.registerTool` (the older `tool()` is deprecated),
  a stdio transport, a web-standard Streamable HTTP transport with a
  stateless mode (it fits Hono on Vercel), and an in-memory transport
  pair for tests. Read from the published package itself.
- **Claude Desktop custom connectors** (remote MCP servers) accept OAuth,
  an API key or no sign-in. An API key can be sent as
  `Authorization: Bearer`. They run from Anthropic's cloud, so the server
  must be reachable from the internet. Free plans get one custom
  connector. Local servers configured in `claude_desktop_config.json` are
  a separate mechanism and use your own network. Read from Claude's help
  centre.
- **Not read:** the MCP documentation site (modelcontextprotocol.io) is
  blocked from this session, so the Windows location of
  `claude_desktop_config.json` is from memory (A5).

## 2. Decision

### 2.1 What an agent can do

Six tools. The blueprint's five, plus one that pays a checkout (Q1):

| Tool                | Calls                               | Changes anything? |
| ------------------- | ----------------------------------- | ----------------- |
| `request_spend`     | `POST /v1/intents`                  | yes (idempotent)  |
| `get_intent_status` | `GET /v1/intents/:id`               | no                |
| `pay_checkout`      | `POST /v1/intents/:id/checkout` new | yes (idempotent)  |
| `list_payees`       | `GET /v1/payees` new, agent view    | no                |
| `check_budget`      | `GET /v1/budget` new                | no                |
| `get_receipt`       | `GET /v1/receipts/:intentId`        | no                |

- **Every tool goes through the REST API with the agent's key.** The MCP
  server holds no database connection and no secret other than that key.
  So everything the API enforces (auth, idempotency, the rules, row-level
  security) applies to MCP without a second copy.
- **Tool annotations** mark the four reads as read-only, and the two
  writes as idempotent but not read-only. These are hints to the client,
  not security.
- **Descriptions tell the agent the rules plainly:**
  - state the real task and the real reason, because both are checked
    and the check can only make a decision stricter;
  - a transfer or bill goes only to a payee from `list_payees`; there is
    no way to send bank details, and the tool has no field for them;
  - a held or blocked decision is final for this request; ask the person,
    do not rephrase and retry.
- **`get_receipt` checks the seal before answering.** The MCP server
  recomputes each entry's hash and checks its Ed25519 signature with the
  public key that comes with it (ADR 0011), and tells the agent
  "signature verified" or exactly what failed. Verification happens at
  the agent's edge, not only on our side.

### 2.2 How the card reaches the merchant (Q1)

**Recommended: Àṣẹ pays the merchant's checkout itself. The model never
sees a card number, and the agent never chooses where card details go.**

1. The agent calls `request_spend` (card, `vercel.com`, $20.00, task,
   reason). The rules, the intent check and the FX lock run as today, and
   the worker issues a single-use card: locked to the merchant, to the
   amount, expiring in 30 minutes.
2. The agent calls `pay_checkout(intentId, orderRef)`. `orderRef` is the
   merchant's order or invoice number, which the agent gets from the
   person or the invoice.
3. The API asks the issuer for the card details at that moment, and posts
   them to the checkout endpoint registered for that intent's merchant,
   once. Nothing is stored. Only `last4` stays, as today.
4. The merchant charges the card. The issuer asks Àṣẹ to authorise it
   (ADR 0010), then captures. The payment settles and the receipt is
   sealed (ADR 0011).

Why this shape:

- **No card number in the model's conversation.** Whatever enters a chat
  can end up in transcripts and logs. A single-use, merchant-locked card
  limits the damage, but it is better not to be there at all.
- **No URL from the agent.** Our server posts card details only to an
  endpoint registered for the intent's merchant. Accepting a URL from the
  agent would let a confused or manipulated agent send card details
  anywhere (and let anyone use our server to reach internal addresses).
- **The honest limit:** this works only with merchants that have a
  registered agent checkout. Today that is mock Vercel. Real merchants
  mostly have browser checkouts. Paying those needs either option (a) in
  Q1, or the card networks' agent payment programmes, which I have not
  studied and will not guess at. That decision waits for the real
  issuer.

**The mock card number.** The mock issuer gives each card a made-up
number in a test range, valid by the Luhn check, with an expiry and a
three-digit code. It lives only in the mock issuer's memory, never in our
database, the same as a real issuer.

### 2.3 Where it runs (Q2)

**Recommended for this unit: on your laptop, two processes.**

- **`pnpm demo`:** one Node process holding the API, the worker loop, the
  mock issuer and mock Vercel, against `ase-dev`. One process, so the
  in-memory mock issuer works, and CLAUDE.md's "one dev server at a time"
  holds.
- **The MCP server over stdio,** started by Claude Desktop. One built file,
  `apps/mcp/dist/ase-mcp.js`. Configured in `claude_desktop_config.json`
  with about six lines: `command` is `node`, `args` is that file's full
  path, and `env` holds `ASE_API_URL` and `ASE_AGENT_KEY`.

The MCP server writes nothing to stdout except the protocol; logs go to
stderr. On stdio, stdout is the channel to Claude, and a stray line
breaks it.

**Later (not this unit): a remote MCP endpoint** at
`https://ase-api.vercel.app/mcp`, using the SDK's stateless Streamable
HTTP transport inside the existing Hono API, added in Claude as a custom
connector with the agent key as `Authorization: Bearer`. It needs first:

- the hosted worker tick running (it waits for your Vault secret);
- the Vercel environment variables, including `RECEIPT_SIGNING_KEY`;
- a mock issuer that keeps its state somewhere other than memory, or a
  real issuer sandbox.

### 2.4 Retries must not pay twice (Q3)

`POST /v1/intents` needs an `Idempotency-Key`. A model can call a tool
twice, for example after a timeout, and an MCP server that made a new key
per call would create a second intent.

**Recommended: `request_spend` takes a required `requestRef`**, a short
name the agent chooses for this purchase (such as
`vercel-pro-2026-12`). The description says: use the same `requestRef`
when retrying the same purchase, and a new one for a new purchase. The
MCP server sends `Idempotency-Key: mcp:<requestRef>`. A retry with the
same `requestRef` and the same arguments replays the first intent (ADR
0006). The same `requestRef` with different arguments is refused
(`idempotency_key_reused`), and the tool says so.

If the agent invents a new `requestRef` for a retry anyway, Unit 6's
duplicate check (same target and amount within 10 minutes) sends the
second one to review instead of paying. So the second wall is already
there.

`pay_checkout` uses `mcp:checkout:<intentId>` as its key: one checkout per
intent, ever. The single-use card would refuse a second charge anyway.

### 2.5 Waiting for a decision (Q4)

A card is usually ready within a few seconds, and the blueprint's first
success metric is under 3 seconds when auto-approved.

**Recommended:** `request_spend` waits up to 8 seconds, checking
`GET /v1/intents/:id` every 500 ms, until the intent is decided and,
when approved, the card is issued. Then it answers with what it has:

- approved with a card (`last4`, expiry, merchant, limit);
- held for a person (with the reasons, and "a person will decide; do not
  retry");
- blocked (with the reasons);
- or still working (with the intent id, and "call `get_intent_status`").

`get_intent_status` answers at once.

### 2.6 The new endpoints

- **`GET /v1/budget`** (agent): the active mandate's period, budget, spent,
  held and remaining, in minor units as strings, like every amount we
  send. Read at the time of the request, never cached (blueprint
  section 5).
- **`GET /v1/payees`** (agent view, Q5): only the payees the agent's
  mandate allows for transfers or bills. For each: id, kind, label, tags,
  bank name or biller, the last 4 of the account or customer reference,
  and whether it is still in its cooling-off period (with the time it
  ends). Never a full account number. The owner's view, with everything,
  comes with the dashboard in Unit 12.
- **`POST /v1/intents/:id/checkout`** (agent): `{ orderRef }`, with
  `Idempotency-Key`. Only for the agent's own card intent, only in
  `card_issued`, only to the merchant's registered checkout. Answers with
  the merchant's result (paid or declined, and why), never card details.

### 2.7 Mock Vercel (Q6)

**Recommended: a small mock merchant inside the demo process**, under
`/mock/merchants/vercel`, served only when mocks are on (never on the
hosted API):

- `GET .../invoices/:ref` returns an invoice: "Vercel Pro, December",
  $20.00 USD, unpaid or paid.
- `POST .../checkout` takes `{ orderRef, card }`, asks the mock issuer to
  charge the card, and on approval marks the invoice paid and asks the
  mock issuer to capture a moment later.

The mock issuer's authorisation request reaches Àṣẹ through the real
`POST /v1/webhooks/card/mock/authorise` route, signed, so the same code
decides as it will for a real issuer.

### 2.8 The proof (done-when)

1. **An automated end-to-end test in CI.** An MCP client talks to the MCP
   server through the SDK's in-memory transport. The server talks to the
   real API app (PGlite, every migration, as `ase_app`), the worker runs
   its jobs, and the mock issuer and mock Vercel play their parts. The
   test asserts:
   - the card is issued in under 3 seconds of test time;
   - Vercel's invoice is paid;
   - the intent ends `settled`, the ledger balances, and the hold is
     released;
   - `get_receipt` returns a sealed receipt and the MCP server reports
     the signature verified;
   - a retry with the same `requestRef` makes no second intent, and a
     second `pay_checkout` charges nothing.
2. **Refusals through MCP:** a blocked merchant, an amount over the cap, a
   held amount (above the approval threshold), and a transfer to a payee
   still in cooling-off each come back as a clear answer with reasons, and
   no card.
3. **A stdio smoke test:** start the built file as Claude Desktop would,
   list the six tools, call `check_budget`, and check nothing but protocol
   was written to stdout.
4. **On your machine:** you run `pnpm demo`, add the server to Claude
   Desktop, and ask it to pay invoice `INV-2026-12` from mock Vercel. With
   Q7 (a), the first request is held, you approve it with one command,
   and Claude carries on. I
   will write the exact steps in cmd syntax. I cannot run Claude Desktop
   from here, so this last step is yours.

### 2.9 Layers

- **`apps/mcp`** (new): the MCP server. Imports `contracts` for the wire
  shapes and `domain` for the receipt hash input. No database, no
  adapters.
- **`apps/api`**: the three new routes, the demo entry point, mock Vercel
  routes when mocks are on.
- **`application`**: `GetBudget`, `ListAgentPayees`, `PayCheckout` and
  (with Q7 a) `ApproveIntent` use cases, and a `MerchantCheckout` port (where a merchant's checkout is,
  and how to post to it).
- **`adapters`**: the mock issuer gains `revealCard` (mock only) and keeps
  a mock card number in memory; the mock merchant checkout.
- **`contracts`**: wire schemas for budget, agent payees and checkout.
- No database migration is expected.

## 3. Alternatives considered

- **Give the card to the agent** (Q1 a). Works with any checkout the agent
  can reach, including a real browser checkout. But the card number enters
  the conversation, and our API hands out card details to whoever holds an
  agent key.
- **The merchant charges by our card reference** (Q1 c). No card number
  anywhere, the simplest demo. But it skips the real question, and no
  real merchant works like that.
- **The MCP server reads the database directly.** Faster, but a second
  door that would need every rule again. The blueprint says it calls the
  REST API.
- **Remote MCP now** (Q2 b). Reachable from your phone and claude.ai, not
  only your laptop. Blocked today by the in-memory mock issuer, the
  hosted worker tick and the Vercel variables.
- **A random idempotency key per tool call** (Q3 b). Simple, but a retried
  tool call becomes a second intent; only the duplicate check would catch
  it.
- **A key from a hash of the arguments** (Q3 c). Survives retries without
  the agent's help, but the same purchase next month, with the same
  wording, would replay this month's intent forever.

## 4. Assumptions (every one, explicitly)

- **A1.** The demo uses $20.00, under the seeded mandate's $100 approval
  threshold. Even so, the first payment to vercel.com is held: Unit 6's
  anomaly check sends an agent's first payment to any target to a person
  ("this agent has never paid here before"). How that person approves it
  before the dashboard exists is Q7.
- **A2.** The demo needs `ANTHROPIC_API_KEY` in your `.env`. Without it the
  intent check fails closed, so every request goes to review and no card
  is issued (ADR 0007). Each check costs a fraction of a cent with Haiku;
  repeated identical requests hit the 24-hour cache.
- **A3.** The demo uses `ase-dev` through `APP_DATABASE_URL` in `.env`, and
  the agent and mandate from `pnpm dev:seed`, with the mandate allowing
  `vercel.com` in USD.
- **A4.** The agent key sits in plain text in `claude_desktop_config.json`
  on your machine. That is how local MCP servers are configured; treat
  the file like `.env`. The key can be rotated (blueprint, Unit 12).
- **A5.** On Windows, the config file is
  `%APPDATA%\Claude\claude_desktop_config.json`, also opened from Claude
  Desktop's settings (Developer, Edit Config). From memory, about 85%
  sure; I will confirm before writing your steps. Backslashes in the path
  must be doubled inside JSON.
- **A6.** Your laptop runs Claude Desktop, the demo process and the MCP
  process together within 4 GB. I expect under 1 GB for our two
  processes, but I have not measured on Windows; the Optimizer phase
  will measure memory here.
- **A7.** The mock card number is in a test range that no real card uses
  and is never written to our database or logs.
- **A8.** Only card intents use `pay_checkout`. Transfers and bills already
  go to the payee by the worker; the agent only asks.
- **A9.** MCP tool annotations are hints to the client. Every limit is
  enforced by the API.
- **A10.** Tool results contain only our own data. Nothing a merchant
  writes is passed to the model in this unit, which keeps one route for
  injected instructions closed.

## 5. What is not in this unit

- The remote MCP endpoint and Claude custom connector (2.3, later).
- Approving held intents, and the owner's payee management (Unit 12).
- Paying real merchants' browser checkouts (Q1 a, or network programmes).
- Publishing the MCP server to npm (`npx`); for now it runs from the repo.
- Recurring cards (Unit 9b).

## 6. Questions for you

- **Q1. How the card reaches the merchant.**
  - **(b) Àṣẹ posts the card to the merchant's registered checkout; the
    model never sees it, and the agent never chooses where it goes.
    (Recommended.)**
  - (a) Give the card details to the agent, once, when it is issued.
  - (c) The merchant charges by our card reference; no card number at all.
- **Q2. Where it runs this unit.**
  - **(a) Local: `pnpm demo` plus a stdio MCP server for Claude Desktop;
    remote later. (Recommended.)**
  - (b) Remote now, on Vercel, as a custom connector.
- **Q3. Retries.**
  - **(a) The agent names each purchase (`requestRef`); retries reuse it.
    (Recommended.)**
  - (b) A random key per call.
  - (c) A key from the arguments.
- **Q4. Waiting.**
  - **(a) `request_spend` waits up to 8 seconds for the decision and card.
    (Recommended.)**
  - (b) It answers at once; the agent polls `get_intent_status`.
- **Q5. What `list_payees` shows an agent.**
  - **(a) Only payees its mandate allows, last 4 digits only, with
    cooling-off status. (Recommended.)**
  - (b) Every payee in the workspace, last 4 digits only.
- **Q6. Mock Vercel.**
  - **(a) Routes inside the demo process, only when mocks are on.
    (Recommended.)**
  - (b) A separate small app, run as its own process.

- **Q7. The first payment to a merchant goes to a person. How is it
  approved before the dashboard?**
  - **(a) A small owner command, `pnpm --filter @ase/api approve
<intentId>`, built on an `ApproveIntent` use case that the dashboard
    will reuse in Unit 12. The demo then shows the real flow: held, a
    person approves, the agent carries on. (Recommended.)**
  - (b) The dev seed adds earlier payments to vercel.com, so the demo
    approves at once. Quicker, but the demo would hide the human step.
  - (c) Both: the command, and a seed option for a quick run.

## 7. Consequences

- An agent in Claude Desktop can ask, get a decision with reasons, pay a
  merchant, and check a signed receipt, through six tools.
- A card number exists only inside the issuer and, for one request, in
  our API's memory on the way to the merchant. When a real issuer comes,
  that moment puts the API in scope for card-data security rules (PCI
  DSS). Planning for the real issuer must look for a way for the issuer
  to deliver card details to the merchant directly.
- Merchants need a registered agent checkout to be paid this way. That
  limits who can be paid until the real-merchant question is answered.
- One more process to run for the demo, and a config file on your machine
  that holds an agent key.

## 8. Amendments (Engineer phase, 2026-12-10)

What changed while building, and why. None of these loosens a rule.

- **Budget fields.** `check_budget` reports `committed` (approved and
  later) and `awaitingApproval` (held for a person), not "spent" and
  "held". Committed money is what the budget rule counts; spent-only
  would let an agent think it has more room than it does.
- **Checkout retries keep no stored key.** A second `pay_checkout` is
  refused as `already_paid` when the card already has an approved charge
  or the intent is settled. Two calls at the same moment in one process
  are stopped by an in-process guard (`in_progress`, 409 with
  Retry-After). The mock merchant also refuses a second checkout of the
  same invoice. Assumption: one API process, which is true for the local
  demo. A remote deployment needs a database lock here (Unit 13).
- **Who can approve.** `ApproveIntent` needs a `members` row with role
  owner or approver; anyone else gets `not_an_approver`. It re-checks the
  mandate and the period budget inside the same transaction, and for a
  card intent it relocks the FX quote first (a changed price means
  `price_changed`, not approval).
- **The dev seed adds an owner** (an `auth.users` row with only an id,
  plus a `members` row), so `pnpm approve` has someone to act as.
- **`GET /v1/intents/:id` gains `card`**: last 4 digits, merchant, limit,
  status and expiry, or `null`. Never the number.
- **Mock card numbers start with 0000** and pass the Luhn check, so they
  can never be a real card. They live only in the mock issuer's memory.
- **Authorisation goes through the real route.** In the demo, the mock
  issuer's authorise request is signed and posted to
  `POST /v1/webhooks/card/:issuer/authorise`, and the capture to the
  card webhook, in process. The demo exercises the same signature checks
  as production.
- **Checked on real Postgres**, not only PGlite: the built stdio server
  drove request, `pnpm approve`, card, pay, settle and a verified receipt
  against a local Postgres 16.

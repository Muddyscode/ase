# Unit 51: Request API access (screen 52)

## What it does

- `/developers/request` is a public page where anyone can ask for sandbox
  access to the Àṣẹ API, with no account. It asks for a name, a work email,
  a company (optional), what they are building, which agent or framework
  they use, roughly how many payments a month they expect, and a callback
  address (optional, https only).
- After sending, the form turns into a receipt with a drawn seal and the
  email the answer goes to. The page says the same thing whoever asks.
- The Developers page links to it from the Quick start, and its first step
  now reads "Request API access".
- The console's API key requests page shows the new answers under what the
  request is for. The callback address is shown as text, never as a link.

## Files

- `db/migrations/0044_public_key_request_details.sql` (new; needs
  Michael's yes before it goes on ase-dev)
- `packages/application/src/developers/ports.ts` (`MONTHLY_PAYMENT_BANDS`,
  three new fields on `PublicKeyRequest`), `console/ports.ts`
- `packages/adapters/src/postgres/developers-store.ts`,
  `console-store.ts`
- `packages/contracts/src/v1.ts` (`publicKeyRequestBody`,
  `consoleKeyRequestItem`)
- `apps/api/src/v1/developers.ts` (visitor forwarding), `v1/console.ts`,
  `create-app.ts`, `runtime.ts`, `same-secret.ts` (moved out of the worker)
- `apps/console/app/(console)/keys/page.tsx`
- `apps/web/app/(site)/developers/request/` (`page.tsx`, `RequestForm.tsx`,
  `actions.ts`, `request.css`), `apps/web/app/_lib/public-api.ts`
- Tests: `packages/db/src/keys.test.ts`, `apps/api/src/v1/developers.test.ts`,
  `apps/api/src/v1/console.test.ts`, `apps/web/app/_lib/public-api.test.ts`,
  `apps/web/e2e/request-access.spec.ts`

## Assumptions for Michael

1. **The three new answers are real columns** on `key_requests`
   (`framework`, `monthly_payments`, `callback_url`), not folded into the
   free text, so the console can sort and read them. Only requests from the
   public page may set them (a database check).
2. **Payments a month is a band**, one of under 100, 100 to 1,000, 1,000 to
   10,000 and over 10,000. A band is enough to plan capacity and is easier
   to answer than an exact number.
3. **The callback address is only kept.** Àṣẹ never calls it and the console
   shows it as plain text. Webhooks are still added from the dashboard,
   where the address is checked and signed (unit 43).
4. **Framework is required; company stays optional.** A free line with
   suggestions (Claude Agent SDK, OpenAI Agents SDK, LangGraph, Vercel AI
   SDK, CrewAI, Mastra, my own code).
5. **The website names its visitor to the API with a shared secret.** The
   API allows 5 public requests an hour per address. The website's server
   calls from Vercel's addresses, so without help every visitor would share
   one limit. It now sends the visitor's address in `x-ase-visitor`, which
   the API believes only with `x-ase-site-key` equal to `SITE_FORWARD_KEY`
   (32 characters or more). Until `SITE_FORWARD_KEY` is set to the same
   value on both ase-api and ase-web, the form still works, but all website
   visitors share one limit of 5 an hour.
6. **Requests are for the sandbox only**, as before (unit 26). A person
   approves each one in the console and names its workspace.

## Checks

- db: 535 tests pass, plus the new 0044 test.
- application 363, adapters 137, API 268 (full run) pass.
- web: 171 unit tests pass, `tsc`, `eslint` clean, `next build` lists
  `/developers/request`.
- console: `tsc` clean.
- End to end: `request-access.spec.ts` runs in CI.

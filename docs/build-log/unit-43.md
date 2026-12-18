# Unit 43: Developer keys, key detail and webhooks (screens 53, 54 and the webhook screen)

## What it does

- `/app/developers` is an overview with three cards: keys in use, key
  requests and addresses told about payments. When a key request has been
  approved and its key isn't made yet, a brass banner says so and links to
  making it.
- `/app/developers/keys` lists the workspace's keys and key requests. An
  owner or developer can ask for a key (what the agent will do, which
  scopes) and, once a request is approved, make the key for one of the
  workspace's agents, with optional limits for one payment and for a day.
- `/app/developers/keys/[id]` shows one key: who holds it, its state, its
  scopes, its limits, when it was made and last used. From there it can be
  replaced with a new key (rotate) or stopped (revoke), each behind a
  confirm step.
- `/app/developers/webhooks` lists the addresses àṣẹ calls when a payment
  changes, with their last calls. An address can be added (its signing
  secret is shown once) or turned off.
- A new secret (key or signing secret) is shown once, with a copy button,
  and isn't shown again.
- A short note on the webhooks page says how to check the `ase-signature`
  header.

## Files

- `apps/web/app/app/developers/` (`page.tsx`, `DevNav.tsx`,
  `SecretOnce.tsx`, `words.ts`, `words.test.ts`, `actions.ts`,
  `developers.css`)
- `apps/web/app/app/developers/keys/` (`page.tsx`, `AskForm.tsx`,
  `MakeKeyForm.tsx`, `[id]/page.tsx`, `[id]/KeyActions.tsx`)
- `apps/web/app/app/developers/webhooks/` (`page.tsx`, `WebhookForm.tsx`,
  `TurnOff.tsx`)
- `apps/web/app/app/developers/KeyMaker.tsx` (removed)
- `apps/web/app/_lib/member-api.ts` (`developerApi`)
- `apps/web/app/_components/Icons.tsx` (`KeyIcon`, `WebhookIcon`)
- `apps/api/src/test-support/dashboard-e2e-server.ts` (owner email, an
  approved key request, a test sealer and address guard for webhooks)
- `apps/web/e2e/developers.spec.ts`

## Assumptions for Michael

1. **The old one-click key maker is gone.** A workspace that still has a key
   from before key requests replaces it with "Make a new key" on that key's
   page, which makes the new key and stops the old one at once.
2. **The ask form uses the workspace's own mode.** A sandbox workspace asks
   for sandbox keys and a live one for live keys; there's no switch on the
   form.
3. **New requests start with "make payments" and "read receipts" ticked.**
   Everything else is opt-in.
4. **Limits are optional when making a key.** Left empty, the key follows
   the workspace's rules only.
5. **Webhooks are for owners anywhere and developers in sandbox only**, the
   same split the API already enforces.
6. **The page doesn't redraw right after a key is made or replaced**, so the
   new key stays on screen until it's copied. A link opens the new key's
   page when you're ready. Asking, stopping a key and webhook changes redraw
   as usual.
7. **The signing note shows the header format only** (`t=…,v1=…`, HMAC
   SHA-256 of `t.body`). Full docs with code samples belong on the public
   developer page in the next unit.
8. **The test server gets an approved request, the owner's email, and a test
   address guard and sealer**, so the end to end tests can make keys and add
   webhooks without reaching the internet.

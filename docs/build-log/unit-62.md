# Unit 62: The consent screen (screen 28, ADR 0019 (a) step 3)

An app that wants to connect an agent sends the person to
`/oauth/consent?request=<id>` on the web app. They see what it is, where it
sends them back, what it can and can't do, pick the workspace, set two
limits, and answer. Both answers send the browser back to the app. No
database change.

## Rules (business logic first)

1. **Signed in first.** Someone signed out goes to sign-in and comes back to
   the same request; the return address is checked letter by letter, so it
   can't be used to send anyone elsewhere.
2. **The app's name is its own claim.** The screen says so, and shows the
   host it sends the person back to as the thing they can check.
3. **This computer gets a warning.** When the app sends the person back to
   127.0.0.1 or localhost, nothing about it can be checked: go on only if
   you started this yourself, just now.
4. **It can:** ask to pay within the limits, and read its own receipts.
   **It can never:** approve a payment, add payees or change limits, or see
   other agents' payments (unit 60 rule 3).
5. **Only workspaces the person owns** are listed. Only active sandboxes can
   be picked; live ones say "Live comes later". Someone who owns none can
   only say no.
6. **Limits in US dollars:** a monthly budget (starts at $100, up to $10,000)
   and the most per payment (starts at $50, never above the budget). Every
   payment still waits for a person until an owner raises the approval
   threshold on the rules screen.
7. **The request waits 10 minutes.** A ring shows the time left; a used,
   refused or expired request says "start again from the app".

## What was built

- `apps/web/app/oauth/consent`: the page, its two answers (server actions)
  and styles, on the sign-in panel and seal.
- `oauthApi` in `member-api.ts`; `oauth-consent.ts` for amounts and limits,
  with tests; `safeNext` and the proxy keep the request through sign-in.
- End to end: allow (with a limit the screen stops first), don't allow,
  someone who owns no workspace, and signing in to come back. The test
  server seeds one active sandbox for this.

## Assumptions to check

1. **The web app's `ASE_API_URL` is the API's public address.** The API puts
   its own address in the answer it sends back (`iss`), taken from the call
   the web app makes. If the web app reached the API by another address,
   apps that check `iss` would refuse. To confirm when trying it with
   Claude's custom connector.
2. **After answering, the screen waits under a second** to show "Connected"
   or "Not connected", then the browser leaves (at once with reduced motion).

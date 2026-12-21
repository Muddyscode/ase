# Unit 60: Agents connect with OAuth (ADR 0019 (a), step 2)

An MCP client, such as Claude's custom connector, registers itself, sends a
person to Àṣẹ's consent screen, and gets short tokens for `/mcp`. Needs
database update 0047 (your yes before ase-dev). The consent screen itself is
step 3.

## Rules (business logic first)

1. **Only an owner** of a workspace connects an agent to it.
2. **Active sandboxes only, for now.** A live connection waits for the same
   kind of approval keys need (rule 39), built later.
3. **A connection is a new agent**, named after the app, that can ask for
   payments and read receipts only. It never approves, adds payees, changes
   limits or manages webhooks.
4. **Limits are set on the consent screen**, in US dollars: a monthly budget
   (starts at $100, at most $10,000 here) and a one-payment cap (starts at
   $50). **Every payment waits for a person** until an owner raises the
   approval threshold on the rules screen. Any card merchant; no transfers
   or bills until an owner adds payees to its rules.
5. **Tokens:** access tokens last 1 hour; refresh tokens 30 days and work
   once each. A refresh token used twice, or a code used twice, ends the
   connection, because that is how a stolen token shows itself. Only their
   SHA-256 is stored.
6. **A request waits 10 minutes** for a person; a code lasts 5 minutes and
   works once. PKCE with S256 is required, the redirect must match what the
   app registered (any port for this computer), and the token is only for
   this server's `/mcp`.
7. **Apps register themselves** (Dynamic Client Registration), as public
   clients with no secret, with 1 to 5 redirect addresses that are https or
   this computer. 20 registrations an hour from one address.
8. **Disconnect on screen 27 ends it at once**: the connection is a row in
   `api_keys`, and a token works only while that row is not revoked.
9. **The consent screen names** the app as it named itself (a claim), where
   it sends the person back (the host, which they can check), a warning when
   that is this computer, the workspace, and what it can and can't do.

## What was built

- `@ase/domain` `oauth/`: the rules above as pure functions, with tests.
- Migration 0047: clients, requests, codes, tokens; `api_keys.oauth_client_id`;
  `agents.connected_with_oauth`; and the functions that do each step. Tests
  on PGlite.
- `@ase/application` `oauth/`: registering, authorizing, consent, tokens.
  Agent sign-in now also takes an access token (`ase_at_...`).
- API: `/.well-known/oauth-protected-resource[/mcp]`,
  `/.well-known/oauth-authorization-server`, `/oauth/register`,
  `/oauth/authorize`, `/oauth/token`, and the consent screen's calls under
  `/v1/oauth/requests/{id}`. `/mcp` accepts access tokens and its 401 names
  the resource metadata.

## Assumptions to check

1. **Registration before metadata documents.** ADR 0019 said Client ID
   Metadata Documents first. I built Dynamic Client Registration first
   because fetching an app's URL from our server needs its own SSRF guard,
   and registration is what MCP clients have supported longest.
2. **The consent screen is the web app's** `/oauth/consent`, found through the
   existing `WEB_APP_URL` setting on ase-api, as invitations already use.
3. **The new agent's mandate is in US dollars** with any card merchant, as
   the sandbox's first agent is.
4. **Old rows** (expired requests, used codes and tokens) are not pruned yet.
   The nightly prune can take them later.
5. **Not yet tried with Claude's custom connector.** ADR 0019 step 4 does
   that in the sandbox once the consent screen exists.

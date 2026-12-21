# ADR 0019: Agents connect with OAuth (screen 28)

- Status: Accepted (2026-12-21). Michael picked (a): our own small OAuth server inside `ase-api`.
- Builds on: ADR 0012 (the MCP server), ADR 0016 rule 43, ADR 0018
  section 7 item 7.
- Corrects: ADR 0018 said the consent screen "uses the existing `apps/mcp`
  OAuth". There is none. `apps/mcp` runs on your own computer over stdio
  and signs every call with an agent key from `ASE_AGENT_KEY`. Nothing in
  the repo issues OAuth tokens today. That sentence was an assumption I
  should have checked, so this ADR replaces it.

## 1. Context

Rule 43: agents that connect over MCP sign in with OAuth and need no key.
The consent screen names the workspace and what the agent can and cannot
do. ADR 0018 maps an OAuth agent to two scopes only: `payments:create` and
`receipts:read`.

For that to work, three pieces must exist, and only the third is a screen:

1. **A remote MCP server** that Claude (and other clients) can reach over
   the internet. Today's MCP server is stdio only.
2. **An OAuth authorization server** that issues tokens to clients nobody
   registered by hand.
3. **The consent screen** at `/oauth/consent` in the web app.

## 2. What I checked rather than assumed

From the MCP specification, version 2025-11-25, "Authorization":

- The MCP server MUST publish Protected Resource Metadata (RFC 9728) and
  name its authorization server there.
- The authorization server MUST do OAuth 2.1 with PKCE (S256) and publish
  its metadata (RFC 8414) with `code_challenge_methods_supported`.
- Clients with no prior relationship SHOULD use Client ID Metadata
  Documents (an https URL as the client id). Dynamic Client Registration
  (RFC 7591) MAY be supported, "for backwards compatibility".
- The MCP server MUST accept only tokens issued for itself (audience
  check, RFC 8707). Clients MUST send a `resource` parameter.
- The consent page MUST show the redirect URI's host, and SHOULD warn when
  it is localhost only, because a metadata document can't stop someone on
  localhost pretending to be a known client.
- Access tokens SHOULD be short-lived; refresh tokens for public clients
  MUST rotate.

From Supabase's docs ("OAuth 2.1 Server", "OAuth 2.1 Flows", "MCP
Authentication"):

- Supabase Auth can act as the OAuth server. It is **in beta**, on all
  plans, with no separate charge (each person counts as a monthly user).
- We would build the consent page; Supabase sends the browser to our
  `/oauth/consent?authorization_id=…` and we call
  `getAuthorizationDetails`, `approveAuthorization`, `denyAuthorization`.
- **Custom scopes are not supported.** Only `openid`, `email`, `profile`,
  `phone`.
- **The token is the person's own session token** with a `client_id`
  added: "full access to user data (same as regular session tokens)".
- The audience is fixed at `authenticated`. No `resource` parameter is
  mentioned; changing `aud` needs a custom access token hook.
- Dynamic Client Registration is a setting. Client ID Metadata Documents
  are not mentioned.

Not checked: which MCP clients send Client ID Metadata Documents today
versus Dynamic Client Registration. I'd test with Claude's custom
connectors before building either.

## 3. The problem with the easy path

Supabase's token would let an agent do anything the person who approved
it can do in the API: approve payments, add payees, change limits. Rule 43
and ADR 0018 say an agent gets two things only. The API could treat any
token with a `client_id` as an agent and cut it down to two scopes, but
then one mistake in that check hands an agent the owner's powers, on a
money product. And the audience check the MCP spec requires would rest on
a hook we write against a beta feature.

## 4. The choice (yours)

**(a) Our own small OAuth server inside `ase-api`. I recommend this.**

- Endpoints: protected resource metadata, server metadata, `/authorize`
  (sends the browser to `/oauth/consent`), `/token`, and Client ID
  Metadata Documents first, Dynamic Client Registration second.
- The consent screen asks the signed-in owner which workspace, shows the
  client's name and redirect host (with the localhost warning), the two
  things it can do, what it can't (approve, add payees, change limits),
  and the limits it will run under.
- Approving makes a real agent in that workspace, with default limits, so
  every rule, mandate, receipt and pause that applies to keyed agents
  applies to it unchanged. Disconnect on screen 27 ends the grant.
- Tokens are opaque, stored only as hashes like keys, 1 hour for access,
  rotating refresh tokens, bound to our MCP URL as the audience.
- A remote MCP endpoint at `ase-api`'s `/mcp`, using the SDK's Streamable
  HTTP transport in stateless mode (ADR 0012 already checked it fits Hono
  on Vercel). It calls the same API, never the database.
- Needs: a migration for clients, codes and grants (your yes before it
  goes on ase-dev), and a security review pass before it goes live.
- Cost: none beyond today. More code to own than (b).

**(b) Supabase's OAuth server (beta) with our consent screen.**

- Less code. But the token is the person's full session, custom scopes
  aren't supported, and the audience needs a hook. The API must reliably
  narrow every `client_id` token to agent powers. Beta can change under us.

**(c) Not yet. Keep keys for MCP.**

- Claude's custom connectors accept an API key as a Bearer header (ADR
  0012). Ship the remote `/mcp` endpoint with keys only, and add OAuth
  later. Rule 43 waits.

## 5. Order of work if you pick (a)

1. Remote `/mcp` endpoint on keys first (useful under (c) too).
2. Migration and the OAuth endpoints, with tests on PGlite.
3. The consent screen (screen 28), with an end to end test.
4. Try it with Claude's custom connector in the sandbox before anything
   is live.

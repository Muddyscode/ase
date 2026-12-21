# Unit 59: Remote MCP endpoint (ADR 0019, step 1)

`POST /mcp` on `ase-api`: the same six tools as the stdio server, for MCP
clients that connect over the internet, such as Claude's custom connectors.

## How it works

- The agent's key comes as a Bearer token. Without one, or with one that is
  not shaped like a key, the answer is 401 with `WWW-Authenticate: Bearer`.
- Stateless: each request builds its own server and transport and closes
  them after the answer. No session id, no stream, JSON answers only. Any
  function instance can answer any request.
- The tools call this same app in process, so every /v1 rule, limit, log and
  refusal applies unchanged. The endpoint never reads the database.
- Bodies over 64 KiB are refused with 413. GET and DELETE get 405.
- `@ase/mcp` and the MCP SDK moved from dev to runtime dependencies of the
  API, as the endpoint now ships with it. They were already in the bundle's
  reach and in the lockfile; no new package.

## Assumptions to check

1. **Path `/mcp`**, at the API's root, not under `/v1`, as ADR 0019 says.
2. **No Origin check.** The spec asks servers to check Origin against DNS
   rebinding, which matters for servers on a person's own machine. This one is
   public and needs a key on every call, so a browser page can't use it
   without the key.
3. **request_spend still waits up to 8 seconds** for a decision, as on stdio.
   That fits Vercel's function time.

## Next (ADR 0019)

Step 2: the migration for OAuth clients, codes and grants (needs Michael's
yes before ase-dev), and the OAuth endpoints. Step 3: the consent screen.

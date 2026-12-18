# Unit 50: Agents (screen 27)

## What it does

- `/app/agents` lists the workspace's agents. Each card shows the agent's
  name, whether it is connected, how many live keys it holds, when it last
  asked àṣẹ for anything, and what it may use: each of its rule sets (one
  per currency) with its purpose, budget, most for one payment, when a
  person approves, and whether it may pay at night. Each rule set links to
  its page under Rules.
- An owner can disconnect an agent. One confirm step says what happens:
  every key the agent holds stops at once, payments already approved stay
  as they are, and it can't be undone.
- Developers see a short note that sends them to their keys.
- "Agents" sits in the top bar and in search, before Rules, for everyone
  but developers.

## API

- `GET /v1/agents`: every agent but the payments desk, oldest first, with
  `activeKeys` and `lastUsedAt`. Everyone but developers (403 for them).
- `POST /v1/agents/{id}/disconnect`: owners only (403 otherwise, 404 for
  an agent that isn't in the workspace or for the desk). Revokes every
  live key of the agent in one transaction and answers with the agent as
  it now stands. Doing it twice changes nothing.
- No database change: it reads `agents`, `api_keys` and
  `app.workspace_keys()` and uses the existing one-way revoke.

## Assumptions (for Michael to confirm or change)

1. **Disconnect means stopping its keys, not deleting the agent.** The
   agent, its rule sets and its history stay, so receipts and audit still
   name it. To connect it again, someone asks for a new key and an owner
   approves it, as for any key.
2. **Only owners disconnect.** Rule 42 gives key changes to owners; an
   approver or payer reads the list but has no button.
3. **Everyone but developers reads it,** the same as the rule sets on the
   Rules page. Developers already see agents through their keys.
4. **"Last activity" is the last request made with any of its keys in the
   last 30 days,** because the request log keeps 30 days. Older than that
   reads "No requests in the last 30 days."
5. **The payments desk is left out.** It holds no keys, so there is
   nothing to disconnect.
6. **OAuth agents (screen 28) come later.** When an agent can connect with
   OAuth, disconnect will also end its grant.

## Tests

- `packages/application`: listing (developers refused, counts and last
  use per agent) and disconnect (owners only, unknown id and the desk are
  not found, only that agent's keys stop, a second call is harmless).
- `apps/api`: both routes against PGlite, including another workspace's
  agent (404) and the count of live keys after a disconnect (0).
- `apps/web/e2e/agents.spec.ts`: an owner reads an agent's rule sets and
  disconnects it; an approver reads the list with no button.

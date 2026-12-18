# Unit 17: The person's API, group 4.2 (the workspace)

ADR 0018, section 4.2: the endpoints a signed-in person uses for themselves
and their workspace. Built on migration 0031, which is new in this unit and
not yet applied to ase-dev.

## What was built

- **`GET /v1/me`.** Any signed-in person, no workspace header needed. Their
  email and name, and every workspace they are in, with their role and their
  approval limit in each. A person in no workspace gets an empty list.
- **`GET /v1/workspace`.** Any member. Name, audience, sandbox or live, when
  it was set up, whether the audience can still change, and the pause state.
- **`PATCH /v1/workspace`.** Owners only. Name (trimmed, up to 80
  characters) and audience. The audience is refused with
  `409 conflict` once a live payment has settled (rule 3), whether the API
  sees it first or the database guard refuses it.
- **`POST /v1/workspace/onboarding`.** Owners only, once. Stores the answers
  from screens 39 to 45 as given and sets the audience. A second call answers
  `409`.
- **`POST /v1/workspace/pause` and `/resume`.** Owners only. Pause for an
  hour, until the morning, or until resumed. Each pause writes a new
  `pause_events` row. Resuming when nothing is paused answers `409`.
- **`GET /v1/activity`.** Owners and finance viewers. The activity log,
  newest first, 50 a page, `?before=<seq>`, with each person's or agent's
  name and a plain sentence for each line.
- **Bodies.** One helper for every JSON body: `415` without
  `application/json`, `413` over 16 KB, `400` for bad JSON or a bad shape.
- **A database that's behind.** If a route needs a migration that isn't
  applied yet, it answers `503` "This feature needs a database update."
  rather than a bare 500 (ADR 0018, assumption 4).

## Migration 0031

- `app.person_memberships(user)` and `app.person_profile(user)`: the API's
  role can't read `auth.users`, and the existing `member_workspaces` view
  stops at two rows, so `/v1/me` needed these.
- `app.workspace_people()`: names of the current workspace's people, for
  the activity log. RLS-scoped: it only answers inside a workspace.
- The API may now update `workspaces.name` (the column alone).
- A trigger logs renames, onboarding and audience changes in the activity
  log, with who did them.

## Assumptions to check

1. Names come from the sign-up metadata in `auth.users`
   (`full_name`, else `name`). If you plan a profiles table, say so and the
   functions move to it.
2. Renames, onboarding and audience changes now show in the activity log.
   They didn't before.
3. A new pause replaces the current one, rather than being refused.
4. "Until the morning" means the next 08:00 Lagos time.
5. Only owners and finance viewers can read the activity log, as the ADR's
   table says. Approvers, payers and developers get `403`.
6. Owners are told about a pause (rule 24) when notices are built in 4.7,
   not here.
7. The plan isn't in `GET /v1/workspace`; it comes from the plan endpoints
   in 4.8, so billing stays behind its own interface.

## Checks

domain 483, application 249, adapters 88, contracts 48, db 490, api 148.
Typecheck, lint and Prettier clean.

## Needs your yes

- Apply migration 0031 to ase-dev. Until then the new routes answer `503`.

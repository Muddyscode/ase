# Unit 18: The person's API, group 4.3 (people and invitations)

ADR 0018, section 4.3: the team, roles and approval limits, and
invitations. No new migration: migrations 0021, 0029 and 0031 already hold
everything this needs.

## What was built

- **`GET /v1/members`.** Any member. Each person's name, role, approval
  limit and when they joined. Only owners see emails.
- **`PATCH /v1/members/{userId}`.** Owners only. Role and approval limit.
  An approver needs a limit and only an approver has one. The last owner
  can't step down (`409`), and a household keeps one owner and at most one
  approver (`409`).
- **`DELETE /v1/members/{userId}`.** Owners only. The last owner can't be
  removed.
- **`GET /v1/invitations`.** Owners only. Open invitations: not used, not
  revoked, not expired. Never the token.
- **`POST /v1/invitations`.** Owners only. Email (trimmed, lower-cased),
  role and limit. Answers the invitation and a link with the token, once.
  An open invitation to the same email is revoked first, so only the newest
  link works. Someone already in the team answers `409`, and so does a
  household's third person.
- **`DELETE /v1/invitations/{id}`.** Owners only. Revokes it.
- **`POST /v1/invitations/accept`.** Anyone signed in. The token from the
  link, checked against the email on their sign-in account. A wrong,
  expired, revoked or used token, another email, or someone already in the
  team all answer the same `410 invitation_invalid`.
- Every change shows in the activity log with who made it (from 0029's
  triggers, now that the API sets who is acting).

## Assumptions to check

1. **No email is sent yet** (ADR 0018, assumption 5). The owner copies the
   link. I'll bring you a free sending option before anything sends email.
2. **The link** is `WEB_APP_URL/invite#<token>`, with
   `http://localhost:3000` when `WEB_APP_URL` isn't set. The token is after
   `#`, so it never reaches a server log when the link is opened. The web
   app reads it and calls accept.
3. **The token** is 32 random bytes (43 characters). Only its sha256 is
   stored.
4. **The email** that must match is the one on the person's sign-in
   account, never one sent in the request.
5. **Inviting the same email again** replaces the open invitation, rather
   than being refused.
6. **A household** counts open invitations too, so an owner can't invite
   two approvers at once.
7. **Members are listed** oldest first, owners before others who joined at
   the same moment.

## Checks

application 263, adapters 88, api 157 (team 9 new). Typecheck, lint and
Prettier clean.

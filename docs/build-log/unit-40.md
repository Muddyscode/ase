# Unit 40: payees, people and the invitation link

Built under "build now, check later" (18 Dec), like units 37 to 39: from the
rules (5, 6, 9, 10, 13, ADR 0004), the API in `payees.ts` and `team.ts`, and
the design system. To be compared with the Figma frames once Figma can be
read again.

## What it does

- **Payees (`/app/payees`).** Owners and payers see every payee as a card:
  name, bank, the last four digits, the name the bank gave for the account,
  and a status chip ("Ready", "Ready 19 Dec, 15:21" while a new payee cools
  off, "On hold until …" while changed bank details are held). Adding a payee
  asks the bank whose account it is before saving, then says "The bank says
  the account belongs to X", so a wrong account is caught by a person.
  "Change bank details" opens the same form in the card; the API makes a new
  payee and holds it (rule 13), and the page says so. Mistakes point at
  their field and keep what was typed. Approvers, finance viewers and
  developers get one line saying owners and payers manage payees.
- **People (`/app/people`).** Everyone sees who is in the workspace, with
  their role and, for approvers, their limit. Owners can change a role (an
  approver needs a limit), remove someone after a confirm step, make an
  invitation link, and revoke open invitations. Households only offer owner
  and approver (rule 9). The API keeps the last owner (rule 6) and the
  household shape, and the page shows its reason when it refuses.
- **Invitations.** Invitations aren't emailed yet, so the owner gets the link
  to send themselves, with a copy button. It shows once. It works once, for
  the invited email, for 7 days (rule 10).
- **The invitation page (`/invite`).** Open to anyone. The token is in the
  link's `#fragment`, so it never reaches a server log. The page keeps it in
  this browser and takes it out of the address bar. Signed out: "Sign in to
  accept", and the sign-in link brings them back to `/invite`. Signed in: it
  shows who they're signed in as and an "Accept invitation" button, then
  goes to the workspace. A used, revoked, expired or wrong-email invitation
  gets the API's reason, and the kept copy is forgotten.
- Payees (owners and payers) and People join the nav and search. On phones
  the nav row scrolls sideways when the links don't fit.
- Pages outside `/app` no longer say "àṣẹ" twice in the browser tab (the
  root layout already adds it).

## Files

- `apps/web/app/app/payees/`: `banks.ts` (+tests), `actions.ts`,
  `PayeeForm.tsx`, `PayeeList.tsx`, the page.
- `apps/web/app/app/people/`: `roles.ts` (+tests), `actions.ts`,
  `RoleFields.tsx`, `PeopleList.tsx`, `Invitations.tsx`, the page.
- `apps/web/app/app/_components/manage.css`: shared by both pages.
- `apps/web/app/invite/`: `token.ts` (+tests), `actions.ts`,
  `InviteView.tsx`, the page.
- `apps/web/proxy.ts`: also runs on `/invite`, to refresh the session, but
  doesn't send anyone away from it.
- `apps/web/app/_lib/settings.ts`: `safeNext` also allows exactly `/invite`
  (+tests).
- `apps/web/app/_lib/member-api.ts`: payees, members, invitations, accept.
- `apps/web/e2e/payees-people.spec.ts`: add a payee and see the bank's name,
  a short account number pointed out on its field, an approver told who
  manages payees, make and revoke an invitation link, and `/invite` opened
  signed out.

## Assumptions for Michael

1. **The bank list is typed into the web app** (17 banks, 3-digit CBN codes),
   with "Other bank: type its code" for the rest. I have not checked these
   codes against Monnify's own list. The right fix is an API route that
   returns Monnify's banks; until then a wrong code fails the bank's name
   check, so no money moves to a wrong account. Heritage Bank is left out
   because its licence was revoked in 2024.
2. **Invitations aren't emailed.** The owner sends the link. Email waits on
   the same sender decision as notices (unit 39).
3. **The invitation token waits in this browser's storage** while the person
   signs in, for up to 7 days, and is removed once used or refused. Someone
   with this browser could see it in that time. The other choice is asking
   them to open the link again after signing in, which is safer but adds a
   step. Tell me if you'd rather have that.
4. **Accepting needs a tap.** Opening the link never joins a workspace by
   itself.
5. **Roles other than owner and payer get a message on `/app/payees`**, not a
   read-only list, because the API refuses them the list (rule 5).
6. **Someone already in a workspace who accepts an invitation** goes to
   `/app`, which shows whichever workspace the API names first. Switching
   between workspaces is not built.

# Unit 52: First day home (screen 63)

## What it is

A set-up workspace with no payment of any kind yet opens on a first day home
at `/app` instead of the usual founder, desk or household home. It lists what
has to be true for the agent's first request to go through, ticks what
already is, and points at the next step with the page's only primary button.
The usual home takes over at the first payment.

- **Steps, in order:** make a key (owner), add who you pay (owner or payer),
  set what the agent may spend (owner), invite someone to approve (owner).
- **Ticks:** each step is done from what is in the workspace: a key not
  revoked, a payee, a mandate, a second member or an invitation not yet
  taken. Nothing here is a checkbox a person can tick by hand.
- **Ring:** how many of the needed steps are done, filled once on load.
- **Other roles:** an approver or finance viewer has nothing to set up, so
  the page says nothing has been paid yet and that requests will come to them.
- **Last panel:** "Then ask your agent to pay", linking the docs.
- **Motion:** steps rise in 40ms apart; a done step's tick draws itself; the
  next step's ring turns slowly. Reduced motion shows the end state.

## Assumptions for Michael

1. "Nothing paid yet" means no payment in any state, waiting or paid. A
   workspace whose agent has asked once, even if it was declined, gets the
   usual home, because that home already shows what is waiting and stopped.
2. Inviting someone is optional for a household (one person often runs it)
   and needed for a founder or business, so payments above the owner's line
   never wait on one person alone.
3. A step whose facts can't be read (a failed call, or a role that may not
   read it) is left out rather than shown as not done.
4. No backend change: the page reads the payments, keys, payees, mandates,
   members and invitations the API already serves.
5. An owner whose workspace is not set up still gets the inbox, not
   `/welcome` (unit 36, assumption 6). Sending them to `/welcome` changes the
   e2e workspace's landing, so it is left for you to decide.
6. The limits step ticks once a person has saved a rule set at least once
   (a second version of any one). Every workspace is born with default
   limits on its payments desk (0028), and an approved sandbox gets default
   limits on its first agent (0019), so "a rule set exists" was always true
   and would have ticked a step nobody did. The browser test caught this.

## Checks

- `first-day.test.ts`: 7 tests (order, ticks, invitations, household
  optional, roles, unread facts, all done).
- Web: typecheck, lint, 176 tests, `next build`.
- End to end: `first-day.spec.ts` against a new seeded workspace, "First
  light", set up as a household with nothing in it.

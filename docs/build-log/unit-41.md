# Unit 41: rules and each agent's spending rules

Built under "build now, check later" (18 Dec), like units 37 to 40: from the
rules (5, 11, 12, 13, ADR 0016), the API in `rules.ts`, and the design
system. To be compared with Figma frames 50, 25 and 26 once Figma can be read
again.

## What it does

- **Rules (`/app/rules`).** One page answers "who says yes, and when".
  - The ladder as three steps: the agent pays alone up to its own limit; one
    approver up to the ladder's amount; above that, the owner approves and a
    second person confirms. It shows the version and when it was set.
  - "Always a person, whatever the amount": a new payee, a payment at night
    (22:00 to 06:00 in the workspace's timezone, unless a rule set allows
    night), and changed bank details, held for the ladder's hours with the
    old details blocked.
  - Owners get "Change the ladder": the one-approver amount, the night
    timezone, and the hold (24 to 168 hours). Saving makes a new version and
    says so.
  - "What each agent may spend": one card per agent per currency, with its
    purpose, budget per period, largest payment and the amount above which a
    person approves. Developers don't see this list (the API refuses them).
- **One rule set (`/app/rules/[id]`).** The agent's figures in plain words,
  every version newest first, and for owners a form that saves a new
  version: purpose, budget and period, largest payment, the amount above
  which a person approves (0 sends every payment to a person), requests an
  hour, and whether it may pay at night. Others see "Only owners change an
  agent's rules."
- Mistakes are caught in words before the API is called (the largest payment
  can't be above the budget, the approval amount can't be above the largest
  payment, and so on), then the API checks again and its field is pointed
  out. A form whose version was changed by someone else meanwhile says so
  and shows the newest version.
- Rules joins the nav (members) and search.

## Files

- `apps/web/app/app/rules/`: `amounts.ts` (+tests), `actions.ts`,
  `Ladder.tsx`, `LadderForm.tsx`, `MandateForm.tsx`, `rules.css`, the page,
  and `[id]/page.tsx`.
- `apps/web/app/_lib/member-api.ts`: ladder, putLadder, mandates, putMandate.
- `apps/web/app/_components/Icons.tsx`: AgentIcon.
- `apps/web/app/app/layout.tsx`: the nav link and search item.
- `apps/web/e2e/rules.spec.ts`: an owner raises the ladder, a hold outside
  24 to 168 hours is pointed out, an owner changes an agent's purpose and the
  old version stays, an approval amount above the largest payment is
  refused, and an approver can read but not change. These change Ledgerline,
  so the E2E workspace's held payments keep the rules they were held under.

## Assumptions for Michael

1. **Rules and each agent's rule sets share one nav item**, `/app/rules`,
   with a page per rule set, rather than separate "Rules" and "Mandates"
   pages.
2. **The night window stays 22:00 to 06:00**; only its timezone can change,
   because the API takes only the timezone. The timezone list is short (8
   zones, Lagos first) plus whatever the workspace already uses.
3. **No spend-so-far per period** on the rule sets, because the mandates API
   doesn't return it. Adding it needs a new API field.
4. **There's no way to make a first rule set from the web.** Rule sets come
   from agent access approval and the payments desk (SQL). Owners can only
   change an existing one. A "new rule set" form needs a new API route; tell
   me if you want it.
5. **Amounts can have kobo or cents** (up to two decimals). Each change is a
   new version; nothing is edited in place.
6. In the test data every rule set says "Pays at night", because the tests
   switch night payments on. Real workspaces show it only where it's set.

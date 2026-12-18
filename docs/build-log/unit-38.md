# Unit 38: the three homes (screens 46, 47 and 48)

Built under "build now, check later" (18 Dec), like unit 37: from the spec's
design notes and the design system, to be compared with frames 5:874, 5:1141
and 5:1272 once Figma can be read again.

## What it does

### API: one place for the homes' figures

- `GET /v1/payments/summary?period=week|month` answers, per currency:
  - **paid**: settled inside the window, by the day each settled, with what
    the dollar ones cost in naira at their locked price (null when one has no
    locked price);
  - **now**: what is waiting for an answer, on its way, or needs a look,
    whatever day it started;
  - **stopped**: how many were declined, expired, blocked, voided or failed
    inside the window, by the day they started.
- Every status sits in exactly one stage (`STAGE_OF` in
  `packages/application/src/payments/payments.ts`; a test checks all 15).
- Developers get 403, as for every payment read. Anyone else in the workspace
  can read it.
- `GET /v1/payments` takes `currency=NGN|USD` (the founder's dollar bills).
- ADR 0018's table has both.

### Web: the homes

`/app` shows a home once the workspace has an audience and finished
onboarding. Every other workspace still gets the inbox, so nothing that works
today changes.

- **Founder (46)**: the month's paid figure in naira, big, in Geist Mono;
  what it was made of by currency; a stage bar (waiting, on its way, needs a
  look); how many stopped; the payments waiting for this person; the
  month's dollar bills with their naira value, marked "locked" or "about".
- **Business (47), a payments desk**: the inbox first (answers for owners and
  approvers; for payers and finance viewers, what is waiting, read only);
  payees with whether an agent can pay them yet; what was paid lately. Only
  owners see the Workspace strip (mode, whether agents are paused, a link to
  agents and keys). Payers see no settings, billing or keys.
- **Household (48)**: the week: what needs an answer, what is on its way,
  what was paid this week, and "People I pay".
- Developers go to their keys.
- Each row opens the payment's page. Status is a mark and a word, never
  colour alone. Panels rise in 280ms, 40ms apart; the stage bar grows in
  once; the paid tick draws itself; rows lift 1px on hover. Reduced motion
  shows everything where it ends up.

## Assumptions Michael decides on

1. **Runway.** The spec's founder home leads with runway this month. Runway
   needs the company's bank balance, which Àṣẹ does not see. The home leads
   with what was paid this month instead. A real runway figure needs a bank
   balance source (a bank connection or a balance the founder types in).
2. **Paid is counted by the day it settled; stopped by the day it started.**
3. **The week runs Monday to Sunday** in the workspace's time zone, which is
   the approval ladder's, or Africa/Lagos when there is none.
4. **"On its way" includes submitted and still being checked**, not only
   approved and sending.
5. **No repeating payments yet.** The household home can't show "every
   Friday, ₦25,000 to Mum", because the backend has no repeating payment at
   all. That is a new unit of business logic (what repeats, who approves it
   once or every time, what happens when one fails) and needs his rules first.
6. **Homes only after onboarding.** A workspace with no audience keeps the
   inbox. This also keeps the existing end-to-end tests as they were.
7. **Navigation is unchanged for now** (Inbox, Receipts, Developers). The
   per-audience menus (Approvals, People I pay, Settings) come with those
   pages, so no link points at a page that does not exist.
8. Rows open the existing payment page, `/app/intents/{id}`.
9. Approvals are asked for only for owners and approvers, payees only for
   owners and payers, matching the API's rules.

## Checks

- Unit tests: the summary's aggregation, the stages, a dollar payment with no
  locked price, developers refused (application); the month and week windows,
  workspace isolation, 403 and 400 (API, PGlite with every migration);
  the homes' arithmetic and words (web).
- End to end: the test API now seeds a second workspace, Ledgerline, set up
  as a founder. `home.spec.ts` opens its home; the first workspace still
  opens on the inbox.
- Rendered locally against the test API with `next dev` for all three
  audiences (Playwright's browsers can't be downloaded here, so CI is the
  first run in a real browser).
- Not covered by a test: the summary's naira value for a dollar payment with
  a locked price, in SQL. The application test covers the sum.
- `packages/domain`'s canonical JSON property test failed once and passed on
  rerun. This unit doesn't touch it; it goes on the known flakes list.

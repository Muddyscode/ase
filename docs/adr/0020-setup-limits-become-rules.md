# ADR 0020: the limits typed at setup become the agent's rules

- Status: proposed (built with the 29 December audit fixes; Michael decides by
  merging or asking for changes)
- Date: 2026-12-29
- Changes: ADR 0017 D1 (who may pay "every saved payee"), ADR 0016 rule 13
  (night, in migration 0049)

## 1. The problem

Setup (screens 39 to 45) asks an owner for the most for one payment, a daily
or weekly cap, quiet hours and who approves. Until now it stored the answers
and told the owner "Your limits are saved", but no rule was made from them.
The agent kept the default rules. New owners were also never sent to setup.

## 2. The decision

Finishing setup writes the rules, in the same database transaction:

| What the owner types          | What it becomes                                          |
| ----------------------------- | -------------------------------------------------------- |
| Most for one payment          | The naira rule set's cap for one payment                 |
| Daily cap, or weekly at home  | Its budget, each day or week                             |
| "Ask me every time"           | A person approves every payment, in naira and in dollars |
| Approvers decide above        | The line above which a person approves                   |
| Quiet hours                   | Nothing is paid in them, in naira or in dollars          |
| Two people above (businesses) | The approval ladder's single-approver maximum            |
| Categories                    | The purpose the payment check reads                      |

An answer that can't be read ("late" for quiet hours) is refused. A limit is
never dropped in silence.

An owner who hasn't finished setup is sent there from `/app`.

## 3. The one rule this relaxes

A workspace has no payees at setup, and a naira rule must say whom it covers.
Migration 0028 let only the payments desk cover "every saved payee". Migration
0050 lifts that, so the setup rule covers every payee people save.

Why this is safe enough:

- only owners and payers save payees; an agent never can;
- a new payee cools off before any agent can pay it;
- the first payment to it always waits for a person;
- so does a payment within 24 hours of a bank detail change.

The other way was a rule per payee, or tags. Neither has a screen today, so an
owner would finish setup and the agent could still pay nobody.

## 4. Assumptions

1. The rules go to the workspace's oldest agent that isn't the desk. In a
   sandbox that is the one approval makes. Agents connected later keep the
   limits given when they connect.
2. Setup asks nothing about dollars, so dollar amounts keep the sandbox
   default ($500 a month, a person above $100).
3. "Pay within my limits" and "Pay routine bills and ask for new ones" work the
   same today, because the first payment to anyone new always waits.
4. Payees typed at setup are names only, with no bank details, so they are kept
   as answers and not saved as payees. The last screen says where to add them.
5. Workspaces that finished setup before this keep the rules they have. The
   hosted database had none on 29 December.

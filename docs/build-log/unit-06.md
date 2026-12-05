# Unit 6: Claude reads the reason, and can only say no

## What was built

- **The merge (ADR 0007).** Every decision now has twelve checks: the eight
  hard rules, then `intent_match` (Claude), then three anomaly checks. The
  outcome is the strictest of them. The hard rules' outcome is always one
  of the inputs, so the result can never be looser than the hard rules,
  whatever Claude says. A property test proves it on 2,000 random
  combinations: the unit's "done when".
- **The intent check.** Claude Haiku 5.5 reads the mandate's purpose and the
  agent's task and reason, and answers `consistent`, `unclear` or
  `inconsistent`. Unclear means a person decides; inconsistent blocks. No
  key, a timeout (1.5 s), an HTTP error, a refusal or an answer it cannot
  read all mean a person decides. Claude never sees account numbers or
  verified names, and the agent's words cannot break out of their tags.
- **Anomaly checks.** A person decides when the amount is more than twice
  the agent's usual payment to that place, when the same amount went to the
  same place in the last 10 minutes, or the first time an agent pays
  anywhere. They can never block on their own.
- **Two short transactions, Claude in between.** The agent's lock is never
  held while Claude thinks. Transaction 2 re-reads the budget, so ten
  requests racing on the last $100 while Claude is slow approve exactly
  what fits (tested on real Postgres).
- **The 24-hour cache** (`intent_checks`, migration 0010): the same question
  is not asked twice in a day. Only real answers are kept.
- **API:** a repeat of a request still with Claude gets 202, `evaluating`,
  `decision: null`. An intent stuck in `evaluating` for over 10 seconds is
  finished as "a person decides" when next read.
- **Migration 0011** stops outside callers reaching Supabase's
  `rls_auto_enable()`. Its event trigger keeps switching RLS on for new
  tables (checked before and after). The security advisor is now clean
  apart from one intended notice.
- **`pnpm --filter @ase/adapters eval:intent`**, optional and paid (well
  under one US cent): 15 labelled questions, four of them prompt injections.
- Tests: 777 across the repo (domain 361, db 192, application 55, api 52 of
  which 4 run only on real Postgres, config 42, contracts 34, adapters 23,
  web 18).

## What went wrong, and what it taught

1. **The model's answer is input too.** A reason containing a hidden NUL
   character made Postgres refuse the record: a 500, and an intent stuck
   waiting. Cutting a long reason at 200 characters could split an emoji
   and do the same. **Lesson: anything that comes from outside the code
   (an agent, a person, a model) is checked before it is stored. Unit 5
   learned it for agents; Unit 6 for Claude.**
2. **Failing safe can also mean failing silently.** With a wrong key, every
   payment would quietly wait for a person and nothing would say why.
   **Lesson: when the safe default hides a fault, log the fault.** Each
   failed check now leaves one line in Vercel's logs, with no payment
   details in it.
3. **Postgres can read far more than the query seems to ask.** The anomaly
   lookup shared one "with" block between two questions, so Postgres
   built the whole history first: every intent the agent ever made.
   **Lesson: read the query plan; the slow part is often not where you
   expect.**
4. **A new rule changes old tests.** "The first payment always goes to a
   person" meant every Unit 5 test that expected an approval had to give
   its agent some payment history first. That was correct, not noise: the
   behaviour really changed.

## Numbers

`pnpm --filter @ase/api bench` with the new `BENCH_PATH` setting, against
Postgres 16 on the cloud machine, as ase_app. The stand-in for Claude takes
the time given; the real model's time comes from `eval:intent` on your
machine.

| What                                              | Round trips | p95              |
| ------------------------------------------------- | ----------- | ---------------- |
| Hard block (Claude skipped)                       | 13          | 15.6 ms          |
| Cached answer                                     | 15          | 18.7 ms          |
| Claude asked (two transactions)                   | 24          | 24.8 ms + Claude |
| Same three, 1 ms per round trip (same region)     |             | 35 / 41 / 62 ms  |
| Claude path, 1 ms trips, Claude at its full 1.5 s |             | 1,577 ms         |
| Anomaly checks and merge, pure code               |             | 7.8 microseconds |

Targets: under 800 ms when the hard rules decide alone, under 2.5 s with
the intent check. The worst case, Claude using its whole 1.5 s, is 1.58 s.

One change was justified by the numbers. With 100,000 past payments for
one agent, the anomaly lookup took 75 ms and was most of the request.
Rewritten as two lookups that stop early on the existing index:

| 100,000 past payments                          | Before | After  |
| ---------------------------------------------- | ------ | ------ |
| Anomaly lookup, merchant paid before           | 75 ms  | 1.5 ms |
| Whole request, cached answer, p95              | 182 ms | 26 ms  |
| Whole request, Claude path, database time, p95 | 183 ms | 42 ms  |

Not done, on purpose: two new indexes would make a first payment on a
100,000-payment history 0.2 ms instead of up to 24 ms, but every intent
written would pay for them. Watch item: add them if an agent's history
passes about 100,000 payments.

## One line to post

Our AI agents now explain what each payment is for, and a second AI checks
the reason against what the owner allowed. It can stop a payment or call a
human, but it can never approve one on its own.

# Unit 3: Mandate and hard-rule policy

## What was built

- **Time, in Lagos.** An `Instant` is whole milliseconds; the domain never
  reads the clock. Budget periods are calendar periods in Lagos time (UTC+1,
  no daylight saving): a day from midnight, a week from Monday, a month from
  the 1st. Time windows can wrap past midnight.
- **The Mandate.** Purpose, one currency, period budget, single-payment cap,
  approval threshold, an allow or deny list of merchants, an hourly request
  limit and an optional time window. Validated field by field at runtime,
  frozen, and versioned: an edit creates the next version and never changes
  the old one.
- **The hard-rule policy.** One pure function, eight checks in blueprint
  order: agent active, mandate active, single-payment cap, period budget,
  merchant, velocity, time window, approval threshold. All eight run every
  time; the outcome is the strictest (block beats review beats approve).
  Each check gives a stable code, a plain-English message and the numbers.
- **`strictest()`**, the merge function Unit 6 will use to add the LLM check,
  proven by property tests never to loosen a decision.
- Tests: 254 in `domain` (from 95). The policy alone has 47 table-driven rows
  across the eight rules (the blueprint asked for 30), plus monotonicity
  properties: a bigger amount, more spend or more requests never produce a
  looser decision.

## What went wrong, and what it taught

1. **The review found four real bugs, all from trusting the agent.** The
   merchant name and the amount come from the agent, so they are attacker
   input, and I had treated them as data:
   - a deny list could be bypassed with `casino.example:443`, a path, or a
     Cyrillic letter that looks like a Latin one;
   - an absurd amount crashed the policy with an out-of-range error instead
     of producing a block;
   - a 100,000-character merchant name was copied straight into the
     decision record.
     Merchants must now be plain ASCII domain names, the budget sum is
     compared as raw integers, and recorded strings are bounded. **Lesson:
     every field an outsider controls is hostile until checked, especially in
     the rules that exist to stop that outsider.**
2. **Deny lists are weak by nature.** Even fixed, the merchant here is what
   the agent claims. The real lock comes in Unit 8, when the card itself is
   restricted to one merchant and amount. **Lesson: prefer allow lists, and
   enforce at the layer the attacker cannot talk to.**
3. **Lint caught a type hole.** `Array.isArray` widens a value to `any`;
   type-aware lint flagged it before any test ran. The 1-second lint cost
   from Unit 2 paid for itself.
4. **A typo a test would never catch:** the budget message said "dayly". I
   saw it while reading my own code; a test now pins the wording.

## Numbers (cloud machine)

- One full decision: 6.7 microseconds, worst case (500-merchant allow list).
  The blueprint's budget is 50 ms including the database read; the policy
  uses about 0.01% of it. Nothing to optimise.
- Domain tests: 254 in 0.8 s. Domain lint: 2.6 s (from 1.8 s in Unit 2,
  with roughly twice the code).

## One line to post

Àṣẹ now has the rules that say no: eight checks on every agent payment, and
the review caught four ways an agent could have talked its way past them.

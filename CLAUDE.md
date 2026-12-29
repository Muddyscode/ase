# CLAUDE.md — Àṣẹ (ase)

Standing rules for every Claude Code session in this repo. Read this file and `docs/blueprint.md` before doing anything.

## 1. GitHub identity (mandatory, every session)

- **Session start:** run `gh auth switch --user Muddyscode`, then `gh auth status` to confirm, then `gh auth setup-git`.
  - If Muddyscode isn't logged in, stop and ask me to run `gh auth login`.
- **Session end:** run `gh auth switch --user usesoulstay`, then `gh auth status` to confirm.
  - This applies even if the session stops early or fails.
  - State it in your final message.
- Never push while usesoulstay is active.
- Never change global git config. This repo's local `user.name` and `user.email` stay as set in Unit 1.

## 2. My machine

- Windows 11 using **cmd**. Give every command in cmd syntax.
- 4 GB RAM, slow CPU, 128 GB SSD:
  - No Docker.
  - Run one dev server at a time.
  - Prefer light tools.
  - Ask before installing anything globally.

## 3. How we work

- One unit at a time, in the order of `docs/blueprint.md` → Implementation plan.
- Never start the next unit without my go-ahead.
- Each unit has four labelled phases:
  1. **Architect:** write an ADR in `docs/adr/NNNN-<topic>.md`. List every assumption explicitly, then **stop for my approval**. I make the final architectural decisions.
  2. **Engineer:** build only that unit, with tests. Make small commits using conventional messages (`feat:`, `fix:`, `chore:`, `test:`, `docs:`).
  3. **Reviewer:** do a strict self-review covering correctness, security, money safety and smells. List findings by severity and fix the real ones.
  4. **Optimizer:** measure first, then change only what the numbers justify. Report the measurements.
- Work lands by pull request, not straight to `main`. I merge it.
- A unit is done when CI is green on `main`.
- Close every unit with:
  - `docs/build-log/unit-NN.md`: what was built, plain-English lessons for me, and one line I could post publicly.
  - A short report: what was built, assumptions, review findings, optimizer numbers, and the commands I should run myself to learn.
  - Then offer to make the milestone post or video with the brag skill. Follow the visual direction in the blueprint's Design language section:
    - restraint and silence (A24);
    - one bold shape telling the story (Saul Bass);
    - a world with its own rules (cosmos);
    - before / shift / after;
    - vermilion only at the decision moment.

## 4. Non-negotiables in code

- **Clean architecture: dependencies point inward.**
  - `domain` imports nothing internal.
  - `application` imports only `domain`.
  - `adapters` implement `application` ports.
  - Only `apps/*` wire adapters in.
  - The lint rule enforces this. Never disable it.
- **Money** is `bigint` (or integer-safe) minor units:
  - kobo for NGN, cents for USD;
  - never floats;
  - formatting happens only at the UI edge.
- **Ledger** is double entry:
  - every transaction sums to zero;
  - financial rows are append-only, never updated in place.
- **Idempotency** on every write endpoint that moves money or issues cards.
- **The LLM intent check can only make a decision stricter**, never approve what the rules block. A timeout means review.
  - One exception (Michael, 29 December 2026): a payment a person authorised ahead of time, whose payee, amount and date all match, is still paid when the check can't answer. An answer Claude does give always counts (ADR 0016, rule 13a).
- **Never store full card numbers.**
- **Never commit secrets.**
  - Real values go in `.env` (git-ignored).
  - `.env.example` holds placeholders only.
- **Card issuers, transfer providers and billers are only reached through their rail adapter** (`IssuerAdapter`, `TransferAdapter`, `BillAdapter`; ADR 0004).
  - Build on the mocks until I say otherwise.
  - The first real sandbox (Monnify transfers) comes at Unit 8, and planning for it starts at Unit 6.
  - Sandbox money only. Never design anything that has Àṣẹ hold customers' funds.
  - Agents never supply bank details; transfers and bills go only to payees an owner added.
- **TypeScript strict.** No `any` without a comment explaining why.
- **No emojis** in code, comments, commits, docs or UI. Icons are SVG only.

## 5. Communication

- **Don't guess.** If unsure how a tool or API behaves, check its docs or tell me how sure you are.
- **Surface architectural assumptions explicitly**, even when I've approved everything else.
- Explain things so I learn. The "why" matters as much as the code.

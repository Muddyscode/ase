# Unit 12b: Sandbox keys and the admin console

Numbered 12b because ADR 0013 keeps "Unit 13" for the owner's controls,
which come after this (ADR 0015, Q5 (a)). Rename it if you prefer.

## What was built

- **Asking for access** (ADR 0015, 2.2). A new person signs in with their
  email, then sees a short form in the Direction A sign-in style: their
  name, what their agent will pay for, and their company (optional). After
  asking they see a "waiting" ticket; after a rejection, the date they can
  ask again (30 days).
- **The admin console at `/app/admin`** (ADR 0015, 2.3 to 2.5), only for
  rows in the `operators` table, checked by the API on every request:
  - People: signed in, asked, waiting, approved, rejected, sandboxes.
  - Claude bill: this month's sandbox spend against the limit ($10 to
    start), checks today and this month, tokens in and out.
  - Change the monthly Claude limit, and one switch to turn every sandbox
    check off.
  - The request queue with Approve (shows a note to send yourself) and
    Reject (optional private note).
  - One row per sandbox: pause, resume, change the daily limit (1 to 500),
    remove access.
  - The rules the console follows, in plain words.
- **Sandbox keys** (ADR 0014, 2.2). Approving makes the sandbox in one
  transaction. The owner makes their key on the new Developers page; it is
  shown once, with a check command to paste.
- **Where the limits bite.** The daily intent limit and the paused state
  are checked before any money rule; the monthly Claude limit and the off
  switch send sandbox intents to a person instead of Claude. Every Claude
  call is recorded with its tokens and estimated cost.

## Checks

- db 297, domain 475, application 197, adapters 87 (1 skipped), contracts
  34, api 125 (5 skipped), worker 27, mcp 9, config 42, web 69: all pass.
- Typecheck, lint and prettier clean across the repo. `next build` passes.
- `turbo` could not start child processes in the build machine, so the
  checks ran package by package with `pnpm -r`.

## Not checked

- The sign-in link end to end, and the pages in a browser against the real
  API.
- Supabase Auth's "Allow new users to sign up" setting (B11).

## Your steps after merging

1. Apply migration 0019 to ase-dev.
2. Add yourself as an admin in the Supabase SQL editor (B11, Q1).
3. Confirm B9 to B12 and answer Q8 in ADR 0015.

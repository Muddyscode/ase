# Where Àṣẹ is going

Michael, 16 December 2026:

> The large goal for Àṣẹ is to make it an entire finance team in your pocket
> or on your table (phone or laptop), powered by agents, for every business,
> company, industry and individual. Every last one.

The rebuild stays as agreed: a web app first, with paying as the first job of
that finance team. This note records how today's design leaves room for the
rest, so later work does not have to undo it. Nothing here is a decision; each
step below would get its own ADR and Michael's yes.

## What already fits

- **Workspaces are general.** A workspace is any business, company, household
  or person (ADR 0016 section 2.1). Nothing in the money core assumes an
  industry.
- **A workspace can hold many agents.** The agents table has no limit on how
  many a workspace has; only the Payments desk is one per workspace
  (`agents_one_desk`, 0028). Other finance-team agents (bookkeeping, payroll
  prep, tax, collections) would be more rows, each with its own mandate and
  keys.
- **Keys carry scopes.** A key names what it may do (0027). New jobs add new
  scopes rather than new key types.
- **One person, many workspaces** (ADR 0018, Q3 a), so an accountant or a
  founder with several companies is already covered.
- **The ledger is double entry** (ADR 0002), which is the base a bookkeeping
  agent would read from.
- **Web first, phone later.** The API is the product's surface (ADR 0018), so
  a phone app would be another client of the same API.

## What would change later, and how

- `workspaces.audience` allows `founder`, `business` and `household` (0020).
  More audiences, or an industry field, would come in a new migration that
  widens that check. Migrations stay append-only.
- Key scopes are limited to three today (`payments:create`, `receipts:read`,
  `webhooks:manage`). New agents' jobs would add scopes in a new migration.
- In ADR 0016, "the agent" means the Payments desk. When a second kind of
  agent arrives, screens and rules that say "the agent" would name the desk.
- Pausing covers the whole workspace (ADR 0017, D3 a). With several agents,
  a per-agent pause may be wanted as well; that would be a new rule.

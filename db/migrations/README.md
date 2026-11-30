# Database migrations

Empty until Unit 4 (database schema, migrations, row-level security).

Planned convention, to be confirmed in that unit's ADR:

- Plain SQL files, applied in filename order: `NNNN_short_description.sql`
  (for example `0001_ledger.sql`).
- Applied to the hosted Supabase dev project (`ase-dev`). No Docker.
- Migrations are append-only. A mistake is fixed by a new migration, never by
  editing one that has already been applied.
- Money columns are `bigint` minor units. Financial tables are append-only.
- No secrets in this folder. Connection strings come from `.env`.

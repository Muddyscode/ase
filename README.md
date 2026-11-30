# àṣẹ

Àṣẹ lets a business hand spending to its AI agents. You grant an agent a
mandate (authority to spend, for a purpose, within limits). Àṣẹ checks every
purchase's stated reason against that purpose, converts naira to dollars,
issues a single-use card on whichever card issuer is healthiest today, and
seals a receipt an auditor can follow. Nigerian startups and agencies are the
first users. _Give your agents the authority to spend. Keep the authority to
say why._

The source of truth is [`docs/blueprint.md`](docs/blueprint.md). Decisions are
recorded in [`docs/adr/`](docs/adr/), and each unit's story in
[`docs/build-log/`](docs/build-log/).

## Stack

- pnpm workspaces and Turborepo, TypeScript (strict)
- API: Hono on Node
- Dashboard: Next.js App Router
- Validation: Zod (in `packages/contracts`)
- Tests: Vitest
- Lint and format: ESLint (flat config) and Prettier
- Database (from Unit 4): Supabase Postgres, SQL migrations in `db/migrations`
- CI: GitHub Actions

## Run it on Windows (cmd)

Needs Node 24 (see `.nvmrc`) and pnpm 12. Check with:

```cmd
node -v
pnpm -v
```

Install, then run every check (the same thing CI runs):

```cmd
pnpm install
pnpm check
```

Run one check at a time:

```cmd
pnpm typecheck
pnpm lint
pnpm test
pnpm format:check
```

Start one dev server (run only one at a time on a small machine):

```cmd
pnpm dev:api
```

Then open http://localhost:3001/health in a browser. Stop it with Ctrl+C. For
the web app instead:

```cmd
pnpm dev:web
```

Local secrets go in `.env` (git-ignored). Start from the template:

```cmd
copy .env.example .env
```

## Folder map

```text
apps/
  api/          Hono REST API (GET /health for now)
  worker/       background jobs (placeholder)
  mcp/          MCP server for agents (placeholder)
  web/          Next.js dashboard (one page for now)
packages/
  domain/       pure business rules: no I/O, imports nothing internal
  application/  use cases and ports; imports domain only
  adapters/     issuers, FX, database; imports application and domain only
  contracts/    Zod wire schemas; imports nothing internal
  ui/           design tokens (colours, font names)
  config/       shared tsconfig, ESLint and Vitest presets
db/migrations/  SQL migrations (from Unit 4)
docs/
  blueprint.md  product and technical blueprint
  adr/          architecture decision records
  build-log/    one page per unit: what was built and what it taught
```

Dependencies point inward: `apps -> adapters -> application -> domain`. ESLint
enforces it, and `packages/config/src/boundaries.test.ts` proves the
enforcement works.

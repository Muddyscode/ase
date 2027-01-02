# àṣẹ

Àṣẹ lets a business hand spending to its AI agents. You grant an agent a
mandate (authority to spend, for a purpose, within limits). Àṣẹ checks every
purchase's stated reason against that purpose, converts naira to dollars,
issues a single-use card on whichever card issuer is healthiest, and seals a
receipt an auditor can follow. Bank transfers and bills go only to payees an
owner has saved. Nigerian startups and agencies are the first users. _Give your
agents the authority to spend. Keep the authority to say why._

**Sandbox money only.** Cards, bills and the exchange rate are mocks, and bank
transfers can use the Monnify sandbox. No real money moves.

The source of truth is [`docs/blueprint.md`](docs/blueprint.md). Decisions are
recorded in [`docs/adr/`](docs/adr/), and each unit's story in
[`docs/build-log/`](docs/build-log/).

## Stack

- pnpm workspaces and Turborepo, TypeScript (strict)
- API: Hono on Node
- Web app and operations console: Next.js App Router
- Agents: an MCP server (MCP TypeScript SDK), run locally or reached at the
  API's `/mcp`, with an agent key or OAuth
- AI: the Claude API (Anthropic SDK), or Gemini when only its key is set, checks
  each payment's reason against its purpose and reads uploaded papers. The
  payment check can only make a decision stricter, never approve what the rules
  block.
- Validation: Zod (in `packages/contracts`)
- Tests: Vitest, and Playwright for the web app in a real browser
- Lint and format: ESLint (flat config) and Prettier
- Database: Supabase Postgres with row-level security, SQL migrations in
  `db/migrations`
- CI: GitHub Actions

## Run it on Windows (cmd)

Needs Node 24 (see `.nvmrc`) and pnpm 12. Check with:

```cmd
node -v
pnpm -v
```

Install, then run the type checks, lint and tests:

```cmd
pnpm install
pnpm check
```

CI also checks formatting, applies the migrations to a real Postgres server and
runs the browser tests.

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

Or the operations console, on http://localhost:3100:

```cmd
pnpm --filter @ase/console dev
```

Local secrets go in `.env` (git-ignored). Start from the template:

```cmd
copy .env.example .env
```

Without `APP_DATABASE_URL`, the API answers only `/health`. With it set, this
runs the API, the worker, the mock issuers and a mock shop together:

```cmd
pnpm demo
```

To build the MCP server as one file for Claude Desktop
(`apps/mcp/dist/ase-mcp.js`):

```cmd
pnpm --filter @ase/mcp build
```

## Folder map

```text
apps/
  api/          Hono REST API under /v1, plus /mcp and OAuth for agents
  worker/       the job loop for local runs, and the chaos tests
  mcp/          MCP server: six tools for agents, over the REST API
  web/          Next.js public site and web app for owners and their teams
  console/      Next.js operations console for the people who run Àṣẹ
packages/
  domain/       pure business rules: no I/O, imports nothing internal
  application/  use cases and ports; imports domain only
  adapters/     issuers, transfers, bills, FX, Claude, Gemini, database; imports
                application and domain only
  contracts/    Zod wire schemas; imports nothing internal
  db/           migration runner, and the schema and row-level security tests
  ui/           design tokens (colours, font names)
  config/       shared tsconfig, ESLint and Vitest presets
db/migrations/  SQL migrations
db/ops/         scheduled database jobs, applied by hand
docs/
  blueprint.md  product and technical blueprint
  adr/          architecture decision records
  build-log/    one page per unit: what was built and what it taught
```

Dependencies point inward: `apps -> adapters -> application -> domain`. ESLint
enforces it, and `packages/config/src/boundaries.test.ts` proves the
enforcement works.

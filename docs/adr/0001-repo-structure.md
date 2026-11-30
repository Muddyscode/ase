# ADR 0001: Repository structure (Unit 1, repo skeleton)

- Status: Accepted (2026-11-30, revision 4: tooling changes found while building,
  sections 2.3, 2.7 and 3)
- Date: 2026-11-29, revised 2026-11-30
- Unit: 1 (repo skeleton)
- Deciders: Muddyscode (final say), Claude (proposal)

## 1. Context

Àṣẹ (`ase` in code) is an agent spend layer. Later units will hold money logic,
a double-entry ledger, card issuing and an LLM intent check. Unit 1 builds none
of that. It builds the empty house those things will live in: folders, tooling,
rules that stop the architecture from rotting, and CI that proves it all works.

The skeleton has to do three jobs:

1. Make the clean-architecture rule (dependencies point inward) impossible to
   break by accident, from day one.
2. Run comfortably on a 4 GB RAM, slow-CPU Windows laptop with no Docker.
3. Be boring and standard, so every later unit spends its effort on Àṣẹ itself,
   not on tooling.

### A problem found while reading

`docs/blueprint.md` in the repo is currently a copy of the Unit 1 brief, not the
full blueprint (PRD, domain model, schema, API, design language, implementation
plan). Unit 1 is fully specified by the brief, so this ADR can proceed. But
`CLAUDE.md` points at the blueprint's "Implementation plan" and "Design
language" sections, and those do not exist yet. See Open question Q1.

Revision 3 note: the real blueprint is now in `docs/blueprint.md`. Q1 is
closed. I re-checked this ADR against it: the layer table in blueprint
section 4 matches section 2.2 here, including `contracts` importing nothing
internal (A12).

## 2. Decision

### 2.1 Shape of the repo

```text
ase/
  apps/
    api/            Hono REST API. GET /health -> { ok: true }
    worker/         placeholder entry (exports a start function, does nothing)
    mcp/            placeholder entry (no MCP SDK yet)
    web/            Next.js App Router, one page rendering "àṣẹ"
  packages/
    domain/         pure TypeScript, no I/O, imports nothing internal
    application/    imports @ase/domain only
    adapters/       imports @ase/application and @ase/domain only
    contracts/      Zod schemas, imports nothing internal
    ui/             tokens.ts (colours and font names), imports nothing internal
    config/         shared tsconfig, ESLint and Vitest presets
  db/migrations/    empty, README explains the future convention
  docs/
    blueprint.md
    adr/            this file lives here
    build-log/      unit-01.md at the end of the unit
  .github/workflows/ci.yml
```

Every package is named `@ase/<folder>` (for example `@ase/domain`,
`@ase/api`).

### 2.2 The dependency rule, drawn

```mermaid
flowchart LR
  apps["apps/* (api, worker, mcp, web)"] --> adapters
  apps --> application
  apps --> domain
  apps --> contracts
  apps --> ui
  adapters --> application
  adapters --> domain
  application --> domain
```

Arrows mean "is allowed to import". Anything not drawn is forbidden. In words:

| Package       | May import (internal)    |
| ------------- | ------------------------ |
| `domain`      | nothing                  |
| `application` | `domain`                 |
| `adapters`    | `application`, `domain`  |
| `contracts`   | nothing (assumption A12) |
| `ui`          | nothing                  |
| `config`      | nothing (tooling only)   |
| `apps/*`      | anything above           |

### 2.3 How the rule is enforced (two locks, not one)

**Lock 1, pnpm.** pnpm does not hoist packages into a flat `node_modules`. A
package can only import a workspace package it lists in its own
`package.json`. So if `domain` lists no `@ase/*` dependencies, importing
`@ase/adapters` from it fails to resolve. This is structural and free.

**Lock 2, ESLint `no-restricted-imports`.** Each layer's ESLint config forbids
the imports it must not make, by package name (`@ase/adapters`) and by sneaky
relative path (`../../adapters/...`). This catches the mistake even when
someone adds the dependency to `package.json` to "make it work".

**Proof the lock works.** `packages/config` gets a Vitest test that runs ESLint
through its Node API on small fixture files that break the rule (for example
`domain` importing `@ase/application`) and asserts ESLint reports an error. It
also lints one legal fixture and asserts zero errors, so the rule is not just
"block everything". This runs in CI on every push, so if someone weakens the
rule, CI goes red.

Revision 4: the first lint run showed the rule also blocked each package's own
`eslint.config.js` and `vitest.config.js` from importing the shared presets
in `@ase/config`. Tool config files (`*.config.js`, `*.config.mjs`,
`*.config.ts`) may now import `@ase/config`; source files still may not. Both
sides of that exception are in the fixture test.

Known gap: `no-restricted-imports` does not see dynamic `import("...")`. Lock 1
(pnpm resolution) still blocks an undeclared `@ase/*` package there.

Why not `eslint-plugin-boundaries`: it is more expressive (it understands
element types and can draw the rule as a matrix), but it needs an import
resolver plugin, adds dependencies and parse time on a slow CPU, and its flat
config plus Windows path handling is something I would have to verify rather
than trust. With six packages and a simple rule, the built-in rule is enough.
If the layers get more complex later we can switch, and this ADR can be
superseded. **Decided 2026-11-30: built-in `no-restricted-imports`.**

### 2.4 TypeScript

- One base `tsconfig.base.json` in `packages/config` with `strict: true`,
  `noUncheckedIndexedAccess: true`, plus `exactOptionalPropertyTypes`,
  `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`
  and `isolatedModules`. (The extra flags are stricter than the brief asks;
  see A8.)
- `module: "ESNext"` and `moduleResolution: "Bundler"`. Every package is ESM
  (`"type": "module"`).
- **Internal packages are not built.** Each `@ase/*` library points its
  `exports` straight at its `.ts` source. Apps compile or bundle that source
  themselves (`tsx` for the Node apps, Next.js for web). This removes a whole
  build step per package, which matters on a slow CPU, and means "go to
  definition" lands in real source. The cost is that a production build of
  the Node apps has to bundle internal packages; that is a later unit's
  decision (A10).
- **One compiler: TypeScript 6.0.3** (decided 2026-11-30). ESLint (through
  typescript-eslint), Next.js, your editor and `typecheck` all use it.
- `typecheck` in each package is `tsc --noEmit -p .`.
- We move to TypeScript 7 once typescript-eslint and Next.js both support it
  (see section 3).

### 2.5 Lint and format

- ESLint 10 flat config, `typescript-eslint` recommended (type-aware rules off
  in Unit 1 to keep lint fast; see A9), `no-restricted-imports` per layer as
  above, and a rule banning `any` without a disable comment explaining why
  (`@typescript-eslint/no-explicit-any`).
- Each package has a tiny `eslint.config.js` that imports a preset from
  `@ase/config`, so the rules live in one place.
- Prettier at the root, one config. Formatting is checked in CI with
  `prettier --check` (one extra CI step; see A13).
- `.gitattributes` with `* text=auto eol=lf` so Windows CRLF line endings do
  not fight Prettier. Git already warned about CRLF on `docs/blueprint.md`.

### 2.6 Tests

- Vitest in every package, with a shared preset in `@ase/config`.
- Real tests in Unit 1:
  - `domain`: `assertNever` (throws on an impossible value, and the compiler
    rejects a non-exhaustive switch). No Money logic; that is Unit 2.
  - `api`: `GET /health` returns `200` and `{ ok: true }`, using Hono's
    `app.request()` so no port is opened.
  - `config`: the boundary fixture tests from 2.3.
- Packages with nothing to test yet run Vitest with `--passWithNoTests`, so the
  pipeline shape is in place without fake tests.

### 2.7 Turborepo tasks

`turbo.json` defines `typecheck`, `lint` and `test`. None of them needs another
package to be built first (source is consumed directly), so they all run in
parallel across packages and are cached locally in `.turbo/`. A second run with
no changes should be close to instant. Concurrency is capped (A15) so 4 GB of
RAM is not flooded by ten Node processes at once.

Revision 4: each task depends on a `transit` task that itself depends on
`^transit` (Turborepo's documented "transit node" pattern). Measured: with no
`dependsOn` at all, changing a file in `domain` left `application#test` with
the same cache hash, so Turborepo would have replayed a stale pass. With
`^test`-style chaining the hash is right but each package waits for its
dependencies' tests to finish first. The transit node gives the correct hash
(verified: the hash changed when `domain` changed) without that waiting.

Root scripts: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm check` (all
three), `pnpm format`, `pnpm format:check`, `pnpm dev:api`, `pnpm dev:web`.
There is deliberately no "run every dev server" script (one dev server at a
time, per `CLAUDE.md`).

### 2.8 Apps

- `api`: Hono on `@hono/node-server`. `src/app.ts` builds and exports the app;
  `src/server.ts` starts it on `PORT` (default 3001). Splitting the two lets
  tests call the app without a network port.
- `worker`, `mcp`: one `src/index.ts` each, exporting a `start()` that logs a
  line. No queue, no MCP SDK.
- `web`: Next.js App Router, `app/layout.tsx` and `app/page.tsx` rendering
  `àṣẹ`. No fonts loaded, no styling beyond reading the tokens, no Tailwind.

### 2.9 Secrets and environment

- `.env.example` holds names and placeholders only. The Supabase URL
  `https://idekuqyudgoszffuytyt.supabase.co` appears there as a placeholder
  value, as the brief says. Key fields stay empty.
- `.gitignore` covers `.env` and `.env.*` (but keeps `.env.example`),
  `node_modules`, `.turbo`, `.next`, `dist`, `coverage`, logs, OS and editor
  junk, and `*.pem` / `*.key` files.

### 2.10 CI (GitHub Actions)

One workflow, on push to `main` and on pull requests:

1. `actions/checkout`
2. `pnpm/action-setup` (version read from `packageManager` in `package.json`)
3. `actions/setup-node` with `node-version-file: .nvmrc` and `cache: pnpm`
4. `pnpm install --frozen-lockfile`
5. `pnpm format:check`
6. `pnpm turbo run typecheck lint test`

Least-privilege `permissions: contents: read`, and a `concurrency` group so a
new push cancels the old run on the same branch.

## 3. Tools and versions

Versions are the current stable releases checked with `npm view` on
2026-11-29. Exact versions are pinned in the lockfile; `package.json` uses
caret ranges.

| Tool                | Version I will use         | Why this one                                      |
| ------------------- | -------------------------- | ------------------------------------------------- |
| Node                | 24 LTS (24.20.0)           | Active LTS; Node 20 is end of life (A1)           |
| pnpm                | 12.14.0                    | The version already on your machine (A2)          |
| Turborepo (`turbo`) | 2.11.x                     | Latest stable                                     |
| TypeScript          | 6.0.3                      | What typescript-eslint and Next.js can use        |
| ESLint              | 10.x                       | Latest; flat config is the only format            |
| typescript-eslint   | 8.74.x                     | Latest; supports ESLint 10                        |
| Prettier            | 3.10.x                     | Latest stable                                     |
| Vitest              | 4.1.x (not 5)              | Revision 4: see "Smart App Control" below         |
| Vite (via Vitest)   | 7.3.x, pinned              | esbuild + Rollup; avoids rolldown                 |
| Rollup (via Vite)   | `@rollup/wasm-node` 4.68.8 | Pure WebAssembly; no native binary                |
| Hono                | 4.13.x                     | Latest stable                                     |
| `@hono/node-server` | 2.1.x                      | Runs Hono on Node                                 |
| `tsx`               | 4.23.x                     | Runs TypeScript directly for `api` dev            |
| Next.js             | 16.4.x                     | Latest stable; App Router                         |
| React / React DOM   | 19.3.x                     | What Next 16 expects                              |
| Zod                 | 4.6.x                      | Latest stable                                     |
| `@types/node`       | matched to Node 24         | Types should describe the runtime we actually use |

**What it takes to run TypeScript 7 (investigated 2026-11-30).**

What I checked on the npm registry:

- `typescript@7.0.2` is the compiler rewritten in Go. Its main entry point
  exports only a version string plus `unstable/*` APIs. The classic
  JavaScript API (`ts.createProgram` and friends) is not there.
- `typescript-eslint` needs that classic API. Its latest (8.74.0) and its
  newest canary (8.74.1-alpha.7) both declare `typescript >=4.8.4 <6.1.0`.
  No release supports 7 yet.
- Next.js also loads TypeScript through the classic API.
- The old preview package `@typescript/native-preview` (binary `tsgo`) stopped
  publishing in July 2026, so it is not a good route.
- TypeScript 7 ships one native binary per platform. pnpm should install only
  the Windows x64 one here (about 28 MB unpacked) and the Linux x64 one in
  CI. TypeScript 6.0.3 is about 24 MB.

So TypeScript 7 cannot be "the" TypeScript of the repo today. Running it as
a second, typecheck-only compiler under an alias was considered and
rejected on 2026-11-30: two compilers is more moving parts than Unit 1
needs, and simplicity wins.

**Decision: TypeScript 6.0.3 only. We move to TypeScript 7 once both
typescript-eslint and Next.js support it.** To keep that move cheap, the
shared tsconfig uses no option that TypeScript 6.0 deprecates (6.0 was the
bridge release; what it warns about, 7 removes).

**Smart App Control (revision 4, found while building).** Windows Smart App
Control is on and enforcing on the development laptop (registry
`VerifiedAndReputablePolicyState = 1`). It blocked rolldown's unsigned native
binary with "An Application Control policy has blocked this file", sometimes
and not other times, which first looked like an environment problem. Vitest 5
runs on Vite 8, which is built on rolldown. rolldown's WebAssembly fallback
loads, but cannot read Windows paths, so it cannot resolve the files it must
test. Turning Smart App Control off is not an option I take: it is a security
protection, and Windows cannot turn it back on without a reinstall. Instead:

- Vitest 4.1 (still maintained) with Vite pinned to 7.x, which transforms with
  esbuild (its executable has loaded every time so far);
- Rollup swapped for `@rollup/wasm-node`, its official pure-WebAssembly build,
  through a pnpm override, so no native Rollup binary is loaded locally or in
  CI;
- pinned to a version old enough for pnpm 12's minimum-release-age
  supply-chain rule, rather than adding an exception to that rule (pnpm added
  one automatically when 4.69.1, published the same day, was first chosen).

Revisit when rolldown's Windows binaries are signed or reputable. Risk to
watch: esbuild and Next's SWC compiler are also native binaries; if Smart App
Control ever blocks them, `esbuild-wasm` and Next's WebAssembly SWC are the
equivalent escape hatches.

**Build scripts.** pnpm 12 refuses to run dependencies' install scripts unless
they are approved in `pnpm-workspace.yaml` under `allowBuilds`. Only `esbuild`
is approved.

**How sure I am.** ESLint 10, Vitest 5, Next 16.4, TypeScript 7 and pnpm 12
are newer than most of what I learned from. I checked versions, peer
dependencies and Node engine ranges directly on the npm registry today. I have
not yet confirmed every config option's exact name in those majors; I will
check each one against its docs during the Engineer step rather than assume.

Already on your machine: Node 24.20.0, npm 11.19.0, git 2.47.1, corepack
0.35.0, and a global pnpm 12.14.0 (installed through npm, not corepack). No
global installs are needed for this unit.

## 4. Assumptions (every one, explicitly)

Environment

- **A1.** Node 24 LTS, not Node 20. Node 20 reached end of life on
  2026-04-30, so it no longer gets security fixes. `.nvmrc` says `24` and
  `engines.node` says `>=24`. You already run 24.20.0.
- **A2. pnpm, not npm, and no `corepack enable`** (decided 2026-11-30).
  - pnpm is the right tool here. The brief asks for pnpm workspaces; pnpm's
    strict `node_modules` is Lock 1 of the dependency rule (npm workspaces
    hoist everything into one flat folder, so any package could import
    anything); and pnpm keeps one copy of each package version on disk and
    hard-links it, which matters on a 128 GB SSD.
  - Corepack is not needed. Its only job is to fetch the right pnpm version,
    and you already have pnpm 12.14.0 installed through npm. Running
    `corepack enable` would add a second set of `pnpm` shims in the Node
    folder that could shadow the one you have. Also, Node 25 and later no
    longer bundle Corepack, so not depending on it is the more future-proof
    choice.
  - The root `packageManager` field pins `pnpm@12.14.0`. The CI action reads
    it. Recent pnpm versions also read it and warn or switch when the
    running version differs; I will confirm pnpm 12's exact behaviour in its
    docs during the Engineer step.
- **A3.** Commands for you are written in cmd syntax. `package.json` scripts
  use only cross-platform commands (no `rm -rf`, no `VAR=x cmd`).
- **A4.** The commit identity in this repo is `Muddyscode` /
  `192633238+Muddyscode@users.noreply.github.com` (the GitHub noreply
  address, looked up with `gh api user`), set in local git config only. The
  repo is public, so the personal email stays out of new commits. The first
  commit (`first steps`) keeps its old email; history is not rewritten.
- **A4b.** Before every push: `gh auth switch --user Muddyscode`,
  `gh auth status`, `gh auth setup-git`. At session end gh goes back to
  `usesoulstay`.

Scope and process

- **A5.** `docs/blueprint.md` (currently the brief) and `CLAUDE.md` (currently
  untracked) are committed as they are, in a first `chore:` commit, without me
  editing them.
- **A6.** Commits go directly to `main`, as the brief says ("Push to main"),
  not through a pull request. CLAUDE.md's general guidance prefers branches;
  the brief is specific, so the brief wins.
- **A7.** No database, no Supabase client, no migrations tool in Unit 1.
  `db/migrations/` gets only a README.

Code and tooling

- **A8.** The extra strict TypeScript flags listed in 2.4 are on from day one.
  It is much cheaper to start strict than to tighten later.
- **A9.** ESLint type-aware rules (the ones that need the type checker, like
  `no-floating-promises`) are off in Unit 1 for speed. I propose turning them
  on in Unit 2 when real async code and money logic arrive, because they are
  exactly the rules that catch money bugs.
- **A10.** Internal packages ship TypeScript source with no build step.
  Production bundling of `api`, `worker` and `mcp` is decided when they are
  first deployed.
- **A11.** `packages/ui/tokens.ts` sits at the package root, exactly as the
  brief names it, rather than under `src/` like the other packages.
- **A12.** `contracts` (Zod schemas) imports nothing internal, including
  `domain`. Contracts describe the wire format; domain describes the
  business. Apps map between them. If you want contracts to reuse domain
  types, that changes the rule table in 2.2.
- **A13.** CI also runs `prettier --check`. The brief lists install,
  typecheck, lint, test; this adds one step.
- **A14.** Next.js is installed and type-checked, but CI does not run
  `next build` in Unit 1. A Next build is the single heaviest task in the
  repo and proves little for a one-line page. It joins CI when the web app
  has real content.
- **A15.** Turbo runs with `--concurrency=2` locally (set in a root script),
  default in CI. Two parallel Node processes is my estimate of what 4 GB can
  take comfortably; the Optimizer step will measure and adjust.
- **A16.** Turbo cache is local only. No Vercel remote cache, no account
  linking.
- **A17.** The `web` app does not load Instrument Serif, Geist Sans or Geist
  Mono yet. Their names live in `tokens.ts` only. Loading fonts is UI work
  for a later unit.
- **A18.** CI runs on `ubuntu-latest` only. Windows-specific breakage is caught
  by you running the same commands locally.

## 5. Consequences

Good

- The inward dependency rule is enforced twice (pnpm and ESLint) and its
  enforcement is itself tested.
- No package build step: faster checks, simpler mental model.
- Every later unit starts from a green, cached pipeline.

Costs and risks

- Next.js plus its native compiler binary is the largest install in the repo
  (the Optimizer will measure it). It is required by the brief.
- `no-restricted-imports` relies on patterns. A creative relative path could
  slip past ESLint, but pnpm's resolution still blocks it unless the
  dependency is also added, and adding it shows up in review.
- Consuming source directly means a future production build must bundle
  internal packages. Known and deferred (A10).

## 6. Open questions for you

All closed on 2026-11-30:

| Question         | Decision                                                    |
| ---------------- | ----------------------------------------------------------- |
| Q1 Blueprint     | Real blueprint now in `docs/blueprint.md`                   |
| Q2 Boundary tool | Built-in `no-restricted-imports`                            |
| Q3 Commit email  | GitHub noreply address, local config only (A4)              |
| Q4 Node / pnpm   | Node 24, pnpm 12.14.0, no `corepack enable` (A2)            |
| Q5 TypeScript    | 6.0.3 only; move to 7 when typescript-eslint and Next do    |
| Pushing          | Straight to `main` (A6), gh on Muddyscode only for the push |

## 7. What I will not do in Unit 1

Money, ledger, mandates, idempotency, issuers, the LLM intent check, a
database, auth, fonts, styling, deployment. All later units.

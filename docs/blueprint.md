# Àṣẹ — Claude Code brief (Unit 1: repo skeleton)

You are working on **Àṣẹ** (written `ase` in code), an agent spend layer: businesses give AI agents authority to spend (a mandate). Àṣẹ checks each purchase's intent, converts naira to dollars, issues a single-use card on the healthiest issuer, and seals an auditable receipt. Nigerian startups and agencies are the first users.

The full blueprint is in `docs/blueprint.md` (PRD, domain model, architecture, schema, API, design language, plan). Read it fully before doing anything. It is the source of truth; if this brief and the blueprint disagree, stop and ask me.

---

## 0. GitHub account switching (mandatory, do not skip)

This repo belongs to my **Muddyscode** GitHub account. My default `gh` account is **usesoulstay**, which must never be used for this repo.

**At the very start of the session, before any git or gh command:**

```cmd
gh auth status
gh auth switch --user Muddyscode
gh auth status
```

- Confirm `Muddyscode` is the active account. If it isn't logged in at all, stop and tell me to run `gh auth login`. Don't try to log in for me.
- Run `gh auth setup-git` so git uses the active gh account for pushes.
- In this repo only, set the commit identity (local config, never `--global`). Ask me which email to use for Muddyscode commits if you don't know it:

```cmd
git config user.name "Muddyscode"
git config user.email "<Muddyscode email I give you>"
```

**At the very end of the session (including when you stop early, hit an error, or I end the session):**

```cmd
gh auth switch --user usesoulstay
gh auth status
```

Confirm `usesoulstay` is active again, and say so in your final message. Never push anything from this repo while `usesoulstay` is active.

---

## 1. My environment (respect it)

- Windows 11, **cmd** (not PowerShell, not bash). Give every command in cmd syntax.
- **4 GB RAM, slow Celeron CPU, 128 GB SSD.** No Docker. Never run more than one dev server at a time. Prefer light tools.
- VS Code + Claude Code.
- Node 20 LTS or newer, pnpm via `corepack enable`. Check versions first and tell me if anything is missing; don't install global tools without asking.
- Repo: `https://github.com/Muddyscode/ase.git` (empty, public).
- Supabase dev project URL: `https://idekuqyudgoszffuytyt.supabase.co`. Put it only in `.env.example` as a placeholder value. Keys never go in the repo.

---

## 2. How we work (four roles, every unit)

Work through these roles in order, and label each section of your output with the role name.

1. **Architect.** Before writing code, write `docs/adr/0001-repo-structure.md`: what you'll build, why, the tools and versions, and **every assumption you are making, listed explicitly**. Then **stop and wait for my approval.** I make the final architectural decisions.
2. **Engineer.** Build only Unit 1. Small, readable commits with clear messages.
3. **Reviewer.** Review your own work as a strict senior engineer: correctness, security (secrets, `.gitignore`), architectural smells, anything that will hurt later. List findings by severity and fix the real ones.
4. **Optimizer.** Check install size, task speed and caching on my weak laptop. Report what you measured and change only what the numbers justify.

Rules throughout:
- **Don't guess.** If you aren't sure how a tool behaves, check its docs or say how sure you are.
- No emojis anywhere: code, comments, commits or docs.
- Don't build anything beyond Unit 1.

---

## 3. Unit 1 scope: the repo skeleton

**Done when** `pnpm install`, `pnpm turbo run typecheck lint test` pass locally and on GitHub Actions, and the structure below exists.

### Structure

```text
ase/
  apps/
    api/          Hono REST API (placeholder: GET /health returns { ok: true })
    worker/       placeholder entry
    mcp/          placeholder entry
    web/          Next.js App Router placeholder (one page that renders "àṣẹ")
  packages/
    domain/       pure TypeScript, no I/O, no dependencies on other packages
    application/  depends on domain only
    adapters/     depends on application (and domain types)
    contracts/    Zod schemas
    ui/           design tokens only for now
    config/       shared tsconfig, eslint, vitest presets
  db/migrations/  empty, with a README
  docs/
    blueprint.md  (I'll add this)
    adr/
    build-log/
```

### Requirements

- pnpm workspaces + Turborepo; package names scoped `@ase/*`.
- TypeScript `strict: true` plus `noUncheckedIndexedAccess` in a shared base tsconfig.
- ESLint (flat config) + Prettier.
- **Enforced dependency direction.** Use a lint rule (e.g. `eslint-plugin-boundaries` or `no-restricted-imports`) so that:
  - `domain` imports nothing internal;
  - `application` imports only `domain`;
  - `adapters` imports only `application` and `domain`;
  - only `apps/*` may import adapters.

  Add one deliberately failing fixture test, or a documented manual check, proving the rule catches a violation.
- Vitest in every package, with one real test in `domain`: a tiny `assertNever` or `Money` placeholder test. Don't build the Money logic yet; that's Unit 2.
- `packages/ui/tokens.ts` with the blueprint's colour tokens: Adire indigo `#0D1230`, Night indigo `#161D45`, Bone `#EEE7D8`, Ash `#8B91AB`, Seal vermilion `#D7391F`, Brass `#B98A3E`, Settled green `#5E9C76`. Add the font names: Instrument Serif, Geist Sans, Geist Mono.
- `.env.example` (no secrets), a thorough `.gitignore`, `.nvmrc` or an `engines` field.
- GitHub Actions workflow: install (with pnpm cache) → typecheck → lint → test, on push and PR.
- `README.md`: one-paragraph pitch, the stack, how to run it on Windows cmd, and the folder map.
- `docs/build-log/unit-01.md`: what was built, what I should learn from it (plain English, short), and one sentence I could post publicly about this milestone.

### Finish

1. Push to `main` on `Muddyscode/ase` and confirm CI is green (`gh run list` / `gh run watch`).
2. Give me a short **report**:
   - what was built;
   - every assumption you made;
   - Reviewer findings and what you fixed;
   - Optimizer measurements;
   - the exact commands I should run myself to learn the setup.
3. **Switch gh back to `usesoulstay`** (section 0) and confirm it in the report's last line.

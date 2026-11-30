# Unit 1: repo skeleton

## What was built

- A pnpm + Turborepo monorepo with ten packages, all named `@ase/*`:
  - apps: `api` (Hono, `GET /health` returns `{ ok: true }`), `worker`, `mcp`,
    `web` (Next.js page rendering "àṣẹ" on Adire indigo);
  - packages: `domain`, `application`, `adapters`, `contracts` (Zod),
    `ui` (colour and font tokens), `config` (shared presets).
- Strict TypeScript 6.0.3 from one shared base config.
- ESLint 10 (flat config) and Prettier 3.
- The clean-architecture rule, enforced twice:
  - pnpm only lets a package import what it declares;
  - ESLint `no-restricted-imports` per layer, including relative-path escapes
    and Node built-ins in `domain`.
- A test that proves the rule works: it runs real ESLint over 15 code
  snippets that break the rule and 6 that follow it, plus the tool-config
  exception. Weaken the rule and CI goes red.
- Vitest in every package. Real tests: `assertNever` (domain), `/health`
  (api), the boundary rule (config).
- GitHub Actions: install, `prettier --check`, then typecheck, lint and test.
- `README.md`, `.env.example` with placeholders only, a thorough `.gitignore`,
  `.gitattributes` forcing LF line endings, `.nvmrc` (Node 24).

## What went wrong, and what it taught

1. **Windows blocked a tool.** Smart App Control (on, enforcing) refused to
   load rolldown's unsigned native binary, the engine inside Vitest 5. It
   looked random: the same command passed, then failed. The real message
   only appeared when I loaded the file by hand: "An Application Control
   policy has blocked this file." I first blamed environment variables and
   was wrong. **Lesson: when something flakes, find the real error message
   before theorising.** The fix was Vitest 4 on Vite 7 with Rollup's
   WebAssembly build. I did not turn Smart App Control off; that is a
   security decision, not a tooling one.
2. **The architecture rule caught its own config files.** Every package's
   `eslint.config.js` imports the shared preset from `@ase/config`, and the
   rule said "nothing internal". A narrow exception now lets tool config files
   (and only those) import `@ase/config`, and the test covers both sides.
   **Lesson: a rule is only finished once you have watched it fail and pass
   on real code.**
3. **Caching can lie.** Without the right `dependsOn`, Turborepo did not
   notice that a change in `domain` affects `application`, so it would have
   replayed an old pass. I measured the cache hash before and after a change
   to prove it, then used Turborepo's "transit node" pattern. **Lesson: a
   fast build that is wrong is worse than a slow one.**
4. **The supply chain has guards now.** pnpm 12 refuses dependency install
   scripts unless approved (only esbuild is), and refuses packages published
   too recently. When pnpm quietly added an exception for a package published
   that morning, I pinned an older version instead of keeping the exception.

## Numbers

- Cold install: 53 min (network bound, pnpm reported 33 KiB/s downloads).
  Warm reinstall: 28 s.
- `node_modules`: 470 MB, 176 packages. Next.js and its compiler are 289 MB
  of that.
- Full check, nothing cached: 2 min 50 s for 30 tasks at concurrency 2,
  3 min 16 s at concurrency 3. More parallelism is slower on this laptop, so
  the scripts stay at 2.
- Full check, everything cached: 1.9 s of Turborepo work (10 s including pnpm
  start-up).

## One line to post

Day one of building Àṣẹ: the empty house is up, and the architecture rule
already has a test that fails if anyone tries to cheat it.

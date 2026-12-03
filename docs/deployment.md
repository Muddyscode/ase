# Deployment

Both apps deploy to Vercel from `main`. Every push to `main` builds them;
pushes to other branches build preview deployments.

| Vercel project | Root directory | Framework | Entry                    |
| -------------- | -------------- | --------- | ------------------------ |
| `ase-web`      | `apps/web`     | Next.js   | `app/` routes            |
| `ase-api`      | `apps/api`     | Hono      | `src/index.ts` (default) |

Settings applied to both projects:

- Node.js 24.x, to match `engines.node`.
- Install command `npx -y pnpm@12.14.0 install --frozen-lockfile`, because
  Vercel's built-in pnpm may be older than the version in `packageManager`.
  `--frozen-lockfile` fails the build if the lockfile is out of date instead
  of quietly changing it.
- "Include source files outside the root directory" on, so workspace
  packages such as `@ase/contracts` and `@ase/ui` are available to the build.

`apps/api/src/server.ts` is for local development only (`pnpm dev:api`).
On Vercel the default export in `src/index.ts` runs as a Vercel Function.

No environment variables or secrets are set yet. When they arrive (Unit 4
onwards), they go in the Vercel project settings, never in the repository.

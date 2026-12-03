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

`apps/api/src/dev-server.ts` is for local development only (`pnpm dev:api`).
On Vercel the default export in `src/index.ts` runs as a Vercel Function.

Vercel finds the entry by file name (`app`, `index`, `server` and others),
and it picked `src/app.ts` first. That file exports a factory, not an app,
so every request crashed. The fix was to rename the factory file to
`create-app.ts` and the local server to `dev-server.ts`, leaving
`src/index.ts` as the only file name Vercel recognises. Keep it that way:
do not add `app.ts`, `server.ts` or `main.ts` under `apps/api/src`.

No environment variables or secrets are set yet. When they arrive (Unit 4
onwards), they go in the Vercel project settings, never in the repository.

Relative imports in `apps/api/src` carry a `.js` extension
(`import { createApp } from "./create-app.js"`), even though the file is
`.ts`. Vercel compiles each file to JavaScript without bundling, and Node's
ES module loader never guesses an extension. TypeScript maps `.js` back to
the `.ts` file when type checking.

Open question for Unit 5: once the API imports workspace packages such as
`@ase/domain`, which export TypeScript source, an unbundled function may not
be able to load them. The likely answer is a build step that bundles the API
into one file. It will be decided in that unit's ADR, not here.

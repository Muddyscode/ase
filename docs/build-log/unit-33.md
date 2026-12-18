# Unit 33: The console app (ADR 0018; screens 12, 32 to 38, 56, 57)

## What was built

`apps/console` is its own Next.js app, meant for its own address (for
example `console.ase...`), separate from the web app. It runs on port 3100
in development.

- **Sign-in (32, 33).** An email link (Supabase `signInWithOtp`, with
  `shouldCreateUser: false`), then a six-digit authenticator code. The app
  asks `GET /v1/account` whether the person is an operator before anything
  else; anyone who is not gets the generic Not found page (12), so the
  console never shows that it exists. An operator with no authenticator is
  shown a QR code and the secret to type in by hand. A correct code raises
  the Supabase session to aal2, then `POST /v1/console/sessions` opens a
  console session whose id is kept in an httpOnly, SameSite=strict cookie
  for at most 8 hours.
- **Overview (34), sandbox requests (35), people and sandboxes (36),
  Claude and limits (37), key requests (56), workspaces (57), action log
  (38).** All read and write through `/v1/console/*` with the console
  session header. Lists that page use an "Older" link.
- **Ending.** Sign out ends the console session at the API, signs out of
  Supabase on this device and clears the cookie. When the API says the
  console session has ended (idle 30 minutes or 8 hours), the app clears
  the cookie and returns to sign-in with a line saying so.
- **Safety.** Every page sends `X-Frame-Options: DENY`,
  `frame-ancestors 'none'`, `no-referrer`, `noindex` and `no-store`;
  `robots.txt` disallows everything. Remove asks for a second press within
  4 seconds instead of a dialog. No emojis; SVG line icons only.

## Decisions to check (architectural assumptions)

1. **One Supabase project for both apps.** Operators sign in with the same
   Supabase account they use on the web app, but the console keeps its own
   cookies on its own host, so being signed in on one does not sign you in
   on the other.
2. **The code is asked at every new console session,** not only the first
   time. An aal2 Supabase session alone is not enough to open the console.
3. **Only operators can enrol an authenticator,** because the operator
   check runs before setup. Supabase gives no recovery codes: an operator
   who loses their phone needs someone with dashboard access to remove the
   factor in Supabase (Authentication, Users) before setting up again.
4. **TOTP must be on in Supabase.** Supabase's docs say it is on by
   default; ase-dev's setting has not been checked.
5. **New settings for the console's own deployment:** `SUPABASE_URL`,
   `SUPABASE_PUBLISHABLE_KEY`, `ASE_API_URL` and `ASE_CONSOLE_URL` (server
   only; no `NEXT_PUBLIC_` names). `ASE_CONSOLE_URL/auth/callback` must be
   added to Supabase's redirect allow list, and the console needs a new
   Vercel project for its own address.
6. **Not built yet:** payments (58, which waits on the Figma file and on
   whether the console should show payees and amounts), plans, and the API
   request log. The look follows the plain token layer until the Figma
   file arrives.
7. **`/v1/admin` and `/app/admin` stay** until you say they can go.

## Checks

- `tsc --noEmit`, `eslint .`, `vitest run` (27 tests) and `next build`
  pass for `apps/console`; `pnpm -r typecheck` passes for the repo.

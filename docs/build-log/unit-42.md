# Unit 42: Settings and Plan and invoices (screens 31 and 51)

## What it does

- `/app/settings` shows the workspace (name, who it's for, live or sandbox)
  and the signed-in person (email, role, what they may approve). Owners can
  rename the workspace and, until it is fixed, choose who it's for. Everyone
  can sign out here, and links go to Notifications, Rules and, for owners and
  finance viewers, Plan and invoices.
- `/app/billing` shows the plan that follows from who the workspace is for
  (price a month, fee for each payment that goes through) and the invoices,
  newest first. Each invoice opens in place to show its lines.
- Settings is a new nav item; both pages are in search.

## Files

- `apps/web/app/app/settings/` (`page.tsx`, `SettingsForms.tsx`,
  `actions.ts`, `words.ts`, `words.test.ts`, `settings.css`)
- `apps/web/app/app/billing/page.tsx`
- `apps/web/app/_lib/member-api.ts` (`me`, `patch`, `plan`, `invoices`)
- `apps/web/app/_components/Icons.tsx` (`SettingsIcon`, `InvoiceIcon`)
- `apps/web/app/app/layout.tsx` (nav and search)
- `apps/api/src/test-support/dashboard-e2e-server.ts` (seeds a "Settings
  trial" workspace)
- `apps/web/e2e/settings-billing.spec.ts`

## Assumptions for Michael

1. **Settings is its own nav item**, and the sign-out in the app bar stays.
   Sign-out is on Settings too.
2. **Who the workspace is for can change only while the API allows it**
   (`audienceChangeable`). After that the page says it's fixed and doesn't
   offer the choice.
3. **Invoices open in place.** There's no invoice detail page. Each one has
   "Print or save as PDF" (rule 37), which uses the browser's own print
   dialog and prints only that invoice. No PDF is made on a server.
4. **Paying an invoice in the app waits on Bachs.** The page says invoices
   are settled outside àṣẹ until then.
5. **The plan says failed payments cost nothing**, because an invoice's fees
   are settled payments times the fee.
6. **Only owners and finance viewers see Plan and invoices**, matching the
   API. Others get one line saying so.
7. The test seed adds a third workspace, "Settings trial", so renaming it
   doesn't break the other tests.

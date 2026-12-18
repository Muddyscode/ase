# Unit 39: the app bar (screens 60, 61 and 62)

Built under "build now, check later" (18 Dec), like units 37 and 38: from
ADR 0016's rules and the design system, to be compared with the Figma frames
for screens 60 to 62 once Figma can be read again.

## What it does

Every `/app` page now shares one bar:

- **The agent's state (screen 61).** A chip says "Agent working", "Paused
  until 15:00", "Paused until 08:00 tomorrow" or "Agent paused". Times are
  Lagos times. Owners can press it to open the pause dialog: for 1 hour,
  until 08:00 tomorrow, or until an owner resumes it. When paused, the same
  dialog resumes. Everyone else sees the chip but gets no button (rule 20);
  the API refuses them anyway.
- **Search (screen 62).** Ctrl K (Cmd K on a Mac) or the search button opens
  it. It finds pages, the "Pause the agent" action (owners only) and the 50
  newest payments, grouped in that order. Arrow keys move, Enter opens, Esc
  closes. Payments load the first time search opens.
- **Notifications (screen 60).** A bell with the unread count (9+ past nine)
  opens `/app/notifications`: notices newest first, an unread dot, how long
  ago, a link to the payment when there is one, "Mark all as read", and four
  switches for what reaches you (rule 30). A switch saves at once and flips
  back with the reason if the API refuses.
- The bar wraps on phones: the links take their own row.
- The nav says Home instead of Inbox, since `/app` is a home for set-up
  workspaces (unit 38).

## Files

- `apps/web/app/app/_shell/`: `format.ts` (+12 tests), `actions.ts`,
  `PauseControl.tsx`, `Search.tsx`, `shell.css`.
- `apps/web/app/app/notifications/`: the page, `Preferences.tsx`, its CSS.
- `apps/web/app/app/layout.tsx`: mounts the bar.
- `apps/web/app/_lib/member-api.ts`: pause, resume, notices, preferences, and
  `currentWorkspace()` (the person's workspace and role, once per request).
- `apps/web/e2e/shell.spec.ts`: pause and resume as an owner, no button for
  an approver, Ctrl K to Receipts, the bell, mark all read, a switch that
  stays after a reload. The e2e server now seeds one unread notice.

## Assumptions for Michael

1. **Search filters in the browser.** There is no search endpoint, so search
   looks through the 50 newest payments only. A payment older than that
   won't show. A real search endpoint is a later API unit if you want it.
2. **The chip shows to every role**, and only owners can open the dialog.
   Showing it to everyone means nobody wonders why payments stopped.
3. **Payees, people, rules and settings are not in search yet.** They join
   as their pages are built.
4. **Nothing creates approval or problem notices yet, and nothing sends
   email.** I checked: the only code that writes notices is the database's
   `app.daily_summaries`, and nothing schedules it. So the page and the
   switches work, but the list stays empty in real use until we add:
   - a schedule for the 18:00 Lagos summary (Supabase cron first, per your
     rule on workers);
   - notices when a payment waits for someone, or is blocked or fails;
   - email, which needs a sender you choose.
     That is a decision for you before the final report; I have not added any
     of it. The page's wording doesn't promise email for this reason.
5. **The unread count comes from the layout** on each page load, with one
   notice fetched. It does not update live while a page stays open.

# Unit 31: Clearing old webhook deliveries (ADR 0018, 4.11)

## What was built

Webhook deliveries no longer pile up forever. They are kept 30 days, like
the request log, and then cleared by the same hourly job in the database.

- Migration `0038_prune_webhook_deliveries.sql`:
  - The update guard on `webhook_deliveries` is unchanged. Deletes used to
    be refused outright; now a delete trigger allows one only when the
    delivery is more than 30 days old and can't be sent any more:
    delivered, given up, or pending for an address that was turned off.
    This holds even for the database owner, so a mistaken hand-run delete
    can't remove a delivery an agent is still owed.
  - `app.prune_webhook_deliveries(at)` deletes those rows and returns how
    many. A time in the future can't push the cut-off forward. The app role
    still has no direct delete; it can only run this.
  - `app.prune_old_rows(at)` runs the request-log prune and this one, so
    the next kind of old row joins one schedule instead of adding another.
- `db/ops/prune-request-log.sql` is now `db/ops/prune-old-rows.sql`: one
  pg_cron job, `ase-prune-old-rows`, at 25 minutes past every hour. It also
  removes the old `ase-prune-request-log` job if that was ever applied (it
  wasn't on ase-dev). Nothing runs on Vercel.

## Decisions to check (architectural assumptions)

1. **30 days.** The same as the request log, so the delivery list on
   Developers > Webhooks shows the last 30 days. Longer is one number.
2. **Pending deliveries for a turned-off address are deleted after 30
   days.** They would never be sent; Àṣẹ doesn't turn an address back on.
3. **A payment that reaches the same event again after its delivery was
   cleared would be announced again.** Deliveries are unique per address,
   event and payment, and clearing the row removes that guard. Payment
   statuses only move forward, so I don't expect it, but I haven't proved
   it for every path.
4. **Other tables that grow** (notifications, inbound provider webhooks,
   Claude call records, activity) are not pruned. Some are records you may
   need for disputes or audits, so I left them for you to decide.

## Tests

- db: `prune-webhook-deliveries.test.ts` (9): what goes and what stays,
  pending for a working address kept, a future time ignored, the owner
  refused for recent or still-sendable rows, the app denied a direct
  delete, the update guard still in place, `prune_old_rows` runs both.
- The webhook tests now switch off the new delete rule to reset between
  tests, instead of the update guard.

## Not done here

- Applying 0031 to 0038, `worker-tick.sql` and `prune-old-rows.sql` to
  ase-dev: waits on your yes.

-- Monthly invoices (ADR 0016 rule 37; ADR 0017, 0026).
--
-- On the 1st of each month at 01:00 Lagos time (00:00 UTC), Supabase
-- pg_cron makes last month's invoices with app.make_invoices. Lagos has no
-- daylight saving, so 00:00 UTC is always 01:00 there.
--
-- Not a numbered migration: CI's plain Postgres has no pg_cron. Apply to
-- ase-dev by hand, only after Michael says yes. Safe to run again: it
-- replaces the schedule rather than adding one, and the function makes at
-- most one invoice per workspace and month.
--
-- Invoices start as drafts. Nothing is charged: the billing provider is a
-- placeholder until Bachs is confirmed (rule 38).
--
-- To stop it:
--   select cron.unschedule('ase-monthly-invoices');

select cron.unschedule(jobid) from cron.job where jobname = 'ase-monthly-invoices';

select cron.schedule(
  'ase-monthly-invoices',
  '0 0 1 * *',
  $$select app.make_invoices(
      date_trunc('month', (now() at time zone 'Africa/Lagos') - interval '1 month')::date)$$
);

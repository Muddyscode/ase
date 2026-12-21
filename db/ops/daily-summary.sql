-- The 18:00 Lagos daily summary (ADR 0016 rule 30; ADR 0017, 0025).
--
-- Every day at 17:00 UTC (18:00 in Lagos, which has no daylight saving)
-- Supabase pg_cron writes one notice per person who wants it, in each
-- workspace, live or sandbox (0046), whose agents asked for payments that
-- day. It runs entirely in
-- the database: no API call, nothing on Vercel. Emailing the notices is a
-- later step and needs a sending service you choose.
--
-- Not a numbered migration: CI's plain Postgres has no pg_cron. Apply to
-- ase-dev only, by hand, after migration 0025 is applied there.
--
-- Safe to run again: it replaces the schedule rather than adding one, and
-- the function writes at most one summary per person, workspace and day.
--
-- To stop it:
--   select cron.unschedule('ase-daily-summary');

create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'ase-daily-summary';

select cron.schedule(
  'ase-daily-summary',
  '0 17 * * *',
  $job$ select app.daily_summaries((now() at time zone 'Africa/Lagos')::date) $job$
);

-- To see the last runs:
--   select status, start_time, return_message
--   from cron.job_run_details order by start_time desc limit 5;

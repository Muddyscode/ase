-- Pruning old rows (ADR 0018, sections 4.11 and 5; migrations 0030, 0033,
-- 0038).
--
-- Every hour, at 25 minutes past, Supabase pg_cron runs app.prune_old_rows():
-- request-log rows older than 30 days, per-minute key counters older than an
-- hour, public per-hour counters older than two hours, and finished webhook
-- deliveries older than 30 days. It runs entirely in the database: no API
-- call, nothing on Vercel.
--
-- Not a numbered migration: CI's plain Postgres has no pg_cron. Apply to
-- ase-dev only, by hand, after migration 0038 is applied there.
--
-- Safe to run again: it replaces the schedule rather than adding one, and
-- removes the older request-log-only schedule if it was ever applied.
--
-- To stop it:
--   select cron.unschedule('ase-prune-old-rows');

create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job
where jobname in ('ase-prune-request-log', 'ase-prune-old-rows');

select cron.schedule(
  'ase-prune-old-rows',
  '25 * * * *',
  $job$ select app.prune_old_rows() $job$
);

-- To see the last runs:
--   select status, start_time, return_message
--   from cron.job_run_details where jobid = (select jobid from cron.job
--     where jobname = 'ase-prune-old-rows') order by start_time desc limit 5;

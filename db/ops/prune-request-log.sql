-- Pruning the request log and the per-minute counters (ADR 0018, section 5;
-- migration 0030).
--
-- Every hour, at 25 minutes past, Supabase pg_cron deletes request-log rows
-- older than 30 days and per-minute key counters older than an hour. It runs
-- entirely in the database: no API call, nothing on Vercel.
--
-- Not a numbered migration: CI's plain Postgres has no pg_cron. Apply to
-- ase-dev only, by hand, after migration 0030 is applied there.
--
-- Safe to run again: it replaces the schedule rather than adding one.
--
-- To stop it:
--   select cron.unschedule('ase-prune-request-log');

create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'ase-prune-request-log';

select cron.schedule(
  'ase-prune-request-log',
  '25 * * * *',
  $job$ select app.prune_request_log() $job$
);

-- To see the last runs:
--   select status, start_time, return_message
--   from cron.job_run_details where jobid = (select jobid from cron.job
--     where jobname = 'ase-prune-request-log') order by start_time desc limit 5;

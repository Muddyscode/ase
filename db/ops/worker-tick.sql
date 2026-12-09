-- The hosted worker's heartbeat (ADR 0010, 2.8).
--
-- Every 30 seconds Supabase pg_cron asks pg_net to POST to the API's
-- protected route /internal/worker/tick, which runs one bounded tick:
-- match early webhooks, then claim and run due jobs for at most 25 s.
--
-- Not a numbered migration: CI's plain Postgres has neither pg_cron nor
-- pg_net (ADR 0010, 2.9). Apply to ase-dev only, by hand, and only when
-- all of these are true:
--   1. The API on Vercel has APP_DATABASE_URL (otherwise the route is 503).
--   2. The API has WORKER_TICK_SECRET, at least 32 random characters.
--   3. The same value is in Supabase Vault under the name below:
--        select vault.create_secret('<the secret>', 'worker_tick_secret');
--      Run that line yourself in the SQL editor; never commit the value.
--
-- Safe to run again: it replaces the schedule rather than adding one.
-- Two ticks that overlap cost only a skipped lease: every job is safe to
-- run twice (ADR 0009, 2.10).
--
-- To stop the heartbeat:
--   select cron.unschedule('ase-worker-tick');

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid) from cron.job where jobname = 'ase-worker-tick';

select cron.schedule(
  'ase-worker-tick',
  '30 seconds',
  $tick$
  select net.http_post(
    url := 'https://ase-api.vercel.app/internal/worker/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'worker_tick_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $tick$
);

-- To check it ran (pg_net keeps responses for a while):
--   select status_code, content::text, created
--   from net._http_response order by created desc limit 5;

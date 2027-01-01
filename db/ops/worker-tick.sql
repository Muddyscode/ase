-- The hosted worker's heartbeat (ADR 0010, 2.8; ADR 0014, 2.3).
--
-- Every minute Supabase pg_cron looks for work in the database. Only when
-- there is some does it ask pg_net to POST to the API's protected route
-- /internal/worker/tick, which runs one bounded tick: expire held intents
-- older than 24 hours, match early webhooks, then claim and run due jobs
-- for at most 25 s. When nothing is waiting, the API is not called at all,
-- so an idle sandbox costs the API host nothing.
--
-- "Work" means any of:
--   - an outbox job that is pending and due (run_after has passed);
--   - a webhook that arrived before its intent and is still queued;
--   - an intent held for a person for more than 24 hours (to expire it).
--   - a webhook to an agent that is due to be sent (migration 0036).
--   - a repeating payment with a reminder, a payment or a receipt due
--     (migration 0043; apply this file again only after 0043);
--   - a business with supplier bills to look at (migration 0053; apply this
--     file again only after 0053).
--
-- Not a numbered migration: CI's plain Postgres has neither pg_cron nor
-- pg_net (ADR 0010, 2.9). Apply to ase-dev only, by hand, and only when
-- all of these are true:
--   1. The API has APP_DATABASE_URL (otherwise the route is 503).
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
  '* * * * *',
  $tick$
  do $guard$
  begin
    if exists (select 1 from public.outbox
               where status = 'pending' and run_after <= now())
       or exists (select 1 from public.webhook_events
                  where state = 'queued')
       or exists (select 1 from public.spend_intents
                  where status = 'awaiting_approval'
                    and created_at < now() - interval '24 hours')
       or app.webhooks_due(now())
       or app.paper_reads_due(now())
       or app.repeating_due(now())
       or app.suppliers_due(now())
    then
      perform net.http_post(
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
    end if;
  end
  $guard$;
  $tick$
);

-- To see the schedule run (one row a minute, whether or not it called):
--   select status, start_time, return_message
--   from cron.job_run_details order by start_time desc limit 5;
--
-- To see what the API answered when there was work (pg_net keeps
-- responses for a while):
--   select status_code, left(content::text, 120), created
--   from net._http_response order by created desc limit 5;

-- Clearing old webhook deliveries (unit 31; ADR 0018, 4.11).
--
-- Deliveries are kept 30 days, like the request log, then deleted by the
-- hourly prune job (db/ops/prune-old-rows.sql). Only finished ones go:
-- delivered, given up, or still pending for an address that was turned off
-- (those are never sent). A delivery that may still be sent is never deleted.

-- 1. The guard used to refuse every delete. Updates keep the same rule;
-- deletes are allowed only for rows the prune may remove.
drop trigger webhook_deliveries_guard on public.webhook_deliveries;
create trigger webhook_deliveries_guard before update on public.webhook_deliveries
  for each row execute function app.allow_only_columns('state', 'attempts', 'next_attempt_at',
    'leased_until', 'last_status', 'last_error', 'delivered_at');

create function app.webhook_deliveries_delete_rule() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.created_at >= now() - interval '30 days' then
    raise exception 'a webhook delivery is kept for 30 days' using errcode = 'P0001';
  end if;
  if old.state = 'pending' and exists (select 1 from public.webhook_endpoints e
                                      where e.id = old.endpoint_id and e.disabled_at is null) then
    raise exception 'a webhook delivery that may still be sent is kept' using errcode = 'P0001';
  end if;
  return old;
end
$$;
revoke all on function app.webhook_deliveries_delete_rule() from public;
create trigger webhook_deliveries_delete_rule before delete on public.webhook_deliveries
  for each row execute function app.webhook_deliveries_delete_rule();

-- 2. The prune. Security definer: the app role can't delete deliveries
-- itself, only run this.
create function app.prune_webhook_deliveries(p_at timestamptz default now()) returns integer
language sql security definer set search_path = ''
as $$
  with gone as (
    delete from public.webhook_deliveries d
    where d.created_at < least(p_at, now()) - interval '30 days'
      and (d.state in ('delivered', 'dead')
           or exists (select 1 from public.webhook_endpoints e
                      where e.id = d.endpoint_id and e.disabled_at is not null))
    returning 1
  )
  select count(*)::integer from gone
$$;
revoke all on function app.prune_webhook_deliveries(timestamptz) from public;
grant execute on function app.prune_webhook_deliveries(timestamptz) to ase_app;

-- 3. One entry point for the hourly job, so a new kind of old row joins it
-- here rather than in a new schedule.
create function app.prune_old_rows(p_at timestamptz default now()) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.prune_request_log(p_at);
  perform app.prune_webhook_deliveries(p_at);
end
$$;
revoke all on function app.prune_old_rows(timestamptz) from public;
grant execute on function app.prune_old_rows(timestamptz) to ase_app;

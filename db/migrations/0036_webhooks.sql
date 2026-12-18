-- 0036: webhooks to agents (ADR 0018, Q2 a; ADR 0016 rules 5 and 41).
--
-- An owner, a developer in a sandbox, or a key with webhooks:manage adds
-- an HTTPS address and the events it wants. Every time a payment moves to
-- one of those events, the same transaction queues one delivery per
-- address. The worker sends them, signed with the address's own secret,
-- and tries again on a schedule until it gives up.
--
-- The secret is sealed by the API before it gets here (AES-256-GCM with a
-- key only the API holds), because signing needs the secret itself, not a
-- hash. The database never sees it in the clear.

-- 1. Addresses.
create table public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  url text not null check (char_length(url) <= 2000 and url ~ '^https://[^\s/?#]+'),
  events text[] not null check (
    cardinality(events) between 1 and 6
    and events <@ array['intent.approved', 'intent.blocked', 'intent.waiting',
                        'intent.declined', 'intent.settled', 'intent.failed']),
  secret_sealed text not null check (char_length(secret_sealed) between 40 and 400),
  -- Who added it: a person, or a key.
  created_by_user uuid references auth.users (id),
  created_by_key uuid references public.api_keys (id),
  created_at timestamptz not null default now(),
  disabled_at timestamptz,
  disabled_reason text check (disabled_reason in ('by_person', 'by_key', 'failing')),
  check ((created_by_user is null) <> (created_by_key is null)),
  check ((disabled_at is null) = (disabled_reason is null))
);
create index webhook_endpoints_workspace_idx
  on public.webhook_endpoints (workspace_id, created_at desc, id desc);
create trigger webhook_endpoints_guard before update or delete on public.webhook_endpoints
  for each row execute function app.allow_only_columns('disabled_at', 'disabled_reason');

-- Ten working addresses per workspace at most; once off, an address stays off.
create function app.webhook_endpoints_rules() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('webhook_endpoints:' || new.workspace_id, 0));
    if (select count(*) from public.webhook_endpoints e
        where e.workspace_id = new.workspace_id and e.disabled_at is null) >= 10 then
      raise exception 'a workspace has at most 10 working webhook addresses'
        using errcode = 'P0001';
    end if;
  elsif old.disabled_at is not null then
    raise exception 'this webhook address is already off' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger webhook_endpoints_rules before insert or update on public.webhook_endpoints
  for each row execute function app.webhook_endpoints_rules();

alter table public.webhook_endpoints enable row level security;
create policy webhook_endpoints_app on public.webhook_endpoints to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
grant select (id, workspace_id, url, events, created_by_user, created_by_key, created_at,
  disabled_at, disabled_reason) on public.webhook_endpoints to ase_app;
grant insert on public.webhook_endpoints to ase_app;
grant update (disabled_at, disabled_reason) on public.webhook_endpoints to ase_app;

-- 2. Deliveries: one per address, event and payment, ever.
create table public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  endpoint_id uuid not null references public.webhook_endpoints (id),
  event text not null,
  intent_id uuid not null references public.spend_intents (id),
  -- The payment's status when the event happened, as sent.
  intent_status text not null,
  state text not null default 'pending' check (state in ('pending', 'delivered', 'dead')),
  attempts integer not null default 0 check (attempts between 0 and 8),
  next_attempt_at timestamptz not null default now(),
  leased_until timestamptz,
  last_status smallint check (last_status between 100 and 599),
  last_error text check (char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (endpoint_id, event, intent_id),
  check ((state = 'delivered') = (delivered_at is not null))
);
create index webhook_deliveries_due_idx
  on public.webhook_deliveries (next_attempt_at) where state = 'pending';
create index webhook_deliveries_endpoint_idx
  on public.webhook_deliveries (endpoint_id, created_at desc, id desc);
create trigger webhook_deliveries_guard before update or delete on public.webhook_deliveries
  for each row execute function app.allow_only_columns('state', 'attempts', 'next_attempt_at',
    'leased_until', 'last_status', 'last_error', 'delivered_at');

alter table public.webhook_deliveries enable row level security;
create policy webhook_deliveries_app on public.webhook_deliveries for select to ase_app
  using (workspace_id = app.current_workspace());
grant select on public.webhook_deliveries to ase_app;

-- 3. Queue a delivery when a payment reaches an event, in the same
-- transaction. The event names are the contract's WEBHOOK_EVENTS.
create function app.webhook_event_for(p_status text) returns text
language sql immutable set search_path = ''
as $$
  select case p_status
    when 'approved' then 'intent.approved'
    when 'blocked' then 'intent.blocked'
    when 'awaiting_approval' then 'intent.waiting'
    when 'rejected' then 'intent.declined'
    when 'expired' then 'intent.declined'
    when 'settled' then 'intent.settled'
    when 'failed' then 'intent.failed'
  end
$$;

create function app.enqueue_webhooks() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ev text := app.webhook_event_for(new.status);
begin
  if ev is not null and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    insert into public.webhook_deliveries (workspace_id, endpoint_id, event, intent_id,
      intent_status)
    select new.workspace_id, e.id, ev, new.id, new.status
    from public.webhook_endpoints e
    where e.workspace_id = new.workspace_id
      and e.disabled_at is null
      and ev = any (e.events)
    on conflict do nothing;
  end if;
  return null;
end
$$;
create trigger spend_intents_enqueue_webhooks
  after insert or update of status on public.spend_intents
  for each row execute function app.enqueue_webhooks();

-- 4. The worker's side. It serves every workspace, so it claims due
-- deliveries here, leased so a worker that dies is replaced.
create function app.claim_webhook_deliveries(p_limit integer, p_lease_ms integer,
  p_now timestamptz)
returns table (id uuid, workspace_id uuid, endpoint_id uuid, url text, secret_sealed text,
  event text, intent_id uuid, intent_status text, created_ms text, attempts integer)
language sql security definer set search_path = ''
as $$
  with due as (
    select d.id from public.webhook_deliveries d
    join public.webhook_endpoints e on e.id = d.endpoint_id
    where d.state = 'pending'
      and d.next_attempt_at <= p_now
      and (d.leased_until is null or d.leased_until <= p_now)
      and e.disabled_at is null
    order by d.next_attempt_at, d.id
    limit least(greatest(p_limit, 1), 50)
    for update of d skip locked
  )
  update public.webhook_deliveries d
    set leased_until = p_now + p_lease_ms * interval '1 millisecond',
        attempts = d.attempts + 1
  from due, public.webhook_endpoints e
  where d.id = due.id and e.id = d.endpoint_id
  returning d.id, d.workspace_id, d.endpoint_id, e.url, e.secret_sealed, d.event, d.intent_id,
    d.intent_status, floor(extract(epoch from d.created_at) * 1000)::bigint::text, d.attempts
$$;
revoke all on function app.claim_webhook_deliveries(integer, integer, timestamptz) from public;
grant execute on function app.claim_webhook_deliveries(integer, integer, timestamptz) to ase_app;

-- A 2xx answer.
create function app.webhook_delivered(p_id uuid, p_status integer, p_now timestamptz)
returns void
language sql security definer set search_path = ''
as $$
  update public.webhook_deliveries
    set state = 'delivered', delivered_at = p_now, leased_until = null,
        last_status = p_status, last_error = null
  where id = p_id and state = 'pending'
$$;
revoke all on function app.webhook_delivered(uuid, integer, timestamptz) from public;
grant execute on function app.webhook_delivered(uuid, integer, timestamptz) to ase_app;

-- Anything else. Tries again after 1 minute, 5, 30, 2 hours, 6, 12 and
-- 24: eight tries over about two days, then it gives up. An address whose
-- last five deliveries all gave up is turned off.
create function app.webhook_failed(p_id uuid, p_status integer, p_error text,
  p_now timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.webhook_deliveries;
  waits interval[] := array[interval '1 minute', interval '5 minutes', interval '30 minutes',
    interval '2 hours', interval '6 hours', interval '12 hours', interval '24 hours'];
begin
  select * into d from public.webhook_deliveries w where w.id = p_id for update;
  if not found or d.state <> 'pending' then
    return;
  end if;
  if d.attempts >= 8 then
    update public.webhook_deliveries
      set state = 'dead', leased_until = null, last_status = p_status,
          last_error = left(p_error, 200)
    where id = p_id;
    if (select bool_and(w.state = 'dead') and count(*) = 5 from (
          select w.state from public.webhook_deliveries w
          where w.endpoint_id = d.endpoint_id and w.state <> 'pending'
          order by w.created_at desc limit 5) w) then
      update public.webhook_endpoints
        set disabled_at = p_now, disabled_reason = 'failing'
      where id = d.endpoint_id and disabled_at is null;
    end if;
  else
    update public.webhook_deliveries
      set next_attempt_at = p_now + waits[greatest(d.attempts, 1)], leased_until = null,
          last_status = p_status, last_error = left(p_error, 200)
    where id = p_id;
  end if;
end
$$;
revoke all on function app.webhook_failed(uuid, integer, text, timestamptz) from public;
grant execute on function app.webhook_failed(uuid, integer, text, timestamptz) to ase_app;

-- Is anything due? For the worker heartbeat's guard (db/ops/worker-tick.sql).
-- A turned-off address's deliveries never count, so they can't keep the
-- heartbeat calling the API.
create function app.webhooks_due(p_now timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.webhook_deliveries d
                 join public.webhook_endpoints e on e.id = d.endpoint_id
                 where d.state = 'pending' and d.next_attempt_at <= p_now
                   and (d.leased_until is null or d.leased_until <= p_now)
                   and e.disabled_at is null)
$$;
revoke all on function app.webhooks_due(timestamptz) from public;
grant execute on function app.webhooks_due(timestamptz) to ase_app;

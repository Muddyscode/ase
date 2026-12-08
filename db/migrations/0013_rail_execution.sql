-- 0013: rail execution (ADR 0009, section 2.9).
--
-- After approval, a worker funds the intent and calls a provider. The rule
-- that prevents duplicates is in the code (write the attempt down before the
-- call, ask before ever calling again); this migration makes the database
-- refuse the mistakes that rule exists to prevent, and gives the worker the
-- few cross-workspace views it needs, as functions that return no rows of
-- anyone's data.

-- 1. Ledger: `external` is the other side of money in and out (ADR 0002,
-- section 4, left this open). One account of each kind and currency per
-- workspace, so the code can create them on first use without duplicates.
alter table public.ledger_accounts drop constraint ledger_accounts_kind_check;
alter table public.ledger_accounts add constraint ledger_accounts_kind_check
  check (kind in ('wallet', 'hold', 'issuer_float', 'fx_clearing', 'fees', 'external'));
create unique index ledger_accounts_one_per_kind_idx
  on public.ledger_accounts (workspace_id, kind, currency);

-- 2. Rail attempts.
-- At most one attempt per intent ever succeeds.
create unique index rail_attempts_one_succeeded_idx on public.rail_attempts (intent_id)
  where status = 'succeeded';
-- The router's statistics read each provider's latest attempts.
create index rail_attempts_provider_idx on public.rail_attempts (provider_id, created_at desc);

-- A new attempt must match its intent's rail, belong to an intent that is
-- being paid, and, for money that cannot come back, never follow an attempt
-- whose outcome is unknown or that already succeeded. The intent row is
-- locked first, so two workers cannot both pass this check at once.
create function app.rail_attempts_before_insert() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  i record;
begin
  select rail, status into i
  from public.spend_intents
  where workspace_id = new.workspace_id and id = new.intent_id
  for update;
  if not found then
    raise exception 'a rail attempt needs its intent' using errcode = 'P0001';
  end if;
  if new.rail <> i.rail then
    raise exception 'a % attempt for a % intent', new.rail, i.rail using errcode = 'P0001';
  end if;
  if i.status not in ('funding', 'sending') then
    raise exception 'no rail attempt while the intent is %', i.status using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.rail_attempts a
    where a.intent_id = new.intent_id and a.status = 'succeeded'
  ) then
    raise exception 'this intent already has a successful attempt' using errcode = 'P0001';
  end if;
  if new.rail in ('transfer', 'bill') and exists (
    select 1 from public.rail_attempts a
    where a.intent_id = new.intent_id and a.status = 'unknown'
  ) then
    raise exception 'a % with an unknown outcome is asked about, never sent again', new.rail
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger rail_attempts_before_insert before insert on public.rail_attempts
  for each row execute function app.rail_attempts_before_insert();

-- 3. Cards: closed is final.
create function app.cards_closed_is_final() returns trigger
language plpgsql
as $$
begin
  if old.status = 'closed' and new.status <> 'closed' then
    raise exception 'a closed card stays closed' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger cards_closed_is_final before update on public.cards
  for each row execute function app.cards_closed_is_final();

-- 4. Why an intent ended failed or needs a person. Append-only.
create table public.intent_failures (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  code text not null check (code ~ '^[a-z_]{1,64}$'),
  message text not null check (char_length(message) between 1 and 1000),
  created_at timestamptz not null default now(),
  unique (intent_id),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id)
);
create trigger intent_failures_append_only before update or delete on public.intent_failures
  for each row execute function app.forbid_change();
alter table public.intent_failures enable row level security;
create policy intent_failures_app on public.intent_failures to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy intent_failures_member_read on public.intent_failures for select
  to authenticated using (app.is_member(workspace_id));
-- Supabase grants anon and authenticated everything on new tables; start from nothing.
revoke all on public.intent_failures from anon, authenticated, ase_app;
grant select, insert on public.intent_failures to ase_app;
grant select on public.intent_failures to authenticated;

-- 5. The transactional outbox: every move into `approved`, on any path,
-- queues the intent's execution in the same transaction (ADR 0009, 2.3).
create unique index outbox_one_execute_per_intent_idx
  on public.outbox ((payload ->> 'intent_id'))
  where kind = 'execute_intent';

create function app.enqueue_execution() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    insert into public.outbox (workspace_id, kind, payload)
    values (new.workspace_id, 'execute_intent', jsonb_build_object('intent_id', new.id))
    on conflict do nothing;
  end if;
  return null;
end
$$;
create trigger spend_intents_enqueue_execution
  after insert or update of status on public.spend_intents
  for each row execute function app.enqueue_execution();

-- The worker serves every workspace, but RLS keeps it inside one per
-- transaction. This hands it the next due jobs, leased until `p_now` plus
-- `p_lease_ms`, so a worker that dies is replaced when the lease runs out.
create function app.claim_jobs(p_limit integer, p_lease_ms integer, p_now timestamptz)
returns table (id uuid, workspace_id uuid, kind text, payload jsonb, attempts integer)
language sql security definer set search_path = ''
as $$
  with due as (
    select o.id
    from public.outbox o
    where o.status = 'pending' and o.run_after <= p_now
    order by o.run_after, o.id
    limit least(greatest(p_limit, 0), 100)
    for update skip locked
  )
  update public.outbox o
  set run_after = p_now + make_interval(secs => least(greatest(p_lease_ms, 1000), 600000) / 1000.0),
      attempts = o.attempts + 1
  from due
  where o.id = due.id
  returning o.id, o.workspace_id, o.kind, o.payload, o.attempts
$$;
revoke all on function app.claim_jobs(integer, integer, timestamptz) from public;
grant execute on function app.claim_jobs(integer, integer, timestamptz) to ase_app;

-- 6. Circuit breakers, one row per provider, global. Only reachable through
-- these functions; the state is the domain's breaker as JSON.
create table app.rail_breakers (
  provider_id text primary key check (provider_id ~ '^[a-z0-9_-]{1,64}$'),
  state jsonb not null default '{"kind": "closed", "failures": []}'
    check (jsonb_typeof(state) = 'object' and state ->> 'kind' in ('closed', 'open', 'half_open')),
  updated_at timestamptz not null default now()
);
revoke all on app.rail_breakers from public;

-- Read and lock one breaker until the caller's transaction ends, so two
-- workers cannot both take the single trial call.
create function app.breaker_lock(p_provider text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s jsonb;
begin
  insert into app.rail_breakers (provider_id) values (p_provider) on conflict do nothing;
  select state into s from app.rail_breakers where provider_id = p_provider for update;
  return s;
end
$$;

create function app.breaker_save(p_provider text, p_state jsonb) returns void
language sql security definer set search_path = ''
as $$
  update app.rail_breakers set state = p_state, updated_at = now() where provider_id = p_provider
$$;

-- For ranking only: no lock.
create function app.breaker_states(p_providers text[])
returns table (provider_id text, state jsonb)
language sql stable security definer set search_path = ''
as $$
  select b.provider_id, b.state from app.rail_breakers b where b.provider_id = any (p_providers)
$$;

-- The router's numbers: each provider's latest p_window attempts across all
-- workspaces, as counts and a nearest-rank p95. Never rows.
create function app.provider_stats(p_providers text[], p_window integer)
returns table (provider_id text, succeeded integer, failed integer, unknown integer, p95_ms integer)
language sql stable security definer set search_path = ''
as $$
  select p.provider_id,
         count(*) filter (where r.status = 'succeeded')::integer,
         count(*) filter (where r.status = 'failed')::integer,
         count(*) filter (where r.status = 'unknown')::integer,
         (percentile_disc(0.95) within group (order by r.latency_ms))::integer
  from unnest(p_providers) as p (provider_id)
  left join lateral (
    select a.status, a.latency_ms
    from public.rail_attempts a
    where a.provider_id = p.provider_id
    order by a.created_at desc
    limit least(greatest(p_window, 1), 500)
  ) r on true
  group by p.provider_id
$$;

revoke all on function app.breaker_lock(text), app.breaker_save(text, jsonb),
  app.breaker_states(text[]), app.provider_stats(text[], integer) from public;
grant execute on function app.breaker_lock(text), app.breaker_save(text, jsonb),
  app.breaker_states(text[]), app.provider_stats(text[], integer) to ase_app;

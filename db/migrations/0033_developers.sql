-- 0033: what the API needs for Developers (ADR 0018, 4.9).
--
-- 0027 let a signed-in person read key requests, but people reach the
-- database through the API, which connects as ase_app. This lets ase_app
-- read its workspace's requests, gives it each key's agent and last use in
-- one call, and counts public-page requests per address.

-- 1. This workspace's key requests. Asking, deciding and making keys still
--    go only through the 0027 functions.
create policy key_requests_app on public.key_requests for select to ase_app
  using (workspace_id = app.current_workspace());
grant select on public.key_requests to ase_app;

-- 2. The keys of the transaction's workspace, with the agent's name and when
--    the key last made a request. The request log keeps 30 days (0030), so
--    a key unused for longer answers null. Never the hash.
create index api_requests_caller_idx on public.api_requests (caller, at desc)
  where caller like 'ase\_%';

create function app.workspace_keys()
returns table (id uuid, agent_id uuid, agent_name text, key_prefix text, environment text,
  scopes text[], limit_per_payment_minor bigint, limit_per_day_minor bigint,
  limit_requests_per_minute integer, created_at timestamptz, revoked_at timestamptz,
  last_used_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select k.id, k.agent_id, a.name, k.key_prefix, k.environment, k.scopes,
    k.limit_per_payment_minor, k.limit_per_day_minor, k.limit_requests_per_minute,
    k.created_at, k.revoked_at,
    (select max(r.at) from public.api_requests r
     where r.caller = k.key_prefix and r.workspace_id = k.workspace_id)
  from public.api_keys k
  join public.agents a on a.id = k.agent_id and a.workspace_id = k.workspace_id
  where k.workspace_id = app.current_workspace()
  order by k.created_at desc, k.id desc
  limit 500
$$;
revoke all on function app.workspace_keys() from public;
grant execute on function app.workspace_keys() to ase_app;

-- 3. The public Developers page form is open to anyone, so it is counted
--    per address and hour. Only a SHA-256 of the address is kept, and only
--    for two hours.
create table public.public_request_hours (
  address_hash text not null check (address_hash ~ '^[0-9a-f]{64}$'),
  hour timestamptz not null check (hour = date_trunc('hour', hour)),
  count integer not null check (count > 0),
  primary key (address_hash, hour)
);
alter table public.public_request_hours enable row level security;
revoke all on public.public_request_hours from anon, authenticated, ase_app;

-- Counts this request and answers the count so far in this hour.
create function app.count_public_request(p_address_hash text, p_at timestamptz default now())
returns integer
language sql security definer set search_path = ''
as $$
  insert into public.public_request_hours as h (address_hash, hour, count)
  values (p_address_hash, date_trunc('hour', p_at), 1)
  on conflict (address_hash, hour) do update set count = h.count + 1
  returning h.count;
$$;
revoke all on function app.count_public_request(text, timestamptz) from public;
grant execute on function app.count_public_request(text, timestamptz) to ase_app;

-- The worker tick already prunes the request log; the address counts go too.
create or replace function app.prune_request_log(p_at timestamptz default now()) returns void
language sql security definer set search_path = ''
as $$
  delete from public.api_requests where at < p_at - interval '30 days';
  delete from public.key_request_minutes where minute < p_at - interval '1 hour';
  delete from public.public_request_hours where hour < p_at - interval '2 hours';
$$;

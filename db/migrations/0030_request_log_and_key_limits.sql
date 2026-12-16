-- 0030: the API request log, the per-minute key counter, and which key asked
-- for each intent (ADR 0016 rule 41; ADR 0018 section 5, Q1 a).

-- 1. Which key asked. Null for intents made before this migration, by a
--    person on the desk, or by a card's issuer. The per-day key limit sums
--    the intents of one key in one Lagos day.
alter table public.spend_intents
  add column api_key_id uuid,
  add constraint spend_intents_api_key_fk
    foreign key (workspace_id, api_key_id) references public.api_keys (workspace_id, id);
create index spend_intents_key_day_idx on public.spend_intents (api_key_id, created_at)
  where api_key_id is not null;

-- 2. The request log (section 5). Only what an operator needs to help a
--    customer, kept 30 days: no bodies, no query strings, no IP addresses,
--    no amounts. Written by the API after it answers.
create table public.api_requests (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  workspace_id uuid references public.workspaces (id),
  -- A key prefix, or who else asked.
  caller text not null check (caller ~ '^(person|operator|anonymous|ase_[A-Za-z0-9]{6,28})$'),
  method text not null check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path text not null check (char_length(path) between 1 and 300 and path ~ '^/[!-~]*$'
                            and position('?' in path) = 0 and position('#' in path) = 0),
  status smallint not null check (status between 100 and 599),
  error_code text check (error_code ~ '^[a-z_]{1,64}$'),
  duration_ms integer not null check (duration_ms between 0 and 600000)
);
create index api_requests_at_idx on public.api_requests (at desc, id desc);
create index api_requests_workspace_idx on public.api_requests (workspace_id, at desc, id desc);
alter table public.api_requests enable row level security;
revoke all on public.api_requests from anon, authenticated, ase_app;

create function app.log_api_request(
  p_workspace_id uuid, p_caller text, p_method text, p_path text,
  p_status integer, p_error_code text, p_duration_ms integer
) returns void
language sql security definer set search_path = ''
as $$
  insert into public.api_requests (workspace_id, caller, method, path, status, error_code,
    duration_ms)
  values (p_workspace_id, p_caller, p_method, p_path, p_status, p_error_code, p_duration_ms);
$$;
revoke all on function app.log_api_request(uuid, text, text, text, integer, text, integer)
  from public;
grant execute on function app.log_api_request(uuid, text, text, text, integer, text, integer)
  to ase_app;

-- Newest first, 50 a page at most, only for an operator with an open session.
create function app.list_api_requests(
  p_user_id uuid, p_session_id uuid, p_before bigint default null, p_limit integer default 50,
  p_workspace_id uuid default null
) returns setof public.api_requests
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.operator_sessions s
    where s.id = p_session_id and s.user_id = p_user_id and s.ended_at is null
  ) then
    raise exception 'no open console session' using errcode = '42501';
  end if;
  return query
    select r.* from public.api_requests r
    where (p_before is null or r.id < p_before)
      and (p_workspace_id is null or r.workspace_id = p_workspace_id)
    order by r.id desc
    limit least(greatest(coalesce(p_limit, 50), 1), 50);
end
$$;
revoke all on function app.list_api_requests(uuid, uuid, bigint, integer, uuid) from public;
grant execute on function app.list_api_requests(uuid, uuid, bigint, integer, uuid) to ase_app;

-- 3. Requests a minute (Q1 a): one row per key and minute, counted in one
--    statement, so it is right across every copy of the API.
create table public.key_request_minutes (
  key_id uuid not null references public.api_keys (id),
  minute timestamptz not null check (minute = date_trunc('minute', minute)),
  count integer not null check (count > 0),
  primary key (key_id, minute)
);
alter table public.key_request_minutes enable row level security;
revoke all on public.key_request_minutes from anon, authenticated, ase_app;

-- Counts this request and answers the count so far in this minute.
create function app.count_key_request(p_key_id uuid, p_at timestamptz default now())
returns integer
language sql security definer set search_path = ''
as $$
  insert into public.key_request_minutes as m (key_id, minute, count)
  values (p_key_id, date_trunc('minute', p_at), 1)
  on conflict (key_id, minute) do update set count = m.count + 1
  returning m.count;
$$;
revoke all on function app.count_key_request(uuid, timestamptz) from public;
grant execute on function app.count_key_request(uuid, timestamptz) to ase_app;

-- 4. Keeping both small: the worker tick calls this. Log rows older than 30
--    days and counter rows older than an hour go.
create function app.prune_request_log(p_at timestamptz default now()) returns void
language sql security definer set search_path = ''
as $$
  delete from public.api_requests where at < p_at - interval '30 days';
  delete from public.key_request_minutes where minute < p_at - interval '1 hour';
$$;
revoke all on function app.prune_request_log(timestamptz) from public;
grant execute on function app.prune_request_log(timestamptz) to ase_app;

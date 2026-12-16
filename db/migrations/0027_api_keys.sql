-- 0027: API keys with scopes and limits, and key requests (ADR 0016 rules
-- 39 to 42; ADR 0017, 0027 and decision D2 (a)).
--
-- An agent may now hold several keys. app.authenticate_agent reads them from
-- here. The key columns on agents stay and are still written by the
-- existing paths, so a rollback of the API keeps working; a trigger copies
-- every key set there into this table.

-- 1. Keys. Only the hash is stored; the key is shown once (rule 42).
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  agent_id uuid not null,
  key_prefix text not null unique check (key_prefix ~ '^[A-Za-z0-9_]{6,32}$'),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  environment text not null check (environment in ('sandbox', 'live')),
  -- Adding payees is never a key scope (rule 41).
  scopes text[] not null check (
    cardinality(scopes) between 1 and 3
    and scopes <@ array['payments:create', 'receipts:read', 'webhooks:manage']),
  -- Null means no limit beyond the agent's mandates.
  limit_per_payment_minor bigint check (limit_per_payment_minor > 0),
  limit_per_day_minor bigint check (limit_per_day_minor > 0),
  limit_requests_per_minute integer check (limit_requests_per_minute between 1 and 600),
  -- Null for keys copied from the agents table.
  created_by uuid references auth.users (id),
  request_id uuid,
  rotated_from uuid references public.api_keys (id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (workspace_id, id),
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id),
  check (limit_per_day_minor is null or limit_per_payment_minor is null
         or limit_per_day_minor >= limit_per_payment_minor)
);
create index api_keys_agent_idx on public.api_keys (agent_id) where revoked_at is null;

-- Nothing on a key changes except that it is revoked, once.
create function app.api_keys_revoke_once() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.revoked_at is not null then
    raise exception 'a revoked key stays revoked' using errcode = 'P0001';
  end if;
  if new.revoked_at is not null then
    new.revoked_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.api_keys_revoke_once() from public;
create trigger api_keys_columns before update or delete on public.api_keys
  for each row execute function app.allow_only_columns('revoked_at');
create trigger api_keys_revoke_once before update on public.api_keys
  for each row execute function app.api_keys_revoke_once();

alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated, ase_app;
create policy api_keys_app on public.api_keys for select to ase_app
  using (workspace_id = app.current_workspace());
-- Owners and developers see their workspace's keys; the hash is not granted.
create policy api_keys_member_read on public.api_keys for select to authenticated
  using (exists (select 1 from public.members m
                 where m.workspace_id = api_keys.workspace_id and m.user_id = auth.uid()
                   and m.role in ('owner', 'developer')));
grant select (id, workspace_id, agent_id, key_prefix, environment, scopes,
  limit_per_payment_minor, limit_per_day_minor, limit_requests_per_minute, created_by,
  request_id, rotated_from, created_at, revoked_at)
  on public.api_keys to ase_app, authenticated;

-- 2. Every key the agents table holds today becomes a key here, with all
--    three scopes and no limits, so nothing in use breaks.
insert into public.api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes,
  created_at)
select a.workspace_id, a.id, a.key_prefix, a.api_key_hash, w.kind,
  array['payments:create', 'receipts:read', 'webhooks:manage'], a.key_created_at
from public.agents a
join public.workspaces w on w.id = a.workspace_id;

-- From now on, a key set on the agents table (a new agent, or
-- app.replace_agent_key) replaces that agent's copied key here at once,
-- as it did before.
create function app.agents_copy_key() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.api_key_hash = old.api_key_hash
     and new.key_prefix = old.key_prefix then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    update public.api_keys k set revoked_at = now()
    where k.agent_id = new.id and k.key_prefix = old.key_prefix and k.revoked_at is null;
  end if;
  insert into public.api_keys (workspace_id, agent_id, key_prefix, key_hash, environment,
    scopes, created_at)
  select new.workspace_id, new.id, new.key_prefix, new.api_key_hash, w.kind,
    array['payments:create', 'receipts:read', 'webhooks:manage'], new.key_created_at
  from public.workspaces w where w.id = new.workspace_id;
  return null;
end
$$;
revoke all on function app.agents_copy_key() from public;
create trigger agents_copy_key after insert or update of api_key_hash, key_prefix
  on public.agents for each row execute function app.agents_copy_key();

-- 3. Finding a key by its prefix: same answer as before, now from api_keys.
--    A revoked key is not found. A paused agent is still found, as before;
--    the API refuses it.
create or replace function app.authenticate_agent(prefix text)
returns table (agent_id uuid, workspace_id uuid, api_key_hash text, status text)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.workspace_id, k.key_hash, a.status
  from public.api_keys k
  join public.agents a on a.id = k.agent_id and a.workspace_id = k.workspace_id
  where k.key_prefix = prefix and k.revoked_at is null
$$;

-- The same, with the key's own scopes and limits, for the API to use next.
create function app.authenticate_key(p_prefix text)
returns table (key_id uuid, agent_id uuid, workspace_id uuid, key_hash text,
  agent_status text, environment text, scopes text[], limit_per_payment_minor bigint,
  limit_per_day_minor bigint, limit_requests_per_minute integer)
language sql stable security definer set search_path = ''
as $$
  select k.id, a.id, a.workspace_id, k.key_hash, a.status, k.environment, k.scopes,
    k.limit_per_payment_minor, k.limit_per_day_minor, k.limit_requests_per_minute
  from public.api_keys k
  join public.agents a on a.id = k.agent_id and a.workspace_id = k.workspace_id
  where k.key_prefix = p_prefix and k.revoked_at is null
$$;
revoke all on function app.authenticate_key(text) from public;
grant execute on function app.authenticate_key(text) to ase_app;

-- 4. Key requests, from the public Developers page, the app or onboarding
--    (rule 40). Only an operator decides them (rule 39).
create table public.key_requests (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('public_page', 'app', 'onboarding')),
  -- Empty for a request from the public page until the operator names one.
  workspace_id uuid references public.workspaces (id),
  requested_by uuid references auth.users (id),
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 320),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  company text check (company is null or char_length(btrim(company)) between 1 and 200),
  use_case text not null check (char_length(btrim(use_case)) between 1 and 2000),
  environment text not null check (environment in ('sandbox', 'live')),
  scopes text[] not null check (
    cardinality(scopes) between 1 and 3
    and scopes <@ array['payments:create', 'receipts:read', 'webhooks:manage']),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(btrim(decision_note)) between 1 and 500),
  -- The key made from an approved request. One key per request; rotations
  -- after that need no new request.
  key_id uuid references public.api_keys (id),
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_by is null)),
  check ((decided_by is null) = (decided_at is null)),
  check (source = 'public_page' or workspace_id is not null),
  check (source = 'public_page' or requested_by is not null),
  check (status <> 'approved' or workspace_id is not null),
  check (key_id is null or status = 'approved')
);
create index key_requests_pending_idx on public.key_requests (created_at) where status = 'pending';
alter table public.api_keys add constraint api_keys_request_fk
  foreign key (request_id) references public.key_requests (id);

create trigger key_requests_no_delete before delete on public.key_requests
  for each row execute function app.forbid_change();

alter table public.key_requests enable row level security;
revoke all on public.key_requests from anon, authenticated, ase_app;
-- Owners and developers see their workspace's requests.
create policy key_requests_member_read on public.key_requests for select to authenticated
  using (workspace_id is not null and exists (
    select 1 from public.members m
    where m.workspace_id = key_requests.workspace_id and m.user_id = auth.uid()
      and m.role in ('owner', 'developer')));
grant select on public.key_requests to authenticated;

-- Asking. A public-page request has no workspace and no signed-in person.
-- In the app or onboarding, only an owner or developer of the workspace asks.
create function app.request_key(p_source text, p_workspace_id uuid, p_user_id uuid,
  p_email text, p_name text, p_company text, p_use_case text, p_environment text,
  p_scopes text[])
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  if p_source = 'public_page' then
    if p_workspace_id is not null or p_user_id is not null then
      raise exception 'a request from the public page names no workspace or person'
        using errcode = '22023';
    end if;
  elsif not exists (select 1 from public.members m
                    where m.workspace_id = p_workspace_id and m.user_id = p_user_id
                      and m.role in ('owner', 'developer')) then
    raise exception 'only an owner or developer of the workspace asks for a key'
      using errcode = '42501';
  end if;
  insert into public.key_requests (source, workspace_id, requested_by, email, name, company,
    use_case, environment, scopes)
  values (p_source, p_workspace_id, p_user_id, lower(btrim(p_email)), btrim(p_name),
    nullif(btrim(p_company), ''), btrim(p_use_case), p_environment, p_scopes)
  returning id into new_id;
  return new_id;
end
$$;
revoke all on function app.request_key(text, uuid, uuid, text, text, text, text, text, text[])
  from public;
grant execute on function app.request_key(text, uuid, uuid, text, text, text, text, text, text[])
  to ase_app;

-- Deciding, in the console. Approving a public-page request names the
-- workspace the key will live in, whose kind must match the environment.
create function app.admin_decide_key_request(p_operator_id uuid, p_request_id uuid,
  p_approve boolean, p_workspace_id uuid, p_note text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  req public.key_requests;
  ws uuid;
begin
  perform app.require_operator(p_operator_id);
  select * into req from public.key_requests r where r.id = p_request_id for update;
  if not found then
    raise exception 'no such key request' using errcode = 'P0002';
  end if;
  if req.status <> 'pending' then
    raise exception 'this key request is already decided' using errcode = 'P0001';
  end if;
  ws := coalesce(req.workspace_id, p_workspace_id);
  if p_approve then
    if ws is null then
      raise exception 'name the workspace the key is for' using errcode = '22023';
    end if;
    if req.workspace_id is not null and p_workspace_id is not null
       and p_workspace_id <> req.workspace_id then
      raise exception 'the request already names its workspace' using errcode = '22023';
    end if;
    if not exists (select 1 from public.workspaces w where w.id = ws and w.kind = req.environment) then
      raise exception 'the workspace is not a % workspace', req.environment
        using errcode = '22023';
    end if;
  end if;
  update public.key_requests
    set status = case when p_approve then 'approved' else 'rejected' end,
        workspace_id = case when p_approve then ws else workspace_id end,
        decided_by = p_operator_id, decided_at = now(),
        decision_note = nullif(btrim(p_note), '')
  where id = p_request_id;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator_id, case when p_approve then 'approve_key_request'
                              else 'reject_key_request' end,
          p_request_id, jsonb_build_object('workspace_id', ws));
end
$$;
revoke all on function app.admin_decide_key_request(uuid, uuid, boolean, uuid, text) from public;
grant execute on function app.admin_decide_key_request(uuid, uuid, boolean, uuid, text)
  to ase_app;

-- 5. Making, rotating and revoking keys. The API mints the key and passes
--    only its hash and prefix. Owners do all three; developers only make
--    and rotate.
create function app.can_hold_keys(p_workspace_id uuid, p_user_id uuid, p_roles text[])
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.members m
                 where m.workspace_id = p_workspace_id and m.user_id = p_user_id
                   and m.role = any (p_roles))
     and exists (select 1 from public.workspaces w
                 where w.id = p_workspace_id
                   and (w.kind = 'live' or w.sandbox_status = 'active'))
$$;
revoke all on function app.can_hold_keys(uuid, uuid, text[]) from public;

create function app.prefix_is_free(p_prefix text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select not exists (select 1 from public.api_keys k where k.key_prefix = p_prefix)
     and not exists (select 1 from public.agents a where a.key_prefix = p_prefix)
$$;
revoke all on function app.prefix_is_free(text) from public;

-- An approved request makes one key, with the request's scopes.
create function app.create_key(p_user_id uuid, p_request_id uuid, p_agent_id uuid,
  p_hash text, p_prefix text, p_limit_per_payment_minor bigint, p_limit_per_day_minor bigint,
  p_limit_requests_per_minute integer)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  req public.key_requests;
  new_id uuid;
begin
  select * into req from public.key_requests r where r.id = p_request_id for update;
  if not found or req.status <> 'approved' then
    raise exception 'a key needs an approved request' using errcode = '42501';
  end if;
  if req.key_id is not null then
    raise exception 'this request has already made its key' using errcode = 'P0001';
  end if;
  if not app.can_hold_keys(req.workspace_id, p_user_id, array['owner', 'developer']) then
    raise exception 'only an owner or developer of the workspace makes its keys'
      using errcode = '42501';
  end if;
  if not exists (select 1 from public.agents a
                 where a.id = p_agent_id and a.workspace_id = req.workspace_id) then
    raise exception 'no such agent in this workspace' using errcode = 'P0002';
  end if;
  if not app.prefix_is_free(p_prefix) then
    raise exception 'that key prefix is taken' using errcode = '23505';
  end if;
  insert into public.api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes,
    limit_per_payment_minor, limit_per_day_minor, limit_requests_per_minute, created_by,
    request_id)
  values (req.workspace_id, p_agent_id, p_prefix, p_hash, req.environment, req.scopes,
    p_limit_per_payment_minor, p_limit_per_day_minor, p_limit_requests_per_minute, p_user_id,
    p_request_id)
  returning id into new_id;
  update public.key_requests set key_id = new_id where id = p_request_id;
  return new_id;
end
$$;
revoke all on function app.create_key(uuid, uuid, uuid, text, text, bigint, bigint, integer)
  from public;
grant execute on function app.create_key(uuid, uuid, uuid, text, text, bigint, bigint, integer)
  to ase_app;

-- A rotation makes a new key with the same scopes and limits. The old key
-- keeps working until it is revoked (decision D2 (a)).
create function app.rotate_key(p_user_id uuid, p_key_id uuid, p_hash text, p_prefix text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  old_key public.api_keys;
  new_id uuid;
begin
  select * into old_key from public.api_keys k where k.id = p_key_id;
  if not found or old_key.revoked_at is not null then
    raise exception 'no such key' using errcode = 'P0002';
  end if;
  if not app.can_hold_keys(old_key.workspace_id, p_user_id, array['owner', 'developer']) then
    raise exception 'only an owner or developer of the workspace rotates its keys'
      using errcode = '42501';
  end if;
  if not app.prefix_is_free(p_prefix) then
    raise exception 'that key prefix is taken' using errcode = '23505';
  end if;
  insert into public.api_keys (workspace_id, agent_id, key_prefix, key_hash, environment, scopes,
    limit_per_payment_minor, limit_per_day_minor, limit_requests_per_minute, created_by,
    request_id, rotated_from)
  values (old_key.workspace_id, old_key.agent_id, p_prefix, p_hash, old_key.environment,
    old_key.scopes, old_key.limit_per_payment_minor, old_key.limit_per_day_minor,
    old_key.limit_requests_per_minute, p_user_id, old_key.request_id, old_key.id)
  returning id into new_id;
  return new_id;
end
$$;
revoke all on function app.rotate_key(uuid, uuid, text, text) from public;
grant execute on function app.rotate_key(uuid, uuid, text, text) to ase_app;

-- Owners revoke at any time (rule 42), in any state of the workspace.
create function app.revoke_key(p_user_id uuid, p_key_id uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.api_keys k
                 join public.members m on m.workspace_id = k.workspace_id
                 where k.id = p_key_id and m.user_id = p_user_id and m.role = 'owner') then
    raise exception 'only an owner of the workspace revokes its keys' using errcode = '42501';
  end if;
  update public.api_keys set revoked_at = now() where id = p_key_id and revoked_at is null;
end
$$;
revoke all on function app.revoke_key(uuid, uuid) from public;
grant execute on function app.revoke_key(uuid, uuid) to ase_app;

-- The console may revoke any key, with a reason, and it is logged.
create function app.admin_revoke_key(p_operator_id uuid, p_key_id uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator_id);
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  update public.api_keys set revoked_at = now() where id = p_key_id and revoked_at is null;
  if not found then
    raise exception 'no such key, or already revoked' using errcode = 'P0002';
  end if;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator_id, 'revoke_key', p_key_id, jsonb_build_object('reason', btrim(p_reason)));
end
$$;
revoke all on function app.admin_revoke_key(uuid, uuid, text) from public;
grant execute on function app.admin_revoke_key(uuid, uuid, text) to ase_app;

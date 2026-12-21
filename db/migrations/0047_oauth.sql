-- 0047: agents connect with OAuth (ADR 0019, option (a); unit 60's rules).
--
-- An MCP client registers itself, a person who owns a sandbox workspace
-- approves it on the consent screen, and the client gets short tokens. The
-- approval makes a new agent with its own mandate, and one row in api_keys
-- that carries the connection's scopes and limits. Every rule, limit, pause
-- and receipt that applies to a keyed agent applies to it unchanged, and
-- screen 27's Disconnect ends it, because a token works only while that
-- row is not revoked.
--
-- Codes and tokens are stored only as SHA-256 hashes. Nothing here is
-- readable by people or the API directly; it goes through the functions
-- below.

-- 1. Clients, registered by themselves (RFC 7591). Public clients only.
create table public.oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique check (client_id ~ '^ase_cl_[A-Za-z0-9]{24}$'),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 5),
  -- SHA-256 of the address that registered it, for the hourly limit only.
  registered_from text not null check (registered_from ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index oauth_clients_from_idx on public.oauth_clients (registered_from, created_at);

-- 2. A request waiting for a person on the consent screen.
create table public.oauth_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.oauth_clients (id),
  redirect_uri text not null check (char_length(redirect_uri) <= 2000),
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9._~-]{43,128}$'),
  scopes text[] not null check (
    cardinality(scopes) between 1 and 2
    and scopes <@ array['payments:create', 'receipts:read']),
  state text check (state is null or char_length(state) <= 1000),
  resource text not null check (char_length(resource) <= 2000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  answer text check (answer in ('approved', 'denied')),
  answered_by uuid references auth.users (id),
  answered_at timestamptz,
  check ((answer is null) = (answered_at is null)),
  check (answer is distinct from 'approved' or answered_by is not null)
);

-- 3. The connection's key row: scopes and limits, but no usable key.
alter table public.api_keys
  add column oauth_client_id uuid references public.oauth_clients (id);
alter table public.api_keys add constraint api_keys_oauth_prefix
  check ((oauth_client_id is not null) = (key_prefix like 'ase_oa_%'));

-- An agent connected with OAuth has no key of its own, like the desk.
alter table public.agents add column connected_with_oauth boolean not null default false;
alter table public.agents drop constraint agents_desk_has_no_key;
alter table public.agents add constraint agents_desk_has_no_key
  check ((key_prefix is null) = (is_desk or connected_with_oauth)
     and (api_key_hash is null) = (is_desk or connected_with_oauth)
     and not (is_desk and connected_with_oauth));

-- 4. Codes: five minutes, once.
create table public.oauth_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  request_id uuid not null unique references public.oauth_requests (id),
  key_id uuid not null references public.api_keys (id),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- 5. Tokens. A refresh token is used once; a second use ends the connection.
create table public.oauth_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  key_id uuid not null references public.api_keys (id),
  kind text not null check (kind in ('access', 'refresh')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  check (kind = 'refresh' or used_at is null)
);
create index oauth_tokens_key_idx on public.oauth_tokens (key_id);

alter table public.oauth_clients enable row level security;
alter table public.oauth_requests enable row level security;
alter table public.oauth_codes enable row level security;
alter table public.oauth_tokens enable row level security;
revoke all on public.oauth_clients, public.oauth_requests, public.oauth_codes,
  public.oauth_tokens from anon, authenticated, ase_app;

-- 6. Registering. Twenty from one address in an hour (rule 7).
create function app.oauth_register_client(p_client_id text, p_name text,
  p_redirect_uris text[], p_from text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if (select count(*) from public.oauth_clients c
      where c.registered_from = p_from and c.created_at > now() - interval '1 hour') >= 20 then
    return false;
  end if;
  insert into public.oauth_clients (client_id, name, redirect_uris, registered_from)
  values (p_client_id, btrim(p_name), p_redirect_uris, p_from);
  return true;
end
$$;

create function app.oauth_client(p_client_id text)
returns table (id uuid, name text, redirect_uris text[])
language sql stable security definer set search_path = ''
as $$
  select c.id, c.name, c.redirect_uris from public.oauth_clients c where c.client_id = p_client_id
$$;

-- 7. A request, from GET /oauth/authorize after its checks.
create function app.oauth_start(p_client uuid, p_redirect_uri text, p_challenge text,
  p_scopes text[], p_state text, p_resource text)
returns uuid
language sql volatile security definer set search_path = ''
as $$
  insert into public.oauth_requests (client_id, redirect_uri, code_challenge, scopes, state,
    resource, expires_at)
  values (p_client, p_redirect_uri, p_challenge, p_scopes, p_state, p_resource,
    now() + interval '10 minutes')
  returning id
$$;

-- What the consent screen shows. Only a pending, unexpired request.
create function app.oauth_request(p_request uuid)
returns table (id uuid, client_name text, redirect_uri text, scopes text[],
  expires_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select r.id, c.name, r.redirect_uri, r.scopes, r.expires_at
  from public.oauth_requests r join public.oauth_clients c on c.id = r.client_id
  where r.id = p_request and r.answer is null and r.expires_at > now()
$$;

-- The workspaces a person could connect an agent to: theirs to own (rule 1).
-- Live ones are listed so the screen can say why they can't be picked (rule 2).
create function app.oauth_workspaces(p_user uuid)
returns table (id uuid, name text, kind text, usable boolean)
language sql stable security definer set search_path = ''
as $$
  select w.id, w.name, w.kind,
    w.kind = 'sandbox' and coalesce(w.sandbox_status, 'active') = 'active'
  from public.members m join public.workspaces w on w.id = m.workspace_id
  where m.user_id = p_user and m.role = 'owner'
  order by w.created_at, w.id
$$;

-- 8. Approving (rules 1 to 4). Makes the agent, its mandate, the
-- connection's key row and the code, in one go.
create function app.oauth_approve(p_user uuid, p_request uuid, p_workspace uuid,
  p_budget_minor bigint, p_cap_minor bigint, p_code_hash text, p_key_prefix text,
  p_key_hash text)
returns table (redirect_uri text, state text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.oauth_requests%rowtype;
  client_name text;
  ws public.workspaces%rowtype;
  ag uuid;
  k uuid;
begin
  select * into r from public.oauth_requests q where q.id = p_request for update;
  if not found then
    raise exception 'no such request' using errcode = 'P0002';
  end if;
  if r.answer is not null then
    raise exception 'this request was already answered' using errcode = 'P0001';
  end if;
  if r.expires_at <= now() then
    raise exception 'this request expired' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.members m where m.workspace_id = p_workspace
                 and m.user_id = p_user and m.role = 'owner') then
    raise exception 'only an owner connects an agent' using errcode = '42501';
  end if;
  select * into ws from public.workspaces w where w.id = p_workspace;
  if ws.kind <> 'sandbox' or coalesce(ws.sandbox_status, 'active') <> 'active' then
    raise exception 'agents connect to an active sandbox for now' using errcode = 'P0001';
  end if;
  if p_cap_minor <= 0 or p_budget_minor <= 0 or p_cap_minor > p_budget_minor
     or p_budget_minor > 1000000 then
    raise exception 'limits out of range' using errcode = '22023';
  end if;
  select c.name into client_name from public.oauth_clients c where c.id = r.client_id;

  insert into public.agents (workspace_id, name, connected_with_oauth)
  values (p_workspace, left(btrim(client_name), 60), true)
  returning id into ag;
  -- Every payment waits for a person until an owner raises the threshold
  -- on the rules screen (rule 4). Any card merchant; no transfers or bills.
  insert into public.mandates (workspace_id, agent_id, version, purpose, currency, period,
    budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
    max_requests_per_hour, active_from)
  values (p_workspace, ag, 1, left('Connected with OAuth: ' || btrim(client_name), 500), 'USD',
    'month', p_budget_minor, p_cap_minor, 0, '{"card": {"mode": "deny", "merchants": []}}'::jsonb,
    30, now());
  insert into public.api_keys (workspace_id, agent_id, key_prefix, key_hash, environment,
    scopes, limit_per_payment_minor, created_by, oauth_client_id)
  values (p_workspace, ag, p_key_prefix, p_key_hash, 'sandbox', r.scopes, p_cap_minor, p_user,
    r.client_id)
  returning id into k;
  insert into public.oauth_codes (code_hash, request_id, key_id, expires_at)
  values (p_code_hash, r.id, k, now() + interval '5 minutes');
  update public.oauth_requests
     set answer = 'approved', answered_by = p_user, answered_at = now()
   where id = r.id;
  return query select r.redirect_uri, r.state;
end
$$;

create function app.oauth_deny(p_user uuid, p_request uuid)
returns table (redirect_uri text, state text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.oauth_requests%rowtype;
begin
  select * into r from public.oauth_requests q where q.id = p_request for update;
  if not found or r.answer is not null or r.expires_at <= now() then
    raise exception 'no such request' using errcode = 'P0002';
  end if;
  update public.oauth_requests
     set answer = 'denied', answered_by = p_user, answered_at = now()
   where id = r.id;
  return query select r.redirect_uri, r.state;
end
$$;

-- 9. The token endpoint. The API checks PKCE against what this returns,
-- then redeems; the redeem is the single atomic step.
create function app.oauth_code(p_code_hash text)
returns table (client_id uuid, redirect_uri text, code_challenge text, resource text)
language sql stable security definer set search_path = ''
as $$
  select r.client_id, r.redirect_uri, r.code_challenge, r.resource
  from public.oauth_codes c join public.oauth_requests r on r.id = c.request_id
  where c.code_hash = p_code_hash
$$;

-- Issuing a pair of tokens for a key row.
create function app.oauth_issue(p_key uuid, p_access_hash text, p_refresh_hash text)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.oauth_tokens (token_hash, key_id, kind, expires_at)
  values (p_access_hash, p_key, 'access', now() + interval '1 hour'),
         (p_refresh_hash, p_key, 'refresh', now() + interval '30 days')
$$;

-- A code used twice is a sign it was stolen: the connection ends
-- (OAuth 2.1, 4.1.3). Returns nothing when the code can't be used.
create function app.oauth_redeem_code(p_code_hash text, p_access_hash text,
  p_refresh_hash text)
returns table (key_id uuid, scopes text[])
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c public.oauth_codes%rowtype;
  live boolean;
begin
  select * into c from public.oauth_codes o where o.code_hash = p_code_hash for update;
  if not found then
    return;
  end if;
  if c.used_at is not null then
    update public.api_keys k set revoked_at = now()
     where k.id = c.key_id and k.revoked_at is null;
    return;
  end if;
  update public.oauth_codes set used_at = now() where code_hash = c.code_hash;
  select k.revoked_at is null into live from public.api_keys k where k.id = c.key_id;
  if c.expires_at <= now() or not live then
    return;
  end if;
  perform app.oauth_issue(c.key_id, p_access_hash, p_refresh_hash);
  return query select k.id, k.scopes from public.api_keys k where k.id = c.key_id;
end
$$;

-- Rotating (rule 5). A refresh token presented twice ends the connection.
create function app.oauth_refresh(p_old_hash text, p_client uuid, p_access_hash text,
  p_refresh_hash text)
returns table (key_id uuid, scopes text[])
language plpgsql volatile security definer set search_path = ''
as $$
declare
  t public.oauth_tokens%rowtype;
  k public.api_keys%rowtype;
begin
  select * into t from public.oauth_tokens o
   where o.token_hash = p_old_hash and o.kind = 'refresh' for update;
  if not found then
    return;
  end if;
  select * into k from public.api_keys a where a.id = t.key_id;
  if k.oauth_client_id is distinct from p_client then
    return;
  end if;
  if t.used_at is not null then
    update public.api_keys a set revoked_at = now() where a.id = k.id and a.revoked_at is null;
    return;
  end if;
  update public.oauth_tokens set used_at = now() where token_hash = t.token_hash;
  if t.expires_at <= now() or k.revoked_at is not null then
    return;
  end if;
  perform app.oauth_issue(k.id, p_access_hash, p_refresh_hash);
  return query select k.id, k.scopes;
end
$$;

-- 10. Signing in with an access token: the same answer as authenticate_key.
create function app.oauth_authenticate(p_access_hash text)
returns table (key_id uuid, agent_id uuid, workspace_id uuid, agent_status text,
  environment text, scopes text[], limit_per_payment_minor bigint,
  limit_per_day_minor bigint, limit_requests_per_minute integer)
language sql stable security definer set search_path = ''
as $$
  select k.id, a.id, a.workspace_id, a.status, k.environment, k.scopes,
    k.limit_per_payment_minor, k.limit_per_day_minor, k.limit_requests_per_minute
  from public.oauth_tokens t
  join public.api_keys k on k.id = t.key_id
  join public.agents a on a.id = k.agent_id and a.workspace_id = k.workspace_id
  where t.token_hash = p_access_hash and t.kind = 'access' and t.expires_at > now()
    and k.revoked_at is null
$$;

revoke all on function app.oauth_register_client(text, text, text[], text),
  app.oauth_client(text),
  app.oauth_start(uuid, text, text, text[], text, text),
  app.oauth_request(uuid),
  app.oauth_workspaces(uuid),
  app.oauth_approve(uuid, uuid, uuid, bigint, bigint, text, text, text),
  app.oauth_deny(uuid, uuid),
  app.oauth_code(text),
  app.oauth_issue(uuid, text, text),
  app.oauth_redeem_code(text, text, text),
  app.oauth_refresh(text, uuid, text, text),
  app.oauth_authenticate(text) from public;
grant execute on function app.oauth_register_client(text, text, text[], text),
  app.oauth_client(text),
  app.oauth_start(uuid, text, text, text[], text, text),
  app.oauth_request(uuid),
  app.oauth_workspaces(uuid),
  app.oauth_approve(uuid, uuid, uuid, bigint, bigint, text, text, text),
  app.oauth_deny(uuid, uuid),
  app.oauth_code(text),
  app.oauth_redeem_code(text, text, text),
  app.oauth_refresh(text, uuid, text, text),
  app.oauth_authenticate(text) to ase_app;

-- 0019: sandbox access, the admin console and Claude spend (ADR 0014, 2.2;
-- ADR 0015). Every cross-workspace read and every admin write goes through a
-- security definer function in app: ase_app has no way round RLS, and each
-- admin function checks the operator table itself as well as the API.

-- 1. Workspaces: live or sandbox, and a sandbox's status and daily limit.
alter table public.workspaces
  add column kind text not null default 'live' check (kind in ('live', 'sandbox')),
  add column sandbox_status text check (sandbox_status in ('active', 'paused', 'removed')),
  add column daily_intent_limit integer check (daily_intent_limit between 1 and 500),
  add constraint workspaces_sandbox_fields check (
    (kind = 'live' and sandbox_status is null and daily_intent_limit is null)
    or (kind = 'sandbox' and sandbox_status is not null and daily_intent_limit is not null)
  );

-- When an agent's current key was made (ADR 0014, 2.2, rule 4).
alter table public.agents add column key_created_at timestamptz not null default now();

-- A new key replaces the old one on the same agent row (ADR 0015, B9).
-- 0002 left this open ("a new agent row ... or an explicit decision then"):
-- a new row would cut the agent off from its mandates and history. The key
-- columns still change only through app.replace_agent_key below, because
-- ase_app may update only name and status.
drop trigger agents_guard on public.agents;
create trigger agents_guard before update or delete on public.agents
  for each row execute function app.allow_only_columns(
    'name', 'status', 'api_key_hash', 'key_prefix', 'key_created_at');

-- 2. Operators: admins of Àṣẹ itself (ADR 0015, rule 1). Rows are added by
--    hand in the SQL editor; no function writes here.
create table public.operators (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.operators enable row level security;
revoke all on public.operators from anon, authenticated, ase_app;

create function app.is_operator(p_user_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.operators o where o.user_id = p_user_id)
$$;
revoke all on function app.is_operator(uuid) from public;
grant execute on function app.is_operator(uuid) to ase_app;

-- Raises unless the user is an operator: every admin function starts here.
create function app.require_operator(p_user_id uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.operators o where o.user_id = p_user_id) then
    raise exception 'not an operator' using errcode = '42501';
  end if;
end
$$;
revoke all on function app.require_operator(uuid) from public;

-- 3. People who have signed in to the website (ADR 0015, rule 12a).
create table public.people (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text check (email is null or char_length(email) between 3 and 320),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
alter table public.people enable row level security;
revoke all on public.people from anon, authenticated, ase_app;

create function app.see_person(p_user_id uuid, p_email text) returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.people as p (user_id, email)
  values (p_user_id, nullif(left(p_email, 320), ''))
  on conflict (user_id) do update
    set last_seen_at = now(), email = coalesce(excluded.email, p.email)
$$;
revoke all on function app.see_person(uuid, text) from public;
grant execute on function app.see_person(uuid, text) to ase_app;

-- 4. Access requests (ADR 0015, rules 4 to 9).
create table public.access_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  email text check (email is null or char_length(email) between 3 and 320),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  building text not null check (char_length(btrim(building)) between 1 and 500),
  company text check (company is null or char_length(btrim(company)) between 1 and 100),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  note text check (note is null or char_length(note) <= 500),
  workspace_id uuid references public.workspaces (id),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null)),
  check (status <> 'approved' or workspace_id is not null)
);
-- One open request per person (rule 6), held by the database.
create unique index access_requests_one_open_idx on public.access_requests (user_id)
  where status = 'pending';
create index access_requests_queue_idx on public.access_requests (created_at)
  where status = 'pending';
alter table public.access_requests enable row level security;
revoke all on public.access_requests from anon, authenticated, ase_app;

-- A person's own latest request, for the website.
create function app.latest_access_request(p_user_id uuid)
returns table (id uuid, status text, created_at timestamptz, decided_at timestamptz,
               workspace_id uuid)
language sql stable security definer set search_path = ''
as $$
  select r.id, r.status, r.created_at, r.decided_at, r.workspace_id
  from public.access_requests r
  where r.user_id = p_user_id
  order by r.created_at desc
  limit 1
$$;
revoke all on function app.latest_access_request(uuid) from public;
grant execute on function app.latest_access_request(uuid) to ase_app;

-- The rules on when a person may ask are the application's; this only
-- writes. A second open request fails on the unique index (23505).
create function app.insert_access_request(p_user_id uuid, p_email text, p_name text,
  p_building text, p_company text)
returns table (id uuid, status text, created_at timestamptz)
language sql volatile security definer set search_path = ''
as $$
  insert into public.access_requests (user_id, email, name, building, company)
  values (p_user_id, nullif(left(p_email, 320), ''), p_name, p_building, nullif(p_company, ''))
  returning id, status, created_at
$$;
revoke all on function app.insert_access_request(uuid, text, text, text, text) from public;
grant execute on function app.insert_access_request(uuid, text, text, text, text) to ase_app;

-- 5. The admin log (rule 3). Append-only.
create table public.admin_actions (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references auth.users (id),
  action text not null check (action ~ '^[a-z_]{1,40}$'),
  target_id uuid,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);
create trigger admin_actions_append_only before update or delete on public.admin_actions
  for each row execute function app.forbid_change();
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from anon, authenticated, ase_app;

-- 6. Platform settings: one row (rules 15 and 17). $10 = 10,000,000 micro-dollars.
create table public.platform_settings (
  id boolean primary key default true check (id),
  claude_monthly_limit_micro_usd bigint not null default 10000000
    check (claude_monthly_limit_micro_usd between 0 and 1000000000000),
  claude_checks_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.platform_settings default values;
alter table public.platform_settings enable row level security;
revoke all on public.platform_settings from anon, authenticated, ase_app;

-- 7. Every Claude call (ADR 0015, Q4 a). The cost is an estimate from tokens.
create table public.claude_calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  model text not null check (char_length(model) between 1 and 100),
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  cost_micro_usd bigint not null check (cost_micro_usd >= 0),
  ok boolean not null,
  created_at timestamptz not null default now()
);
create index claude_calls_created_idx on public.claude_calls (created_at);
create index claude_calls_workspace_idx on public.claude_calls (workspace_id, created_at);
create trigger claude_calls_append_only before update or delete on public.claude_calls
  for each row execute function app.forbid_change();
alter table public.claude_calls enable row level security;
revoke all on public.claude_calls from anon, authenticated, ase_app;

create function app.record_claude_call(p_workspace_id uuid, p_model text, p_input integer,
  p_output integer, p_cost bigint, p_ok boolean) returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.claude_calls (workspace_id, model, input_tokens, output_tokens,
    cost_micro_usd, ok)
  values (p_workspace_id, left(p_model, 100), greatest(p_input, 0), greatest(p_output, 0),
    greatest(p_cost, 0), p_ok)
$$;
revoke all on function app.record_claude_call(uuid, text, integer, integer, bigint, boolean)
  from public;
grant execute on function app.record_claude_call(uuid, text, integer, integer, bigint, boolean)
  to ase_app;

-- May Claude be asked for this workspace? Live workspaces always (rule 15:
-- never held by the limit). Sandboxes only while checks are on and the
-- sandboxes' spend this month is under the limit.
create function app.claude_allowed(p_workspace_id uuid, p_month_start timestamptz)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when coalesce((select w.kind from public.workspaces w where w.id = p_workspace_id), 'live')
         = 'live' then true
    else (select s.claude_checks_enabled from public.platform_settings s)
      and (select coalesce(sum(c.cost_micro_usd), 0)
           from public.claude_calls c
           join public.workspaces w on w.id = c.workspace_id and w.kind = 'sandbox'
           where c.created_at >= p_month_start)
          < (select s.claude_monthly_limit_micro_usd from public.platform_settings s)
  end
$$;
revoke all on function app.claude_allowed(uuid, timestamptz) from public;
grant execute on function app.claude_allowed(uuid, timestamptz) to ase_app;

-- 8. The gate on agent routes (rules 13, 14): what kind of workspace, its
--    status, its daily limit and how many intents it made since p_day_start.
create function app.sandbox_gate(p_workspace_id uuid, p_day_start timestamptz)
returns table (kind text, sandbox_status text, daily_intent_limit integer, intents_today bigint)
language sql stable security definer set search_path = ''
as $$
  select w.kind, w.sandbox_status, w.daily_intent_limit,
    case when w.kind = 'sandbox' then
      (select count(*) from public.spend_intents i
       where i.workspace_id = w.id and i.created_at >= p_day_start)
    else 0 end
  from public.workspaces w
  where w.id = p_workspace_id
$$;
revoke all on function app.sandbox_gate(uuid, timestamptz) from public;
grant execute on function app.sandbox_gate(uuid, timestamptz) to ase_app;

-- 9. A new key for an agent: owner only (ADR 0014, 2.2, rule 4). The old
--    key stops working at once, because only one hash is kept.
create function app.replace_agent_key(p_user_id uuid, p_agent_id uuid, p_hash text,
  p_prefix text)
returns table (agent_id uuid, key_created_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
  update public.agents a
     set api_key_hash = p_hash, key_prefix = p_prefix, key_created_at = now()
   where a.id = p_agent_id
     and exists (select 1 from public.members m
                 where m.workspace_id = a.workspace_id and m.user_id = p_user_id
                   and m.role = 'owner')
     and exists (select 1 from public.workspaces w
                 where w.id = a.workspace_id
                   and (w.kind = 'live' or w.sandbox_status = 'active'))
  returning a.id, a.key_created_at;
end
$$;
revoke all on function app.replace_agent_key(uuid, uuid, text, text) from public;
grant execute on function app.replace_agent_key(uuid, uuid, text, text) to ase_app;

-- 10. Admin reads.
create function app.admin_overview(p_operator uuid, p_day_start timestamptz,
  p_month_start timestamptz)
returns table (
  signed_in bigint, requests bigint, pending bigint, approved bigint, rejected bigint,
  sandboxes bigint, paused bigint,
  calls_today bigint, calls_month bigint,
  input_tokens_month bigint, output_tokens_month bigint,
  cost_month_micro_usd bigint, sandbox_cost_month_micro_usd bigint,
  limit_micro_usd bigint, checks_enabled boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query select
    (select count(*) from public.people),
    (select count(*) from public.access_requests),
    (select count(*) from public.access_requests r where r.status = 'pending'),
    (select count(*) from public.access_requests r where r.status = 'approved'),
    (select count(*) from public.access_requests r where r.status = 'rejected'),
    (select count(*) from public.workspaces w where w.kind = 'sandbox'
       and w.sandbox_status <> 'removed'),
    (select count(*) from public.workspaces w where w.sandbox_status = 'paused'),
    (select count(*) from public.claude_calls c where c.created_at >= p_day_start),
    (select count(*) from public.claude_calls c where c.created_at >= p_month_start),
    (select coalesce(sum(c.input_tokens), 0)::bigint from public.claude_calls c
       where c.created_at >= p_month_start),
    (select coalesce(sum(c.output_tokens), 0)::bigint from public.claude_calls c
       where c.created_at >= p_month_start),
    (select coalesce(sum(c.cost_micro_usd), 0)::bigint from public.claude_calls c
       where c.created_at >= p_month_start),
    (select coalesce(sum(c.cost_micro_usd), 0)::bigint from public.claude_calls c
       join public.workspaces w on w.id = c.workspace_id and w.kind = 'sandbox'
       where c.created_at >= p_month_start),
    s.claude_monthly_limit_micro_usd,
    s.claude_checks_enabled
  from public.platform_settings s;
end
$$;
revoke all on function app.admin_overview(uuid, timestamptz, timestamptz) from public;
grant execute on function app.admin_overview(uuid, timestamptz, timestamptz) to ase_app;

create function app.admin_requests(p_operator uuid, p_status text, p_limit integer)
returns table (id uuid, user_id uuid, email text, name text, building text, company text,
               status text, note text, workspace_id uuid, created_at timestamptz,
               decided_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
  select r.id, r.user_id, r.email, r.name, r.building, r.company, r.status, r.note,
         r.workspace_id, r.created_at, r.decided_at
  from public.access_requests r
  where r.status = p_status
  -- The queue is oldest first (rule 7); decided requests newest first.
  order by case when p_status = 'pending' then r.created_at end asc,
           r.decided_at desc nulls last
  limit least(greatest(p_limit, 1), 200);
end
$$;
revoke all on function app.admin_requests(uuid, text, integer) from public;
grant execute on function app.admin_requests(uuid, text, integer) to ase_app;

create function app.admin_sandboxes(p_operator uuid, p_day_start timestamptz,
  p_month_start timestamptz)
returns table (workspace_id uuid, name text, owner_email text, created_at timestamptz,
               sandbox_status text, daily_intent_limit integer, intents_today bigint,
               intents_month bigint, claude_calls_month bigint, cost_month_micro_usd bigint,
               last_activity_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
  select w.id, w.name,
    (select r.email from public.access_requests r
      where r.workspace_id = w.id order by r.created_at limit 1),
    w.created_at, w.sandbox_status, w.daily_intent_limit,
    (select count(*) from public.spend_intents i
      where i.workspace_id = w.id and i.created_at >= p_day_start),
    (select count(*) from public.spend_intents i
      where i.workspace_id = w.id and i.created_at >= p_month_start),
    (select count(*) from public.claude_calls c
      where c.workspace_id = w.id and c.created_at >= p_month_start),
    (select coalesce(sum(c.cost_micro_usd), 0)::bigint from public.claude_calls c
      where c.workspace_id = w.id and c.created_at >= p_month_start),
    (select max(i.created_at) from public.spend_intents i where i.workspace_id = w.id)
  from public.workspaces w
  where w.kind = 'sandbox'
  order by w.created_at desc;
end
$$;
revoke all on function app.admin_sandboxes(uuid, timestamptz, timestamptz) from public;
grant execute on function app.admin_sandboxes(uuid, timestamptz, timestamptz) to ase_app;

-- 11. Admin writes. Each one is logged.

-- Approve (rule 8): the sandbox, its owner, agent, mandate and sandbox naira,
-- at once or not at all. Approving twice returns the first sandbox. The key
-- hash and prefix come from the API and the key itself is thrown away: the
-- owner makes the key they will use (ADR 0014, 2.2, rule 4).
create function app.admin_approve_request(p_operator uuid, p_request_id uuid,
  p_key_hash text, p_key_prefix text)
returns table (workspace_id uuid, agent_id uuid, created boolean)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.access_requests%rowtype;
  ws uuid;
  ag uuid;
  txn uuid := gen_random_uuid();
begin
  perform app.require_operator(p_operator);
  select * into r from public.access_requests where id = p_request_id for update;
  if not found then
    return;
  end if;
  if r.status = 'approved' then
    return query select r.workspace_id,
      (select a.id from public.agents a where a.workspace_id = r.workspace_id
        order by a.created_at limit 1), false;
    return;
  end if;
  if r.status <> 'pending' then
    raise exception 'request is %', r.status using errcode = 'P0001';
  end if;
  if exists (select 1 from public.members m where m.user_id = r.user_id) then
    raise exception 'already a member of a workspace' using errcode = 'P0001';
  end if;

  insert into public.workspaces (name, kind, sandbox_status, daily_intent_limit)
  values (left('Sandbox: ' || btrim(r.name), 100), 'sandbox', 'active', 50)
  returning id into ws;
  insert into public.members (workspace_id, user_id, role) values (ws, r.user_id, 'owner');
  insert into public.agents (workspace_id, name, api_key_hash, key_prefix)
  values (ws, 'Sandbox agent', p_key_hash, p_key_prefix)
  returning id into ag;
  -- ADR 0014, 2.2, rule 3: USD, $500 a month, any merchant, approval above
  -- $100. The purpose is what they said they will build (ADR 0015, B8).
  insert into public.mandates (workspace_id, agent_id, version, purpose, currency, period,
    budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
    max_requests_per_hour, active_from)
  values (ws, ag, 1, btrim(r.building), 'USD', 'month', 50000, 50000, 10000,
    '{"card": {"mode": "deny", "merchants": []}}'::jsonb, 30, now());
  -- N2,000,000.00 of sandbox naira, in kobo. Not real money.
  insert into public.ledger_accounts (workspace_id, kind, currency)
  values (ws, 'external', 'NGN'), (ws, 'wallet', 'NGN');
  insert into public.ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
  select ws, txn, a.id,
         case a.kind when 'external' then -200000000::bigint else 200000000::bigint end, 'NGN'
  from public.ledger_accounts a where a.workspace_id = ws;

  update public.access_requests
     set status = 'approved', workspace_id = ws, decided_by = p_operator, decided_at = now()
   where id = r.id;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator, 'approve_request', r.id, jsonb_build_object('workspace_id', ws));
  return query select ws, ag, true;
end
$$;
revoke all on function app.admin_approve_request(uuid, uuid, text, text) from public;
grant execute on function app.admin_approve_request(uuid, uuid, text, text) to ase_app;

-- Reject (rule 9). False if the request is not waiting.
create function app.admin_reject_request(p_operator uuid, p_request_id uuid, p_note text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  update public.access_requests
     set status = 'rejected', note = nullif(left(p_note, 500), ''), decided_by = p_operator,
         decided_at = now()
   where id = p_request_id and status = 'pending';
  if not found then
    return false;
  end if;
  insert into public.admin_actions (operator_id, action, target_id)
  values (p_operator, 'reject_request', p_request_id);
  return true;
end
$$;
revoke all on function app.admin_reject_request(uuid, uuid, text) from public;
grant execute on function app.admin_reject_request(uuid, uuid, text) to ase_app;

-- Pause, resume, change the daily limit or remove a sandbox (rules 13, 14,
-- 16). Removing pauses it for good and takes away the members; the data
-- stays (ADR 0011). False if there is no such sandbox, or it was removed.
create function app.admin_update_sandbox(p_operator uuid, p_workspace_id uuid, p_action text,
  p_limit integer)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  if p_action not in ('pause', 'resume', 'limit', 'remove') then
    raise exception 'unknown action %', p_action using errcode = '22023';
  end if;
  update public.workspaces w
     set sandbox_status = case p_action
           when 'pause' then 'paused'
           when 'resume' then 'active'
           when 'remove' then 'removed'
           else w.sandbox_status end,
         daily_intent_limit = case when p_action = 'limit' then p_limit
           else w.daily_intent_limit end
   where w.id = p_workspace_id and w.kind = 'sandbox' and w.sandbox_status <> 'removed';
  if not found then
    return false;
  end if;
  if p_action = 'remove' then
    delete from public.members m where m.workspace_id = p_workspace_id;
  end if;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator, p_action || '_sandbox', p_workspace_id,
          case when p_action = 'limit' then jsonb_build_object('limit', p_limit)
               else '{}'::jsonb end);
  return true;
end
$$;
revoke all on function app.admin_update_sandbox(uuid, uuid, text, integer) from public;
grant execute on function app.admin_update_sandbox(uuid, uuid, text, integer) to ase_app;

-- The Claude limit and the off switch (rules 15, 17). A null leaves a value.
create function app.admin_update_settings(p_operator uuid, p_limit_micro_usd bigint,
  p_checks_enabled boolean)
returns table (limit_micro_usd bigint, checks_enabled boolean)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  update public.platform_settings s
     set claude_monthly_limit_micro_usd = coalesce(p_limit_micro_usd,
           s.claude_monthly_limit_micro_usd),
         claude_checks_enabled = coalesce(p_checks_enabled, s.claude_checks_enabled),
         updated_at = now();
  insert into public.admin_actions (operator_id, action, details)
  values (p_operator, 'update_settings', jsonb_strip_nulls(jsonb_build_object(
    'limit_micro_usd', p_limit_micro_usd, 'checks_enabled', p_checks_enabled)));
  return query select s.claude_monthly_limit_micro_usd, s.claude_checks_enabled
               from public.platform_settings s;
end
$$;
revoke all on function app.admin_update_settings(uuid, bigint, boolean) from public;
grant execute on function app.admin_update_settings(uuid, bigint, boolean) to ase_app;

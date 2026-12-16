-- 0028: the payments desk (ADR 0017, decision D1 (a)). Every workspace gets
-- one built-in agent, "Payments desk", with a naira and a dollar mandate.
-- A payment a person prepares belongs to it, so every check, receipt and
-- ledger entry from Units 1 to 12 works unchanged. The desk has no key: no
-- program can sign in as it.

-- 1. Which agent is the desk. Its key columns are empty, so the key lookups
--    from 0009 and 0027 can never find it.
alter table public.agents add column is_desk boolean not null default false;
alter table public.agents alter column api_key_hash drop not null;
alter table public.agents alter column key_prefix drop not null;
alter table public.agents add constraint agents_desk_has_no_key
  check ((key_prefix is null) = is_desk and (api_key_hash is null) = is_desk);
create unique index agents_one_desk on public.agents (workspace_id) where is_desk;

-- The desk keeps its name, stays active and never gets a key. A pause stops
-- the agents, never the desk (ADR 0016 rule 23; ADR 0017, D3).
create function app.agents_keep_desk() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.is_desk and (to_jsonb(new) is distinct from to_jsonb(old)) then
    raise exception 'the payments desk does not change' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.agents_keep_desk() from public;
-- Named to fire after agents_guard, so a column outside the guard's list
-- gets the guard's own message.
create trigger agents_keep_desk before update on public.agents
  for each row execute function app.agents_keep_desk();

-- The copy into api_keys (0027) skips the desk, which has no key.
create or replace function app.agents_copy_key() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.key_prefix is null then
    return null;
  end if;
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

-- Keys from 0027 are never made for the desk.
create function app.api_keys_not_desk() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.agents a where a.id = new.agent_id and a.is_desk) then
    raise exception 'the payments desk has no keys' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.api_keys_not_desk() from public;
create trigger api_keys_not_desk before insert on public.api_keys
  for each row execute function app.api_keys_not_desk();

-- 2. Only the desk's mandates may name every saved payee. The first payment
--    to a new payee still needs a person (rule 13).
create function app.mandates_every_saved() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.payee_rules -> 'transfer' ? 'everySaved' or new.payee_rules -> 'bill' ? 'everySaved')
     and not exists (select 1 from public.agents a where a.id = new.agent_id and a.is_desk) then
    raise exception 'only the payments desk may pay every saved payee' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.mandates_every_saved() from public;
create trigger mandates_every_saved before insert on public.mandates
  for each row execute function app.mandates_every_saved();

-- 3. A payment a person prepares is the desk's, and the desk's payments are
--    all prepared by a person.
create function app.spend_intents_desk() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  desk boolean;
begin
  select a.is_desk into desk from public.agents a where a.id = new.agent_id;
  if coalesce(desk, false) <> (new.prepared_by is not null) then
    raise exception 'a payment a person prepares goes through the payments desk, and only then'
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_desk() from public;
create trigger spend_intents_desk before insert on public.spend_intents
  for each row execute function app.spend_intents_desk();

-- 4. Every workspace gets its desk: one now for each that exists, and one
--    with each new workspace. The figures are defaults; an owner changes
--    them with a new mandate version, as with any mandate.
--    Naira: up to N50,000,000 a payment and N100,000,000 a month; a person
--    approves above N600,000 (the ladder's draft, rule 11). Transfers and
--    bills to any saved payee.
--    Dollars: up to $1,000 a payment and $5,000 a month on a card, any
--    merchant; a person approves above $100.
create function app.add_desk(p_workspace_id uuid) returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  desk uuid;
begin
  insert into public.agents (workspace_id, name, is_desk)
  values (p_workspace_id, 'Payments desk', true)
  returning id into desk;
  insert into public.mandates (workspace_id, agent_id, version, purpose, currency, period,
    budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
    max_requests_per_hour, active_from)
  values
    (p_workspace_id, desk, 1, 'Payments people prepare on the desk', 'NGN', 'month',
     10000000000, 5000000000, 60000000,
     '{"transfer": {"payeeIds": [], "tags": [], "everySaved": true},
       "bill": {"payeeIds": [], "tags": [], "everySaved": true}}'::jsonb, 120, now()),
    (p_workspace_id, desk, 2, 'Card payments people prepare on the desk', 'USD', 'month',
     500000, 100000, 10000, '{"card": {"mode": "deny", "merchants": []}}'::jsonb, 120, now());
  return desk;
end
$$;
revoke all on function app.add_desk(uuid) from public;

create function app.workspace_desk() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.add_desk(new.id);
  return null;
end
$$;
revoke all on function app.workspace_desk() from public;
create trigger workspace_desk after insert on public.workspaces
  for each row execute function app.workspace_desk();
select app.add_desk(w.id) from public.workspaces w;

-- 5. Approving a sandbox twice returns its own agent, never the desk.
create or replace function app.admin_approve_request(p_operator uuid, p_request_id uuid,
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
         and not a.is_desk order by a.created_at limit 1), false;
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

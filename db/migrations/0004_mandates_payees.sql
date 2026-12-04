-- 0004: mandates (ADR 0003) and payees (ADR 0004).

create table public.mandates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  agent_id uuid not null,
  version integer not null check (version >= 1),
  purpose text not null check (char_length(btrim(purpose)) between 1 and 500),
  currency text not null check (currency in ('NGN', 'USD')),
  period text not null check (period in ('day', 'week', 'month')),
  budget_minor bigint not null check (budget_minor > 0),
  single_cap_minor bigint not null check (single_cap_minor > 0),
  approval_threshold_minor bigint not null check (approval_threshold_minor >= 0),
  -- { "card": {mode, merchants}, "transfer": {payeeIds, tags}, "bill": {...} }
  -- Full validation is in domain (validatePayeeRules); the database checks
  -- the shape and that each rail is in the mandate's currency.
  payee_rules jsonb not null check (jsonb_typeof(payee_rules) = 'object'),
  max_requests_per_hour integer not null check (max_requests_per_hour between 1 and 10000),
  time_window jsonb check (time_window is null or jsonb_typeof(time_window) = 'object'),
  active_from timestamptz not null,
  revoked_at timestamptz check (revoked_at is null or revoked_at >= active_from),
  created_at timestamptz not null default now(),
  unique (agent_id, version),
  unique (workspace_id, id),
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id),
  check (single_cap_minor <= budget_minor),
  check (approval_threshold_minor <= single_cap_minor),
  check (
    (payee_rules - 'card' - 'transfer' - 'bill') = '{}'::jsonb
    and payee_rules <> '{}'::jsonb
  ),
  check (
    (currency = 'USD' and not (payee_rules ?| array['transfer', 'bill']))
    or (currency = 'NGN' and not (payee_rules ? 'card'))
  )
);
create index mandates_agent_idx on public.mandates (agent_id, version desc);

-- Only revoked_at may change, and only once, from null.
create function app.mandates_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on mandates is not allowed: edits create a new version'
      using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - 'revoked_at') is distinct from (to_jsonb(old) - 'revoked_at') then
    raise exception 'a mandate is never edited: create a new version' using errcode = 'P0001';
  end if;
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'a revoked mandate stays revoked' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger mandates_guard before update or delete on public.mandates
  for each row execute function app.mandates_guard();

create table public.payees (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  kind text not null check (kind in ('bank_account', 'biller')),
  label text not null check (char_length(btrim(label)) between 1 and 100),
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  bank_code text check (bank_code ~ '^[0-9]{3,6}$'),
  -- 10-digit NUBAN, stored in full (ADR 0004 A10). Approvers read only
  -- account_last4; the full number is for owners (column grants below).
  account_number text check (account_number ~ '^[0-9]{10}$'),
  account_last4 text generated always as (right(account_number, 4)) stored,
  verified_name text check (char_length(btrim(verified_name)) between 1 and 100),
  biller_id text check (biller_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  customer_ref text check (customer_ref ~ '^[A-Za-z0-9-]{1,64}$'),
  status text not null default 'cooling_off' check (status in ('cooling_off', 'active', 'disabled')),
  active_from timestamptz not null,
  added_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check (active_from >= created_at),
  check (
    (kind = 'bank_account'
      and bank_code is not null and account_number is not null and verified_name is not null
      and biller_id is null and customer_ref is null)
    or (kind = 'biller'
      and biller_id is not null and customer_ref is not null
      and bank_code is null and account_number is null and verified_name is null)
  )
);
-- One live payee per account or meter: new details mean a new payee, and
-- the old one is disabled first.
create unique index payees_live_account_idx on public.payees (workspace_id, bank_code, account_number)
  where kind = 'bank_account' and status <> 'disabled';
create unique index payees_live_biller_idx on public.payees (workspace_id, biller_id, customer_ref)
  where kind = 'biller' and status <> 'disabled';
create index payees_tags_idx on public.payees using gin (tags);

-- Payees are never edited. Status moves cooling_off -> active, or anything
-- -> disabled, and never back.
create function app.payees_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on payees is not allowed: disable the payee' using errcode = 'P0001';
  end if;
  -- account_last4 is generated: in a BEFORE trigger NEW does not have it yet,
  -- so it is left out. It follows account_number, which is compared.
  if (to_jsonb(new) - array['status', 'account_last4'])
     is distinct from (to_jsonb(old) - array['status', 'account_last4']) then
    raise exception 'a payee is never edited: disable it and add a new one'
      using errcode = 'P0001';
  end if;
  if new.status is distinct from old.status and not (
    (old.status = 'cooling_off' and new.status = 'active')
    or new.status = 'disabled'
  ) then
    raise exception 'payee status cannot go from % to %', old.status, new.status
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
-- The cooling-off period is the database's decision, not the caller's: on
-- insert, created_at is now and active_from is now plus the workspace's
-- cooling-off minutes, whatever the insert said. Every new payee starts
-- cooling off.
create function app.payees_cooling_off() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  minutes integer;
begin
  select w.payee_cooling_off_minutes into strict minutes
  from public.workspaces w where w.id = new.workspace_id;
  new.created_at := now();
  new.active_from := now() + make_interval(mins => minutes);
  new.status := 'cooling_off';
  return new;
end
$$;
create trigger payees_cooling_off before insert on public.payees
  for each row execute function app.payees_cooling_off();

create trigger payees_guard before update or delete on public.payees
  for each row execute function app.payees_guard();

alter table public.mandates enable row level security;
alter table public.payees enable row level security;

create policy mandates_app on public.mandates to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy mandates_member_read on public.mandates for select to authenticated
  using (app.is_member(workspace_id));
create policy mandates_owner_insert on public.mandates for insert to authenticated
  with check (app.is_owner(workspace_id));
create policy mandates_owner_revoke on public.mandates for update to authenticated
  using (app.is_owner(workspace_id)) with check (app.is_owner(workspace_id));

create policy payees_app on public.payees to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy payees_member_read on public.payees for select to authenticated
  using (app.is_member(workspace_id));
create policy payees_owner_insert on public.payees for insert to authenticated
  with check (app.is_owner(workspace_id) and added_by = auth.uid());
create policy payees_owner_disable on public.payees for update to authenticated
  using (app.is_owner(workspace_id)) with check (app.is_owner(workspace_id));

-- The full account number, for owners only. Approvers use account_last4.
create function app.payee_account_number(payee uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select p.account_number from public.payees p
  where p.id = payee and app.is_owner(p.workspace_id)
$$;
revoke all on function app.payee_account_number(uuid) from public;
grant execute on function app.payee_account_number(uuid) to authenticated;

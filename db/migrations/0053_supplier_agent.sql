-- 0053: the supplier agent pays bills (unit 65; ADR 0021, approved on 29
-- December 2026). Needs 0051 and 0052.
--
-- Every payment goes through the same engine as any other payment. What this
-- adds:
--
-- 1. The supplier agent: one per workspace that has a supplier, with no key.
-- 2. An owner's yes to the bank's own name, so a new supplier skips the
--    24-hour wait (rule 9), as 0052 did for repeating bills.
-- 3. More to know about a bill: paid, declined, and what it waits for.
-- 4. supplier_bill_attempts: which payment was made for which bill. This table
--    is what makes "one bill, one live payment" true (rule 12), whatever the
--    code does.
-- 5. The checks on a payment the supplier agent makes.
-- 6. When the runner looks again.
-- 7. Who may approve a bill they recorded (question 1).
-- 8. Regular bills, weekly or monthly (rule 13).
-- 9. Notices about bills.
--
-- Safe to apply before the code that uses it: until then nothing makes a
-- payment for a bill.

-- 1. The supplier agent ------------------------------------------------------
alter table public.agents
  add column is_supplier_agent boolean not null default false;
alter table public.agents drop constraint agents_desk_has_no_key;
alter table public.agents add constraint agents_desk_has_no_key
  check ((key_prefix is null) = (is_desk or connected_with_oauth or is_supplier_agent)
     and (api_key_hash is null) = (is_desk or connected_with_oauth or is_supplier_agent)
     and is_desk::int + connected_with_oauth::int + is_supplier_agent::int <= 1);
create unique index agents_one_supplier_agent on public.agents (workspace_id)
  where is_supplier_agent;

-- An owner may pause it and start it again (ADR 0021 rule 3). Nothing else
-- about it changes, and no other agent becomes it.
create function app.agents_keep_supplier_agent() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (old.is_supplier_agent or new.is_supplier_agent)
     and (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'the supplier agent does not change, except to pause it' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.agents_keep_supplier_agent() from public;
create trigger agents_keep_supplier_agent before update on public.agents
  for each row execute function app.agents_keep_supplier_agent();

create or replace function app.api_keys_not_desk() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.agents a where a.id = new.agent_id and a.is_desk) then
    raise exception 'the payments desk has no keys' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.agents a where a.id = new.agent_id and a.is_supplier_agent) then
    raise exception 'the supplier agent has no keys' using errcode = 'P0001';
  end if;
  return new;
end
$$;

-- When the runner looks at a workspace's bills. One row per supplier agent.
create table public.supplier_runner (
  workspace_id uuid primary key references public.workspaces (id),
  next_run_at timestamptz,
  lease_until timestamptz
);
create index supplier_runner_due_idx on public.supplier_runner (next_run_at)
  where next_run_at is not null;
-- Only the functions below touch it.
alter table public.supplier_runner enable row level security;
revoke all on public.supplier_runner from anon, authenticated, ase_app;

create function app.wake_suppliers(p_workspace_id uuid) returns void
language sql security definer set search_path = ''
as $$
  update public.supplier_runner set next_run_at = least(coalesce(next_run_at, now()), now())
  where workspace_id = p_workspace_id
$$;
revoke all on function app.wake_suppliers(uuid) from public;

-- Its rules are a first draft an owner can change: up to N10,000,000 a
-- payment and N25,000,000 a week, a person approves above N600,000, and 120
-- requests an hour like the desk (ADR 0021 section 8).
create function app.add_supplier_agent(p_workspace_id uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  ag uuid;
begin
  insert into public.agents (workspace_id, name, is_supplier_agent)
  values (p_workspace_id, 'Supplier agent', true)
  on conflict (workspace_id) where is_supplier_agent do nothing
  returning id into ag;
  if ag is null then
    return;
  end if;
  insert into public.mandates (workspace_id, agent_id, version, purpose, currency, period,
    budget_minor, single_cap_minor, approval_threshold_minor, payee_rules,
    max_requests_per_hour, active_from)
  values (p_workspace_id, ag, 1,
    'Pay this business''s own suppliers the bills its people recorded', 'NGN', 'week',
    2500000000, 1000000000, 60000000,
    '{"transfer": {"payeeIds": [], "tags": [], "everySaved": true}}'::jsonb, 120, now());
  insert into public.supplier_runner (workspace_id, next_run_at) values (p_workspace_id, now());
end
$$;
revoke all on function app.add_supplier_agent(uuid) from public;

create function app.suppliers_add_agent() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.add_supplier_agent(new.workspace_id);
  return null;
end
$$;
revoke all on function app.suppliers_add_agent() from public;
create trigger suppliers_add_agent after insert on public.suppliers
  for each row execute function app.suppliers_add_agent();
select app.add_supplier_agent(s.workspace_id)
from (select distinct workspace_id from public.suppliers) s;

-- Approving a sandbox twice returns its own agent, never a built-in one.
do $$
declare
  def text := pg_get_functiondef('app.admin_approve_request(uuid,uuid,text,text)'::regprocedure);
begin
  if position('and not a.is_desk order by' in def) = 0 then
    raise exception 'app.admin_approve_request is not as 0053 expects';
  end if;
  execute replace(def, 'and not a.is_desk order by',
    'and not a.is_desk and not a.is_supplier_agent order by');
end
$$;

-- 2. The owner's yes to the bank's name (rule 9) ------------------------------
alter table public.supplier_terms
  add column payee_confirmed_name text
    check (char_length(btrim(payee_confirmed_name)) between 1 and 100),
  -- When they had last signed in, from their token: the proof the API checked.
  add column payee_signed_in_at timestamptz,
  add constraint supplier_terms_payee_confirmed check (
    (payee_confirmed_name is null) = (payee_signed_in_at is null));

-- Never for bank details that replaced another payee's: those always wait.
create function app.supplier_terms_confirm_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.payee_confirmed_name is null then
    return new;
  end if;
  if not exists (select 1 from public.payees p
                 where p.workspace_id = new.workspace_id and p.id = new.payee_id
                   and p.kind = 'bank_account' and p.status <> 'disabled'
                   and p.replaces_payee_id is null
                   and p.verified_name = new.payee_confirmed_name) then
    raise exception 'this payee can''t be confirmed under that name' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function app.supplier_terms_confirm_guard() from public;
create trigger supplier_terms_confirm_guard before insert on public.supplier_terms
  for each row execute function app.supplier_terms_confirm_guard();

-- 8 (first, because bills name them). Regular bills (rule 13) ------------------
-- A regular makes its bill 3 days before the due date. With no amount, the
-- figure changes and a person gives it each time. Facts are never edited:
-- stop it and set up another.
create table public.supplier_regulars (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  supplier_id uuid not null,
  branch_id uuid,
  amount_minor bigint check (amount_minor between 1 and 1000000000000000),
  every text not null check (every in ('week', 'month')),
  first_due date not null,
  set_by uuid not null references auth.users (id),
  -- The person's Idempotency-Key, so a retry never sets it up twice.
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  created_at timestamptz not null default now(),
  stopped_by uuid references auth.users (id),
  stopped_at timestamptz,
  -- The latest date dealt with: its bill was made, or the date passed.
  done_through date,
  -- The date a figure was last asked for, and on which day.
  figure_due date,
  reminded_on date,
  unique (workspace_id, id),
  unique (workspace_id, set_by, idempotency_key),
  foreign key (workspace_id, supplier_id) references public.suppliers (workspace_id, id),
  foreign key (workspace_id, branch_id) references public.branches (workspace_id, id),
  check ((stopped_by is null) = (stopped_at is null))
);
create index supplier_regulars_live_idx on public.supplier_regulars (workspace_id, created_at)
  where stopped_at is null;

create function app.supplier_regulars_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  today date := (now() at time zone 'Africa/Lagos')::date;
  loose text[] := array['stopped_by', 'stopped_at', 'done_through', 'figure_due', 'reminded_on'];
begin
  if tg_op = 'DELETE' then
    raise exception 'regular bills are never deleted: stop them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - loose) is distinct from (to_jsonb(old) - loose) then
      raise exception 'a regular bill is never edited: stop it and set up another'
        using errcode = 'P0001';
    end if;
    if old.stopped_at is not null then
      raise exception 'a stopped regular bill stays stopped' using errcode = 'P0001';
    end if;
    if new.done_through < old.done_through then
      raise exception 'a regular bill does not go back to an earlier date' using errcode = 'P0001';
    end if;
    if new.stopped_at is not null then
      if not exists (
        select 1 from public.members m
        where m.workspace_id = new.workspace_id and m.user_id = new.stopped_by
          and m.role in ('owner', 'payer')
      ) then
        raise exception 'only an owner or payer stops a regular bill' using errcode = 'P0001';
      end if;
      new.stopped_at := now();
    end if;
    return new;
  end if;
  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.set_by
      and m.role in ('owner', 'payer')
  ) then
    raise exception 'only an owner or payer sets up a regular bill' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.suppliers s
    where s.workspace_id = new.workspace_id and s.id = new.supplier_id and s.stopped_at is null
  ) then
    raise exception 'a stopped supplier takes no new bills' using errcode = 'P0001';
  end if;
  if new.branch_id is not null and not exists (
    select 1 from public.branches b
    where b.workspace_id = new.workspace_id and b.id = new.branch_id and b.closed_at is null
  ) then
    raise exception 'the branch is closed or not in this workspace' using errcode = 'P0001';
  end if;
  if new.first_due < today or new.first_due > today + 366 then
    raise exception 'a regular bill is first due today or within a year' using errcode = 'P0001';
  end if;
  new.created_at := now();
  new.stopped_by := null;
  new.stopped_at := null;
  new.done_through := null;
  new.figure_due := null;
  new.reminded_on := null;
  return new;
end
$$;
revoke all on function app.supplier_regulars_guard() from public;
create trigger supplier_regulars_guard before insert or update or delete on public.supplier_regulars
  for each row execute function app.supplier_regulars_guard();

-- 3. What else is known about a bill -------------------------------------------
-- paid: its payment settled. declined: a person said no, which closes it
-- (rule 17). waiting_for says why an open bill isn't paid yet, for people and
-- for the runner; the facts stay as they were.
alter table public.supplier_bills
  add column regular_id uuid,
  add column closed_at timestamptz,
  add column waiting_for text check (waiting_for ~ '^[a-z_]{1,64}$'),
  add column waiting_since timestamptz,
  -- The most recent limits that stopped it, by the engine's rule names.
  add column limits_stopping text[],
  -- How many times people were told about what it waits for.
  add column told smallint not null default 0 check (told between 0 and 3),
  add column look_at timestamptz,
  -- A person said "try again": tries up to this one no longer count.
  add column tries_from smallint not null default 0 check (tries_from >= 0),
  add constraint supplier_bills_regular_fk foreign key (workspace_id, regular_id)
    references public.supplier_regulars (workspace_id, id),
  add constraint supplier_bills_one_per_regular unique (regular_id, due_on),
  add constraint supplier_bills_waiting check ((waiting_for is null) = (waiting_since is null)),
  drop constraint supplier_bills_status_check;
alter table public.supplier_bills
  add constraint supplier_bills_status_check
    check (status in ('open', 'paid', 'declined', 'cancelled')),
  add constraint supplier_bills_closed
    check ((status in ('paid', 'declined')) = (closed_at is not null));

-- A declined bill gives its invoice number back, as a cancelled one does.
drop index public.supplier_bills_one_invoice;
create unique index supplier_bills_one_invoice on public.supplier_bills (supplier_id, invoice_key)
  where status not in ('cancelled', 'declined');
create index supplier_bills_closed_idx
  on public.supplier_bills (workspace_id, status, closed_at desc, seq desc)
  where status in ('paid', 'declined');

-- 4. Payments made for bills (rule 12) -------------------------------------------
create table public.supplier_bill_attempts (
  workspace_id uuid not null,
  bill_id uuid not null,
  attempt_no smallint not null check (attempt_no >= 1),
  supplier_id uuid not null,
  intent_id uuid not null unique,
  amount_minor bigint not null,
  -- The Monday, Lagos time, of the week it was made in.
  week date not null,
  -- True while the agent pays it by itself; false once a person is asked.
  auto boolean not null,
  -- True until it ends with no money sent. A settled payment stays live, so
  -- its bill can never be paid again.
  live boolean not null default true,
  -- What the owner allowed a week when it was made, and how much of the week
  -- was used with it. The receipt shows them, so they never change.
  weekly_allowance_minor bigint not null,
  week_used_minor bigint not null,
  created_at timestamptz not null,
  ended_at timestamptz,
  primary key (bill_id, attempt_no),
  foreign key (workspace_id, bill_id) references public.supplier_bills (workspace_id, id),
  foreign key (workspace_id, supplier_id) references public.suppliers (workspace_id, id),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  check (live = (ended_at is null))
);
-- Rule 12, in one line.
create unique index supplier_bill_attempts_one_live on public.supplier_bill_attempts (bill_id)
  where live;
create index supplier_bill_attempts_week_idx
  on public.supplier_bill_attempts (supplier_id, week) where live;
-- One business's week, without reading every business's payments.
create index supplier_bill_attempts_workspace_week_idx
  on public.supplier_bill_attempts (workspace_id, auto, week) where live;

-- What the agent paid a supplier by itself in a week, or is paying now.
create function app.supplier_week_used(p_supplier uuid, p_week date) returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(a.amount_minor), 0)::bigint from public.supplier_bill_attempts a
  where a.supplier_id = p_supplier and a.week = p_week and a.live and a.auto
$$;
revoke all on function app.supplier_week_used(uuid, date) from public;

create or replace function app.supplier_bills_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  today date := (now() at time zone 'Africa/Lagos')::date;
  -- What may change on a bill. invoice_key is worked out after this trigger,
  -- so it is empty in `new`; nobody can write it.
  loose text[] := array['status', 'cancelled_by', 'cancelled_at', 'closed_at', 'invoice_key',
    'waiting_for', 'waiting_since', 'limits_stopping', 'told', 'look_at', 'tries_from'];
  s record;
  last_status text;
begin
  if tg_op = 'DELETE' then
    raise exception 'bills are never deleted: cancel them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - loose) is distinct from (to_jsonb(old) - loose) then
      raise exception 'a bill is never edited: cancel it and record another' using errcode = 'P0001';
    end if;
    -- Only a payment the bank gave back opens a paid bill again.
    if old.status <> 'open' and not (old.status = 'paid' and new.status = 'open') then
      raise exception 'a % bill does not change', old.status using errcode = 'P0001';
    end if;
    if new.status is not distinct from old.status then
      return new;
    end if;
    if new.status = 'cancelled' then
      if not exists (
        select 1 from public.members m
        where m.workspace_id = new.workspace_id and m.user_id = new.cancelled_by
          and m.role in ('owner', 'payer')
      ) then
        raise exception 'only an owner or payer cancels a bill' using errcode = 'P0001';
      end if;
      if exists (select 1 from public.supplier_bill_attempts a where a.bill_id = new.id and a.live) then
        raise exception 'a bill with a payment out is not cancelled' using errcode = 'P0001';
      end if;
      new.cancelled_at := now();
    else
      -- Its payments say whether it is paid; nobody says it for them.
      select i.status into last_status from public.supplier_bill_attempts a
      join public.spend_intents i on i.id = a.intent_id
      where a.bill_id = new.id order by a.attempt_no desc limit 1;
      if new.status = 'paid' and last_status is distinct from 'settled'
         or new.status = 'declined' and last_status is distinct from 'rejected'
         or new.status = 'open' and last_status is not distinct from 'settled' then
        raise exception 'the bill''s payment does not say it is %', new.status using errcode = 'P0001';
      end if;
      new.closed_at := case when new.status <> 'open' then now() end;
    end if;
    new.waiting_for := null;
    new.waiting_since := null;
    new.limits_stopping := null;
    new.look_at := null;
    return new;
  end if;

  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.recorded_by
      and m.role in ('owner', 'payer')
  ) then
    raise exception 'only an owner or payer records a bill' using errcode = 'P0001';
  end if;
  if new.status <> 'open' then
    raise exception 'a bill starts open' using errcode = 'P0001';
  end if;
  -- One bill at a time for a supplier, so two people recording the same bill
  -- at once can't both miss the other's.
  select x.stopped_at into s from public.suppliers x
  where x.workspace_id = new.workspace_id and x.id = new.supplier_id for update;
  if not found then
    raise exception 'there is no such supplier' using errcode = 'P0001';
  end if;
  if s.stopped_at is not null then
    raise exception 'a stopped supplier takes no new bills' using errcode = 'P0001';
  end if;
  if new.branch_id is not null and not exists (
    select 1 from public.branches b
    where b.workspace_id = new.workspace_id and b.id = new.branch_id and b.closed_at is null
  ) then
    raise exception 'the branch is closed or not in this workspace' using errcode = 'P0001';
  end if;
  if new.due_on > today + 366 or new.due_on < today - 90 then
    raise exception 'a bill is due within a year, or at most 90 days ago' using errcode = 'P0001';
  end if;
  if new.replaces_bill_id is not null and not exists (
    select 1 from public.supplier_bills o
    where o.workspace_id = new.workspace_id and o.id = new.replaces_bill_id
      and o.status = 'cancelled'
  ) then
    raise exception 'a correction names a cancelled bill' using errcode = 'P0001';
  end if;
  if new.regular_id is not null and not exists (
    select 1 from public.supplier_regulars r
    where r.workspace_id = new.workspace_id and r.id = new.regular_id and r.stopped_at is null
      and r.supplier_id = new.supplier_id and r.branch_id is not distinct from new.branch_id
      and (r.amount_minor is null or r.amount_minor = new.amount_minor)
  ) then
    raise exception 'the bill is not what its regular says' using errcode = 'P0001';
  end if;
  -- Rule 11, worked out here whatever the caller says, so it can't be hidden.
  -- A declined bill counts: recording it again never gets past a person's no.
  new.repeat_of := (
    select o.id from public.supplier_bills o
    where o.supplier_id = new.supplier_id and o.status <> 'cancelled'
      and o.branch_id is not distinct from new.branch_id
      and o.amount_minor = new.amount_minor
      and abs(o.due_on - new.due_on) < 7
    order by o.seq desc limit 1
  );
  new.created_at := now();
  new.cancelled_by := null;
  new.cancelled_at := null;
  new.closed_at := null;
  new.waiting_for := null;
  new.waiting_since := null;
  new.limits_stopping := null;
  new.told := 0;
  new.look_at := null;
  new.tries_from := 0;
  return new;
end
$$;

-- 5. A payment the supplier agent makes ---------------------------------------
-- 0043 let only the desk use a standing approval, and never zero. Zero means
-- "always ask", which the supplier agent needs. Who may use one is now in the
-- trigger below, because a check can't read the agents table.
alter table public.spend_intents drop constraint spend_intents_standing_approval;
alter table public.spend_intents add constraint spend_intents_standing_approval check (
  standing_approval_minor is null
  or standing_approval_minor between 0 and 1000000000000000);

-- The bill a payment is for, from its key "supplier-bill:<bill>:<attempt>".
create function app.bill_of_key(p_key text) returns uuid
language sql immutable set search_path = ''
as $$
  select case when p_key ~ '^supplier-bill:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[1-9][0-9]{0,3}$'
    then split_part(p_key, ':', 2)::uuid end
$$;
revoke all on function app.bill_of_key(text) from public;

create function app.spend_intents_supplier_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  supplier_agent boolean;
  bill public.supplier_bills%rowtype;
  bill_supplier uuid;
  s record;
  t record;
  paid_on date;
  line bigint;
begin
  select a.is_supplier_agent into supplier_agent from public.agents a where a.id = new.agent_id;
  if not coalesce(supplier_agent, false) then
    if new.standing_approval_minor is not null
       and (new.standing_approval_minor < 1 or new.prepared_by is null) then
      raise exception 'only the payments desk and the supplier agent use a standing approval'
        using errcode = 'P0001';
    end if;
    return new;
  end if;

  if new.rail <> 'transfer' or new.currency <> 'NGN' or new.standing_approval_minor is null
     or new.owner_pass_by is not null then
    raise exception 'the supplier agent only pays bills, by naira transfer' using errcode = 'P0001';
  end if;
  -- The supplier first, then its bill: the order recordBill locks them in.
  select b.supplier_id into bill_supplier from public.supplier_bills b
  where b.workspace_id = new.workspace_id and b.id = app.bill_of_key(new.idempotency_key);
  if not found then
    raise exception 'the supplier agent only pays a recorded bill' using errcode = 'P0001';
  end if;
  -- One payment at a time for a supplier, so two at once can't both miss the
  -- other's place in the week.
  select x.payee_id, x.stopped_at into s from public.suppliers x where x.id = bill_supplier
  for no key update;
  select * into bill from public.supplier_bills b
  where b.id = app.bill_of_key(new.idempotency_key) for update;

  if bill.status <> 'open' then
    raise exception 'a % bill is not paid', bill.status using errcode = 'P0001';
  end if;
  if exists (select 1 from public.supplier_bill_attempts a where a.bill_id = bill.id and a.live) then
    raise exception 'this bill already has a payment out' using errcode = 'P0001';
  end if;
  if split_part(new.idempotency_key, ':', 3)::int <> 1 + (
    select count(*) from public.supplier_bill_attempts a where a.bill_id = bill.id
  ) then
    raise exception 'payments for a bill are numbered in order' using errcode = 'P0001';
  end if;
  if new.amount_minor <> bill.amount_minor then
    raise exception 'a bill is paid in full, once' using errcode = 'P0001';
  end if;
  -- Rule 6: an owner's yes, for the account it has now.
  select x.payee_id, x.weekly_allowance_minor, x.set_by, x.payee_confirmed_name into t
  from public.supplier_terms x where x.supplier_id = bill.supplier_id
  order by x.version desc limit 1;
  if s.stopped_at is not null or t.payee_id is distinct from s.payee_id
     or new.payee_id is distinct from s.payee_id then
    raise exception 'no owner said yes to paying this account' using errcode = 'P0001';
  end if;
  if new.payee_confirmed_by is not null
     and (t.payee_confirmed_name is null or t.set_by <> new.payee_confirmed_by) then
    raise exception 'nobody confirmed this payee' using errcode = '42501';
  end if;
  -- Rule 7: what it may pay with nobody asked.
  if new.standing_approval_minor >= new.amount_minor then
    paid_on := (new.created_at at time zone 'Africa/Lagos')::date;
    select l.single_approver_max_minor into line from public.approval_ladders l
    where l.workspace_id = new.workspace_id order by l.version desc limit 1;
    if bill.repeat_of is not null or bill.due_on > paid_on or new.amount_minor > line
       or new.amount_minor + app.supplier_week_used(
            bill.supplier_id, date_trunc('week', paid_on::timestamp)::date)
          > t.weekly_allowance_minor then
      raise exception 'this bill needs a person''s yes' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_supplier_guard() from public;
create trigger spend_intents_supplier_guard before insert on public.spend_intents
  for each row execute function app.spend_intents_supplier_guard();

-- 0052's guard is about repeating dates; the supplier agent's is above.
create or replace function app.spend_intents_payee_confirmed_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.payee_confirmed_by is null
     or exists (select 1 from public.agents a where a.id = new.agent_id and a.is_supplier_agent) then
    return new;
  end if;
  if not exists (select 1 from public.repeating_payment_runs r
                 join public.repeating_payment_terms t
                   on t.workspace_id = r.workspace_id and t.id = r.terms_id
                 where r.workspace_id = new.workspace_id
                   and new.idempotency_key like 'repeating:' || r.repeating_id::text || ':'
                         || to_char(r.due_on, 'YYYY-MM-DD') || ':%'
                   and t.payee_id = new.payee_id
                   and t.payee_confirmed_by = new.payee_confirmed_by
                   and r.state in ('upcoming', 'held', 'paying', 'retry_wait')) then
    raise exception 'nobody confirmed this payee for this date' using errcode = '42501';
  end if;
  return new;
end
$$;

-- The attempt is written with the payment, in one step, so there is never a
-- payment for a bill that the bill doesn't know of.
create function app.supplier_attempt_add() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  bill record;
  allowance bigint;
  monday date := date_trunc('week', new.created_at at time zone 'Africa/Lagos')::date;
begin
  select b.id, b.supplier_id into bill from public.supplier_bills b
  where b.id = app.bill_of_key(new.idempotency_key) and b.workspace_id = new.workspace_id;
  select x.weekly_allowance_minor into allowance from public.supplier_terms x
  where x.supplier_id = bill.supplier_id order by x.version desc limit 1;
  insert into public.supplier_bill_attempts (workspace_id, bill_id, attempt_no, supplier_id,
    intent_id, amount_minor, week, auto, weekly_allowance_minor, week_used_minor, created_at)
  values (new.workspace_id, bill.id, split_part(new.idempotency_key, ':', 3)::smallint,
    bill.supplier_id, new.id, new.amount_minor, monday,
    new.standing_approval_minor >= new.amount_minor, allowance,
    new.amount_minor + app.supplier_week_used(bill.supplier_id, monday), new.created_at);
  update public.supplier_bills set waiting_for = null, waiting_since = null,
    limits_stopping = null, look_at = null
  where id = bill.id;
  return null;
end
$$;
revoke all on function app.supplier_attempt_add() from public;
create trigger spend_intents_supplier_attempt after insert on public.spend_intents
  for each row when (new.idempotency_key like 'supplier-bill:%' and new.standing_approval_minor is not null
                     and new.prepared_by is null)
  execute function app.supplier_attempt_add();

-- The bill follows its payment. A payment whose result is unknown stays live,
-- so nothing tries again until a person settles it (rule 12).
create function app.supplier_attempt_follow() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  a public.supplier_bill_attempts%rowtype;
begin
  select * into a from public.supplier_bill_attempts x where x.intent_id = new.id;
  if not found then
    return null;
  end if;
  if new.status = 'awaiting_approval' then
    update public.supplier_bill_attempts set auto = false where intent_id = new.id;
  elsif new.status in ('blocked', 'rejected', 'expired', 'failed', 'voided') then
    update public.supplier_bill_attempts set live = false,
      ended_at = greatest(now(), new.created_at)
    where intent_id = new.id;
    if new.status = 'rejected' then
      update public.supplier_bills set status = 'declined' where id = a.bill_id and status = 'open';
    end if;
  elsif new.status = 'settled' then
    update public.supplier_bills set status = 'paid' where id = a.bill_id and status = 'open';
  elsif old.status = 'settled' then
    -- The bank gave the money back. The payment is still a question for a
    -- person, so the bill is open again but nothing pays it.
    update public.supplier_bills set status = 'open' where id = a.bill_id and status = 'paid';
  end if;
  perform app.wake_suppliers(new.workspace_id);
  return null;
end
$$;
revoke all on function app.supplier_attempt_follow() from public;
create trigger spend_intents_supplier_follow after update of status on public.spend_intents
  for each row when (new.status is distinct from old.status
                     and new.idempotency_key like 'supplier-bill:%')
  execute function app.supplier_attempt_follow();

create function app.supplier_bill_attempts_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'payments for bills are never deleted' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - array['auto', 'live', 'ended_at'])
       is distinct from (to_jsonb(old) - array['auto', 'live', 'ended_at'])
     or (new.live and not old.live) or (new.auto and not old.auto) then
    raise exception 'a payment for a bill is never edited' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.supplier_bill_attempts_guard() from public;
create trigger supplier_bill_attempts_guard before update or delete on public.supplier_bill_attempts
  for each row execute function app.supplier_bill_attempts_guard();

-- 6. When the runner looks ----------------------------------------------------
-- Anything a person changes that could let a bill pay wakes it at once. A
-- change of what is allowed also ends each waiting bill's pause between looks.
create function app.suppliers_wake() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_nargs = 1 then
    update public.supplier_bills set look_at = null
    where workspace_id = new.workspace_id and status = 'open' and look_at is not null;
  end if;
  perform app.wake_suppliers(new.workspace_id);
  return null;
end
$$;
revoke all on function app.suppliers_wake() from public;
create trigger supplier_bills_wake after insert on public.supplier_bills
  for each row execute function app.suppliers_wake();
create trigger supplier_bills_wake_change after update of status on public.supplier_bills
  for each row when (new.status is distinct from old.status)
  execute function app.suppliers_wake();
create trigger supplier_terms_wake after insert on public.supplier_terms
  for each row execute function app.suppliers_wake('allowed');
create trigger supplier_regulars_wake after insert on public.supplier_regulars
  for each row execute function app.suppliers_wake();
create trigger approval_ladders_wake_suppliers after insert on public.approval_ladders
  for each row execute function app.suppliers_wake('allowed');

create function app.agents_wake_suppliers() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.agents a
             where a.is_supplier_agent and a.workspace_id = new.workspace_id
               and a.id = (to_jsonb(new) ->> tg_argv[0])::uuid) then
    update public.supplier_bills set look_at = null
    where workspace_id = new.workspace_id and status = 'open' and look_at is not null;
    perform app.wake_suppliers(new.workspace_id);
  end if;
  return null;
end
$$;
revoke all on function app.agents_wake_suppliers() from public;
create trigger agents_wake_suppliers after update of status on public.agents
  for each row execute function app.agents_wake_suppliers('id');
create trigger mandates_wake_suppliers after insert on public.mandates
  for each row execute function app.agents_wake_suppliers('agent_id');

-- The runner, across workspaces: claim what is due under a lease, so two
-- ticks never work on one business at once, then work inside it as ase_app.
create function app.claim_suppliers(p_limit integer, p_lease_ms integer, p_now timestamptz)
returns table (workspace_id uuid, seen_next_run_at timestamptz)
language sql security definer set search_path = ''
as $$
  with due as (
    select r.workspace_id, r.next_run_at from public.supplier_runner r
    where r.next_run_at <= p_now and (r.lease_until is null or r.lease_until <= p_now)
    order by r.next_run_at, r.workspace_id
    limit least(greatest(p_limit, 1), 25)
    for update of r skip locked
  )
  update public.supplier_runner r
    -- The next look moves to the lease's end, so a wake while the runner works
    -- is a change it can see, and a crashed run is picked up again.
    set lease_until = p_now + p_lease_ms * interval '1 millisecond',
        next_run_at = p_now + p_lease_ms * interval '1 millisecond'
  from due
  where r.workspace_id = due.workspace_id
  returning r.workspace_id, r.next_run_at
$$;
revoke all on function app.claim_suppliers(integer, integer, timestamptz) from public;
grant execute on function app.claim_suppliers(integer, integer, timestamptz) to ase_app;

-- When to look next, and let go. A wake that came meanwhile is kept if sooner.
-- p_seen is also the lease's end, so a run that outlived its lease never lets
-- go of the one that took over.
create function app.release_suppliers(p_next timestamptz, p_seen timestamptz) returns void
language sql security definer set search_path = ''
as $$
  update public.supplier_runner
    set next_run_at = case
          when next_run_at is distinct from p_seen and next_run_at is not null
            then least(next_run_at, coalesce(p_next, next_run_at))
          else p_next
        end,
        lease_until = null
  where workspace_id = app.current_workspace() and lease_until is not distinct from p_seen
$$;
revoke all on function app.release_suppliers(timestamptz, timestamptz) from public;
grant execute on function app.release_suppliers(timestamptz, timestamptz) to ase_app;

-- A person says "try again": look at this workspace's bills now.
create function app.look_at_suppliers() returns void
language sql security definer set search_path = ''
as $$
  select app.wake_suppliers(app.current_workspace())
$$;
revoke all on function app.look_at_suppliers() from public;
grant execute on function app.look_at_suppliers() to ase_app;

-- For the minute cron's guard (db/ops/worker-tick.sql).
create function app.suppliers_due(p_now timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.supplier_runner r
                 where r.next_run_at <= p_now
                   and (r.lease_until is null or r.lease_until <= p_now))
$$;
revoke all on function app.suppliers_due(timestamptz) from public;
grant execute on function app.suppliers_due(timestamptz) to ase_app;

-- 7. Who may answer a bill they recorded (ADR 0021, question 1 (a)) ------------
-- 0023's check, plus: an owner may, up to the line where two people are
-- needed; nobody else may. And a stopped supplier's bill is not approved.
create or replace function app.approvals_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  intent record;
  member record;
  naira bigint;
  ladder_max bigint;
  bill record;
begin
  new.created_at := now();
  -- One answer at a time per payment.
  select i.status, i.prepared_by into intent from public.spend_intents i
  where i.id = new.intent_id and i.workspace_id = new.workspace_id
  for update;
  if not found then
    raise exception 'no such payment in this workspace' using errcode = 'P0001';
  end if;
  if intent.status <> 'awaiting_approval' then
    raise exception 'this payment is not waiting for approval' using errcode = 'P0001';
  end if;
  if intent.prepared_by = new.user_id then
    raise exception 'nobody approves a payment they prepared' using errcode = 'P0001';
  end if;

  select m.role, m.approval_limit_minor into member from public.members m
  where m.workspace_id = new.workspace_id and m.user_id = new.user_id;
  if not found or member.role not in ('owner', 'approver') then
    raise exception 'only an owner or approver can answer' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.approvals a where a.intent_id = new.intent_id and a.answer = 'decline') then
    raise exception 'this payment was declined' using errcode = 'P0001';
  end if;

  naira := app.intent_naira_minor(new.intent_id);
  select l.single_approver_max_minor into ladder_max from public.approval_ladders l
  where l.workspace_id = new.workspace_id order by l.version desc limit 1;

  select b.recorded_by, s.stopped_at into bill from public.supplier_bill_attempts a
  join public.supplier_bills b on b.id = a.bill_id
  join public.suppliers s on s.id = b.supplier_id
  where a.intent_id = new.intent_id;
  if found then
    if bill.recorded_by = new.user_id and (member.role <> 'owner' or naira > ladder_max) then
      raise exception 'nobody approves a bill they recorded, except an owner below the two-person line'
        using errcode = 'P0001';
    end if;
    if bill.stopped_at is not null and new.answer = 'approve' then
      raise exception 'this supplier is stopped' using errcode = 'P0001';
    end if;
  end if;

  if new.step = 1 then
    if naira is not null and naira > ladder_max and member.role <> 'owner' then
      raise exception 'above the single-approver maximum, the owner approves first'
        using errcode = 'P0001';
    end if;
  else
    if naira is null or naira <= ladder_max then
      raise exception 'this payment needs one approval only' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from public.approvals a
      where a.intent_id = new.intent_id and a.step = 1 and a.answer = 'approve'
    ) then
      raise exception 'step 2 comes after the owner approves' using errcode = 'P0001';
    end if;
  end if;

  if new.answer = 'approve' then
    if naira is null then
      raise exception 'lock the price before approving a dollar payment' using errcode = 'P0001';
    end if;
    if member.role = 'approver' and member.approval_limit_minor < naira then
      raise exception 'this payment is above your approval limit' using errcode = 'P0001';
    end if;
    -- Above ₦5,000,000, a sign-in within the last 15 minutes.
    if naira > 500000000 and new.signed_in_at < new.created_at - interval '15 minutes' then
      raise exception 'sign in again to approve a payment this large' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

-- 9. Notices about bills --------------------------------------------------------
-- They follow each person's "payment problems" switch: a bill that isn't
-- going out is one.
alter table public.notifications
  add column supplier_id uuid,
  add column bill_id uuid,
  add constraint notifications_supplier_fk foreign key (workspace_id, supplier_id)
    references public.suppliers (workspace_id, id),
  add constraint notifications_bill_fk foreign key (workspace_id, bill_id)
    references public.supplier_bills (workspace_id, id),
  add constraint notifications_supplier_kind
    check ((kind = 'supplier_bill') = (supplier_id is not null)),
  add constraint notifications_bill_supplier check (bill_id is null or supplier_id is not null),
  drop constraint notifications_kind;
alter table public.notifications add constraint notifications_kind check (kind in
  ('approval_waiting', 'daily_summary', 'payment_problem', 'product_news', 'repeating_payment',
   'supplier_bill'));

create or replace function app.wants_notice(p_workspace_id uuid, p_user_id uuid, p_kind text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case p_kind
    when 'approval_waiting' then coalesce(p.approvals_waiting, true)
    when 'daily_summary' then coalesce(p.daily_summary, true)
    when 'payment_problem' then coalesce(p.payment_problems, true)
    when 'supplier_bill' then coalesce(p.payment_problems, true)
    when 'product_news' then coalesce(p.product_news, false)
    when 'repeating_payment' then coalesce(p.repeating_payments, true)
    else false
  end
  from (select 1) one
  left join public.notification_preferences p
    on p.workspace_id = p_workspace_id and p.user_id = p_user_id
$$;

-- To the owners; with p_recorders, to the payers too, who also record bills.
create function app.notify_supplier(p_supplier uuid, p_bill uuid, p_title text, p_body text,
  p_recorders boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.suppliers s
                 where s.id = p_supplier and s.workspace_id = app.current_workspace()) then
    raise exception 'not a supplier of this workspace' using errcode = 'P0001';
  end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, supplier_id, bill_id)
  -- A notice may not hold a link (0025), and a supplier's name could look like one.
  select m.workspace_id, m.user_id, 'supplier_bill',
    left(regexp_replace(p_title, '\S*(https?:|www\.|://)\S*', '(a web address)', 'gi'), 200),
    left(regexp_replace(p_body, '\S*(https?:|www\.|://)\S*', '(a web address)', 'gi'), 2000),
    p_supplier, p_bill
  from public.members m
  where m.workspace_id = app.current_workspace()
    and (m.role = 'owner' or (p_recorders and m.role = 'payer'));
end
$$;
revoke all on function app.notify_supplier(uuid, uuid, text, text, boolean) from public;
grant execute on function app.notify_supplier(uuid, uuid, text, text, boolean) to ase_app;

-- Access, as 0051: the API as ase_app inside its workspace; members who see
-- the money read directly.
do $$
declare
  t text;
begin
  foreach t in array array['supplier_bill_attempts', 'supplier_regulars'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I to ase_app
         using (workspace_id = app.current_workspace())
         with check (workspace_id = app.current_workspace())', t || '_app', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (app.sees_repeating(workspace_id))', t || '_member_read', t);
    execute format('revoke all on public.%I from anon, authenticated, ase_app', t);
    execute format('grant select on public.%I to ase_app, authenticated', t);
  end loop;
end
$$;
-- Attempts are written only by the triggers above.
grant insert on public.supplier_regulars to ase_app;
grant update (stopped_by, stopped_at, done_through, figure_due, reminded_on)
  on public.supplier_regulars to ase_app;
grant update (waiting_for, waiting_since, limits_stopping, told, look_at, tries_from)
  on public.supplier_bills to ase_app;

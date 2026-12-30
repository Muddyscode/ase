-- 0051: branches, suppliers and bills (ADR 0021, rules 5 to 14, approved on
-- 29 December 2026). Four tables:
--
-- - branches: a name for a place that owes money. No money, no limits.
-- - suppliers: a saved bank account payee the business pays again and again.
--   Its account follows the payee: when new bank details replace the payee,
--   the supplier points at the new one.
-- - supplier_terms: an owner's yes, for one account and up to an amount a
--   week. Append-only: the newest one counts, and only while it names the
--   account the supplier has now. So new bank details end the yes (rule 9).
-- - supplier_bills: what the business owes. Facts are never edited: a
--   correction cancels the bill and makes a new one (rule 14).
--
-- Nothing here pays. The supplier agent and its attempts come in unit 65.
-- The API connects as ase_app and writes in the person's name; members who
-- see the money may read the rows directly.

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  name text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (workspace_id, id)
);
create unique index branches_one_open_name on public.branches (workspace_id, lower(name))
  where closed_at is null;

create function app.branches_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'branches are never deleted: close them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if not exists (
      select 1 from public.members m
      where m.workspace_id = new.workspace_id and m.user_id = new.created_by and m.role = 'owner'
    ) then
      raise exception 'only an owner adds a branch' using errcode = 'P0001';
    end if;
    new.created_at := now();
    new.closed_at := null;
    return new;
  end if;
  -- Its name is on bills and receipts, so it stays as it was.
  if (to_jsonb(new) - 'closed_at') is distinct from (to_jsonb(old) - 'closed_at') then
    raise exception 'a branch is never edited: close it and add another' using errcode = 'P0001';
  end if;
  if old.closed_at is not null then
    raise exception 'a closed branch stays closed' using errcode = 'P0001';
  end if;
  if new.closed_at is not null then
    new.closed_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.branches_guard() from public;
create trigger branches_guard before insert or update or delete on public.branches
  for each row execute function app.branches_guard();

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  -- One supplier per account, stopped ones included, so stopping a supplier
  -- and adding it again can't forget its invoice numbers.
  payee_id uuid not null unique,
  added_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  stopped_by uuid references auth.users (id),
  stopped_at timestamptz,
  unique (workspace_id, id),
  foreign key (workspace_id, payee_id) references public.payees (workspace_id, id),
  check ((stopped_by is null) = (stopped_at is null))
);
create index suppliers_ws_idx on public.suppliers (workspace_id, created_at desc);

create function app.suppliers_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'suppliers are never deleted: stop them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if not exists (
      select 1 from public.members m
      where m.workspace_id = new.workspace_id and m.user_id = new.added_by
        and m.role in ('owner', 'payer')
    ) then
      raise exception 'only an owner or payer adds a supplier' using errcode = 'P0001';
    end if;
    -- The lock waits for a change of bank details that is under way, so a new
    -- supplier can't be left on the account that was just replaced.
    perform 1 from public.payees p
    where p.workspace_id = new.workspace_id and p.id = new.payee_id
      and p.kind = 'bank_account' and p.status <> 'disabled'
    for share;
    if not found then
      raise exception 'a supplier is a live bank account payee' using errcode = 'P0001';
    end if;
    new.created_at := now();
    new.stopped_by := null;
    new.stopped_at := null;
    return new;
  end if;
  if (to_jsonb(new) - 'payee_id' - 'stopped_by' - 'stopped_at')
     is distinct from (to_jsonb(old) - 'payee_id' - 'stopped_by' - 'stopped_at') then
    raise exception 'a supplier keeps its workspace and who added it' using errcode = 'P0001';
  end if;
  -- The account moves only to the payee that replaced it, or to the same
  -- account saved again after its payee was removed.
  if new.payee_id <> old.payee_id and not exists (
    select 1 from public.payees p
    join public.payees o on o.id = old.payee_id
    where p.workspace_id = new.workspace_id and p.id = new.payee_id
      and (p.replaces_payee_id = o.id
           or (o.status = 'disabled' and p.bank_code = o.bank_code
               and p.account_number = o.account_number))
  ) then
    raise exception 'a supplier''s account changes only when its payee is replaced'
      using errcode = 'P0001';
  end if;
  if old.stopped_at is null and new.stopped_at is not null then
    if not exists (
      select 1 from public.members m
      where m.workspace_id = new.workspace_id and m.user_id = new.stopped_by and m.role = 'owner'
    ) then
      raise exception 'only an owner stops a supplier' using errcode = 'P0001';
    end if;
    new.stopped_at := now();
  elsif old.stopped_at is not null and new.stopped_at is null then
    -- app.supplier_terms_apply is the only thing that lifts a stop.
    if current_setting('app.supplier_yes', true) is distinct from new.id::text then
      raise exception 'only an owner''s new yes starts a stopped supplier' using errcode = 'P0001';
    end if;
  elsif new.stopped_at is distinct from old.stopped_at
     or new.stopped_by is distinct from old.stopped_by then
    raise exception 'who stopped a supplier, and when, is not edited' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.suppliers_guard() from public;
create trigger suppliers_guard before insert or update or delete on public.suppliers
  for each row execute function app.suppliers_guard();

-- New bank details for the payee: the supplier follows, and the owner's yes
-- no longer names the account it has (rule 9). The same account saved again
-- after its payee was removed also brings the supplier back, so its recorded
-- invoices still count and an owner says yes again.
create function app.suppliers_follow_payee() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.replaces_payee_id is not null then
    update public.suppliers set payee_id = new.id
    where workspace_id = new.workspace_id and payee_id = new.replaces_payee_id;
  else
    update public.suppliers set payee_id = new.id
    where id = (
      select s.id from public.suppliers s
      join public.payees p on p.id = s.payee_id
      where s.workspace_id = new.workspace_id and p.status = 'disabled'
        and p.bank_code = new.bank_code and p.account_number = new.account_number
      order by s.created_at desc, s.id limit 1
    );
  end if;
  return null;
end
$$;
revoke all on function app.suppliers_follow_payee() from public;
create trigger suppliers_follow_payee after insert on public.payees
  for each row when (new.kind = 'bank_account')
  execute function app.suppliers_follow_payee();

create table public.supplier_terms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  supplier_id uuid not null,
  version integer not null check (version >= 1),
  -- The account the owner saw and said yes to.
  payee_id uuid not null,
  currency text not null default 'NGN' check (currency = 'NGN'),
  -- The most in a week without asking. Zero: always ask.
  weekly_allowance_minor bigint not null
    check (weekly_allowance_minor between 0 and 1000000000000000),
  set_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  unique (supplier_id, version),
  foreign key (workspace_id, supplier_id) references public.suppliers (workspace_id, id),
  foreign key (workspace_id, payee_id) references public.payees (workspace_id, id)
);

create function app.supplier_terms_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  s record;
begin
  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.set_by and m.role = 'owner'
  ) then
    raise exception 'only an owner says yes to a supplier' using errcode = 'P0001';
  end if;
  -- The lock makes two owners' answers take turns, and holds the account still.
  select x.payee_id into s from public.suppliers x
  where x.workspace_id = new.workspace_id and x.id = new.supplier_id for update;
  if s.payee_id is distinct from new.payee_id then
    raise exception 'the supplier has a different account now' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.payees p where p.id = new.payee_id and p.status <> 'disabled'
  ) then
    raise exception 'the supplier''s payee is disabled' using errcode = 'P0001';
  end if;
  if new.version <> 1 + coalesce(
    (select max(t.version) from public.supplier_terms t where t.supplier_id = new.supplier_id), 0
  ) then
    raise exception 'supplier terms are numbered in order' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.supplier_terms_check() from public;
create trigger supplier_terms_check before insert on public.supplier_terms
  for each row execute function app.supplier_terms_check();
create trigger supplier_terms_append_only before update or delete on public.supplier_terms
  for each row execute function app.forbid_change();

-- An owner's new yes also starts a stopped supplier again.
create function app.supplier_terms_apply() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform set_config('app.supplier_yes', new.supplier_id::text, true);
  update public.suppliers set stopped_by = null, stopped_at = null
  where id = new.supplier_id and stopped_at is not null;
  perform set_config('app.supplier_yes', '', true);
  return null;
end
$$;
revoke all on function app.supplier_terms_apply() from public;
create trigger supplier_terms_apply after insert on public.supplier_terms
  for each row execute function app.supplier_terms_apply();

create table public.supplier_bills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  supplier_id uuid not null,
  branch_id uuid,
  currency text not null default 'NGN' check (currency = 'NGN'),
  amount_minor bigint not null check (amount_minor between 1 and 1000000000000000),
  due_on date not null,
  invoice_number text check (char_length(invoice_number) <= 60),
  -- "INV-1042" and "inv 1042" are the same invoice; "1/11" and "11/1" are not.
  -- The same steps as invoiceKey in the domain.
  invoice_key text generated always as
    (upper(replace(regexp_replace(
      regexp_replace(invoice_number, '[^A-Za-z0-9]+', ' ', 'g'),
      '(?<=[0-9]) (?=[0-9])', '-', 'g'), ' ', ''))) stored
    check (invoice_key <> ''),
  -- Rule 11: an open or paid bill this one looks like. It always asks.
  repeat_of uuid,
  -- Rule 14: the cancelled bill this one corrects.
  replaces_bill_id uuid unique,
  recorded_by uuid not null references auth.users (id),
  -- The person's Idempotency-Key, so a retry never records a bill twice.
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  -- Order of recording: bills due the same day are paid in this order.
  seq bigint generated always as identity,
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'cancelled')),
  cancelled_by uuid references auth.users (id),
  cancelled_at timestamptz,
  unique (workspace_id, id),
  unique (workspace_id, recorded_by, idempotency_key),
  foreign key (workspace_id, supplier_id) references public.suppliers (workspace_id, id),
  foreign key (workspace_id, branch_id) references public.branches (workspace_id, id),
  foreign key (workspace_id, repeat_of) references public.supplier_bills (workspace_id, id),
  foreign key (workspace_id, replaces_bill_id) references public.supplier_bills (workspace_id, id),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check ((cancelled_by is null) = (cancelled_at is null)),
  check (repeat_of <> id),
  check (replaces_bill_id <> id)
);
-- Rule 11: the same supplier and invoice number twice is refused.
create unique index supplier_bills_one_invoice on public.supplier_bills (supplier_id, invoice_key)
  where status <> 'cancelled';
create index supplier_bills_open_idx on public.supplier_bills (workspace_id, due_on, seq)
  where status = 'open';
-- The latest cancelled bills. Measured with 20,000 of them: without it, the
-- list reads and sorts them all each time.
create index supplier_bills_cancelled_idx
  on public.supplier_bills (workspace_id, cancelled_at desc, seq desc) where status = 'cancelled';
create index supplier_bills_supplier_idx on public.supplier_bills (supplier_id, due_on);

create function app.supplier_bills_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  today date := (now() at time zone 'Africa/Lagos')::date;
  s record;
begin
  if tg_op = 'DELETE' then
    raise exception 'bills are never deleted: cancel them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' then
    -- invoice_key is worked out after this trigger, so it is empty in `new`;
    -- nobody can write it, and invoice_number is compared.
    if (to_jsonb(new) - 'status' - 'cancelled_by' - 'cancelled_at' - 'invoice_key')
       is distinct from
       (to_jsonb(old) - 'status' - 'cancelled_by' - 'cancelled_at' - 'invoice_key') then
      raise exception 'a bill is never edited: cancel it and record another' using errcode = 'P0001';
    end if;
    if old.status <> 'open' then
      raise exception 'a % bill does not change', old.status using errcode = 'P0001';
    end if;
    if new.status = 'cancelled' then
      if not exists (
        select 1 from public.members m
        where m.workspace_id = new.workspace_id and m.user_id = new.cancelled_by
          and m.role in ('owner', 'payer')
      ) then
        raise exception 'only an owner or payer cancels a bill' using errcode = 'P0001';
      end if;
      new.cancelled_at := now();
    end if;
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
  -- Rule 11, worked out here whatever the caller says, so it can't be hidden.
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
  return new;
end
$$;
revoke all on function app.supplier_bills_guard() from public;
create trigger supplier_bills_guard before insert or update or delete on public.supplier_bills
  for each row execute function app.supplier_bills_guard();

-- Access: the API as ase_app, inside the request's workspace; members who see
-- the money read directly (app.sees_repeating, 0042: everyone but developers).
do $$
declare
  t text;
begin
  foreach t in array array['branches', 'suppliers', 'supplier_terms', 'supplier_bills'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I to ase_app
         using (workspace_id = app.current_workspace())
         with check (workspace_id = app.current_workspace())', t || '_app', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (app.sees_repeating(workspace_id))', t || '_member_read', t);
    execute format('revoke all on public.%I from anon, authenticated, ase_app', t);
    execute format('grant select, insert on public.%I to ase_app', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end
$$;
grant update (closed_at) on public.branches to ase_app;
grant update (stopped_by, stopped_at) on public.suppliers to ase_app;
grant update (status, cancelled_by, cancelled_at) on public.supplier_bills to ase_app;

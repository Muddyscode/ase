-- 0022: the approval ladder (ADR 0016 rules 11 to 13; ADR 0017, 0022).
-- The database holds the ladder, the night flag on mandates and the record
-- of bank-detail changes. Deciding who must approve a payment is domain code.

-- 1. The ladder. Versioned and append-only like mandates: an edit is a new
--    version, and the newest version applies. Every workspace has one.
create table public.approval_ladders (
  workspace_id uuid not null references public.workspaces (id),
  version integer not null check (version >= 1),
  -- Above this, the owner approves and a second person confirms.
  single_approver_max_minor bigint not null default 500000000
    check (single_approver_max_minor > 0),
  night_starts time not null default '22:00',
  night_ends time not null default '06:00',
  timezone text not null default 'Africa/Lagos' check (char_length(timezone) between 1 and 64),
  -- A payee whose bank details changed needs a person for this long.
  bank_change_hold_hours integer not null default 24
    check (bank_change_hold_hours between 24 and 168),
  -- Null only for the version the database writes when a workspace is made.
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (workspace_id, version),
  check (night_starts <> night_ends)
);
create trigger approval_ladders_append_only before update or delete on public.approval_ladders
  for each row execute function app.forbid_change();

-- Versions arrive in order: 1 first, then each one the previous plus one.
-- The time zone must be one Postgres knows.
create function app.approval_ladders_next_version() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  prev integer;
begin
  perform now() at time zone new.timezone;
  select max(l.version) into prev from public.approval_ladders l
  where l.workspace_id = new.workspace_id;
  if new.version <> coalesce(prev, 0) + 1 then
    raise exception 'next ladder version must be %, got %', coalesce(prev, 0) + 1, new.version
      using errcode = 'check_violation';
  end if;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.approval_ladders_next_version() from public;
create trigger approval_ladders_next_version before insert on public.approval_ladders
  for each row execute function app.approval_ladders_next_version();

-- A new workspace gets version 1 with the defaults; so does every workspace
-- that exists now.
create function app.workspace_first_ladder() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.approval_ladders (workspace_id, version) values (new.id, 1);
  return null;
end
$$;
revoke all on function app.workspace_first_ladder() from public;
create trigger workspace_first_ladder after insert on public.workspaces
  for each row execute function app.workspace_first_ladder();
insert into public.approval_ladders (workspace_id, version)
  select w.id, 1 from public.workspaces w;

alter table public.approval_ladders enable row level security;
create policy approval_ladders_app on public.approval_ladders to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy approval_ladders_member_read on public.approval_ladders for select to authenticated
  using (app.is_member(workspace_id));
revoke all on public.approval_ladders from anon, authenticated, ase_app;
grant select, insert on public.approval_ladders to ase_app;
grant select on public.approval_ladders to authenticated;

-- The ladder that applies now. Runs as the caller, so RLS keeps each caller
-- to the workspaces it may see.
create function app.current_ladder(p_workspace_id uuid)
returns setof public.approval_ladders
language sql stable set search_path = ''
as $$
  select l.* from public.approval_ladders l
  where l.workspace_id = p_workspace_id
  order by l.version desc
  limit 1
$$;
revoke all on function app.current_ladder(uuid) from public;
grant execute on function app.current_ladder(uuid) to ase_app, authenticated;

-- 2. Night payments. A mandate may let the agent pay at night (fuel and
--    power do). Mandates are versioned, so this changes with a new version.
alter table public.mandates add column allow_night boolean not null default false;

-- 3. Bank details that change. A payee is never edited (0004): new details
--    are a new payee that names the one it replaces. Adding it disables the
--    old payee and records the change, with the last 4 digits only.
alter table public.payees
  add column replaces_payee_id uuid unique,
  add constraint payees_replaces_fk
    foreign key (workspace_id, replaces_payee_id) references public.payees (workspace_id, id),
  add constraint payees_replaces_bank_account
    check (replaces_payee_id is null or kind = 'bank_account'),
  add constraint payees_replaces_not_self check (replaces_payee_id <> id);

create table public.payee_detail_changes (
  seq bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id),
  old_payee_id uuid not null,
  new_payee_id uuid not null unique,
  old_bank_code text not null,
  old_last4 text not null check (old_last4 ~ '^[0-9]{4}$'),
  new_bank_code text not null,
  new_last4 text not null check (new_last4 ~ '^[0-9]{4}$'),
  changed_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, old_payee_id) references public.payees (workspace_id, id),
  foreign key (workspace_id, new_payee_id) references public.payees (workspace_id, id)
);
create index payee_detail_changes_ws_idx on public.payee_detail_changes (workspace_id, seq desc);
create trigger payee_detail_changes_append_only before update or delete on public.payee_detail_changes
  for each row execute function app.forbid_change();

create function app.payees_replace() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_payee record;
begin
  if new.replaces_payee_id is null then
    return new;
  end if;
  select p.kind, p.bank_code, p.account_number into old_payee
  from public.payees p
  where p.id = new.replaces_payee_id and p.workspace_id = new.workspace_id;
  if not found then
    raise exception 'the payee being replaced is not in this workspace' using errcode = 'P0001';
  end if;
  if old_payee.kind <> 'bank_account' then
    raise exception 'only a bank account payee can have its details changed' using errcode = 'P0001';
  end if;
  if old_payee.bank_code = new.bank_code and old_payee.account_number = new.account_number then
    raise exception 'the new bank details are the same as the old ones' using errcode = 'P0001';
  end if;
  update public.payees set status = 'disabled'
  where id = new.replaces_payee_id and status <> 'disabled';
  return new;
end
$$;
revoke all on function app.payees_replace() from public;
create trigger payees_replace before insert on public.payees
  for each row execute function app.payees_replace();

create function app.payees_record_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.payee_detail_changes (
    workspace_id, old_payee_id, new_payee_id, old_bank_code, old_last4,
    new_bank_code, new_last4, changed_by
  )
  select new.workspace_id, p.id, new.id, p.bank_code, right(p.account_number, 4),
    new.bank_code, right(new.account_number, 4), new.added_by
  from public.payees p where p.id = new.replaces_payee_id;
  return null;
end
$$;
revoke all on function app.payees_record_change() from public;
create trigger payees_record_change after insert on public.payees
  for each row when (new.replaces_payee_id is not null)
  execute function app.payees_record_change();

alter table public.payee_detail_changes enable row level security;
create policy payee_detail_changes_app on public.payee_detail_changes for select to ase_app
  using (workspace_id = app.current_workspace());
create policy payee_detail_changes_member_read on public.payee_detail_changes
  for select to authenticated using (app.is_member(workspace_id));
revoke all on public.payee_detail_changes from anon, authenticated, ase_app;
grant select on public.payee_detail_changes to ase_app, authenticated;

-- Members read payees column by column (0006), so the new column is added.
grant select (replaces_payee_id) on public.payees to authenticated;
grant insert (replaces_payee_id) on public.payees to authenticated;

-- 4. Is this a new payee? A payee is known once a payment to it settled.
create index spend_intents_settled_payee_idx on public.spend_intents (workspace_id, payee_id)
  where status = 'settled';

create function app.payee_has_settled(p_workspace_id uuid, p_payee_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.spend_intents i
    where i.workspace_id = p_workspace_id and i.payee_id = p_payee_id and i.status = 'settled'
  )
$$;
revoke all on function app.payee_has_settled(uuid, uuid) from public;
grant execute on function app.payee_has_settled(uuid, uuid) to ase_app;
